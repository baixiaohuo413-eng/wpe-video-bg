import { spawn } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join, resolve } from 'node:path';
import { createCdpInjector } from './cdp_injector.mjs';
import { resolvePlayableMedia, serveWebWallpaper, streamMediaFile } from './media_pipeline.mjs';
import { getRuntimePath, readJsonSafe, readSettings, updateSettings } from './settings.mjs';
import { createControlPanelHtml } from './ui_html.mjs';
import {
  createWpeWatcher,
  getWpeExecutablePath,
  getWorkshopRoot,
  listWorkshopItems,
  resolveWallpaperProject,
} from './wpe_watcher.mjs';

function ensureLoopbackNoProxy() {
  const reqHosts = ['127.0.0.1', 'localhost', '::1'];
  for (const key of ['NO_PROXY', 'no_proxy']) {
    const cur = String(process.env[key] || '');
    const parts = cur.split(',').map(s => s.trim()).filter(Boolean);
    for (const h of reqHosts) {
      if (!parts.some(p => p.toLowerCase() === h)) parts.push(h);
    }
    process.env[key] = parts.join(',');
  }
}

function installEpipeGuard() {
  const ignoreEpipe = err => { if (err?.code !== 'EPIPE') throw err; };
  process.stdout?.on?.('error', ignoreEpipe);
  process.stderr?.on?.('error', ignoreEpipe);
  process.on('uncaughtException', err => {
    if (err?.code === 'EPIPE') return;
    console.error('[wpe-video-bg] uncaught:', err);
  });
  process.on('unhandledRejection', err => {
    console.error('[wpe-video-bg] unhandledRejection:', err);
  });
}

function readJsonBody(req) {
  return new Promise(resolveBody => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      if (!raw) return resolveBody({});
      try { resolveBody(JSON.parse(raw)); } catch { resolveBody({}); }
    });
    req.on('error', () => resolveBody({}));
  });
}

function sendJson(res, obj, status = 200) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function requestOldInstanceShutdown(port) {
  return new Promise(resolveDone => {
    const req = http.request({
      host: '127.0.0.1',
      port: Number(port),
      path: '/api/shutdown',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      timeout: 1500,
    }, res => {
      res.resume();
      res.on('end', () => resolveDone(true));
    });
    req.on('error', () => resolveDone(false));
    req.on('timeout', () => { req.destroy(); resolveDone(false); });
    req.end(JSON.stringify({ cleanupDom: false }));
  });
}

