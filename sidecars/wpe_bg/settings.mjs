import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_WPE_CONFIG_PATH = 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\wallpaper_engine\\config.json';

let cachedDetectedWpeConfigPath = null;

export function detectDefaultWpeConfigPath() {
  if (cachedDetectedWpeConfigPath && existsSync(cachedDetectedWpeConfigPath)) {
    return cachedDetectedWpeConfigPath;
  }
  if (existsSync(DEFAULT_WPE_CONFIG_PATH)) {
    cachedDetectedWpeConfigPath = DEFAULT_WPE_CONFIG_PATH;
    return DEFAULT_WPE_CONFIG_PATH;
  }

  const steamRoots = [
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    'D:\\Steam',
    'E:\\Steam',
    'F:\\Steam',
  ];

  for (const root of steamRoots) {
    const vdfPath = join(root, 'steamapps', 'libraryfolders.vdf');
    if (!existsSync(vdfPath)) continue;
    try {
      const content = readFileSync(vdfPath, 'utf8');
      const regex = /"path"\s+"([^"]+)"/gi;
      let match;
      while ((match = regex.exec(content)) !== null) {
        const libPath = match[1].replace(/\\\\/g, '\\');
        const candidate = join(libPath, 'steamapps', 'common', 'wallpaper_engine', 'config.json');
        if (existsSync(candidate)) {
          cachedDetectedWpeConfigPath = candidate;
          return candidate;
        }
      }
    } catch {}
  }

  for (const drive of ['C', 'D', 'E', 'F', 'G']) {
    for (const rel of [
      'SteamLibrary\\steamapps\\common\\wallpaper_engine\\config.json',
      'Steam\\steamapps\\common\\wallpaper_engine\\config.json',
    ]) {
      const candidate = `${drive}:\\${rel}`;
      if (existsSync(candidate)) {
        cachedDetectedWpeConfigPath = candidate;
        return candidate;
      }
    }
  }

  return DEFAULT_WPE_CONFIG_PATH;
}

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  monitorKey: 'Monitor0',
  wpeConfigPath: DEFAULT_WPE_CONFIG_PATH,
  veilOpacity: 0.26,
  brightness: 0.98,
  saturation: 1.08,
  blurPx: 0,
  fit: 'cover',
  livingMotion: true,
  webIframeEnabled: true,
  pauseWhenHidden: true,
  clearChatBackdrop: true,
  preferLowResGif: false,
});

export function getConfigDir() {
  const dir = join(homedir(), '.gemini', 'config', 'wpe-video-bg');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export function getCacheDir() {
  const dir = join(getConfigDir(), 'cache');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export function getSettingsPath() {
  return join(getConfigDir(), 'settings.json');
}

export function getRuntimePath() {
  return join(getConfigDir(), 'runtime.json');
}

export function getPortCachePath() {
  return join(getConfigDir(), 'cdp-port-cache.json');
}

export function stripBom(text) {
  return typeof text === 'string' ? text.replace(/^\uFEFF/, '') : '';
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf8');
    return JSON.parse(stripBom(raw));
  } catch {
    return fallback;
  }
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function sanitizeSettings(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const rawConfigPath = typeof input.wpeConfigPath === 'string' ? input.wpeConfigPath.trim() : '';
  const wpeConfigPath = rawConfigPath && (rawConfigPath !== DEFAULT_WPE_CONFIG_PATH || existsSync(DEFAULT_WPE_CONFIG_PATH))
    ? rawConfigPath
    : detectDefaultWpeConfigPath();
  const monitorKey = typeof input.monitorKey === 'string' && /^[A-Za-z0-9_.-]+$/.test(input.monitorKey.trim())
    ? input.monitorKey.trim()
    : DEFAULT_SETTINGS.monitorKey;

  return {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : DEFAULT_SETTINGS.enabled,
    monitorKey,
    wpeConfigPath,
    veilOpacity: clamp(input.veilOpacity, 0, 0.85, DEFAULT_SETTINGS.veilOpacity),
    brightness: clamp(input.brightness, 0.4, 1.3, DEFAULT_SETTINGS.brightness),
    saturation: clamp(input.saturation, 0.5, 1.5, DEFAULT_SETTINGS.saturation),
    blurPx: clamp(input.blurPx, 0, 20, DEFAULT_SETTINGS.blurPx),
    fit: input.fit === 'contain' ? 'contain' : 'cover',
    livingMotion: input.livingMotion !== undefined ? Boolean(input.livingMotion) : DEFAULT_SETTINGS.livingMotion,
    webIframeEnabled: input.webIframeEnabled !== undefined ? Boolean(input.webIframeEnabled) : DEFAULT_SETTINGS.webIframeEnabled,
    pauseWhenHidden: input.pauseWhenHidden !== undefined ? Boolean(input.pauseWhenHidden) : DEFAULT_SETTINGS.pauseWhenHidden,
    clearChatBackdrop: input.clearChatBackdrop !== undefined ? Boolean(input.clearChatBackdrop) : DEFAULT_SETTINGS.clearChatBackdrop,
    preferLowResGif: input.preferLowResGif !== undefined ? Boolean(input.preferLowResGif) : DEFAULT_SETTINGS.preferLowResGif,
  };
}

export function readSettings() {
  const data = readJsonSafe(getSettingsPath(), null);
  return sanitizeSettings(data || {});
}

export function updateSettings(patch = {}) {
  const current = readSettings();
  const next = sanitizeSettings({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
  writeFileSync(getSettingsPath(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}
