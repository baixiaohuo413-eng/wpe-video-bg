export function createControlPanelHtml({ apiBase = '' } = {}) {
  const baseJson = JSON.stringify(apiBase);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Wallpaper Engine Sync</title>
  <style>
    :root {
      --bg: #0c101b;
      --card: rgba(20, 26, 42, 0.88);
      --border: rgba(255, 255, 255, 0.10);
      --text: #eef2ff;
      --muted: #94a3b8;
      --primary: #60a5fa;
      --primary-bg: rgba(96, 165, 250, 0.16);
      --ok: #34d399;
      --ok-bg: rgba(52, 211, 153, 0.14);
      --warn: #fbbf24;
      --warn-bg: rgba(251, 191, 36, 0.14);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 14px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      line-height: 1.5;
    }
    .wrap { max-width: 720px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px;
    }
    .header { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .title { font-size: 15px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
    .badge {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid transparent;
      white-space: nowrap;
    }
    .badge-ok { color: var(--ok); background: var(--ok-bg); border-color: rgba(52,211,153,0.3); }
    .badge-warn { color: var(--warn); background: var(--warn-bg); border-color: rgba(251,191,36,0.3); }
    .badge-info { color: var(--primary); background: var(--primary-bg); border-color: rgba(96,165,250,0.3); }
    .sub { color: var(--muted); font-size: 12px; margin-top: 2px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 520px) { .grid { grid-template-columns: 1fr; } }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
    .row:last-child { margin-bottom: 0; }
    label { color: #cbd5e1; font-size: 12px; }
    input[type="range"] { width: 100%; accent-color: var(--primary); cursor: pointer; }
    .slider-block { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
    .slider-block:last-child { margin-bottom: 0; }
    .slider-head { display: flex; justify-content: space-between; font-size: 12px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; color: #e2e8f0; }
    button {
      background: rgba(255,255,255,0.08);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 6px 12px;
      font-size: 12px;
      cursor: pointer;
      transition: background .15s, border-color .15s;
    }
    button:hover { background: rgba(255,255,255,0.14); border-color: rgba(255,255,255,0.22); }
    button.primary { background: var(--primary-bg); border-color: rgba(96,165,250,0.45); color: #bfdbfe; }
    select {
      background: rgba(15, 21, 36, 0.95);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 4px 8px;
      font-size: 12px;
    }
    .wp-list { display: flex; flex-direction: column; gap: 6px; max-height: 290px; overflow-y: auto; margin-top: 8px; padding-right: 4px; }
    .wp-item {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 8px 10px; border-radius: 10px;
      background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.07);
    }
    .wp-item.active { border-color: rgba(96,165,250,0.5); background: rgba(96,165,250,0.10); }
    .wp-meta { min-width: 0; }
    .wp-name { font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .wp-sub { font-size: 11px; color: var(--muted); }
    .toast { position: fixed; bottom: 14px; right: 14px; padding: 8px 12px; border-radius: 10px; background: #1e293b; border: 1px solid var(--border); font-size: 12px; opacity: 0; pointer-events: none; transition: opacity .2s; }
    .toast.show { opacity: 1; }
    .toggle { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
    .toggle input { accent-color: var(--primary); width: 15px; height: 15px; cursor: pointer; }
    .advice-box { padding: 10px 12px; border-radius: 10px; font-size: 12px; line-height: 1.5; }
    .advice-ok { background: var(--ok-bg); border: 1px solid rgba(52,211,153,0.28); color: #d1fae5; }
    .advice-warn { background: var(--warn-bg); border: 1px solid rgba(251,191,36,0.3); color: #fef3c7; }
    .preview-row { display: flex; gap: 12px; align-items: center; margin-top: 8px; }
    .thumb { width: 92px; height: 56px; border-radius: 8px; object-fit: cover; border: 1px solid var(--border); background: #020617; flex-shrink: 0; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="header">
        <div>
          <div class="title">Wallpaper Engine Sync <span id="mediaBadge" class="badge badge-info">加载中</span></div>
          <div class="sub">100% 实心窗口 · 0 桌面图标 · 内部媒体强制静音 · 桌面单源音效</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <span id="cdpBadge" class="badge badge-warn">CDP 检测中</span>
          <button id="btnRefresh">立即同步</button>
        </div>
      </div>
      <div class="preview-row">
        <img id="activeThumb" class="thumb" alt="" style="display:none" />
        <div style="min-width:0;flex:1;">
          <div id="activeTitle" style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">—</div>
          <div id="activeDetail" class="sub mono">—</div>
        </div>
      </div>
    </div>

    <div id="audioBox" class="advice-box advice-warn">正在检测 Wallpaper Engine 音频规则…</div>

    <div class="card">
      <div class="row">
        <label class="toggle"><input id="chkEnabled" type="checkbox" /> <strong>启用内部动态背景层</strong></label>
        <label>填充方式
          <select id="selFit">
            <option value="cover">铺满裁剪 (Cover)</option>
            <option value="contain">完整适应 (Contain)</option>
          </select>
        </label>
      </div>
      <div class="slider-block">
        <div class="slider-head"><span>背景遮罩保护 (提升文字锐利度)</span><span id="valVeil" class="mono">40%</span></div>
        <input id="rngVeil" type="range" min="0" max="85" step="1" />
      </div>
      <div class="grid">
        <div class="slider-block">
          <div class="slider-head"><span>亮度</span><span id="valBright" class="mono">96%</span></div>
          <input id="rngBright" type="range" min="40" max="130" step="1" />
        </div>
        <div class="slider-block">
          <div class="slider-head"><span>饱和度</span><span id="valSat" class="mono">108%</span></div>
          <input id="rngSat" type="range" min="50" max="150" step="1" />
        </div>
      </div>
      <div class="slider-block">
        <div class="slider-head"><span>背景模糊</span><span id="valBlur" class="mono">0px</span></div>
        <input id="rngBlur" type="range" min="0" max="20" step="1" />
      </div>
      <div class="row" style="margin-top:8px;flex-wrap:wrap;">
        <label class="toggle"><input id="chkLiving" type="checkbox" /> 静态场景轻呼吸动态</label>
        <label class="toggle"><input id="chkClearChat" type="checkbox" /> 清晰阅读背景（减弱聊天气泡重度模糊）</label>
        <label class="toggle"><input id="chkWeb" type="checkbox" /> 网页壁纸静音内嵌</label>
        <label class="toggle"><input id="chkPause" type="checkbox" /> 窗口隐藏时暂停视频</label>
      </div>
    </div>

    <div class="card">
      <div class="header">
        <div>
          <div class="title" style="font-size:13px;">工坊壁纸快捷切换 <span id="wpCount" class="badge badge-info">0</span></div>
          <div class="sub">同时切换 Wallpaper Engine 桌面与 Antigravity 背景（音频同步由桌面输出）</div>
        </div>
      </div>
      <div id="wpList" class="wp-list"></div>
    </div>
  </div>
  <div id="toast" class="toast"></div>
  <script>
    const API_BASE = ${baseJson};
    const $ = id => document.getElementById(id);
    const toast = msg => {
      const el = $('toast');
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(toast._t);
      toast._t = setTimeout(() => el.classList.remove('show'), 2200);
    };

    const api = async (path, method = 'GET', body = null) => {
      const opts = { method, headers: {} };
      if (body !== null) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      const res = await fetch(API_BASE + path, opts);
      return await res.json();
    };

    let currentWpId = '';
    const renderStatus = data => {
      const cdp = data.cdp || {};
      const cdpEl = $('cdpBadge');
      if (cdp.connected) {
        cdpEl.textContent = '已连接 · ' + (cdp.port || '');
        cdpEl.className = 'badge badge-ok';
      } else {
        cdpEl.textContent = '未连接 (' + (cdp.state || 'unknown') + ')';
        cdpEl.className = 'badge badge-warn';
      }

      const wp = data.activeWallpaper || null;
      const media = data.media || {};
      currentWpId = wp?.workshopId || '';
      $('mediaBadge').textContent = media.badge || 'NONE';
      $('activeTitle').textContent = wp ? wp.title : '未检测到当前壁纸';
      const extra = [];
      if (wp?.workshopId) extra.push('ID ' + wp.workshopId);
      if (wp?.parentId) extra.push('依赖 ' + wp.parentId);
      if (wp?.type) extra.push(wp.type.toUpperCase());
      if (media.width && media.height) extra.push(media.width + '×' + media.height);
      if (media.fps) extra.push(Math.round(media.fps) + 'fps');
      $('activeDetail').textContent = extra.join(' · ') || '—';

      const thumb = $('activeThumb');
      if (wp?.workshopId && data.mediaBaseUrl) {
        const previewUrl = data.mediaBaseUrl + '/media/preview/' + encodeURIComponent(wp.workshopId);
        thumb.style.display = 'block';
        if (thumb.getAttribute('src') !== previewUrl) thumb.src = previewUrl;
      } else {
        thumb.style.display = 'none';
      }

      const audio = data.audio || {};
      const box = $('audioBox');
      if (audio.needsRule) {
        box.className = 'advice-box advice-warn';
        box.innerHTML = '<strong>音频提示：</strong>' + audio.advice;
      } else {
        box.className = 'advice-box advice-ok';
        box.innerHTML = '<strong>单源原生音频：</strong>' + (audio.advice || '已保留 Wallpaper Engine 原声音效。');
      }

      const s = data.settings || {};
      $('chkEnabled').checked = s.enabled !== false;
      $('selFit').value = s.fit === 'contain' ? 'contain' : 'cover';
      $('rngVeil').value = Math.round((s.veilOpacity ?? 0.4) * 100);
      $('valVeil').textContent = $('rngVeil').value + '%';
      $('rngBright').value = Math.round((s.brightness ?? 0.96) * 100);
      $('valBright').textContent = $('rngBright').value + '%';
      $('rngSat').value = Math.round((s.saturation ?? 1.08) * 100);
      $('valSat').textContent = $('rngSat').value + '%';
      $('rngBlur').value = Math.round(s.blurPx ?? 0);
      $('valBlur').textContent = $('rngBlur').value + 'px';
      $('chkLiving').checked = s.livingMotion !== false;
      $('chkClearChat').checked = s.clearChatBackdrop !== false;
      $('chkWeb').checked = s.webIframeEnabled !== false;
      $('chkPause').checked = s.pauseWhenHidden !== false;
    };

    const loadWorkshop = async () => {
      const data = await api('/api/workshop');
      const items = Array.isArray(data.items) ? data.items : [];
      $('wpCount').textContent = items.length;
      const list = $('wpList');
      list.innerHTML = '';
      for (const item of items) {
        const div = document.createElement('div');
        div.className = 'wp-item' + (item.workshopId === currentWpId ? ' active' : '');
        const meta = document.createElement('div');
        meta.className = 'wp-meta';
        meta.innerHTML = '<div class="wp-name"></div><div class="wp-sub"></div>';
        meta.querySelector('.wp-name').textContent = item.title;
        const tags = [item.type.toUpperCase(), 'ID ' + item.workshopId];
        if (item.parentId) tags.push('→ ' + item.parentId);
        meta.querySelector('.wp-sub').textContent = tags.join(' · ');

        const btn = document.createElement('button');
        btn.textContent = item.workshopId === currentWpId ? '当前' : '切换';
        if (item.workshopId === currentWpId) btn.className = 'primary';
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const res = await api('/api/switch-wpe', 'POST', { workshopId: item.workshopId });
            if (res.ok) toast('已发送切换指令：' + item.title);
            else toast(res.error || '切换失败');
            setTimeout(refresh, 700);
          } finally {
            btn.disabled = false;
          }
        };
        div.append(meta, btn);
        list.appendChild(div);
      }
    };

    let patchTimer = null;
    const sendPatch = patch => {
      clearTimeout(patchTimer);
      patchTimer = setTimeout(async () => {
        const res = await api('/api/settings', 'POST', patch);
        if (res.ok && res.status) renderStatus(res.status);
      }, 60);
    };

    const refresh = async () => {
      try {
        const data = await api('/api/status');
        renderStatus(data);
        await loadWorkshop();
      } catch (err) {
        toast('刷新失败');
      }
    };

    $('btnRefresh').onclick = async () => {
      const res = await api('/api/refresh', 'POST');
      if (res.status) renderStatus(res.status);
      await loadWorkshop();
      toast('已强制同步 Wallpaper Engine');
    };
    $('chkEnabled').onchange = e => sendPatch({ enabled: e.target.checked });
    $('selFit').onchange = e => sendPatch({ fit: e.target.value });
    $('chkLiving').onchange = e => sendPatch({ livingMotion: e.target.checked });
    $('chkClearChat').onchange = e => sendPatch({ clearChatBackdrop: e.target.checked });
    $('chkWeb').onchange = e => sendPatch({ webIframeEnabled: e.target.checked });
    $('chkPause').onchange = e => sendPatch({ pauseWhenHidden: e.target.checked });
    $('rngVeil').oninput = e => { $('valVeil').textContent = e.target.value + '%'; sendPatch({ veilOpacity: Number(e.target.value) / 100 }); };
    $('rngBright').oninput = e => { $('valBright').textContent = e.target.value + '%'; sendPatch({ brightness: Number(e.target.value) / 100 }); };
    $('rngSat').oninput = e => { $('valSat').textContent = e.target.value + '%'; sendPatch({ saturation: Number(e.target.value) / 100 }); };
    $('rngBlur').oninput = e => { $('valBlur').textContent = e.target.value + 'px'; sendPatch({ blurPx: Number(e.target.value) }); };

    refresh();
    setInterval(async () => {
      try {
        const data = await api('/api/status');
        renderStatus(data);
      } catch {}
    }, 3000);
  </script>
</body>
</html>`;
}
