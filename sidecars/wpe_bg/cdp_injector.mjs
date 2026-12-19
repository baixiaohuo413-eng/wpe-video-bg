import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { buildPageRuntimeScript } from './page_runtime.mjs';
import { getPortCachePath, readJsonSafe } from './settings.mjs';

const execFileAsync = promisify(execFile);

function directLoopbackGetJson(port, path, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: Number(port),
      path,
      method: 'GET',
      headers: { Connection: 'close' },
      timeout: timeoutMs,
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    req.end();
  });
}

function parseWindowsTasklistPids(stdout = '') {
  const pids = new Set();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const m = /^"[^"]+","(\d+)"/.exec(line.trim());
    if (m) pids.add(m[1]);
  }
  return pids;
}

function parseWindowsListeningPortsForPids(netstatStdout = '', pids = new Set()) {
  const ports = [];
  const seen = new Set();
  for (const line of String(netstatStdout || '').split(/\r?\n/)) {
    const m = /^\s*TCP\s+(?:127\.0\.0\.1|\[::1\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
    if (!m) continue;
    const port = m[1];
    const pid = m[2];
    const n = Number.parseInt(port, 10);
    if (!pids.has(pid) || !Number.isInteger(n) || n < 1024 || n > 65535 || seen.has(port)) continue;
    seen.add(port);
    ports.push(port);
  }
  return ports;
}

async function discoverAntigravityPorts() {
  if (process.platform !== 'win32') return [];
  try {
    const [{ stdout: tlOut }, { stdout: nsOut }] = await Promise.all([
      execFileAsync('tasklist', ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'], { timeout: 2500, windowsHide: true }),
      execFileAsync('netstat', ['-ano', '-p', 'tcp'], { timeout: 2500, windowsHide: true }),
    ]);
    const pids = parseWindowsTasklistPids(tlOut);
    pids.delete(String(process.pid));
    return parseWindowsListeningPortsForPids(nsOut, pids);
  } catch {
    return [];
  }
}

function readExpectedOrigins() {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS || '';
  const match = /^(?:127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/.exec(addr);
  if (!match) return [];
  const port = Number(match[1]);
  const roots = ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(p => join(homedir(), '.gemini', p));
  for (const root of roots) {
    const hub = readJsonSafe(join(root, 'daemon', `hub_${port}.json`), null);
    if (hub && hub.httpPort === port) {
      const origins = [`http://127.0.0.1:${hub.httpPort}`];
      if (Number.isInteger(hub.httpsPort) && hub.httpsPort >= 1 && hub.httpsPort <= 65535) {
        origins.push(`https://127.0.0.1:${hub.httpsPort}`);
      }
      return origins;
    }
  }
  return [];
}

function isLoopbackUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:')
      && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isSameLoopbackOrigin(targetUrl, origins) {
  if (!origins.length) return false;
  try {
    const tu = new URL(targetUrl);
    const loopHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
    if (!loopHosts.has(tu.hostname.toLowerCase())) return false;
    return origins.some(exp => {
      try {
        const eu = new URL(exp);
        return tu.protocol === eu.protocol && tu.port === eu.port && loopHosts.has(eu.hostname.toLowerCase());
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

export function createCdpInjector({ getState }) {
  const owner = Date.now();
  const sockets = new Map();
  let stopped = false;
  let busy = false;
  let timer = null;
  let lastWorkingPort = '';
  let lastProcessScanAt = 0;
  let processScanPorts = [];
  let cdpState = 'initializing';
  let lastError = '';
  let lastPushedSig = '';

  const persistPort = port => {
    try {
      writeFileSync(getPortCachePath(), JSON.stringify({ port: String(port), updatedAt: Date.now() }), 'utf8');
    } catch {}
  };

  const collectPortCandidates = async () => {
    const candidates = [];
    const seen = new Set();
    const add = p => {
      const s = String(p || '').trim();
      const n = Number.parseInt(s, 10);
      if (/^\d{1,5}$/.test(s) && n >= 1024 && n <= 65535 && !seen.has(s)) {
        seen.add(s);
        candidates.push(s);
      }
    };

    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    for (const file of [
      join(appData, 'Antigravity', 'DevToolsActivePort'),
      join(appData, 'Antigravity - Insiders', 'DevToolsActivePort'),
      join(appData, 'Antigravity IDE', 'DevToolsActivePort'),
    ]) {
      try {
        if (existsSync(file)) {
          add(readFileSync(file, 'utf8').split(/\r?\n/)[0].trim());
        }
      } catch {}
    }

    if (lastWorkingPort) add(lastWorkingPort);

    for (const cacheFile of [
      getPortCachePath(),
      join(homedir(), '.gemini', 'config', 'agy-beautify', 'cdp-port-cache.json'),
    ]) {
      const obj = readJsonSafe(cacheFile, null);
      if (obj?.port) add(obj.port);
    }

    if (Date.now() - lastProcessScanAt >= 12_000) {
      lastProcessScanAt = Date.now();
      processScanPorts = await discoverAntigravityPorts();
    }
    for (const p of processScanPorts) add(p);

    return candidates;
  };

  const retire = (entry, id) => {
    if (entry.closed) return;
    entry.closed = true;
    for (const cb of entry.pending.values()) cb(undefined);
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
    if (sockets.get(id) === entry) sockets.delete(id);
  };

  const command = (entry, method, params = {}, timeoutMs = 6000) => new Promise(resolve => {
    if (entry.closed || entry.ws.readyState !== 1) return resolve(undefined);
    const id = entry.nextId++;
    const t = setTimeout(() => { entry.pending.delete(id); resolve(undefined); }, timeoutMs);
    entry.pending.set(id, msg => { clearTimeout(t); resolve(msg?.result); });
    try {
      entry.ws.send(JSON.stringify({ id, method, params }));
    } catch {
      clearTimeout(t);
      entry.pending.delete(id);
      resolve(undefined);
    }
  });

  const evaluate = async (entry, expression, timeoutMs = 6000) => {
    if (!entry.context) return undefined;
    const res = await command(entry, 'Runtime.evaluate', {
      uniqueContextId: entry.context,
      expression,
      returnByValue: true,
    }, timeoutMs);
    return res?.result?.value;
  };

  const connectTarget = async target => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const entry = {
      id: target.id,
      ws,
      pending: new Map(),
      nextId: 1,
      frameId: null,
      context: null,
      origin: new URL(target.url).origin,
      title: String(target.title || ''),
      url: String(target.url || ''),
      lastInjectedSig: '',
      closed: false,
    };

    await new Promise((resolve, reject) => {
      const fail = msg => { clearTimeout(t); retire(entry, target.id); reject(new Error(msg)); };
      const t = setTimeout(() => fail('ws timeout'), 3500);
      ws.onopen = () => { clearTimeout(t); resolve(); };
      ws.onerror = () => fail('ws error');
    });

    if (stopped) {
      retire(entry, target.id);
      throw new Error('stopped');
    }

    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Runtime.executionContextCreated') {
          const ctx = msg.params?.context;
          if (ctx?.auxData?.isDefault && ctx.auxData.frameId === entry.frameId) {
            entry.context = ctx.origin === entry.origin ? ctx.uniqueId : null;
            entry.lastInjectedSig = '';
          }
        } else if (
          msg.method === 'Runtime.executionContextsCleared'
          || (msg.method === 'Runtime.executionContextDestroyed' && msg.params?.executionContextUniqueId === entry.context)
        ) {
          entry.context = null;
        }
        const cb = entry.pending.get(msg.id);
        if (cb) {
          entry.pending.delete(msg.id);
          cb(msg);
        }
      } catch {}
    };
    ws.onerror = ws.onclose = () => retire(entry, target.id);
    sockets.set(target.id, entry);

    const tree = await command(entry, 'Page.getFrameTree', {});
    entry.frameId = tree?.frameTree?.frame?.id || null;
    if (!entry.frameId || !(await command(entry, 'Runtime.enable', {}))) {
      retire(entry, target.id);
      throw new Error('Runtime.enable failed');
    }
    return entry;
  };

  const discoverTargets = async () => {
    const candidates = await collectPortCandidates();
    const expectedOrigins = readExpectedOrigins();
    const loopHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

    for (const port of candidates) {
      try {
        const list = await directLoopbackGetJson(port, '/json/list', 1800);
        if (!Array.isArray(list)) continue;

        let matched = [];
        if (expectedOrigins.length > 0) {
          matched = list.filter(t => {
            if (t?.type !== 'page' || !t.id || !t.url || !t.webSocketDebuggerUrl) return false;
            if (!isSameLoopbackOrigin(t.url, expectedOrigins)) return false;
            try {
              const ws = new URL(t.webSocketDebuggerUrl);
              return ws.protocol === 'ws:' && Number(ws.port) === Number(port) && loopHosts.has(ws.hostname.toLowerCase());
            } catch {
              return false;
            }
          });
        } else {
          // Standalone fallback when ANTIGRAVITY_LS_ADDRESS isn't inherited
          matched = list.filter(t => {
            if (t?.type !== 'page' || !t.id || !t.url || !t.webSocketDebuggerUrl) return false;
            if (!isLoopbackUrl(t.url)) return false;
            if (/^devtools:/i.test(t.url) || /sidecar|beautify_hub|wpe_bg/i.test(t.url)) return false;
            try {
              const ws = new URL(t.webSocketDebuggerUrl);
              return ws.protocol === 'ws:' && Number(ws.port) === Number(port) && loopHosts.has(ws.hostname.toLowerCase());
            } catch {
              return false;
            }
          });
          // Prefer pages titled Antigravity if multiple loopback pages exist
          const titled = matched.filter(t => /antigravity/i.test(String(t.title || '')));
          if (titled.length > 0) matched = titled;
        }

        if (matched.length > 0) {
          lastWorkingPort = String(port);
          persistPort(port);
          cdpState = 'connected';
          lastError = '';
          return matched;
        }
      } catch (err) {
        lastError = String(err?.message || err);
        if (String(port) === lastWorkingPort) lastWorkingPort = '';
      }
    }

    cdpState = candidates.length > 0 ? 'unreachable' : 'missing';
    return [];
  };

  const syncOnce = async (force = false) => {
    if (stopped || busy) return;
    busy = true;
    try {
      const targets = await discoverTargets();
      const targetIds = new Set(targets.map(t => t.id));
      for (const [id, entry] of sockets) {
        if (!targetIds.has(id)) retire(entry, id);
      }

      const state = getState ? getState() : {};
      const stateSig = JSON.stringify({ owner, settings: state.settings, media: state.media });

      for (const target of targets) {
        let entry = sockets.get(target.id);
        if (!entry || entry.closed) {
          try {
            entry = await connectTarget(target);
          } catch (err) {
            lastError = String(err?.message || err);
            continue;
          }
        }
        if (!entry.context) continue;
        if (force || entry.lastInjectedSig !== stateSig || lastPushedSig !== stateSig) {
          const expr = buildPageRuntimeScript(owner, state);
          const res = await evaluate(entry, expr, 8000);
          if (res !== undefined) {
            entry.lastInjectedSig = stateSig;
          }
        }
      }
      lastPushedSig = stateSig;
    } catch (err) {
      lastError = String(err?.message || err);
    } finally {
      busy = false;
    }
  };

  const pushState = async () => {
    lastPushedSig = '';
    await syncOnce(true);
  };

  const inspectPage = async () => {
    const reports = [];
    for (const entry of sockets.values()) {
      if (entry.closed || !entry.context) continue;
      const report = await evaluate(entry, 'globalThis.__wpeVideoBgRuntime?.inspect?.() ?? null', 4000);
      reports.push({
        targetId: entry.id,
        title: entry.title,
        url: entry.url,
        report,
      });
    }
    return reports;
  };

  const getStatus = () => ({
    state: cdpState,
    connected: sockets.size > 0,
    port: lastWorkingPort,
    pageCount: sockets.size,
    lastError,
    pages: [...sockets.values()].map(e => ({ id: e.id, title: e.title, url: e.url, hasContext: Boolean(e.context) })),
  });

  const start = () => {
    void syncOnce(true);
    timer = setInterval(() => void syncOnce(false), 2000);
    timer.unref?.();
  };

  const stop = async ({ cleanupDom = true } = {}) => {
    stopped = true;
    clearInterval(timer);
    if (cleanupDom) {
      for (const entry of sockets.values()) {
        if (!entry.closed && entry.context) {
          try { await evaluate(entry, 'globalThis.__wpeVideoBgRuntime?.dispose?.()', 2000); } catch {}
        }
      }
    }
    for (const [id, entry] of sockets) retire(entry, id);
  };

  return { start, stop, pushState, inspectPage, getStatus, syncOnce };
}
