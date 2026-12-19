function pageInstallWpeVideoBgRuntime(owner, initialState) {
  const existing = globalThis.__wpeVideoBgRuntime;
  if (existing && existing.owner > owner) return 'superseded';
  if (existing && existing.owner === owner) {
    existing.apply(initialState);
    return 'updated';
  }
  try { existing?.dispose?.(); } catch {}

  const STAGE_ID = 'wpe-bg-stage';
  const VEIL_ID = 'wpe-bg-veil';
  const STYLE_ID = 'wpe-bg-surface-style';
  const KEYFRAMES_ID = 'wpe-bg-keyframes';

  let disposed = false;
  let currentState = initialState || {};
  let activeSlotIdx = 0; // 0 = slotA, 1 = slotB
  let activeSig = '';
  let swapTimer = null;
  let lastMediaError = '';
  let observer = null;
  let anchorQueued = false;

  const isColorDark = raw => {
    const v = String(raw || '').trim();
    const hex = /^#([0-9a-f]{6})$/i.exec(v);
    if (hex) {
      const n = parseInt(hex[1], 16);
      return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) < 130;
    }
    const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(v);
    if (rgb) return (0.299 * +rgb[1] + 0.587 * +rgb[2] + 0.114 * +rgb[3]) < 130;
    return null;
  };

  const detectDark = () => {
    const beautifyMode = document.documentElement.getAttribute('data-agy-beautify-theme');
    if (beautifyMode === 'dark') return true;
    if (beautifyMode === 'light') return false;
    const inlineScheme = document.documentElement.style.colorScheme;
    if (inlineScheme === 'dark') return true;
    if (inlineScheme === 'light') return false;
    const bgDark = isColorDark(document.documentElement.style.getPropertyValue('--background'));
    if (bgDark !== null) return bgDark;
    if (document.documentElement.classList.contains('dark') || document.body.classList.contains('dark')) return true;
    if (document.documentElement.classList.contains('theme-light') || document.body.classList.contains('theme-light')) return false;
    return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches);
  };

  const hasAgyBeautifyStyle = () => Boolean(document.getElementById('agy-beautify-wallpaper-style'));

  const ensureKeyframes = () => {
    let kf = document.getElementById(KEYFRAMES_ID);
    if (kf && kf.isConnected) return;
    kf = document.createElement('style');
    kf.id = KEYFRAMES_ID;
    kf.textContent = `
      @keyframes wpeLivingDrift {
        0% { transform: scale(1.04) translate3d(-0.8%, -0.5%, 0); }
        50% { transform: scale(1.09) translate3d(0.9%, 0.4%, 0); }
        100% { transform: scale(1.055) translate3d(-0.3%, 0.8%, 0); }
      }
      #${STAGE_ID} .wpe-slot {
        position: absolute;
        inset: 0;
        opacity: 0;
        transition: opacity 0.65s ease;
        overflow: hidden;
        pointer-events: none;
        will-change: opacity;
      }
      #${STAGE_ID} .wpe-slot.wpe-active {
        opacity: 1;
      }
      #${STAGE_ID} .wpe-media {
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        pointer-events: none;
        user-select: none;
        -webkit-user-drag: none;
        image-rendering: high-quality;
      }
      #${STAGE_ID} img.wpe-living {
        animation: wpeLivingDrift 28s ease-in-out infinite alternate;
        will-change: transform;
      }
    `;
    document.head.appendChild(kf);
  };

  const ensureStage = () => {
    let stage = document.getElementById(STAGE_ID);
    if (!stage) {
      stage = document.createElement('div');
      stage.id = STAGE_ID;
      stage.style.cssText = 'position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden;background:#090d16;';

      const slotA = document.createElement('div');
      slotA.className = 'wpe-slot wpe-slot-a';
      const slotB = document.createElement('div');
      slotB.className = 'wpe-slot wpe-slot-b';
      const veil = document.createElement('div');
      veil.id = VEIL_ID;
      veil.style.cssText = 'position:absolute;inset:0;pointer-events:none;transition:background 0.3s ease;';
      stage.append(slotA, slotB, veil);
    }

    const beautifyLayer = document.getElementById('agy-beautify-wallpaper-layer');
    if (beautifyLayer && beautifyLayer.parentElement === document.body) {
      if (beautifyLayer.nextElementSibling !== stage) {
        beautifyLayer.after(stage);
      }
    } else if (stage.parentElement !== document.body) {
      document.body.prepend(stage);
    } else if (document.body.firstElementChild !== stage) {
      // Only reorder if #root sits before stage
      const rootEl = document.getElementById('root');
      if (rootEl && (stage.compareDocumentPosition(rootEl) & Node.DOCUMENT_POSITION_PRECEDING)) {
        document.body.insertBefore(stage, rootEl);
      }
    }

    return stage;
  };

  const getSlots = stage => [
    stage.querySelector('.wpe-slot-a'),
    stage.querySelector('.wpe-slot-b'),
  ];

  const clearSlot = slot => {
    if (!slot) return;
    slot.querySelectorAll('video').forEach(v => {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch {}
    });
    slot.innerHTML = '';
    slot.classList.remove('wpe-active');
  };

  const removeSurfaceStyle = () => {
    const styleEl = document.getElementById(STYLE_ID);
    if (styleEl) styleEl.remove();
  };

  const syncSurfaceStyle = (enabled, settings) => {
    if (!enabled) {
      removeSurfaceStyle();
      return;
    }
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl || !styleEl.isConnected) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      document.head.appendChild(styleEl);
    }

    const dark = detectDark();
    const beautifyActive = hasAgyBeautifyStyle();
    const baseParts = [
      `html, body { background-color: transparent !important; }`,
      `#root { position: relative !important; z-index: 1 !important; background: transparent !important; }`,
      `.agy-shell, body[data-agy-theme] .agy-shell,`,
      `.agy-inset-shell, body[data-agy-theme] .agy-inset-shell,`,
      `.agy-sheet, .agy-sheet[data-sheet-inset],`,
      `.agy-sheet[data-sheet-inset] [data-main-content-body],`,
      `[data-main-content-body],`,
      `[data-testid="conversation-view"],`,
      `.browser-hole-opaque > .flex-1.min-h-0.flex.flex-col {`,
      `  background: transparent !important;`,
      `  background-color: transparent !important;`,
      `}`,
      `[data-testid="conversation-list-sidebar"],`,
      `[data-testid="conversation-list-sidebar"] .bg-sidebar {`,
      `  background: transparent !important;`,
      `}`,
      `#${STAGE_ID} { background: ${dark ? '#090d16' : '#f4f7fc'} !important; }`,
    ];

    if (!beautifyActive) {
      const sideBg = dark
        ? 'linear-gradient(180deg, rgba(14,19,34,0.72) 0%, rgba(10,15,28,0.62) 100%)'
        : 'linear-gradient(180deg, rgba(255,255,255,0.72) 0%, rgba(246,249,255,0.58) 100%)';
      const barBg = dark ? 'rgba(13,18,32,0.72)' : 'rgba(255,255,255,0.72)';
      const cardBg = dark ? 'rgba(18,24,40,0.78)' : 'rgba(255,255,255,0.82)';
      const border = dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.08)';
      baseParts.push(`
        .shrink-0.flex.bg-sidebar {
          background: ${barBg} !important;
          backdrop-filter: blur(16px) saturate(145%) !important;
          border-bottom: 1px solid ${border} !important;
        }
        [data-testid="sidebar-split"] > div:first-child .bg-sidebar.h-full {
          background: ${sideBg} !important;
          backdrop-filter: blur(18px) saturate(145%) !important;
          border-right: 1px solid ${border} !important;
        }
        .surface-composer-card {
          background: ${cardBg} !important;
          backdrop-filter: blur(18px) saturate(145%) !important;
          border: 1px solid ${border} !important;
        }
        .agy-inset-shell [data-side-panel-body] {
          background: ${sideBg} !important;
          backdrop-filter: blur(16px) saturate(140%) !important;
          border-color: ${border} !important;
        }
      `);
    }

    if (settings.clearChatBackdrop !== false) {
      const readBg = dark ? 'rgba(10, 14, 24, 0.42)' : 'rgba(255, 255, 255, 0.48)';
      const readBorder = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)';
      baseParts.push(`
        /* Soften heavy readingSurface Gaussian blur so sharp 4K wallpaper stays crisp behind chat */
        [data-testid="planner-response-text"],
        [data-testid="agent-response"] > div:has(> .prose, > .markdown-body) {
          background: ${readBg} !important;
          backdrop-filter: blur(3px) saturate(115%) !important;
          border-color: ${readBorder} !important;
        }
      `);
    }

    styleEl.textContent = baseParts.join('\n');
  };

  const syncVisualFilters = (stage, settings) => {
    const dark = detectDark();
    const veilOpacity = Math.max(0, Math.min(0.85, Number(settings.veilOpacity ?? 0.26)));
    const brightness = Math.max(0.4, Math.min(1.3, Number(settings.brightness ?? 0.98)));
    const saturation = Math.max(0.5, Math.min(1.5, Number(settings.saturation ?? 1.08)));
    const blurPx = Math.max(0, Math.min(20, Number(settings.blurPx ?? 0)));
    const fit = settings.fit === 'contain' ? 'contain' : 'cover';
    const living = settings.livingMotion !== false;
    const expand = blurPx > 0 ? blurPx * 2 : 0;

    const veil = stage.querySelector(`#${VEIL_ID}`);
    if (veil) {
      if (dark) {
        const top = Math.min(0.95, veilOpacity * 0.92).toFixed(3);
        const mid = veilOpacity.toFixed(3);
        const bot = Math.min(0.95, veilOpacity + 0.12).toFixed(3);
        veil.style.background = `linear-gradient(180deg, rgba(7,11,22,${top}) 0%, rgba(9,13,26,${mid}) 55%, rgba(6,10,20,${bot}) 100%)`;
      } else {
        const top = Math.min(0.92, veilOpacity * 0.85).toFixed(3);
        const mid = veilOpacity.toFixed(3);
        const bot = Math.min(0.94, veilOpacity + 0.10).toFixed(3);
        veil.style.background = `linear-gradient(180deg, rgba(248,250,255,${top}) 0%, rgba(245,248,255,${mid}) 55%, rgba(240,245,255,${bot}) 100%)`;
      }
    }

    const filterStr = `brightness(${brightness}) saturate(${saturation})${blurPx > 0 ? ` blur(${blurPx}px)` : ''}`;
    stage.querySelectorAll('.wpe-media').forEach(el => {
      el.style.filter = filterStr;
      el.style.objectFit = fit;
      el.style.objectPosition = 'center center';
      if (expand > 0) {
        el.style.position = 'absolute';
        el.style.inset = `-${expand}px`;
        el.style.width = `calc(100% + ${expand * 2}px)`;
        el.style.height = `calc(100% + ${expand * 2}px)`;
      } else {
        el.style.position = 'absolute';
        el.style.inset = '0';
        el.style.width = '100%';
        el.style.height = '100%';
      }
      if (el.tagName === 'IMG') {
        const isAnimated = el.dataset.wpeAnimated === '1';
        el.classList.toggle('wpe-living', Boolean(living && !isAnimated));
      }
    });
  };

  const applyMediaToSlot = (stage, media, settings) => {
    const [slotA, slotB] = getSlots(stage);
    if (!slotA || !slotB) return;

    const incomingIdx = activeSlotIdx === 0 ? 1 : 0;
    const incoming = incomingIdx === 0 ? slotA : slotB;
    const outgoing = activeSlotIdx === 0 ? slotA : slotB;

    clearTimeout(swapTimer);
    clearSlot(incoming);
    lastMediaError = '';

    const activate = () => {
      if (disposed) return;
      incoming.classList.add('wpe-active');
      outgoing.classList.remove('wpe-active');
      activeSlotIdx = incomingIdx;
      swapTimer = setTimeout(() => {
        if (!disposed) clearSlot(outgoing);
      }, 750);
    };

    if (!media || !media.url || media.kind === 'none') {
      clearSlot(outgoing);
      return;
    }

    if (media.kind === 'video') {
      const video = document.createElement('video');
      video.className = 'wpe-media';
      video.autoplay = true;
      video.loop = true;
      video.muted = true;
      video.defaultMuted = true;
      video.volume = 0;
      video.playsInline = true;
      video.preload = 'auto';
      video.setAttribute('autoplay', '');
      video.setAttribute('loop', '');
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('disablepictureinpicture', '');
      video.crossOrigin = 'anonymous';
      video.src = media.url;

      let swapped = false;
      const onReady = () => {
        if (swapped || disposed) return;
        swapped = true;
        try { video.muted = true; video.volume = 0; } catch {}
        if (!document.hidden || settings.pauseWhenHidden === false) {
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
        activate();
      };
      video.addEventListener('canplay', onReady, { once: true });
      video.addEventListener('loadeddata', onReady, { once: true });
      video.addEventListener('error', () => {
        const err = video.error;
        lastMediaError = `video error code=${err?.code ?? 'unknown'} msg=${err?.message || 'load failed'} url=${media.url}`;
        if (!swapped) {
          swapped = true;
          activate();
        }
      }, { once: true });
      incoming.appendChild(video);
      syncVisualFilters(stage, settings);
      return;
    }

    if (media.kind === 'web') {
      const iframe = document.createElement('iframe');
      iframe.className = 'wpe-media';
      iframe.src = media.url;
      iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      iframe.setAttribute('allow', 'autoplay');
      iframe.setAttribute('tabindex', '-1');
      iframe.addEventListener('load', () => activate(), { once: true });
      iframe.addEventListener('error', () => {
        lastMediaError = `iframe error url=${media.url}`;
        activate();
      }, { once: true });
      incoming.appendChild(iframe);
      syncVisualFilters(stage, settings);
      // Fallback reveal in case load fires late
      setTimeout(() => {
        if (!disposed && !incoming.classList.contains('wpe-active')) activate();
      }, 1500);
      return;
    }

    const img = document.createElement('img');
    img.className = 'wpe-media';
    img.alt = '';
    img.decoding = 'async';
    img.dataset.wpeAnimated = media.animated ? '1' : '0';
    img.src = media.url;
    img.addEventListener('load', () => activate(), { once: true });
    img.addEventListener('error', () => {
      lastMediaError = `img error url=${media.url}`;
      activate();
    }, { once: true });
    incoming.appendChild(img);
    syncVisualFilters(stage, settings);
  };

  const apply = state => {
    if (disposed) return;
    currentState = state || {};
    const settings = currentState.settings || {};
    const media = currentState.media || {};
    const enabled = settings.enabled !== false && media.kind && media.kind !== 'none' && Boolean(media.url);

    if (!enabled) {
      clearTimeout(swapTimer);
      const oldStage = document.getElementById(STAGE_ID);
      if (oldStage) {
        getSlots(oldStage).forEach(clearSlot);
        oldStage.remove();
      }
      removeSurfaceStyle();
      activeSig = '';
      return;
    }

    ensureKeyframes();
    const stage = ensureStage();
    syncSurfaceStyle(true, settings);

    const nextSig = `${media.kind}|${media.url}|${media.animated ? 1 : 0}`;
    if (nextSig !== activeSig) {
      activeSig = nextSig;
      applyMediaToSlot(stage, media, settings);
    } else {
      syncVisualFilters(stage, settings);
    }
  };

  const onVisibilityChange = () => {
    if (disposed) return;
    const stage = document.getElementById(STAGE_ID);
    if (!stage) return;
    const pauseWhenHidden = currentState.settings?.pauseWhenHidden !== false;
    stage.querySelectorAll('video').forEach(v => {
      try {
        v.muted = true;
        v.volume = 0;
        if (document.hidden && pauseWhenHidden) {
          v.pause();
        } else if (v.closest('.wpe-active')) {
          const p = v.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      } catch {}
    });
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  const scheduleReanchor = () => {
    if (disposed || anchorQueued) return;
    anchorQueued = true;
    requestAnimationFrame(() => {
      anchorQueued = false;
      if (disposed) return;
      const settings = currentState.settings || {};
      const media = currentState.media || {};
      if (settings.enabled === false || !media.url || media.kind === 'none') return;
      const stage = document.getElementById(STAGE_ID);
      if (!stage || !stage.isConnected) {
        activeSig = '';
        apply(currentState);
        return;
      }
      ensureStage();
      syncSurfaceStyle(true, settings);
    });
  };

  try {
    observer = new MutationObserver(scheduleReanchor);
    observer.observe(document.body, { childList: true });
  } catch {}

  const inspect = () => {
    const stage = document.getElementById(STAGE_ID);
    const activeSlot = stage?.querySelector('.wpe-slot.wpe-active') || null;
    const mediaEl = activeSlot?.querySelector('.wpe-media') || stage?.querySelector('.wpe-media') || null;
    const rect = stage ? stage.getBoundingClientRect() : null;
    const rootEl = document.getElementById('root');
    const shellEl = document.querySelector('.agy-shell');
    const beautifyLayer = document.getElementById('agy-beautify-wallpaper-layer');

    return {
      present: Boolean(stage && stage.isConnected),
      stageRect: rect ? { x: rect.x, y: rect.y, width: Math.round(rect.width), height: Math.round(rect.height) } : null,
      stageZIndex: stage ? getComputedStyle(stage).zIndex : '',
      rootZIndex: rootEl ? getComputedStyle(rootEl).zIndex : '',
      shellBackground: shellEl ? getComputedStyle(shellEl).backgroundColor : '',
      agyBeautifyLayerPresent: Boolean(beautifyLayer && beautifyLayer.isConnected),
      agyBeautifyStyleActive: hasAgyBeautifyStyle(),
      stageAfterBeautifyLayer: Boolean(beautifyLayer && stage && beautifyLayer.nextElementSibling === stage),
      activeTag: mediaEl ? mediaEl.tagName : '',
      activeSrc: mediaEl ? (mediaEl.getAttribute('src') || '') : '',
      naturalWidth: mediaEl && mediaEl.tagName === 'IMG' ? mediaEl.naturalWidth : 0,
      naturalHeight: mediaEl && mediaEl.tagName === 'IMG' ? mediaEl.naturalHeight : 0,
      videoWidth: mediaEl && mediaEl.tagName === 'VIDEO' ? mediaEl.videoWidth : 0,
      videoHeight: mediaEl && mediaEl.tagName === 'VIDEO' ? mediaEl.videoHeight : 0,
      readyState: mediaEl && mediaEl.tagName === 'VIDEO' ? mediaEl.readyState : (mediaEl && mediaEl.tagName === 'IMG' && mediaEl.complete ? 4 : 0),
      muted: mediaEl && mediaEl.tagName === 'VIDEO' ? Boolean(mediaEl.muted) : true,
      paused: mediaEl && mediaEl.tagName === 'VIDEO' ? Boolean(mediaEl.paused) : false,
      livingClass: Boolean(mediaEl && mediaEl.classList.contains('wpe-living')),
      activeSig,
      lastMediaError,
      owner,
    };
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(swapTimer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    try { observer?.disconnect(); } catch {}
    observer = null;
    const stage = document.getElementById(STAGE_ID);
    if (stage) {
      getSlots(stage).forEach(clearSlot);
      stage.remove();
    }
    removeSurfaceStyle();
    const kf = document.getElementById(KEYFRAMES_ID);
    if (kf) kf.remove();
    if (globalThis.__wpeVideoBgRuntime?.owner === owner) {
      delete globalThis.__wpeVideoBgRuntime;
    }
  };

  globalThis.__wpeVideoBgRuntime = { owner, apply, inspect, dispose };
  apply(initialState);
  return 'installed';
}

export function buildPageRuntimeScript(owner, initialState) {
  return `(${pageInstallWpeVideoBgRuntime.toString()})(${JSON.stringify(owner)}, ${JSON.stringify(initialState)})`;
}
