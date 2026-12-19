import { spawn } from 'node:child_process';
import { closeSync, createReadStream, createWriteStream, existsSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCacheDir, readJsonSafe } from './settings.mjs';

const EXTRACT_LOCKS = new Map();

const AUX_NAME_RE = /mask|particle|effect|shadow|glow|light|bloom|flare|smoke|rain|snow|leaf|petal|dust|spark|brush|noise|lut|cursor|ui|icon|font|text|clock/i;
const MASTER_NAME_RE = /原图|origin|full|complete|composite|wallpaper|main/i;
const BG_NAME_RE = /背景|bg|background|scene|midnight|night|day|4k|8k|2k/i;
const PART_NAME_RE = /抠图|人物|角色|头发|马尾|飘带|躯干|右腿|左腿|手臂|前景|尸体|miku|char|eye|mouth|blink|hair/i;

function readExact(fd, length, position) {
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = readSync(fd, buf, total, length - total, position + total);
    if (n <= 0) break;
    total += n;
  }
  return total === length ? buf : buf.subarray(0, total);
}

export function parsePkgIndex(pkgPath) {
  let fd = null;
  try {
    const st = statSync(pkgPath);
    const maxHead = Math.min(st.size, 4 * 1024 * 1024);
    fd = openSync(pkgPath, 'r');

    const readInt32 = pos => {
      const b = readExact(fd, 4, pos);
      if (b.length < 4) throw new Error('EOF reading int32');
      return b.readInt32LE(0);
    };

    let pos = 0;
    const magicLen = readInt32(pos); pos += 4;
    if (magicLen <= 0 || magicLen > 64) return null;
    const magic = readExact(fd, magicLen, pos).toString('utf8'); pos += magicLen;
    if (!magic.startsWith('PKGV')) return null;

    const count = readInt32(pos); pos += 4;
    if (count < 0 || count > 20000) return null;

    // Fast bulk read when index fits in buffer
    const entries = [];
    const bulkSize = Math.min(maxHead, Math.max(65536, st.size - pos));
    let buf = readExact(fd, bulkSize, pos);
    let bufStart = pos;
    let cursor = 0;

    const ensureBytes = need => {
      if (cursor + need <= buf.length) return true;
      const absPos = bufStart + cursor;
      const remain = st.size - absPos;
      if (remain < need) return false;
      const fetchLen = Math.min(remain, Math.max(need, 262144));
      buf = readExact(fd, fetchLen, absPos);
      bufStart = absPos;
      cursor = 0;
      return buf.length >= need;
    };

    for (let i = 0; i < count; i++) {
      if (!ensureBytes(4)) break;
      const nameLen = buf.readInt32LE(cursor); cursor += 4;
      if (nameLen <= 0 || nameLen > 4096) break;
      if (!ensureBytes(nameLen + 8)) break;
      const name = buf.toString('utf8', cursor, cursor + nameLen); cursor += nameLen;
      const offset = buf.readInt32LE(cursor); cursor += 4;
      const size = buf.readInt32LE(cursor); cursor += 4;
      if (offset >= 0 && size >= 0) {
        entries.push({ name, offset, size });
      }
    }

    const dataBase = bufStart + cursor;
    return { magic, dataBase, entries, fileSize: st.size };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

function detectContainerKind(sig, format) {
  if (sig.length >= 8 && sig[4] === 0x66 && sig[5] === 0x74 && sig[6] === 0x79 && sig[7] === 0x70) {
    return 'mp4';
  }
  if (sig.length >= 4 && sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4e && sig[3] === 0x47) {
    return 'png';
  }
  if (sig.length >= 3 && sig[0] === 0xff && sig[1] === 0xd8 && sig[2] === 0xff) {
    return 'jpg';
  }
  if (
    sig.length >= 12
    && sig.toString('ascii', 0, 4) === 'RIFF'
    && sig.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  if (format === 0) return 'rgba';
  if (format === 4 || format === 6 || format === 7) return 'dxt';
  return 'unknown';
}

export function inspectTexEntry(fd, absOffset, entrySize, name = '') {
  if (entrySize < 64) return null;
  const headerLen = Math.min(entrySize, 192);
  const b = readExact(fd, headerLen, absOffset);
  if (b.length < 64) return null;

  const v1 = b.toString('ascii', 0, 4);
  const v2 = b.toString('ascii', 9, 13);
  if (v1 !== 'TEXV' || v2 !== 'TEXI') return null;

  const format = b.readInt32LE(18);
  const flags = b.readInt32LE(22);
  const texW = b.readInt32LE(26);
  const texH = b.readInt32LE(30);
  const imgW = b.readInt32LE(34);
  const imgH = b.readInt32LE(38);
  const bTag = b.toString('ascii', 46, 54);
  const imgCnt = b.readInt32LE(55);
  if (imgCnt <= 0 || imgW <= 0 || imgH <= 0 || texW <= 0 || texH <= 0) return null;

  let freeImgFmt = -1;
  let isVideo = 0;
  let mipOff = 0;
  let isLz4 = 0;
  let decompSize = 0;
  let compSize = 0;
  let mipW = imgW;
  let mipH = imgH;

  if (bTag === 'TEXB0001') {
    mipOff = 59;
    if (b.length < mipOff + 16) return null;
    mipW = b.readInt32LE(mipOff + 4);
    mipH = b.readInt32LE(mipOff + 8);
    compSize = b.readInt32LE(mipOff + 12);
    mipOff += 16;
  } else if (bTag === 'TEXB0002') {
    mipOff = 59;
    if (b.length < mipOff + 24) return null;
    mipW = b.readInt32LE(mipOff + 4);
    mipH = b.readInt32LE(mipOff + 8);
    isLz4 = b.readInt32LE(mipOff + 12);
    decompSize = b.readInt32LE(mipOff + 16);
    compSize = b.readInt32LE(mipOff + 20);
    mipOff += 24;
  } else if (bTag === 'TEXB0003') {
    if (b.length < 87) return null;
    freeImgFmt = b.readInt32LE(59);
    mipW = b.readInt32LE(63 + 4);
    mipH = b.readInt32LE(63 + 8);
    isLz4 = b.readInt32LE(63 + 12);
    decompSize = b.readInt32LE(63 + 16);
    compSize = b.readInt32LE(63 + 20);
    mipOff = 87;
  } else if (bTag === 'TEXB0004') {
    if (b.length < 91) return null;
    freeImgFmt = b.readInt32LE(59);
    isVideo = b.readInt32LE(63);
    mipW = b.readInt32LE(67 + 4);
    mipH = b.readInt32LE(67 + 8);
    isLz4 = b.readInt32LE(67 + 12);
    decompSize = b.readInt32LE(67 + 16);
    compSize = b.readInt32LE(67 + 20);
    mipOff = 91;
  } else {
    return null;
  }

  if (compSize <= 0 || mipOff + compSize > entrySize) return null;

  const absDataOffset = absOffset + mipOff;
  const sig = b.subarray(mipOff, Math.min(b.length, mipOff + 16));
  let kind = 'unknown';
  if (isLz4 === 0) {
    kind = detectContainerKind(sig, format);
  } else if (format === 0 || format === 4 || format === 6 || format === 7) {
    kind = format === 0 ? 'rgba' : 'dxt';
  }
  if (isVideo && kind === 'mp4') kind = 'mp4';

  return {
    name,
    bTag,
    format,
    flags,
    freeImgFmt,
    isVideo,
    texW,
    texH,
    imgW,
    imgH,
    mipW: mipW || imgW,
    mipH: mipH || imgH,
    isLz4: Boolean(isLz4),
    decompSize,
    compSize,
    absDataOffset,
    kind,
  };
}

export function pickBestSceneTexture(texEntries) {
  if (!Array.isArray(texEntries) || texEntries.length === 0) return null;

  // Priority 1: Embedded landscape MP4 video inside scene.pkg
  const mp4s = texEntries.filter(e => e.kind === 'mp4' && e.imgW >= 1280 && e.imgW >= e.imgH);
  if (mp4s.length > 0) {
    mp4s.sort((a, b) => {
      const aIntro = /入场|intro|opening/i.test(a.name) ? 1 : 0;
      const bIntro = /入场|intro|opening/i.test(b.name) ? 1 : 0;
      if (aIntro !== bIntro) return aIntro - bIntro;
      return b.compSize - a.compSize;
    });
    return mp4s[0];
  }

  // Priority 2: High-res master image
  const candidates = [];
  for (const e of texEntries) {
    if (!['png', 'jpg', 'webp', 'rgba', 'dxt'].includes(e.kind)) continue;
    if (e.imgW < 1200 || e.imgH <= 0) continue;
    const ratio = e.imgW / e.imgH;
    if (ratio < 1.20 || ratio > 2.70) continue;
    if (AUX_NAME_RE.test(e.name)) continue;

    let score = 0;
    if (MASTER_NAME_RE.test(e.name)) score += 1000;
    if (BG_NAME_RE.test(e.name)) score += 400;
    if (PART_NAME_RE.test(e.name)) score -= 600;
    if (e.kind === 'png' || e.kind === 'jpg' || e.kind === 'webp') score += 200;
    if (Math.abs(ratio - (16 / 9)) < 0.25) score += 150;
    score += Math.min(300, Math.round((e.compSize / (1024 * 1024)) * 15));

    candidates.push({ entry: e, score });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].entry;
}

// Pure-JS LZ4 block decompressor
export function lz4Decompress(src, expectedSize) {
  const dst = Buffer.allocUnsafe(expectedSize);
  let i = 0;
  let o = 0;
  const srcLen = src.length;

  while (i < srcLen && o < expectedSize) {
    const token = src[i++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b;
      do {
        if (i >= srcLen) break;
        b = src[i++];
        litLen += b;
      } while (b === 255);
    }
    if (i + litLen > srcLen) litLen = srcLen - i;
    if (o + litLen > expectedSize) litLen = expectedSize - o;
    src.copy(dst, o, i, i + litLen);
    i += litLen;
    o += litLen;

    if (i >= srcLen || o >= expectedSize) break;
    if (i + 2 > srcLen) break;
    const offset = src[i] | (src[i + 1] << 8);
    i += 2;
    if (offset === 0) break;

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let b;
      do {
        if (i >= srcLen) break;
        b = src[i++];
        matchLen += b;
      } while (b === 255);
    }

    let ref = o - offset;
    if (ref < 0) break;
    const end = Math.min(expectedSize, o + matchLen);
    while (o < end) {
      dst[o++] = dst[ref++];
    }
  }
  return o === expectedSize ? dst : dst.subarray(0, o);
}

function rgb565ToRgb(c) {
  const r = ((c >> 11) & 0x1f);
  const g = ((c >> 5) & 0x3f);
  const b = (c & 0x1f);
  return [
    (r << 3) | (r >> 2),
    (g << 2) | (g >> 4),
    (b << 3) | (b >> 2),
  ];
}

// Pure-JS DXT1 / DXT3 / DXT5 decoder -> RGBA8888
export function decodeDxtToRgba(src, texW, texH, format) {
  const bw = Math.ceil(texW / 4);
  const bh = Math.ceil(texH / 4);
  const out = Buffer.alloc(texW * texH * 4);
  const blockSize = format === 7 ? 8 : 16; // 7=DXT1, 6=DXT3, 4=DXT5
  let pos = 0;

  const colors = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const alphas = new Uint8Array(8);

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (pos + blockSize > src.length) return out;
      const blockStart = pos;
      pos += blockSize;

      let colorOff = blockStart;
      if (format === 4 || format === 6) colorOff += 8;

      // DXT5 alpha palette
      let alphaBits = 0n;
      if (format === 4) {
        const a0 = src[blockStart];
        const a1 = src[blockStart + 1];
        alphas[0] = a0;
        alphas[1] = a1;
        if (a0 > a1) {
          for (let k = 1; k <= 6; k++) alphas[k + 1] = Math.round(((7 - k) * a0 + k * a1) / 7);
        } else {
          for (let k = 1; k <= 4; k++) alphas[k + 1] = Math.round(((5 - k) * a0 + k * a1) / 5);
          alphas[6] = 0;
          alphas[7] = 255;
        }
        alphaBits = BigInt(src[blockStart + 2])
          | (BigInt(src[blockStart + 3]) << 8n)
          | (BigInt(src[blockStart + 4]) << 16n)
          | (BigInt(src[blockStart + 5]) << 24n)
          | (BigInt(src[blockStart + 6]) << 32n)
          | (BigInt(src[blockStart + 7]) << 40n);
      }

      const c0 = src.readUInt16LE(colorOff);
      const c1 = src.readUInt16LE(colorOff + 2);
      const rgb0 = rgb565ToRgb(c0);
      const rgb1 = rgb565ToRgb(c1);
      colors[0] = rgb0;
      colors[1] = rgb1;
      if (c0 > c1 || format !== 7) {
        colors[2] = [Math.round((2 * rgb0[0] + rgb1[0]) / 3), Math.round((2 * rgb0[1] + rgb1[1]) / 3), Math.round((2 * rgb0[2] + rgb1[2]) / 3)];
        colors[3] = [Math.round((rgb0[0] + 2 * rgb1[0]) / 3), Math.round((rgb0[1] + 2 * rgb1[1]) / 3), Math.round((rgb0[2] + 2 * rgb1[2]) / 3)];
      } else {
        colors[2] = [(rgb0[0] + rgb1[0]) >> 1, (rgb0[1] + rgb1[1]) >> 1, (rgb0[2] + rgb1[2]) >> 1];
        colors[3] = [0, 0, 0];
      }

      const lut = src.readUInt32LE(colorOff + 4);

      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= texH) continue;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= texW) continue;
          const idx = py * 4 + px;
          const ci = (lut >>> (idx * 2)) & 3;
          const col = colors[ci];
          let a = 255;
          if (format === 4) {
            const ai = Number((alphaBits >> BigInt(idx * 3)) & 7n);
            a = alphas[ai];
          } else if (format === 6) {
            const byteIdx = blockStart + (idx >> 1);
            const nib = (idx & 1) === 0 ? (src[byteIdx] & 0x0f) : (src[byteIdx] >>> 4);
            a = nib * 17;
          } else if (format === 7 && c0 <= c1 && ci === 3) {
            a = 0;
          }
          const oIdx = (y * texW + x) * 4;
          out[oIdx] = col[0];
          out[oIdx + 1] = col[1];
          out[oIdx + 2] = col[2];
          out[oIdx + 3] = a;
        }
      }
    }
  }
  return out;
}

