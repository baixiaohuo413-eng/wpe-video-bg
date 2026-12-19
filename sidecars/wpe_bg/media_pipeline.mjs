import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, relative, resolve, sep } from 'node:path';
import { extractSceneMasterMedia } from './pkg_extractor.mjs';
import { getCacheDir, readJsonSafe } from './settings.mjs';

const PROBE_CACHE_FILE = () => join(getCacheDir(), 'probe-cache.json');
const ACTIVE_JOBS = new Map();

const MIME_MAP = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

const BROWSER_SAFE_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1']);

function getMime(filePath) {
  return MIME_MAP[extname(filePath || '').toLowerCase()] || 'application/octet-stream';
}

function loadProbeCache() {
  const data = readJsonSafe(PROBE_CACHE_FILE(), {});
  return data && typeof data === 'object' ? data : {};
}

function saveProbeCache(cache) {
  try {
    writeFileSync(PROBE_CACHE_FILE(), JSON.stringify(cache, null, 2), 'utf8');
  } catch {}
}

function runCommandAsync(cmd, args, timeoutMs = 10_000) {
  return new Promise(resolvePromise => {
    let stdout = '';
    let stderr = '';
    let finished = false;
    let proc;
    try {
      proc = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolvePromise({ code: -1, stdout: '', stderr: String(err?.message || err) });
      return;
    }
    const timer = timeoutMs > 0
      ? setTimeout(() => {
          if (finished) return;
          finished = true;
          try { proc.kill(); } catch {}
          resolvePromise({ code: -2, stdout, stderr: stderr + '\ntimeout' });
        }, timeoutMs)
      : null;

    proc.stdout?.on('data', chunk => { stdout += chunk.toString('utf8'); });
    proc.stderr?.on('data', chunk => { stderr += chunk.toString('utf8'); });
    proc.on('error', err => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      resolvePromise({ code: -1, stdout, stderr: String(err?.message || err) });
    });
    proc.on('close', code => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      resolvePromise({ code: code ?? -1, stdout, stderr });
    });
  });
}

function parseFps(rateStr) {
  if (!rateStr || typeof rateStr !== 'string') return 0;
  const parts = rateStr.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num)) return Math.round((num / den) * 100) / 100;
  }
  const n = Number(rateStr);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export async function probeVideoFile(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  let st;
  try { st = statSync(filePath); } catch { return null; }
  const cacheKey = `${filePath}|${st.mtimeMs}|${st.size}`;
  const cache = loadProbeCache();
  if (cache[cacheKey]) return cache[cacheKey];

  const res = await runCommandAsync('ffprobe', [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,width,height,r_frame_rate',
    '-of', 'csv=p=0',
    filePath,
  ], 10_000);

  if (res.code !== 0) return null;
  const line = res.stdout.trim().split(/\r?\n/)[0] || '';
  const [codec_name = '', widthStr = '0', heightStr = '0', fpsStr = ''] = line.split(',');
  const info = {
    codec: codec_name.trim().toLowerCase(),
    width: Number.parseInt(widthStr, 10) || 0,
    height: Number.parseInt(heightStr, 10) || 0,
    fps: parseFps(fpsStr.trim()),
  };
  cache[cacheKey] = info;
  saveProbeCache(cache);
  return info;
}

function startBackgroundJob(jobKey, outPath, ffmpegArgs, onUpgraded) {
  if (ACTIVE_JOBS.has(jobKey)) return;
  const tmpPath = `${outPath}.tmp.mp4`;
  ACTIVE_JOBS.set(jobKey, true);
  void (async () => {
    try {
      const args = ['-y', ...ffmpegArgs, tmpPath];
      const res = await runCommandAsync('ffmpeg', args, 5 * 60_000);
      if (res.code === 0 && existsSync(tmpPath) && statSync(tmpPath).size > 1024) {
        if (existsSync(outPath)) {
          try { unlinkSync(outPath); } catch {}
        }
        renameSync(tmpPath, outPath);
        onUpgraded?.({ jobKey, outPath });
      } else {
        try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch {}
      }
    } catch {
      try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch {}
    } finally {
      ACTIVE_JOBS.delete(jobKey);
    }
  })();
}

