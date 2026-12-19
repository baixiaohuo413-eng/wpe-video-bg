import { existsSync, readdirSync, statSync, watch } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readJsonSafe } from './settings.mjs';

function normalizePath(p) {
  if (!p || typeof p !== 'string') return '';
  return resolve(p.replace(/\//g, '\\'));
}

export function getWpeInstallDir(wpeConfigPath) {
  const cfg = readJsonSafe(wpeConfigPath, null);
  const fromCfg = typeof cfg?.['?installdirectory'] === 'string' ? cfg['?installdirectory'] : '';
  if (fromCfg && existsSync(fromCfg)) return normalizePath(fromCfg);
  return dirname(normalizePath(wpeConfigPath));
}

export function getWpeExecutablePath(wpeConfigPath) {
  const dir = getWpeInstallDir(wpeConfigPath);
  for (const exe of ['wallpaper64.exe', 'wallpaper32.exe']) {
    const candidate = join(dir, exe);
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

export function getWorkshopRoot(wpeConfigPath) {
  const installDir = getWpeInstallDir(wpeConfigPath);
  // Standard Steam layout: <Steam>/steamapps/common/wallpaper_engine -> <Steam>/steamapps/workshop/content/431960
  const candidate = resolve(installDir, '..', '..', 'workshop', 'content', '431960');
  if (existsSync(candidate)) return candidate;
  const fallback = 'C:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\431960';
  return existsSync(fallback) ? fallback : candidate;
}

export function parseWpeConfig(configPath, monitorKey = 'Monitor0') {
  const cfg = readJsonSafe(configPath, null);
  if (!cfg || typeof cfg !== 'object') {
    return {
      ok: false,
      error: '无法读取 Wallpaper Engine config.json',
      selectedFile: '',
      monitorKey,
      availableMonitors: [],
      userKey: '',
      audio: {
        audioenabled: null,
        audiomuteoutput: null,
        playbackfocus: 'unknown',
        playbackmaximized: 'unknown',
        playbackfullscreen: 'unknown',
        hasAntigravityAudioRule: false,
        antigravityRule: null,
        needsRule: false,
        advice: '未读取到 Wallpaper Engine 配置。',
      },
    };
  }

  const userKeys = Object.keys(cfg).filter(k => k && k !== '?installdirectory');
  const envUser = String(process.env.USERNAME || '').trim();
  const userKey = userKeys.find(k => k.toLowerCase() === envUser.toLowerCase()) || userKeys[0] || '';
  const userObj = (userKey && cfg[userKey] && typeof cfg[userKey] === 'object') ? cfg[userKey] : {};

  const selectedMap = userObj?.general?.wallpaperconfig?.selectedwallpapers || {};
  const availableMonitors = Object.keys(selectedMap);
  const chosenKey = selectedMap[monitorKey] ? monitorKey : (availableMonitors[0] || monitorKey);
  const rawFile = selectedMap[chosenKey]?.file || '';
  const selectedFile = rawFile ? normalizePath(rawFile) : '';

  const userPrefs = userObj?.general?.user || {};
  const playbackfocus = String(userPrefs.playbackfocus || 'run');
  const playbackmaximized = String(userPrefs.playbackmaximized || 'pause');
  const playbackfullscreen = String(userPrefs.playbackfullscreen || 'pause');
  const apprules = Array.isArray(userPrefs.apprules) ? userPrefs.apprules : [];

  const matchedRule = apprules.find(rule => {
    try {
      const hay = JSON.stringify(rule || '').toLowerCase();
      return hay.includes('antigravity');
    } catch {
      return false;
    }
  }) || null;

  const hasAntigravityAudioRule = Boolean(matchedRule);
  const pausesOnMax = playbackmaximized === 'pause' || playbackmaximized === 'stop';
  const pausesOnFocus = playbackfocus === 'pause' || playbackfocus === 'stop';
  const needsRule = !hasAntigravityAudioRule && (pausesOnMax || pausesOnFocus);

  let advice = '已就绪：Wallpaper Engine 桌面音效将在 Antigravity 使用期间保持输出。';
  if (needsRule) {
    advice = `检测到最大化/聚焦策略为 "${playbackmaximized}/${playbackfocus}" 且未添加 Antigravity.exe 规则。请在 Wallpaper Engine → 设置 → 性能 → 应用程序规则 → 添加 Antigravity.exe → 设为「保持运行」。`;
  } else if (hasAntigravityAudioRule) {
    advice = '已检测到 Antigravity.exe 专属应用规则，桌面原声持续保留。';
  }

  return {
    ok: true,
    error: '',
    selectedFile,
    monitorKey: chosenKey,
    availableMonitors,
    userKey,
    audio: {
      audioenabled: userPrefs.audioenabled ?? null,
      audiomuteoutput: userPrefs.audiomuteoutput ?? null,
      playbackfocus,
      playbackmaximized,
      playbackfullscreen,
      hasAntigravityAudioRule,
      antigravityRule: matchedRule,
      needsRule,
      advice,
    },
  };
}

export function resolveWallpaperProject(projectJsonPath) {
  if (!projectJsonPath) return null;
  let normalized = normalizePath(projectJsonPath);
  if (!existsSync(normalized)) return null;

  // Wallpaper Engine writes .../scene.pkg (or video.mp4 / folder path) into config.json
  // for non-preset wallpapers. Always map back to sibling project.json first.
  try {
    const st = statSync(normalized);
    if (st.isDirectory()) {
      const candidate = join(normalized, 'project.json');
      if (existsSync(candidate)) normalized = candidate;
    } else if (basename(normalized).toLowerCase() !== 'project.json') {
      const candidate = join(dirname(normalized), 'project.json');
      if (existsSync(candidate)) normalized = candidate;
    }
  } catch {}

  const rootDir = dirname(normalized);
  const workshopId = basename(rootDir);
  const workshopRoot = dirname(rootDir);

  let primaryMeta = null;
  let effectiveType = '';
  let effectiveFile = '';
  let parentId = '';
  let assetDir = rootDir;
  let previewPath = '';
  let title = workshopId;
  const chain = [];
  const visited = new Set();

  let currentPath = normalized;
  for (let depth = 0; depth < 5; depth++) {
    const key = currentPath.toLowerCase();
    if (visited.has(key) || !existsSync(currentPath)) break;
    visited.add(key);

    const meta = readJsonSafe(currentPath, null);
    if (!meta || typeof meta !== 'object') break;

    const dir = dirname(currentPath);
    const id = basename(dir);
    chain.push(id);

    if (depth === 0) {
      primaryMeta = meta;
      if (typeof meta.title === 'string' && meta.title.trim()) title = meta.title.trim();
    } else if (!parentId) {
      parentId = id;
    }

    if (!previewPath && typeof meta.preview === 'string' && meta.preview.trim()) {
      const candidatePrev = resolve(dir, meta.preview.trim());
      if (existsSync(candidatePrev)) previewPath = candidatePrev;
    }

    const rawType = typeof meta.type === 'string' ? meta.type.trim().toLowerCase() : '';
    const rawFile = typeof meta.file === 'string' ? meta.file.trim() : '';

    if (!effectiveType && rawType) effectiveType = rawType;
    if (!effectiveFile && rawFile) {
      effectiveFile = rawFile;
      assetDir = dir;
    }

    if (effectiveType && effectiveFile) break;

    const dep = meta.dependency !== undefined && meta.dependency !== null
      ? String(meta.dependency).trim()
      : '';
    if (!dep || !/^[A-Za-z0-9_-]+$/.test(dep)) break;
    currentPath = join(workshopRoot, dep, 'project.json');
  }

  if (!previewPath) {
    for (const dir of [rootDir, assetDir]) {
      for (const fallbackName of ['preview.gif', 'preview.webp', 'preview.jpg', 'preview.jpeg', 'preview.png']) {
        const candidate = join(dir, fallbackName);
        if (existsSync(candidate)) {
          previewPath = candidate;
          break;
        }
      }
      if (previewPath) break;
    }
  }

  const normalizedType = ['video', 'scene', 'web'].includes(effectiveType) ? effectiveType : 'unknown';
  let videoPath = '';
  let webEntryPath = '';

  if (normalizedType === 'video' && effectiveFile) {
    const candidate = resolve(assetDir, effectiveFile);
    if (existsSync(candidate)) videoPath = candidate;
  } else if (normalizedType === 'web' && effectiveFile) {
    const candidate = resolve(assetDir, effectiveFile);
    if (existsSync(candidate)) webEntryPath = candidate;
  }

  let mtimeMs = 0;
  try { mtimeMs = statSync(normalized).mtimeMs; } catch {}

  return {
    workshopId,
    parentId,
    title,
    type: normalizedType,
    rawType: String(primaryMeta?.type || effectiveType || ''),
    file: effectiveFile,
    projectJsonPath: normalized,
    rootDir,
    assetDir,
    videoPath,
    webEntryPath,
    previewPath,
    previewExt: previewPath ? previewPath.slice(previewPath.lastIndexOf('.')).toLowerCase() : '',
    chain,
    mtimeMs,
  };
}

export function listWorkshopItems(wpeConfigPath) {
  const workshopRoot = getWorkshopRoot(wpeConfigPath);
  if (!existsSync(workshopRoot)) return [];
  const entries = readdirSync(workshopRoot, { withFileTypes: true });
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pj = join(workshopRoot, entry.name, 'project.json');
    if (!existsSync(pj)) continue;
    const resolved = resolveWallpaperProject(pj);
    if (!resolved) continue;
    items.push({
      workshopId: resolved.workshopId,
      parentId: resolved.parentId,
      title: resolved.title,
      type: resolved.type,
      projectJsonPath: resolved.projectJsonPath,
      previewExt: resolved.previewExt,
      hasVideo: Boolean(resolved.videoPath),
      hasWeb: Boolean(resolved.webEntryPath),
      hasPreview: Boolean(resolved.previewPath),
    });
  }
  items.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  return items;
}

export function createWpeWatcher({ getSettings, onChange }) {
  let watcher = null;
  let watchedDir = '';
  let pollTimer = null;
  let debounceTimer = null;
  let lastSig = '';
  let lastConfigStat = '';
  let stopped = false;

  const readState = () => {
    const settings = getSettings();
    const cfgPath = settings.wpeConfigPath;
    const parsed = parseWpeConfig(cfgPath, settings.monitorKey);
    const activeWallpaper = parsed.selectedFile ? resolveWallpaperProject(parsed.selectedFile) : null;
    return {
      configPath: cfgPath,
      configOk: parsed.ok,
      configError: parsed.error,
      monitorKey: parsed.monitorKey,
      availableMonitors: parsed.availableMonitors,
      userKey: parsed.userKey,
      audio: parsed.audio,
      activeWallpaper,
      signature: JSON.stringify({
        selectedFile: parsed.selectedFile,
        monitorKey: parsed.monitorKey,
        id: activeWallpaper?.workshopId || '',
        parentId: activeWallpaper?.parentId || '',
        type: activeWallpaper?.type || '',
        videoPath: activeWallpaper?.videoPath || '',
        webEntryPath: activeWallpaper?.webEntryPath || '',
        previewPath: activeWallpaper?.previewPath || '',
        needsRule: parsed.audio.needsRule,
        playbackmaximized: parsed.audio.playbackmaximized,
        playbackfocus: parsed.audio.playbackfocus,
      }),
    };
  };

  const emitIfChanged = (force = false) => {
    if (stopped) return null;
    const state = readState();
    if (force || state.signature !== lastSig) {
      lastSig = state.signature;
      onChange?.(state);
    }
    return state;
  };

  const scheduleCheck = () => {
    if (stopped) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => emitIfChanged(false), 250);
  };

  const ensureFsWatch = () => {
    const cfgPath = getSettings().wpeConfigPath;
    const dir = dirname(normalizePath(cfgPath));
    const targetName = basename(normalizePath(cfgPath)).toLowerCase();
    if (dir === watchedDir && watcher) return;
    if (watcher) {
      try { watcher.close(); } catch {}
      watcher = null;
    }
    watchedDir = dir;
    if (!existsSync(dir)) return;
    try {
      watcher = watch(dir, { persistent: false }, (_event, filename) => {
        if (!filename || String(filename).toLowerCase() === targetName) {
          scheduleCheck();
        }
      });
      watcher.on('error', () => {
        try { watcher?.close(); } catch {}
        watcher = null;
      });
    } catch {
      watcher = null;
    }
  };

  const start = () => {
    ensureFsWatch();
    const initial = emitIfChanged(true);
    pollTimer = setInterval(() => {
      if (stopped) return;
      ensureFsWatch();
      const cfgPath = getSettings().wpeConfigPath;
      let statSig = '';
      try {
        const st = statSync(cfgPath);
        statSig = `${st.mtimeMs}:${st.size}`;
      } catch {
        statSig = 'missing';
      }
      if (statSig !== lastConfigStat) {
        lastConfigStat = statSig;
        scheduleCheck();
      }
    }, 1200);
    pollTimer.unref?.();
    return initial;
  };

  const stop = () => {
    stopped = true;
    clearTimeout(debounceTimer);
    clearInterval(pollTimer);
    if (watcher) {
      try { watcher.close(); } catch {}
      watcher = null;
    }
  };

  const forceRefresh = () => {
    ensureFsWatch();
    return emitIfChanged(true);
  };

  return { start, stop, forceRefresh, readState };
}