function cropRgba(buf, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return buf;
  const out = Buffer.allocUnsafe(dstW * dstH * 4);
  const rowBytes = Math.min(srcW, dstW) * 4;
  const rows = Math.min(srcH, dstH);
  for (let y = 0; y < rows; y++) {
    buf.copy(out, y * dstW * 4, y * srcW * 4, y * srcW * 4 + rowBytes);
  }
  return out;
}

function copySliceToFile(srcPath, start, length, dstPath) {
  return new Promise((resolve, reject) => {
    const rs = createReadStream(srcPath, { start, end: start + length - 1 });
    const ws = createWriteStream(dstPath);
    rs.on('error', reject);
    ws.on('error', reject);
    ws.on('finish', resolve);
    rs.pipe(ws);
  });
}

function runFfmpeg(args, inputBuf = null, timeoutMs = 45_000) {
  return new Promise(resolve => {
    let stderr = '';
    let finished = false;
    let proc;
    try {
      proc = spawn('ffmpeg', args, { windowsHide: true, stdio: [inputBuf ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stderr: String(err?.message || err) });
      return;
    }
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try { proc.kill(); } catch {}
      resolve({ code: -2, stderr: stderr + '\ntimeout' });
    }, timeoutMs);

    proc.stderr?.on('data', c => { stderr += c.toString('utf8'); });
    proc.on('error', err => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code: -1, stderr: String(err?.message || err) });
    });
    proc.on('close', code => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, stderr });
    });

    if (inputBuf && proc.stdin) {
      proc.stdin.on('error', () => {});
      proc.stdin.end(inputBuf);
    }
  });
}