async function main() {
  ensureLoopbackNoProxy();
  installEpipeGuard();

  const isSidecar = Boolean(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT && process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim());

  // Hand off cleanly if another standalone/sidecar instance is already registered
  const prev = readJsonSafe(getRuntimePath(), null);
  if (prev && prev.pid && prev.pid !== process.pid && prev.mediaPort) {
    await requestOldInstanceShutdown(prev.mediaPort);
    await new Promise(r => setTimeout(r, 250));
  }

  let mediaPort = 0;
  let watcherState = null;
  let activeMedia = { kind: 'none', badge: 'NONE', filePath: '', mime: '', animated: false };
  let mediaVersion = 1;
  let shuttingDown = false;

  const buildPublicMediaDescriptor = () => {
    const baseUrl = mediaPort ? `http://127.0.0.1:${mediaPort}` : '';
    const wpId = watcherState?.activeWallpaper?.workshopId || '';
    if (!baseUrl || !activeMedia || activeMedia.kind === 'none') {
      return { kind: 'none', url: '', badge: activeMedia?.badge || 'NONE', animated: false };
    }
    if (activeMedia.kind === 'web') {
      const entry = (activeMedia.entryFile || 'index.html').replace(/^\/+/, '');
      return {
        kind: 'web',
        url: `${baseUrl}/wpe-web/${encodeURIComponent(wpId)}/${entry}?v=${mediaVersion}`,
        badge: activeMedia.badge,
        animated: true,
      };
    }
    return {
      kind: activeMedia.kind,
      url: `${baseUrl}/media/active?v=${mediaVersion}`,
      badge: activeMedia.badge,
      mime: activeMedia.mime || '',
      width: activeMedia.width || 0,
      height: activeMedia.height || 0,
      fps: activeMedia.fps || 0,
      animated: Boolean(activeMedia.animated),
      transcoding: Boolean(activeMedia.transcoding),
    };
  };

  const getInjectedState = () => ({
    settings: readSettings(),
    media: buildPublicMediaDescriptor(),
    wallpaper: watcherState?.activeWallpaper
      ? {
          workshopId: watcherState.activeWallpaper.workshopId,
          parentId: watcherState.activeWallpaper.parentId,
          title: watcherState.activeWallpaper.title,
          type: watcherState.activeWallpaper.type,
        }
      : null,
  });

  const injector = createCdpInjector({ getState: getInjectedState });

  const recomputeActiveMedia = async () => {
    const settings = readSettings();
    const wp = watcherState?.activeWallpaper || null;
    activeMedia = await resolvePlayableMedia(wp, settings, () => {
      console.log('[wpe-video-bg] background transcode ready, upgrading live media');
      void recomputeActiveMedia();
    });
    mediaVersion++;
    await injector.pushState();
  };

  const buildStatusPayload = () => ({
    ok: true,
    pid: process.pid,
    isSidecar,
    mediaPort,
    mediaBaseUrl: mediaPort ? `http://127.0.0.1:${mediaPort}` : '',
    settings: readSettings(),
    configOk: Boolean(watcherState?.configOk),
    configError: watcherState?.configError || '',
    monitorKey: watcherState?.monitorKey || 'Monitor0',
    availableMonitors: watcherState?.availableMonitors || [],
    audio: watcherState?.audio || {},
    activeWallpaper: watcherState?.activeWallpaper || null,
    media: buildPublicMediaDescriptor(),
    cdp: injector.getStatus(),
  });

  const handleSwitchWpe = async workshopId => {
    const id = String(workshopId || '').trim();
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return { ok: false, error: '无效的工坊 ID' };
    const settings = readSettings();
    const exePath = getWpeExecutablePath(settings.wpeConfigPath);
    if (!exePath) return { ok: false, error: '未找到 wallpaper64.exe / wallpaper32.exe' };
    const wsRoot = resolve(getWorkshopRoot(settings.wpeConfigPath));
    const pjPath = resolve(wsRoot, id, 'project.json');
    if (!pjPath.startsWith(wsRoot) || !existsSync(pjPath)) {
      return { ok: false, error: '未找到对应壁纸 project.json' };
    }
    try {
      const child = spawn(exePath, ['-control', 'openWallpaper', '-file', pjPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return { ok: true, workshopId: id };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  };

  const shutdown = async ({ cleanupDom = true } = {}) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try { watcher.stop(); } catch {}
    try { await injector.stop({ cleanupDom }); } catch {}
    try { mediaServer.close(); } catch {}
    try {
      const rt = readJsonSafe(getRuntimePath(), null);
      if (rt?.pid === process.pid) unlinkSync(getRuntimePath());
    } catch {}
    process.exit(0);
  };

  // Dedicated loopback media & API server
  const mediaServer = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET,HEAD,POST,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type,Range',
        });
        res.end();
        return;
      }

      const urlObj = new URL(req.url || '/', `http://127.0.0.1:${mediaPort || 80}`);
      const pathname = urlObj.pathname;

      if (pathname === '/' || pathname === '/ui.html') {
        const html = createControlPanelHtml({ apiBase: '' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (pathname === '/api/status') {
        sendJson(res, buildStatusPayload());
        return;
      }

      if (pathname === '/api/inspect') {
        const reports = await injector.inspectPage();
        sendJson(res, { ok: true, cdp: injector.getStatus(), reports });
        return;
      }

      if (pathname === '/api/workshop') {
        const items = listWorkshopItems(readSettings().wpeConfigPath);
        sendJson(res, { ok: true, items });
        return;
      }

      if (pathname === '/api/settings' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const prevSettings = readSettings();
        const next = updateSettings(body);
        if (prevSettings.wpeConfigPath !== next.wpeConfigPath || prevSettings.monitorKey !== next.monitorKey) {
          watcherState = watcher.forceRefresh();
        }
        if (prevSettings.webIframeEnabled !== next.webIframeEnabled) {
          await recomputeActiveMedia();
        } else {
          await injector.pushState();
        }
        sendJson(res, { ok: true, settings: next, status: buildStatusPayload() });
        return;
      }

      if (pathname === '/api/refresh' && req.method === 'POST') {
        watcherState = watcher.forceRefresh();
        await recomputeActiveMedia();
        sendJson(res, { ok: true, status: buildStatusPayload() });
        return;
      }

      if (pathname === '/api/switch-wpe' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = await handleSwitchWpe(body?.workshopId);
        sendJson(res, result, result.ok ? 200 : 400);
        return;
      }

      if (pathname === '/api/shutdown' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, { ok: true });
        setTimeout(() => void shutdown({ cleanupDom: body?.cleanupDom !== false }), 30);
        return;
      }

      if (pathname === '/media/active') {
        if (activeMedia?.filePath && activeMedia.kind !== 'web' && activeMedia.kind !== 'none') {
          const sliceOpts = activeMedia.sliceLength > 0
            ? { sliceStart: activeMedia.sliceStart || 0, sliceLength: activeMedia.sliceLength }
            : null;
          streamMediaFile(req, res, activeMedia.filePath, activeMedia.mime, sliceOpts);
        } else {
          res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
          res.end('No active streamable media');
        }
        return;
      }

      const previewMatch = /^\/media\/preview\/([A-Za-z0-9_-]+)$/.exec(pathname);
      if (previewMatch) {
        const wsRoot = getWorkshopRoot(readSettings().wpeConfigPath);
        const wp = resolveWallpaperProject(join(wsRoot, previewMatch[1], 'project.json'));
        if (wp?.previewPath) streamMediaFile(req, res, wp.previewPath);
        else { res.writeHead(404, { 'Access-Control-Allow-Origin': '*' }); res.end('No preview'); }
        return;
      }

      const itemMatch = /^\/media\/item\/([A-Za-z0-9_-]+)$/.exec(pathname);
      if (itemMatch) {
        const wsRoot = getWorkshopRoot(readSettings().wpeConfigPath);
        const wp = resolveWallpaperProject(join(wsRoot, itemMatch[1], 'project.json'));
        if (!wp) { res.writeHead(404, { 'Access-Control-Allow-Origin': '*' }); res.end('Item not found'); return; }
        const media = await resolvePlayableMedia(wp, readSettings(), null);
        if (media.filePath && media.kind !== 'web' && media.kind !== 'none') {
          const sliceOpts = media.sliceLength > 0
            ? { sliceStart: media.sliceStart || 0, sliceLength: media.sliceLength }
            : null;
          streamMediaFile(req, res, media.filePath, media.mime, sliceOpts);
        } else {
          res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
          res.end('Item not streamable');
        }
        return;
      }

      const webMatch = /^\/wpe-web\/([A-Za-z0-9_-]+)\/(.*)$/.exec(pathname);
      if (webMatch) {
        const wsRoot = getWorkshopRoot(readSettings().wpeConfigPath);
        const wp = resolveWallpaperProject(join(wsRoot, webMatch[1], 'project.json'));
        if (!wp || wp.type !== 'web') {
          res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
          res.end('Web wallpaper not found');
          return;
        }
        serveWebWallpaper(req, res, wp.assetDir, webMatch[2]);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      sendJson(res, { ok: false, error: String(err?.message || err) }, 500);
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    mediaServer.once('error', rejectListen);
    mediaServer.listen(0, '127.0.0.1', () => {
      const addr = mediaServer.address();
      mediaPort = typeof addr === 'object' && addr ? addr.port : 0;
      resolveListen();
    });
  });

  writeFileSync(getRuntimePath(), JSON.stringify({
    pid: process.pid,
    mediaPort,
    isSidecar,
    startedAt: new Date().toISOString(),
  }, null, 2), 'utf8');

  const watcher = createWpeWatcher({
    getSettings: readSettings,
    onChange: nextState => {
      watcherState = nextState;
      void recomputeActiveMedia();
    },
  });

  watcherState = watcher.start();
  await recomputeActiveMedia();
  injector.start();

  console.log(`[wpe-video-bg] ready on http://127.0.0.1:${mediaPort}/ (sidecar=${isSidecar})`);

  if (isSidecar) {
    const { SidecarApp } = await import('sidecar_sdk');
    const app = new SidecarApp();
    const html = createControlPanelHtml({ apiBase: '' });
    app.page('/', () => html);
    app.page('/ui.html', () => html);
    app.api('/api/status', () => buildStatusPayload(), 'GET');
    app.api('/api/inspect', async () => ({ ok: true, cdp: injector.getStatus(), reports: await injector.inspectPage() }), 'GET');
    app.api('/api/workshop', () => ({ ok: true, items: listWorkshopItems(readSettings().wpeConfigPath) }), 'GET');
    app.api('/api/settings', async data => {
      const prevSettings = readSettings();
      const next = updateSettings(data || {});
      if (prevSettings.wpeConfigPath !== next.wpeConfigPath || prevSettings.monitorKey !== next.monitorKey) {
        watcherState = watcher.forceRefresh();
      }
      if (prevSettings.webIframeEnabled !== next.webIframeEnabled) await recomputeActiveMedia();
      else await injector.pushState();
      return { ok: true, settings: next, status: buildStatusPayload() };
    }, 'POST');
    app.api('/api/refresh', async () => {
      watcherState = watcher.forceRefresh();
      await recomputeActiveMedia();
      return { ok: true, status: buildStatusPayload() };
    }, 'POST');
    app.api('/api/switch-wpe', async data => await handleSwitchWpe(data?.workshopId), 'POST');
    await app.run();
  }

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => void shutdown({ cleanupDom: true }));
  }
}

void main().catch(err => {
  console.error('[wpe-video-bg] fatal:', err);
  process.exit(1);
});
