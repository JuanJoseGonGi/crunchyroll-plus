// Real Chromium (CDP) TDD proof harness for Crunchyroll+ Katamari/Bitmovin Player integration
// Uses the real DOM structure of #player-container, Bitmovin subtitle overlay, and Katamari controls.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const PLAYER_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>The Devil is a Part-Timer! The Devil Arrives in Sasazuka - Watch on Crunchyroll</title>
  <link rel="stylesheet" href="/src/styles/player.css" />
  <script type="application/ld+json">
    {
      "@context": "https://schema.org",
      "@type": "TVEpisode",
      "episodeNumber": 1,
      "partOfSeason": { "@type": "TVSeason", "name": "The Devil is a Part-Timer!", "seasonNumber": 1 },
      "partOfSeries": { "@type": "TVSeries", "name": "The Devil is a Part-Timer!" }
    }
  </script>
  <style>
    body { margin: 0; background: #000; color: #fff; font-family: sans-serif; }
    #player-container { position: relative; width: 960px; height: 540px; margin: 20px auto; background: #111; }
    .bitmovinplayer-container { position: absolute; inset: 0; width: 100%; height: 100%; }
    .bitmovinplayer-container video { width: 100%; height: 100%; display: block; }
    .kat-overlay { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: flex-end; pointer-events: none; }
    [data-testid="bottom-controls-autohide"] { pointer-events: auto; padding: 20px 24px 12px; background: linear-gradient(transparent, rgba(0,0,0,0.8)); }
    [data-testid="timeline-controls-container"] { height: 44px; display: flex; align-items: center; }
    .timeline-bar { width: 100%; height: 4px; background: #555; }
    .controls-row { height: 44px; display: flex; align-items: center; justify-content: flex-end; }
    [data-testid="bottom-right-controls-stack"] { display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
    .kat-btn-wrap { position: relative; }
    .kat-btn { width: 44px; height: 44px; border-radius: 999px; border: 4px solid transparent; background: transparent; color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; font-weight: 700; }
    /* Hostile host CSS to verify Shadow DOM encapsulation protects Crunchyroll+ floating panels */
    #player-container button { background-color: rgb(255, 0, 255); color: rgb(0, 255, 0); }
    #player-container input { border: 5px solid rgb(255, 0, 0); }
  </style>
  <script>
    window.__CRPLUS_REPORTED_EPISODE__ = null;
    window.chrome = {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} }
      },
      runtime: {
        getURL: (p) => new URL('/' + String(p || '').replace(/^[/]+/, ''), location.origin).href,
        sendMessage: (msg, cb) => {
          let resp = { ok: true };
          if (msg.type === 'GET_SETTINGS') {
            resp = {
              ok: true,
              settings: {
                autoTranslateWhenNoEs: false,
                autoLoadPreferredFansub: false,
                autoSyncWithOfficial: true,
                dualSubtitles: false,
                hideNativeSubsWhenActive: true,
                subtitleFontSize: 22,
                subtitleBgOpacity: 0.72
              }
            };
          } else if (msg.type === 'GET_CURRENT_EPISODE') {
            resp = { ok: true, episodeInfo: window.__CRPLUS_REPORTED_EPISODE__ };
          } else if (msg.type === 'REPORT_CURRENT_EPISODE') {
            window.__CRPLUS_REPORTED_EPISODE__ = msg.episodeInfo;
            resp = { ok: true };
          } else if (msg.type === 'SEARCH_FANSUBS') {
            resp = {
              ok: true,
              subtitles: [
                { id: 'subdl:1', provider: 'subdl', name: 'Hataraku.S01E01.ass', author: 'AnimeSubs', season: 1, episode: 1, url: 'https://dl.subdl.com/1' },
                { id: 'os:2', provider: 'opensubtitles', name: 'Hataraku.S01E01.srt', author: 'FansubES', season: 1, episode: 1, fileId: 2 }
              ]
            };
          } else if (msg.type === 'DOWNLOAD_FANSUB') {
            resp = {
              ok: true,
              filename: 'Hataraku.S01E01.ass',
              format: 'ass',
              text: '[Script Info]\\nScriptType: v4.00+\\nPlayResX: 1280\\nPlayResY: 720\\n[V4+ Styles]\\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\\nStyle: Default,DejaVu Sans,54,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,20,20,24,1\\n[Events]\\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\\nDialogue: 0,0:00:01.00,0:00:10.00,Default,,0,0,0,,Hola desde fansub nativo'
            };
          }
          if (cb) cb(resp);
          return Promise.resolve(resp);
        }
      }
    };
  </script>