function probeImageSize(filePath) {
  return new Promise(resolve => {
    let out = '';
    let proc;
    try {
      proc = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', filePath], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve({ width: 0, height: 0 });
      return;
    }
    const timer = setTimeout(() => { try { proc.kill(); } catch {} resolve({ width: 0, height: 0 }); }, 6000);
    proc.stdout?.on('data', c => { out += c.toString('utf8'); });
    proc.on('close', () => {
      clearTimeout(timer);
      const [w = '0', h = '0'] = out.trim().split(',');
      resolve({ width: Number.parseInt(w, 10) || 0, height: Number.parseInt(h, 10) || 0 });
    });
    proc.on('error', () => { clearTimeout(timer); resolve({ width: 0, height: 0 }); });
  });
}

function getCachePaths(workshopId) {
  const dir = getCacheDir();
  return {
    jpg: join(dir, `scene_${workshopId}_v2.jpg`),
    meta: join(dir, `scene_${workshopId}_v2.json`),
    mp4Meta: join(dir, `scene_${workshopId}_mp4_v2.json`),
  };
}

async function doExtractSceneMasterMedia(item) {
  const pkgPath = join(item.assetDir || item.rootDir || '', 'scene.pkg');
  if (!pkgPath || !existsSync(pkgPath)) return null;

  let pkgStat;
  try { pkgStat = statSync(pkgPath); } catch { return null; }
  const cache = getCachePaths(item.workshopId);

  // Check cached mp4 slice manifest
  if (existsSync(cache.mp4Meta)) {
    const meta = readJsonSafe(cache.mp4Meta, null);
    if (
      meta
      && meta.pkgPath === pkgPath
      && meta.pkgMtimeMs === pkgStat.mtimeMs
      && meta.pkgSize === pkgStat.size
      && meta.sliceLength > 1024
      && meta.sliceStart + meta.sliceLength <= pkgStat.size
    ) {
      return {
        kind: 'video',
        filePath: pkgPath,
        sliceStart: meta.sliceStart,
        sliceLength: meta.sliceLength,
        mime: 'video/mp4',
        width: meta.width || 0,
        height: meta.height || 0,
        fps: meta.fps || 60,
        animated: true,
        badge: 'SCENE 4K MP4',
      };
    }
  }

  // Check cached sharp JPG
  if (existsSync(cache.jpg) && existsSync(cache.meta)) {
    const meta = readJsonSafe(cache.meta, null);
    if (meta && meta.pkgPath === pkgPath && meta.pkgMtimeMs === pkgStat.mtimeMs && meta.pkgSize === pkgStat.size) {
      return {
        kind: 'image',
        filePath: cache.jpg,
        mime: 'image/jpeg',
        width: meta.width || 0,
        height: meta.height || 0,
        animated: false,
        badge: meta.width >= 2000 ? 'SCENE 4K HD' : 'SCENE HD',
      };
    }
  }

  const index = parsePkgIndex(pkgPath);
  if (!index) return null;

  const texCandidates = index.entries.filter(e => /\.tex$/i.test(e.name) && e.size > 65536);
  if (texCandidates.length === 0) return null;

  const texMetaList = [];
  const fd = openSync(pkgPath, 'r');
  try {
    for (const e of texCandidates) {
      const info = inspectTexEntry(fd, index.dataBase + e.offset, e.size, e.name);
      if (info) texMetaList.push(info);
    }
  } finally {
    try { closeSync(fd); } catch {}
  }

  const best = pickBestSceneTexture(texMetaList);
  if (!best) return null;

  // Case A: Embedded 4K MP4 video directly inside scene.pkg!
  if (best.kind === 'mp4') {
    const meta = {
      pkgPath,
      pkgMtimeMs: pkgStat.mtimeMs,
      pkgSize: pkgStat.size,
      texName: best.name,
      sliceStart: best.absDataOffset,
      sliceLength: best.compSize,
      width: best.imgW,
      height: best.imgH,
      fps: 60,
    };
    try { writeFileSync(cache.mp4Meta, JSON.stringify(meta, null, 2), 'utf8'); } catch {}
    return {
      kind: 'video',
      filePath: pkgPath,
      sliceStart: best.absDataOffset,
      sliceLength: best.compSize,
      mime: 'video/mp4',
      width: best.imgW,
      height: best.imgH,
      fps: 60,
      animated: true,
      badge: 'SCENE 4K MP4',
    };
  }

  const tmpOut = `${cache.jpg}.tmp.jpg`;

  // Case B: Direct embedded PNG/JPG/WEBP master image
  if (best.kind === 'png' || best.kind === 'jpg' || best.kind === 'webp') {
    const tmpIn = `${cache.jpg}.tmp.${best.kind}`;
    try {
      await copySliceToFile(pkgPath, best.absDataOffset, best.compSize, tmpIn);
      const res = await runFfmpeg([
        '-y',
        '-i', tmpIn,
        '-vf', "scale='min(2560,iw)':-2:flags=lanczos",
        '-q:v', '2',
        tmpOut,
      ], null, 45_000);
      if (res.code === 0 && existsSync(tmpOut) && statSync(tmpOut).size > 20_000) {
        if (existsSync(cache.jpg)) { try { unlinkSync(cache.jpg); } catch {} }
        renameSync(tmpOut, cache.jpg);
        const dims = await probeImageSize(cache.jpg);
        writeFileSync(cache.meta, JSON.stringify({
          pkgPath,
          pkgMtimeMs: pkgStat.mtimeMs,
          pkgSize: pkgStat.size,
          texName: best.name,
          sourceWidth: best.imgW,
          sourceHeight: best.imgH,
          width: dims.width,
          height: dims.height,
        }, null, 2), 'utf8');
        return {
          kind: 'image',
          filePath: cache.jpg,
          mime: 'image/jpeg',
          width: dims.width,
          height: dims.height,
          animated: false,
          badge: dims.width >= 2000 ? 'SCENE 4K HD' : 'SCENE HD',
        };
      }
    } finally {
      try { if (existsSync(tmpIn)) unlinkSync(tmpIn); } catch {}
      try { if (existsSync(tmpOut)) unlinkSync(tmpOut); } catch {}
    }
    return null;
  }

  // Case C: Raw RGBA8888 or DXT1/DXT3/DXT5 (with optional LZ4 compression)
  if (best.kind === 'rgba' || best.kind === 'dxt') {
    let rawPayload;
    const rawFd = openSync(pkgPath, 'r');
    try {
      rawPayload = readExact(rawFd, best.compSize, best.absDataOffset);
    } finally {
      try { closeSync(rawFd); } catch {}
    }
    if (best.isLz4) {
      if (best.decompSize <= 0 || best.decompSize > 256 * 1024 * 1024) return null;
      rawPayload = lz4Decompress(rawPayload, best.decompSize);
    }
    const useW = best.mipW || best.imgW;
    const useH = best.mipH || best.imgH;
    let rgba;
    if (best.kind === 'rgba') {
      const expected = useW * useH * 4;
      if (rawPayload.length < expected) return null;
      rgba = cropRgba(rawPayload, useW, useH, best.imgW, best.imgH);
    } else {
      const full = decodeDxtToRgba(rawPayload, useW, useH, best.format);
      rgba = cropRgba(full, useW, useH, best.imgW, best.imgH);
    }

    try {
      const res = await runFfmpeg([
        '-y',
        '-f', 'rawvideo',
        '-pix_fmt', 'rgba',
        '-s', `${best.imgW}x${best.imgH}`,
        '-i', 'pipe:0',
        '-vf', "scale='min(2560,iw)':-2:flags=lanczos",
        '-q:v', '2',
        tmpOut,
      ], rgba, 45_000);
      if (res.code === 0 && existsSync(tmpOut) && statSync(tmpOut).size > 20_000) {
        if (existsSync(cache.jpg)) { try { unlinkSync(cache.jpg); } catch {} }
        renameSync(tmpOut, cache.jpg);
        const dims = await probeImageSize(cache.jpg);
        writeFileSync(cache.meta, JSON.stringify({
          pkgPath,
          pkgMtimeMs: pkgStat.mtimeMs,
          pkgSize: pkgStat.size,
          texName: best.name,
          sourceWidth: best.imgW,
          sourceHeight: best.imgH,
          width: dims.width,
          height: dims.height,
        }, null, 2), 'utf8');
        return {
          kind: 'image',
          filePath: cache.jpg,
          mime: 'image/jpeg',
          width: dims.width,
          height: dims.height,
          animated: false,
          badge: dims.width >= 2000 ? 'SCENE 4K HD' : 'SCENE HD',
        };
      }
    } finally {
      try { if (existsSync(tmpOut)) unlinkSync(tmpOut); } catch {}
    }
  }

  return null;
}

export async function extractSceneMasterMedia(item) {
  if (!item?.workshopId) return null;
  const key = `${item.workshopId}|${item.assetDir || ''}`;
  if (EXTRACT_LOCKS.has(key)) return EXTRACT_LOCKS.get(key);
  const promise = doExtractSceneMasterMedia(item)
    .catch(() => null)
    .finally(() => EXTRACT_LOCKS.delete(key));
  EXTRACT_LOCKS.set(key, promise);
  return promise;
}
