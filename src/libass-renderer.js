// Crunchyroll+ Libass WASM Renderer (SubtitlesOctopus MV3 Wrapper)
// Renders full-fidelity .ASS/.SSA fansub styling (karaoke, signs, positioning, colors, fonts)
// via local WASM worker with zero CDN dependencies, zero COOP/COEP headers, live offsetSec,
// and automatic graceful fallback to the DOM overlay on any initialization error.

(function () {
  if (window.CRPlusLibass) return;

  const DEFAULT_TIMEOUT_MS = 8000;
  const MAX_RENDER_HEIGHT = 1080;

  function resolveAssetUrl(relPath) {
    const clean = String(relPath || '').replace(/^\/+/, '');
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
        return chrome.runtime.getURL(clean);
      }
    } catch {
      // fallback to origin-relative URL
    }
    return new URL('/' + clean, window.location.origin).href;
  }

  function isSupported() {
    return (
      typeof window.SubtitlesOctopus === 'function' &&
      typeof window.Worker === 'function' &&
      typeof window.WebAssembly === 'object' &&
      typeof window.WebAssembly.instantiate === 'function'
    );
  }

  async function buildWorkerBlobUrl() {
    const baseUrl = resolveAssetUrl('vendor/libass/');
    const workerUrl = resolveAssetUrl('vendor/libass/subtitles-octopus-worker.js');
    const wasmUrl = resolveAssetUrl('vendor/libass/subtitles-octopus-worker.wasm');

    const resp = await fetch(workerUrl);
    if (!resp.ok) {
      throw new Error(`Failed to fetch libass worker (${resp.status})`);
    }
    const workerSource = await resp.text();
    const preamble =
      `self.Module = Object.assign(self.Module || {}, {\n` +
      `  locateFile: function (p) {\n` +
      `    if (p && p.endsWith('.wasm')) return ${JSON.stringify(wasmUrl)};\n` +
      `    return ${JSON.stringify(baseUrl)} + p;\n` +
      `  }\n` +
      `});\n`;

    const blob = new Blob([preamble, workerSource], { type: 'application/javascript' });
    return URL.createObjectURL(blob);
  }

  function computeVideoBox(video, container) {
    const vw = video?.clientWidth || container?.clientWidth || 960;
    const vh = video?.clientHeight || container?.clientHeight || 540;
    const natW = video?.videoWidth || 0;
    const natH = video?.videoHeight || 0;

    let width = vw;
    let height = vh;
    if (natW > 0 && natH > 0 && vw > 0 && vh > 0) {
      const videoRatio = natW / natH;
      const boxRatio = vw / vh;
      if (boxRatio > videoRatio) {
        width = Math.round(vh * videoRatio);
        height = vh;
      } else {
        width = vw;
        height = Math.round(vw / videoRatio);
      }
    }

    const left = Math.round((vw - width) / 2);
    const top = Math.round((vh - height) / 2);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let renderW = Math.max(1, Math.round(width * dpr));
    let renderH = Math.max(1, Math.round(height * dpr));
    if (renderH > MAX_RENDER_HEIGHT) {
      const scale = MAX_RENDER_HEIGHT / renderH;
      renderH = MAX_RENDER_HEIGHT;
      renderW = Math.max(1, Math.round(renderW * scale));
    }

    return { left, top, cssWidth: width, cssHeight: height, renderW, renderH };
  }

  function createRenderer({ video, container, onFallback } = {}) {
    const hostContainer = container || video?.parentElement || document.body;

    let layerEl = null;
    let canvasEl = null;
    let instance = null;
    let workerBlobUrl = null;
    let resizeObserver = null;

    let offsetSec = 0;
    let active = false;
    let ready = false;
    let status = 'idle'; // 'idle' | 'loading' | 'active' | 'hidden' | 'fallback'
    let fallbackReason = null;
    let lastTime = 0;
    let loadSeq = 0;
    let listenersBound = false;

    function ensureLayer() {
      if (!layerEl || !document.contains(layerEl)) {
        layerEl = document.getElementById('crplus-libass-layer');
        if (!layerEl) {
          layerEl = document.createElement('div');
          layerEl.id = 'crplus-libass-layer';
          layerEl.hidden = true;
          hostContainer.appendChild(layerEl);
        }
      }
      if (!canvasEl || !layerEl.contains(canvasEl)) {
        canvasEl = layerEl.querySelector('#crplus-libass-canvas');
        if (!canvasEl) {
          canvasEl = document.createElement('canvas');
          canvasEl.id = 'crplus-libass-canvas';
          layerEl.appendChild(canvasEl);
        }
      }
      layerEl.dataset.rendererState = status;
      layerEl.dataset.offsetSec = String(offsetSec);
      return { layerEl, canvasEl };
    }

    function updateCanvasLayout() {
      if (!canvasEl) return { renderW: 960, renderH: 540 };
      const box = computeVideoBox(video, hostContainer);
      canvasEl.style.left = `${box.left}px`;
      canvasEl.style.top = `${box.top}px`;
      canvasEl.style.width = `${box.cssWidth}px`;
      canvasEl.style.height = `${box.cssHeight}px`;

      if (instance && ready) {
        if (canvasEl.width !== box.renderW || canvasEl.height !== box.renderH) {
          instance.resize(box.renderW, box.renderH);
        }
      } else {
        canvasEl.width = box.renderW;
        canvasEl.height = box.renderH;
      }
      return box;
    }

    function getEffectiveTime() {
      const raw = Number(video?.currentTime);
      const cur = Number.isFinite(raw) ? raw : 0;
      return Math.max(0, cur - offsetSec);
    }

    function syncTime() {
      if (!instance || !ready || !active) return;
      const t = getEffectiveTime();
      lastTime = t;
      instance.setCurrentTime(t);
      if (layerEl) {
        layerEl.dataset.offsetSec = String(offsetSec);
        layerEl.dataset.lastRenderTime = String(Number(t.toFixed(3)));
      }
    }

    function onTimeUpdate() {
      syncTime();
    }

    function onSeeked() {
      syncTime();
    }

    function onPlaying() {
      if (!instance || !ready || !active) return;
      const t = getEffectiveTime();
      lastTime = t;
      instance.setIsPaused(false, t);
    }

    function onPause() {
      if (!instance || !ready || !active) return;
      const t = getEffectiveTime();
      lastTime = t;
      instance.setIsPaused(true, t);
    }

    function onRateChange() {
      if (!instance || !ready || !active) return;
      instance.setRate(video?.playbackRate || 1);
    }

    function onResize() {
      if (!active) return;
      updateCanvasLayout();
      syncTime();
    }

    function bindVideoListeners() {
      if (listenersBound || !video) return;
      listenersBound = true;
      video.addEventListener('timeupdate', onTimeUpdate);
      video.addEventListener('seeked', onSeeked);
      video.addEventListener('playing', onPlaying);
      video.addEventListener('pause', onPause);
      video.addEventListener('waiting', onPause);
      video.addEventListener('ratechange', onRateChange);
      video.addEventListener('loadedmetadata', onResize);
      window.addEventListener('resize', onResize);
      document.addEventListener('fullscreenchange', onResize);
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(onResize);
        resizeObserver.observe(video);
      }
    }

    function unbindVideoListeners() {
      if (!listenersBound) return;
      listenersBound = false;
      if (video) {
        video.removeEventListener('timeupdate', onTimeUpdate);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('pause', onPause);
        video.removeEventListener('waiting', onPause);
        video.removeEventListener('ratechange', onRateChange);
        video.removeEventListener('loadedmetadata', onResize);
      }
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onResize);
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
    }

    function cleanupInstance() {
      if (instance) {
        try {
          instance.dispose();
        } catch {
          // ignore
        }
        instance = null;
      }
      if (workerBlobUrl) {
        try {
          URL.revokeObjectURL(workerBlobUrl);
        } catch {
          // ignore
        }
        workerBlobUrl = null;
      }
      ready = false;
      active = false;
    }

    function triggerFallback(err) {
      const reason = String(err?.message || err || 'Unknown libass error');
      fallbackReason = reason;
      status = 'fallback';
      cleanupInstance();
      ensureLayer();
      layerEl.hidden = true;
      layerEl.dataset.rendererState = 'fallback';
      layerEl.dataset.fallbackReason = reason;
      if (typeof onFallback === 'function') {
        try {
          onFallback(err);
        } catch {
          // ignore
        }
      }
      return { ok: false, mode: 'fallback', reason };
    }

    async function loadAss(assText, opts = {}) {
      const seq = ++loadSeq;
      offsetSec = Number(opts.offsetSec) || 0;
      const timeoutMs = Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS;

      ensureLayer();

      if (!isSupported()) {
        return triggerFallback(new Error('SubtitlesOctopus / Worker / WebAssembly unavailable'));
      }

      // Reuse already-initialized libass worker when loading a new .ass track
      if (instance && ready) {
        try {
          active = true;
          status = 'active';
          layerEl.hidden = false;
          layerEl.dataset.rendererState = 'active';
          layerEl.dataset.offsetSec = String(offsetSec);
          updateCanvasLayout();
          instance.setTrack(String(assText || ''));
          instance.setIsPaused(Boolean(video?.paused), getEffectiveTime());
          syncTime();
          bindVideoListeners();
          return { ok: true, mode: 'libass' };
        } catch (err) {
          return triggerFallback(err);
        }
      }

      status = 'loading';
      layerEl.dataset.rendererState = 'loading';
      layerEl.dataset.offsetSec = String(offsetSec);
      updateCanvasLayout();

      try {
        const blobUrl = await buildWorkerBlobUrl();
        if (seq !== loadSeq) {
          URL.revokeObjectURL(blobUrl);
          return { ok: false, mode: 'cancelled' };
        }
        workerBlobUrl = blobUrl;

        const fallbackFontUrl = resolveAssetUrl('vendor/libass/default.woff2');

        await new Promise((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              reject(new Error('libass WASM initialization timed out'));
            }
          }, timeoutMs);

          const finishOk = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
          };

          const finishErr = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error(String(err || 'libass worker error')));
          };

          try {
            instance = new window.SubtitlesOctopus({
              canvas: canvasEl,
              subContent: String(assText || ''),
              workerUrl: workerBlobUrl,
              fallbackFont: fallbackFontUrl,
              renderMode: 'wasm-blend',
              libassMemoryLimit: 64,
              libassGlyphLimit: 2000,
              debug: false,
              onReady: finishOk,
              onError: finishErr
            });
          } catch (err) {
            finishErr(err);
          }
        });

        if (seq !== loadSeq) {
          cleanupInstance();
          return { ok: false, mode: 'cancelled' };
        }

        ready = true;
        active = true;
        status = 'active';
        fallbackReason = null;
        layerEl.hidden = false;
        layerEl.dataset.rendererState = 'active';
        layerEl.dataset.offsetSec = String(offsetSec);
        updateCanvasLayout();
        bindVideoListeners();
        instance.setRate(video?.playbackRate || 1);
        instance.setIsPaused(Boolean(video?.paused), getEffectiveTime());
        syncTime();

        return { ok: true, mode: 'libass' };
      } catch (err) {
        if (seq !== loadSeq) return { ok: false, mode: 'cancelled' };
        return triggerFallback(err);
      }
    }

    function setOffset(newOffsetSec) {
      offsetSec = Number(newOffsetSec) || 0;
      if (layerEl) {
        layerEl.dataset.offsetSec = String(offsetSec);
      }
      if (active && ready) {
        syncTime();
      }
    }

    function hide() {
      loadSeq++;
      active = false;
      if (status === 'active' || status === 'loading') {
        status = 'hidden';
      }
      if (layerEl) {
        layerEl.hidden = true;
        layerEl.dataset.rendererState = status;
      }
      if (canvasEl) {
        const ctx = canvasEl.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      }
      if (instance && ready) {
        try {
          instance.freeTrack();
        } catch {
          // ignore
        }
      }
    }

    function dispose() {
      loadSeq++;
      unbindVideoListeners();
      cleanupInstance();
      status = 'idle';
      if (layerEl && layerEl.parentElement) {
        layerEl.parentElement.removeChild(layerEl);
      }
      layerEl = null;
      canvasEl = null;
    }

    function isActive() {
      return active && ready;
    }

    function getState() {
      return {
        active: isActive(),
        status,
        offsetSec,
        lastTime,
        width: canvasEl?.width || 0,
        height: canvasEl?.height || 0,
        fallbackReason
      };
    }

    return {
      loadAss,
      setOffset,
      syncTime,
      hide,
      dispose,
      isActive,
      getState
    };
  }

  window.CRPlusLibass = {
    createRenderer,
    isSupported
  };
})();