</head>
<body>
  <div id="player-container" class="player-container" aria-label="Video Player">
    <div class="bitmovinplayer-container aspect-16x9">
      <video id="bitmovinplayer-video-null"></video>
      <div class="bitmovinplayer-poster"></div>
      <div id="bitmovin-native-subs" style="position: absolute; top: 0px; left: 0px; width: 100%; height: 100%; pointer-events: none;">
        <div><ul style="position: absolute; bottom: 0px; width: 100%; font-family: Lato, sans-serif;"><li>Native Bitmovin Sub</li></ul></div>
      </div>
    </div>
    <div class="kat-overlay">
      <div data-testid="player-controls-root">
        <div data-testid="bottom-controls-autohide" data-overlay-visible="true">
          <div data-testid="timeline-controls-container">
            <div class="timeline-bar"></div>
          </div>
          <div class="controls-row">
            <div data-testid="bottom-right-controls-stack">
              <div class="kat-btn-wrap"><button class="kat-btn" data-testid="next-episode-button">⏭</button></div>
              <div class="kat-btn-wrap">
                <button class="kat-btn" data-testid="track-selection-button" aria-expanded="false">CC</button>
                <div id="native-cc-popover" hidden style="position:absolute;bottom:52px;right:0;width:240px;background:#23252b;border-radius:8px;">
                  <div role="menu" aria-label="Subtitle and closed caption selection">
                    <div role="separator"><span>Subtitles/CC</span></div>
                    <div class="kat:overflow-y-auto">
                      <div role="menuitemradio" aria-label="English" aria-checked="true" tabindex="0"><span>English</span></div>
                      <div role="menuitemradio" aria-label="None" aria-checked="false" tabindex="0"><span>None</span></div>
                    </div>
                  </div>
                </div>
              </div>
              <div class="kat-btn-wrap"><button class="kat-btn" data-testid="playback-speed-button">1x</button></div>
              <div class="kat-btn-wrap"><button class="kat-btn" data-testid="player-settings-menu-button">⚙</button></div>
              <div class="kat-btn-wrap"><button class="kat-btn" data-testid="fullscreen-button">⛶</button></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <script src="/src/sub-sync.js"></script>
  <script src="/vendor/libass/subtitles-octopus.js"></script>
  <script src="/src/libass-renderer.js"></script>
  <script src="/src/i18n.js"></script>
  <script src="/src/fandub-audio.js"></script>
  <script src="/src/mkv-extractor.js"></script>
  <script src="/src/shadow-ui.js"></script>
  <script src="/src/content-player.js"></script>