export async function resolvePlayableMedia(item, settings = {}, onUpgraded = null) {
  if (!item) {
    return { kind: 'none', badge: 'NONE', mime: '', filePath: '', animated: false };
  }

  const cacheDir = getCacheDir();
  const idCandidates = [item.workshopId, item.parentId].filter(Boolean);

  // 1. Custom override MP4 (for user-recorded pure scene loops)
  for (const id of idCandidates) {
    const customPath = join(cacheDir, `custom_${id}.mp4`);
    if (existsSync(customPath)) {
      const probe = await probeVideoFile(customPath);
      return {
        kind: 'video',
        filePath: customPath,
        mime: 'video/mp4',
        width: probe?.width || 0,
        height: probe?.height || 0,
        fps: probe?.fps || 0,
        animated: true,
        badge: 'CUSTOM MP4',
      };
    }
  }

  // 2. Native VIDEO wallpaper
  if (item.type === 'video' && item.videoPath && existsSync(item.videoPath)) {
    const probe = await probeVideoFile(item.videoPath);
    const codec = probe?.codec || '';
    if (!codec || BROWSER_SAFE_CODECS.has(codec)) {
      const fpsLabel = probe?.fps ? `${Math.round(probe.fps)}fps` : '60fps';
      const resLabel = probe?.height >= 2160 ? '4K ' : probe?.height >= 1440 ? '2K ' : '';
      return {
        kind: 'video',
        filePath: item.videoPath,
        mime: getMime(item.videoPath),
        codec,
        width: probe?.width || 0,
        height: probe?.height || 0,
        fps: probe?.fps || 0,
        animated: true,
        badge: `VIDEO ${resLabel}${fpsLabel}`.trim(),
      };
    }

    // Unsupported codec (e.g. HEVC): serve cached H.264 if ready, else transcode in background
    const outPath = join(cacheDir, `${item.workshopId}_h264.mp4`);
    if (existsSync(outPath)) {
      const outProbe = await probeVideoFile(outPath);
      return {
        kind: 'video',
        filePath: outPath,
        mime: 'video/mp4',
        codec: outProbe?.codec || 'h264',
        width: outProbe?.width || 0,
        height: outProbe?.height || 0,
        fps: outProbe?.fps || 0,
        animated: true,
        badge: 'VIDEO H264',
      };
    }
    startBackgroundJob(
      `hevc:${item.workshopId}`,
      outPath,
      ['-i', item.videoPath, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', '-preset', 'veryfast', '-crf', '20'],
      onUpgraded,
    );
    if (item.previewPath && existsSync(item.previewPath)) {
      return {
        kind: 'image',
        filePath: item.previewPath,
        mime: getMime(item.previewPath),
        animated: item.previewExt === '.gif',
        transcoding: true,
        badge: 'TRANSCODING',
      };
    }
  }

  // 3. WEB wallpaper
  if (item.type === 'web' && settings.webIframeEnabled !== false && item.webEntryPath && existsSync(item.webEntryPath)) {
    return {
      kind: 'web',
      rootDir: item.assetDir,
      entryFile: item.file || 'index.html',
      animated: true,
      badge: 'WEB LIVE',
    };
  }

  // 4. SCENE / fallback: extract ultra-sharp 2.5K/4K master or embedded 4K MP4 from scene.pkg FIRST!
  const hasPkg = Boolean(item.assetDir && existsSync(join(item.assetDir, 'scene.pkg')));
  if (settings.preferLowResGif !== true && (item.type === 'scene' || hasPkg)) {
    const extracted = await extractSceneMasterMedia(item);
    if (extracted) return extracted;
  }

  // Fallback to preview image / animated GIF only if scene.pkg extraction didn't yield a master
  if (item.previewPath && existsSync(item.previewPath)) {
    if (item.previewExt === '.gif') {
      const mp4Path = join(cacheDir, `${item.workshopId}_gif.mp4`);
      if (existsSync(mp4Path)) {
        const probe = await probeVideoFile(mp4Path);
        return {
          kind: 'video',
          filePath: mp4Path,
          mime: 'video/mp4',
          width: probe?.width || 0,
          height: probe?.height || 0,
          fps: probe?.fps || 0,
          animated: true,
          badge: 'SCENE ANIM',
        };
      }
      startBackgroundJob(
        `gif:${item.workshopId}`,
        mp4Path,
        ['-i', item.previewPath, '-movflags', '+faststart', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw*2/2)*2:trunc(ih*2/2)*2:flags=lanczos', '-c:v', 'libx264', '-crf', '18', '-an'],
        onUpgraded,
      );
      return {
        kind: 'image',
        filePath: item.previewPath,
        mime: 'image/gif',
        animated: true,
        transcoding: true,
        badge: 'SCENE GIF',
      };
    }

    return {
      kind: 'image',
      filePath: item.previewPath,
      mime: getMime(item.previewPath),
      animated: false,
      badge: 'SCENE HD',
    };
  }

  return { kind: 'none', badge: 'NO PREVIEW', mime: '', filePath: '', animated: false };
}

export function streamMediaFile(req, res, filePath, mimeOverride = '', sliceOpts = null) {
  if (!filePath || !existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end('Not Found');
    return;
  }

  let st;
  try {
    st = statSync(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end('Not Found');
    return;
  }

  const baseOffset = sliceOpts && Number.isFinite(sliceOpts.sliceStart) && sliceOpts.sliceStart >= 0
    ? Math.floor(sliceOpts.sliceStart)
    : 0;
  const total = sliceOpts && Number.isFinite(sliceOpts.sliceLength) && sliceOpts.sliceLength > 0
    ? Math.min(Math.floor(sliceOpts.sliceLength), Math.max(0, st.size - baseOffset))
    : st.size;

  const contentType = mimeOverride || getMime(filePath);
  const commonHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };

  const rangeHeader = req.headers?.range;
  if (rangeHeader && typeof rangeHeader === 'string') {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      let start = match[1] === '' ? 0 : Number.parseInt(match[1], 10);
      let end = match[2] === '' ? total - 1 : Number.parseInt(match[2], 10);
      if (match[1] === '' && match[2] !== '') {
        const suffix = Number.parseInt(match[2], 10);
        start = Math.max(0, total - suffix);
        end = total - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        res.writeHead(416, { ...commonHeaders, 'Content-Range': `bytes */${total}` });
        res.end();
        return;
      }
      end = Math.min(end, total - 1);
      const chunkLen = end - start + 1;
      res.writeHead(206, {
        ...commonHeaders,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': String(chunkLen),
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = createReadStream(filePath, { start: baseOffset + start, end: baseOffset + end });
      stream.on('error', () => { try { res.destroy(); } catch {} });
      req.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }
  }

  res.writeHead(200, {
    ...commonHeaders,
    'Content-Length': String(total),
  });
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = baseOffset > 0 || total < st.size
    ? createReadStream(filePath, { start: baseOffset, end: baseOffset + total - 1 })
    : createReadStream(filePath);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  req.on('close', () => stream.destroy());
  stream.pipe(res);
}

const MUTE_SHIM_SCRIPT = `<script>(function(){
  try {
    var muteEl = function(el){
      try { if (el && 'muted' in el) { el.muted = true; el.volume = 0; el.setAttribute('muted',''); } } catch(e){}
    };
    var origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function(){
      muteEl(this);
      if (this.tagName === 'AUDIO') return Promise.resolve();
      return origPlay.apply(this, arguments);
    };
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      get: function(){ return 0; },
      set: function(){ return 0; }
    });
    var origAC = window.AudioContext || window.webkitAudioContext;
    if (origAC) {
      var SilentAC = function(){
        var ctx = new origAC();
        try { ctx.suspend(); } catch(e){}
        ctx.resume = function(){ return Promise.resolve(); };
        return ctx;
      };
      SilentAC.prototype = origAC.prototype;
      window.AudioContext = SilentAC;
      window.webkitAudioContext = SilentAC;
    }
    var scan = function(){
      try { document.querySelectorAll('audio,video').forEach(muteEl); } catch(e){}
    };
    document.addEventListener('DOMContentLoaded', scan);
    new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  } catch(e){}
})();</script>`;

export function serveWebWallpaper(req, res, rootDir, relPath = '') {
  if (!rootDir || !existsSync(rootDir)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Web wallpaper directory not found');
    return;
  }

  let safeRel = decodeURIComponent(String(relPath || '')).replace(/^\/+/, '');
  if (!safeRel) safeRel = 'index.html';
  const rootResolved = resolve(rootDir);
  const target = normalize(resolve(rootResolved, safeRel));
  const relCheck = relative(rootResolved, target);
  if (relCheck.startsWith('..') || relCheck.includes(`..${sep}`) || !target.startsWith(rootResolved)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (!existsSync(target) || statSync(target).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = extname(target).toLowerCase();
  if (ext === '.html' || ext === '.htm') {
    let html = readFileSync(target, 'utf8');
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, m => `${m}\n${MUTE_SHIM_SCRIPT}\n`);
    } else {
      html = `${MUTE_SHIM_SCRIPT}\n${html}`;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    res.end(html);
    return;
  }

  streamMediaFile(req, res, target);
}