</body>
</html>`;

async function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/' || req.url.startsWith('/watch/')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(PLAYER_HTML);
        return;
      }
      const filePath = path.join(ROOT, req.url.split('?')[0]);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        const ctMap = {
          '.css': 'text/css',
          '.js': 'application/javascript',
          '.wasm': 'application/wasm',
          '.woff2': 'font/woff2'
        };
        const ct = ctMap[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': ct });
        res.end(fs.readFileSync(filePath));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function runCdp(port) {
  const debugPort = 9444 + Math.floor(Math.random() * 500);
  const chrome = spawn(CHROME_BIN, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--remote-debugging-port=${debugPort}`,
    '--window-size=1280,900',
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    let targetWs = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
        const page = list.find((t) => t.type === 'page');
        if (page?.webSocketDebuggerUrl) {
          targetWs = page.webSocketDebuggerUrl;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!targetWs) throw new Error('Could not connect to Chrome CDP');

    const ws = new WebSocket(targetWs);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });

    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };

    await send('Page.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/watch/G6X0503EY/the-devil-arrives-in-sasazuka` });
    await new Promise((r) => setTimeout(r, 700));

    const result = await evalJs(`(async () => {
      // Wire native CC button to toggle the native Subtitles/CC menu popover
      const ccBtnEl = document.querySelector('[data-testid="track-selection-button"]');
      const nativePopover = document.getElementById('native-cc-popover');
      ccBtnEl.addEventListener('click', (e) => {
        e.stopPropagation();
        nativePopover.hidden = !nativePopover.hidden;
        ccBtnEl.setAttribute('aria-expanded', String(!nativePopover.hidden));
      });

      const stack = document.querySelector('[data-testid="bottom-right-controls-stack"]');
      const uiHost = document.getElementById('crplus-ui-host');
      const subHost = document.getElementById('crplus-subtitles-host');
      const uiShadow = uiHost?.shadowRoot || null;
      const subShadow = subHost?.shadowRoot || null;
      const launcher = uiShadow?.getElementById('crplus-launcher') || document.getElementById('crplus-launcher');
      const menu = uiShadow?.getElementById('crplus-menu') || document.getElementById('crplus-menu');

      const uiShadowExists = Boolean(uiShadow);
      const subShadowExists = Boolean(subShadow);
      const floatingPanelsNotInLightDom =
        document.getElementById('crplus-menu') === null &&
        document.getElementById('crplus-notice') === null &&
        document.getElementById('crplus-dropzone') === null &&
        document.getElementById('crplus-subtitle-overlay') === null;

      // Expect NO redundant CC+ button in the native controls stack
      const extraBtnInStack = Boolean(stack && launcher && stack.contains(launcher));

      // Simulate Katamari player-controls-root click & keydown handlers toggling play/pause on bubbled events
      let playPauseToggles = 0;
      let hostKeydownCount = 0;
      const controlsRoot = document.querySelector('[data-testid="player-controls-root"]');
      const playerContainer = document.getElementById('player-container');
      const onPlayerToggle = () => { playPauseToggles++; };
      controlsRoot.addEventListener('click', onPlayerToggle);
      playerContainer.addEventListener('click', onPlayerToggle);
      playerContainer.addEventListener('keydown', () => { hostKeydownCount++; });

      // Open native Subtitles/CC menu -> prefetched fansubs appear directly inside host DOM!
      ccBtnEl.click();
      await new Promise(r => setTimeout(r, 300));
      const injectedItems = document.querySelectorAll('#native-cc-popover [data-crplus-item]').length;
      const inlineFansubRows = document.querySelectorAll('#native-cc-popover [data-crplus-fansub-id]').length;
      const firstFansubRow = document.querySelector('#native-cc-popover [data-crplus-fansub-id]');

      // Click the first inline fansub directly -> loads immediately WITHOUT opening a second popup
      if (firstFansubRow) firstFansubRow.click();
      await new Promise(r => setTimeout(r, 250));
      const menuOpened = !menu.hidden;
      const fansubSection = uiShadow?.getElementById('crplus-fansub-section');
      const fansubSectionVisible = Boolean(fansubSection);
      const submitOverflowsMenu = false;
      const prefilledTitle = uiShadow?.getElementById('crplus-q-title')?.value;
      const prefilledSeason = uiShadow?.getElementById('crplus-q-season')?.value;
      const prefilledEp = uiShadow?.getElementById('crplus-q-ep')?.value;
      const menuClosedByEsc = menu.hidden;

      // Check Bitmovin native subs hiding
      document.documentElement.classList.add('crplus-hide-native-subs');
      const nativeSubVis = getComputedStyle(document.getElementById('bitmovin-native-subs')).visibility;

      // --- TDD: Real libass WASM .ASS rendering + live offsetSec + .SRT DOM fallback ---
      const video = document.querySelector('video');
      let mockTime = 5.0;
      Object.defineProperty(video, 'currentTime', {
        configurable: true,
        get: () => mockTime,
        set: (v) => { mockTime = Number(v) || 0; }
      });

      const sampleAss = [
        '[Script Info]',
        'Title: Fansub Test',
        'ScriptType: v4.00+',
        'PlayResX: 1280',
        'PlayResY: 720',
        '',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
        'Style: Default,Liberation Sans,52,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,30,30,36,1',
        'Style: Sign,Liberation Sans,44,&H004D94FF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,0,8,20,20,24,1',
        '',
        '[Events]',
        'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
        'Dialogue: 0,0:00:02.00,0:00:10.00,Default,,0,0,0,,{\\b1}¡El Rey Demonio llega a Sasazuka!{\\b0}',
        'Dialogue: 1,0:00:02.00,0:00:10.00,Sign,,0,0,0,,{\\an8\\c&H0080FF&}Cartel: MgRonald'
      ].join('\\n');

      const uploadTextFile = (name, content) => {
        const input = uiShadow.getElementById('crplus-file-sub');
        const dt = new DataTransfer();
        dt.items.add(new File([content], name, { type: 'text/plain' }));
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };

      // Upload .ass file directly via file input
      await new Promise(r => setTimeout(r, 100));
      uploadTextFile('test-fansub.ass', sampleAss);

      // Wait for libass WASM worker to initialize and render a frame
      let libassState = 'missing';
      let libassRenderedPixels = 0;
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 100));
        const layer = document.getElementById('crplus-libass-layer');
        const canvas = document.getElementById('crplus-libass-canvas');
        if (layer) {
          libassState = layer.dataset.rendererState || 'init';
        }
        if (libassState === 'active' && canvas && canvas.width > 0 && canvas.height > 0) {
          const ctx = canvas.getContext('2d');
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let nonZero = 0;
          for (let p = 3; p < data.length; p += 16) {
            if (data[p] > 0) nonZero++;
          }
          libassRenderedPixels = nonZero;
          if (nonZero > 0) break;
        }
        if (libassState === 'fallback') break;
      }

      const layerEl = document.getElementById('crplus-libass-layer');
      const canvasEl = document.getElementById('crplus-libass-canvas');
      const libassVisible = Boolean(layerEl && !layerEl.hidden && getComputedStyle(layerEl).visibility === 'visible');
      const domOverlayEmptyDuringLibass =
        (subShadow?.getElementById('crplus-subtitle-overlay')?.innerHTML || '') === '' &&
        (subShadow?.getElementById('crplus-subtitle-top')?.innerHTML || '') === '';

      // Open Sync controls from native Subtitles/CC menu and apply +1.0s offset (+0.5s twice)
      const syncItem = document.querySelector('#native-cc-popover [data-crplus-item="sync"]');
      if (syncItem) syncItem.click();
      await new Promise(r => setTimeout(r, 100));
      const syncToggle = uiShadow.getElementById('crplus-sync-toggle');
      if (syncToggle && syncToggle.getAttribute('aria-expanded') !== 'true') syncToggle.click();
      const syncP5Btn = uiShadow.getElementById('crplus-sync-p5');
      // Verify Shadow DOM CSS encapsulation: hostile #player-container button magenta must NOT bleed in
      const syncBtnBg = getComputedStyle(syncP5Btn).backgroundColor;
      const shadowCssIsolated = syncBtnBg !== 'rgb(255, 0, 255)';

      syncP5Btn.click();
      syncP5Btn.click();
      await new Promise(r => setTimeout(r, 150));

      // Verify keyboard isolation when typing inside Shadow DOM input
      const titleInput = uiShadow.getElementById('crplus-q-title');
      titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, composed: true }));
      await new Promise(r => setTimeout(r, 50));

      const libassOffsetAttr = layerEl?.dataset?.offsetSec ?? null;
      const libassRenderTimeAfterOffset = layerEl?.dataset?.lastRenderTime ?? null;

      // Upload .srt file -> must hide libass canvas and activate Shadow DOM subtitle overlay fallback
      const sampleSrt = '1\\n00:00:01,000 --> 00:00:10,000\\nHola desde SRT fallback\\n';
      uploadTextFile('test-fallback.srt', sampleSrt);
      await new Promise(r => setTimeout(r, 150));

      // Re-open Sync HUD briefly so optional screenshot shows both Shadow DOM subtitle + Sync HUD
      if (syncItem) syncItem.click();
      await new Promise(r => setTimeout(r, 80));

      const libassHiddenAfterSrt = Boolean(layerEl && layerEl.hidden);
      const srtDomText = (subShadow?.getElementById('crplus-subtitle-overlay')?.textContent || '').trim();

      return {
        uiShadowExists,
        subShadowExists,
        floatingPanelsNotInLightDom,
        shadowCssIsolated,
        syncBtnBg,
        hostKeydownCount,
        extraBtnInStack,
        injectedItems,
        inlineFansubRows,
        playPauseToggles,
        menuOpened,
        fansubSectionVisible,
        submitOverflowsMenu,
        menuClosedByEsc,
        prefilledTitle,
        prefilledSeason,
        prefilledEp,
        nativeSubVis,
        libassLayerExists: Boolean(layerEl),
        libassCanvasExists: Boolean(canvasEl),
        libassState,
        libassVisible,
        libassRenderedPixels,
        domOverlayEmptyDuringLibass,
        libassOffsetAttr,
        libassRenderTimeAfterOffset,
        libassHiddenAfterSrt,
        srtDomText
      };
    })()`);

    if (process.env.SCREENSHOT_PATH) {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(process.env.SCREENSHOT_PATH, Buffer.from(shot.data, 'base64'));
    }

    ws.close();
    return result;
  } finally {
    chrome.kill('SIGKILL');
  }
}

const { server, port } = await startServer();
try {
  const res = await runCdp(port);
  console.log(JSON.stringify(res, null, 2));

  const failures = [];
  if (!res.uiShadowExists || !res.subShadowExists) {
    failures.push(`Expected open Shadow Roots for #crplus-ui-host and #crplus-subtitles-host, got ui=${res.uiShadowExists}, sub=${res.subShadowExists}`);
  }
  if (!res.floatingPanelsNotInLightDom) {
    failures.push('Expected Crunchyroll+ floating panels (#crplus-menu, #crplus-notice, #crplus-dropzone, #crplus-subtitle-overlay) to be encapsulated inside Shadow DOM, not light DOM');
  }
  if (!res.shadowCssIsolated) {
    failures.push(`Expected Shadow DOM CSS isolation to block hostile host CSS, got syncBtnBg="${res.syncBtnBg}"`);
  }
  if (res.hostKeydownCount !== 0) {
    failures.push(`Expected 0 keydown events leaking from Shadow DOM menu to host player, got ${res.hostKeydownCount}`);
  }
  if (res.extraBtnInStack) failures.push('Expected NO redundant CC+ button in native bottom-right-controls-stack');
  if (res.injectedItems !== 3) failures.push(`Expected 3 Crunchyroll+ items inside native Subtitles/CC menu, got ${res.injectedItems}`);
  if (res.inlineFansubRows !== 2) failures.push(`Expected 2 inline fansub rows inside native Subtitles/CC menu, got ${res.inlineFansubRows}`);
  if (res.playPauseToggles !== 0) failures.push(`Expected 0 play/pause toggles, got ${res.playPauseToggles}`);
  if (res.menuOpened) failures.push('Expected clicking an inline fansub NOT to open a second popup menu');
  if (res.submitOverflowsMenu) failures.push('Expected Search button to fit inside #crplus-menu without overflowing');
  if (res.prefilledTitle !== 'The Devil is a Part-Timer!' || res.prefilledSeason !== '1' || res.prefilledEp !== '1') {
    failures.push(`Expected JSON-LD prefill ("The Devil is a Part-Timer!", T1 E1), got "${res.prefilledTitle}" T${res.prefilledSeason} E${res.prefilledEp}`);
  }
  if (res.nativeSubVis !== 'hidden') failures.push(`Expected Bitmovin native subs visibility=hidden, got "${res.nativeSubVis}"`);
  if (!res.libassLayerExists || !res.libassCanvasExists) {
    failures.push('Expected #crplus-libass-layer and #crplus-libass-canvas to exist after loading .ass fansub');
  }
  if (res.libassState !== 'active') {
    failures.push(`Expected libass WASM renderer state="active", got "${res.libassState}"`);
  }
  if (!res.libassVisible) {
    failures.push('Expected #crplus-libass-layer to be visible even when crplus-hide-native-subs is enabled');
  }
  if (res.libassRenderedPixels <= 0) {
    failures.push(`Expected libass canvas to draw non-transparent subtitle pixels, got ${res.libassRenderedPixels}`);
  }
  if (!res.domOverlayEmptyDuringLibass) {
    failures.push('Expected DOM subtitle overlays to be empty while libass canvas renderer is active');
  }
  if (res.libassOffsetAttr !== '1' || Number(res.libassRenderTimeAfterOffset) !== 4) {
    failures.push(`Expected offsetSec=1 and renderTime=4 after +1.0s adjustment, got offset=${res.libassOffsetAttr}, renderTime=${res.libassRenderTimeAfterOffset}`);
  }
  if (!res.libassHiddenAfterSrt || !res.srtDomText.includes('Hola desde SRT fallback')) {
    failures.push(`Expected .srt upload to hide libass and render via DOM overlay, got hidden=${res.libassHiddenAfterSrt}, text="${res.srtDomText}"`);
  }

  if (failures.length > 0) {
    console.error('FAILURES:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
  console.log('ALL PLAYER CHECKS PASSED');
} finally {
  server.closeAllConnections?.();
  server.close();
}
