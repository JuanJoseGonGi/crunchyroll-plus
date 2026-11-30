// Crunchyroll+ Real MV3 E2E Runner (uses Chrome for Testing so --load-extension works natively)
// Usage:
//   node tests/e2e-live.mjs --local          # Real MV3 extension test (service worker, popup, storage, profiles)
//   node tests/e2e-live.mjs --login          # One-time visible login into .chrome-test-profile (with extension loaded)
//   node tests/e2e-live.mjs                  # Live Crunchyroll checks (/discover + /watch) using saved session
//   node tests/e2e-live.mjs --headed         # Same live checks in visible Chrome (avoids headless Cloudflare blocks)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const PROFILE_DIR = path.join(ROOT, '.chrome-test-profile');
const LOCAL_PROFILE_DIR = path.join(os.tmpdir(), 'crplus-local-mv3-test-profile');
const SHOTS_DIR = path.join(ROOT, 'tests', 'screenshots');

function resolveChromeBinary() {
  const cacheRoot = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
  if (fs.existsSync(cacheRoot)) {
    const versions = fs.readdirSync(cacheRoot).sort().reverse();
    for (const v of versions) {
      const candidates = [
        path.join(cacheRoot, v, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(cacheRoot, v, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }
  return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

const CHROME_BIN = resolveChromeBinary();
const args = process.argv.slice(2);
const isLocalMode = args.includes('--local');
const isLoginMode = args.includes('--login');
const isHeaded = args.includes('--headed');
const watchArgIdx = args.indexOf('--watch');
const customWatchUrl = watchArgIdx !== -1 ? args[watchArgIdx + 1] : null;

fs.mkdirSync(PROFILE_DIR, { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });

if (isLoginMode) {
  console.log(`Usando: ${CHROME_BIN}`);
  console.log('Abriendo Chrome for Testing con Crunchyroll+ ya cargada (--load-extension)...');
  console.log('1. Complete login on Crunchyroll and pick your profile.');
  console.log('2. Once on /discover, close the Chrome window to save the session.');
  const child = spawn(
    CHROME_BIN,
    [
      `--user-data-dir=${PROFILE_DIR}`,
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      '--no-first-run',
      '--no-default-browser-check',
      'https://www.crunchyroll.com/discover'
    ],
    { stdio: 'inherit' }
  );
  child.on('exit', (code) => {
    console.log(`Session saved to ${PROFILE_DIR} (exit ${code ?? 0}). Run: node tests/e2e-live.mjs --headed`);
  });
} else if (isLocalMode) {
  runLocalMv3ExtensionTests().catch((err) => {
    console.error('LOCAL MV3 E2E ERROR:', err.message);
    process.exit(1);
  });
} else {
  runLiveCrunchyrollE2E().catch((err) => {
    console.error('LIVE E2E ERROR:', err.message);
    process.exit(1);
  });
}

async function launchChromeWithExtension({ userDataDir, headless }) {
  const debugPort = 9555 + Math.floor(Math.random() * 400);
  const chromeArgs = [
    ...(headless ? ['--headless=new'] : []),
    `--user-data-dir=${userDataDir}`,
    `--disable-extensions-except=${ROOT}`,
    `--load-extension=${ROOT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1440,900',
    `--remote-debugging-port=${debugPort}`,
    'about:blank'
  ];

  const chrome = spawn(CHROME_BIN, chromeArgs, { stdio: 'ignore' });

  let targets = [];
  for (let i = 0; i < 60; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
      if (targets.some((t) => t.type === 'page')) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }

  const pageTarget = targets.find((t) => t.type === 'page');
  if (!pageTarget?.webSocketDebuggerUrl) {
    chrome.kill('SIGKILL');
    throw new Error('No se pudo conectar a Chrome DevTools Protocol');
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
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
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result.value;
  };

  const getTargets = async () => (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();

  const saveShot = async (filename) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const outPath = path.join(SHOTS_DIR, filename);
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
    return outPath;
  };

  const close = async () => {
    try { ws.close(); } catch {}
    chrome.kill('SIGTERM');
    await new Promise((r) => {
      const t = setTimeout(() => {
        try { chrome.kill('SIGKILL'); } catch {}
        r();
      }, 1500);
      chrome.once('exit', () => { clearTimeout(t); r(); });
    });
  };

  await send('Page.enable');
  return { send, evalJs, getTargets, saveShot, close };
}

async function runLocalMv3ExtensionTests() {
  fs.rmSync(LOCAL_PROFILE_DIR, { recursive: true, force: true });
  fs.mkdirSync(LOCAL_PROFILE_DIR, { recursive: true });

  const session = await launchChromeWithExtension({ userDataDir: LOCAL_PROFILE_DIR, headless: true });
  try {
    // Wait briefly for MV3 service worker to register
    let sw = null;
    for (let i = 0; i < 20; i++) {
      const list = await session.getTargets();
      sw = list.find((t) => (t.type === 'service_worker' || t.type === 'background_page') && /src\/background\.js/i.test(t.url || ''));
      if (sw) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!sw) {
      throw new Error('MV3 service worker src/background.js failed to register in Chrome for Testing');
    }

    const extId = new URL(sw.url).host;
    const popupUrl = `chrome-extension://${extId}/src/popup.html`;

    // 1. Open real popup page and verify settings persistence via real chrome.storage.local + background.js
    await session.send('Page.navigate', { url: popupUrl });
    await new Promise((r) => setTimeout(r, 500));

    const persistCheck = await session.evalJs(`(async () => {
      const dual = document.getElementById('dualSubtitles');
      dual.checked = true;
      dual.dispatchEvent(new Event('change', { bubbles: true }));

      const subdl = document.getElementById('subdlApiKey');
      subdl.value = 'test-key-123';
      subdl.dispatchEvent(new Event('change', { bubbles: true }));

      await new Promise(r => setTimeout(r, 200));
      return { dualChecked: dual.checked, saveStatus: document.getElementById('saveStatus').textContent };
    })()`);

    // Reload real popup and verify read-back
    await session.send('Page.reload');
    await new Promise((r) => setTimeout(r, 500));

    const readBack = await session.evalJs(`(() => ({
      dualAfterReload: document.getElementById('dualSubtitles').checked,
      subdlAfterReload: document.getElementById('subdlApiKey').value
    }))()`);

    // 2. Test per-profile isolation & 2-step Clear confirmation against real background.js
    const profileCheck = await session.evalJs(`(async () => {
      await chrome.runtime.sendMessage({ type: 'SET_ACTIVE_PROFILE', profile: { id: 'prof_a', name: 'ProfileA' } });
      await chrome.runtime.sendMessage({ type: 'ADD_DROPPED_ANIME', item: { id: 'G111', title: 'Anime Descartado 1' } });
      const p1List = await chrome.runtime.sendMessage({ type: 'GET_DROPPED_ANIME' });

      await chrome.runtime.sendMessage({ type: 'SET_ACTIVE_PROFILE', profile: { id: 'prof_b', name: 'ProfileB' } });
      const p2List = await chrome.runtime.sendMessage({ type: 'GET_DROPPED_ANIME' });

      await chrome.runtime.sendMessage({ type: 'SET_ACTIVE_PROFILE', profile: { id: 'prof_a', name: 'ProfileA' } });
      return {
        p1Count: Object.keys(p1List.droppedAnime || {}).length,
        p2Count: Object.keys(p2List.droppedAnime || {}).length
      };
    })()`);

    // Reload popup to verify UI shows profile badge + 1 dropped item + 2-click Clear confirmation
    await session.send('Page.reload');
    await new Promise((r) => setTimeout(r, 500));
    const popupShot = await session.saveShot('popup.png');

    const bridgeFields = await session.evalJs(`(() => {
      const content = document.querySelector('.content');
      if (content) content.scrollTop = content.scrollHeight;
      const url = document.getElementById('subdivxBridgeUrl');
      const token = document.getElementById('subdivxBridgeToken');
      return {
        hasUrl: Boolean(url),
        hasToken: Boolean(token),
        placeholder: url?.placeholder || null,
        visible: Boolean(url && url.getBoundingClientRect().height > 0)
      };
    })()`);
    const popupBridgeShot = await session.saveShot('popup-subdivx.png');

    const uiCheck = await session.evalJs(`(async () => {
      const badge = document.getElementById('activeProfileBadge').textContent.trim();
      document.getElementById('btn-tab-dropped').click();
      const countBefore = document.getElementById('dropped-count').textContent.trim();
      const clearBtn = document.getElementById('clearAllDropped');
      clearBtn.click(); // Step 1: should ask confirmation, NOT clear yet
      const step1Label = clearBtn.textContent.trim();
      const countAfterStep1 = document.getElementById('dropped-count').textContent.trim();
      clearBtn.click(); // Step 2: confirms clear
      await new Promise(r => setTimeout(r, 200));
      const countAfterStep2 = document.getElementById('dropped-count').textContent.trim();
      return { badge, countBefore, step1Label, countAfterStep1, countAfterStep2 };
    })()`);

    // 3. Optional Subdivx bridge. Run a loopback tunnel to the real bridge first:
    //    ssh -L 8787:100.65.153.64:8787 asgard
    //    SUBDIVX_BRIDGE_TOKEN=... node tests/e2e-live.mjs --local
    const subdivxBridgeUrl = (process.env.SUBDIVX_BRIDGE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
    const subdivxBridgeToken = process.env.SUBDIVX_BRIDGE_TOKEN || '';
    let subdivxCheck = { skipped: true, reason: 'bridge health check failed' };
    try {
      const health = await fetch(`${subdivxBridgeUrl}/health`).then((r) => (r.ok ? r.json() : null));
      if (health?.ok) {
        // Warm the Cloudflare session before the extension search. A cold bridge
        // can spend 20-40 s re-solving; the product's 8 s grace only applies once
        // another provider already has the exact episode.
        await fetch(`${subdivxBridgeUrl}/subtitles/search`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(subdivxBridgeToken ? { Authorization: `Bearer ${subdivxBridgeToken}` } : {})
          },
          body: JSON.stringify({ query: 'Sousou no Frieren', season: 1, episode: 1 })
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);

        subdivxCheck = await session.evalJs(`(async () => {
          await chrome.runtime.sendMessage({
            type: 'SAVE_SETTINGS',
            settings: {
              subdivxBridgeUrl: ${JSON.stringify(subdivxBridgeUrl)},
              subdivxBridgeToken: ${JSON.stringify(subdivxBridgeToken)}
            }
          });
          const search = await chrome.runtime.sendMessage({
            type: 'SEARCH_FANSUBS',
            query: 'Sousou no Frieren',
            season: 1,
            episode: 1
          });
          const item = (search?.subtitles || []).find((entry) => entry.provider === 'subdivx');
          if (!item) {
            return {
              ok: false,
              providerCounts: (search?.subtitles || []).reduce((acc, entry) => {
                acc[entry.provider] = (acc[entry.provider] || 0) + 1;
                return acc;
              }, {}),
              providers: search?.providers || [],
              warnings: search?.warnings || [],
              error: search?.error || null
            };
          }
          const download = await chrome.runtime.sendMessage({ type: 'DOWNLOAD_FANSUB', item });
          return {
            ok: Boolean(download?.ok && (download?.text || '').length > 100),
            item: { id: item.id, name: item.name, isPack: item.isPack, episode: item.episode },
            filename: download?.filename || null,
            textLength: (download?.text || '').length,
            health: ${JSON.stringify(health)}
          };
        })()`);
      }
    } catch (err) {
      subdivxCheck = { skipped: true, reason: err.message };
    }

    console.log(
      JSON.stringify(
        {
          chromeBinary: CHROME_BIN,
          serviceWorker: sw.url,
          persistCheck,
          readBack,
          profileCheck,
          uiCheck,
          popupShot,
          popupBridgeShot,
          bridgeFields,
          subdivxCheck
        },
        null,
        2
      )
    );

    const failures = [];
    if (!readBack.dualAfterReload || readBack.subdlAfterReload !== 'test-key-123') {
      failures.push(`Settings read-back failed: ${JSON.stringify(readBack)}`);
    }
    if (profileCheck.p1Count !== 1 || profileCheck.p2Count !== 0) {
      failures.push(`Profile isolation failed: ${JSON.stringify(profileCheck)}`);
    }
    if (uiCheck.badge !== 'ProfileA' || uiCheck.countBefore !== '1' || uiCheck.step1Label !== 'Confirm?' || uiCheck.countAfterStep1 !== '1' || uiCheck.countAfterStep2 !== '0') {
      failures.push(`Popup UI / 2-step clear failed: ${JSON.stringify(uiCheck)}`);
    }
    if (!bridgeFields.hasUrl || !bridgeFields.hasToken || !bridgeFields.visible) {
      failures.push(`Subdivx bridge fields missing from the popup: ${JSON.stringify(bridgeFields)}`);
    }
    if (subdivxCheck.skipped) {
      console.log(`SUBDIVX SKIPPED: ${subdivxCheck.reason}`);
    } else if (!subdivxCheck.ok) {
      failures.push(`Subdivx bridge search/download failed: ${JSON.stringify(subdivxCheck)}`);
    }

    if (failures.length > 0) {
      console.error('LOCAL MV3 FAILURES:\n - ' + failures.join('\n - '));
      process.exit(1);
    }
    console.log('ALL REAL MV3 EXTENSION TESTS PASSED');
  } finally {
    await session.close();
    fs.rmSync(LOCAL_PROFILE_DIR, { recursive: true, force: true });
  }
}

async function runLiveCrunchyrollE2E() {
  const session = await launchChromeWithExtension({ userDataDir: PROFILE_DIR, headless: !isHeaded });
  try {
    await session.send('Page.navigate', { url: 'https://www.crunchyroll.com/discover' });
    await new Promise((r) => setTimeout(r, 5000));

    const targets = await session.getTargets();
    const activeSw = targets.find(
      (t) => (t.type === 'service_worker' || t.type === 'background_page') && /src\/background\.js/i.test(t.url || '')
    );

    const discoverState = await session.evalJs(`(() => {
      const url = location.href;
      const bodyText = (document.body?.innerText || '').slice(0, 1200);
      const isCloudflare = /performing security verification|cloudflare|verify you are human/i.test(bodyText);
      const hasAuthHeader = Boolean(
        document.querySelector('[data-t="header-tile"] img[alt="User Avatar"], .erc-authenticated-user-menu-old, [class*="authenticated-user-menu"]')
      );
      const isLoggedOut = !hasAuthHeader;
      const isProfilePicker = /who'?s going on an adventure|qui[eé]n se va de aventura/i.test(bodyText);
      const cards = Array.from(document.querySelectorAll('[data-crplus-card="1"]'));
      const duplicatedBadges = cards.filter((c) => c.querySelectorAll('.crplus-badge-wrap').length > 1).length;
      const pill = document.getElementById('crplus-fb-pill');
      const bar = document.getElementById('crplus-filter-bar');
      const pillRect = pill ? pill.getBoundingClientRect() : null;
      const firstWatchLink = document.querySelector('a[href*="/watch/"]')?.href || null;
      return {
        url,
        isCloudflare,
        isLoggedOut,
        isProfilePicker,
        decoratedCards: cards.length,
        duplicatedBadges,
        filterBarVisible: bar ? getComputedStyle(bar).display !== 'none' : false,
        pillHeight: pillRect ? Math.round(pillRect.height) : 0,
        firstWatchLink
      };
    })()`);

    const discoverShot = await session.saveShot('discover.png');
    console.log(JSON.stringify({ chromeBinary: CHROME_BIN, serviceWorker: activeSw?.url || null, discoverState, discoverShot }, null, 2));

    if (discoverState.isCloudflare) {
      console.log('BLOCKED_CLOUDFLARE: corre en ventana visible con `node tests/e2e-live.mjs --login` o `--headed`.');
      process.exit(3);
    }
    if (discoverState.isLoggedOut || discoverState.isProfilePicker) {
      console.log('AUTH_REQUIRED: sign in once with: node tests/e2e-live.mjs --login');
      process.exit(2);
    }

    const failures = [];
    if (discoverState.decoratedCards === 0) failures.push('No se detectaron tarjetas decoradas en /discover');
    if (discoverState.duplicatedBadges > 0) failures.push(`Hay ${discoverState.duplicatedBadges} tarjetas con badges duplicados`);
    if (!discoverState.filterBarVisible || discoverState.pillHeight > 40) {
      failures.push(`Invalid filter pill: visible=${discoverState.filterBarVisible}, height=${discoverState.pillHeight}`);
    }

    const watchUrl = customWatchUrl || discoverState.firstWatchLink;
    if (watchUrl) {
      await session.send('Page.navigate', { url: watchUrl });
      await new Promise((r) => setTimeout(r, 5000));
      const watchState = await session.evalJs(`(async () => {
        const fb = document.getElementById('crplus-filter-bar');
        const filterBarDisplayOnWatch = fb ? getComputedStyle(fb).display : 'none';
        const ccBtn = document.querySelector('[data-testid="track-selection-button"]');
        const stack = document.querySelector('[data-testid="bottom-right-controls-stack"]');
        const extraBtn = Boolean(stack && stack.querySelector('#crplus-launcher'));
        if (ccBtn) ccBtn.click();
        await new Promise(r => setTimeout(r, 700));
        const injectedItems = document.querySelectorAll('[data-crplus-item]').length;
        const fansubContainer = document.querySelector('.crplus-native-fansubs');
        const inlineFansubRows = document.querySelectorAll('[data-crplus-fansub-id]').length;
        const statusText = fansubContainer?.querySelector('.crplus-native-status')?.textContent || null;
        return {
          url: location.href,
          filterBarDisplayOnWatch,
          hasNativeCcBtn: Boolean(ccBtn),
          extraBtnInStack: extraBtn,
          injectedItems,
          hasFansubContainer: Boolean(fansubContainer),
          inlineFansubRows,
          statusText
        };
      })()`);
      const watchShot = await session.saveShot('watch.png');
      console.log(JSON.stringify({ watchState, watchShot }, null, 2));
      if (watchState.filterBarDisplayOnWatch !== 'none') failures.push(`Filter bar leaked on /watch: display=${watchState.filterBarDisplayOnWatch}`);
      if (!watchState.hasNativeCcBtn) failures.push('Missing [data-testid="track-selection-button"] on /watch');
      if (watchState.extraBtnInStack) failures.push('Unexpected extra #crplus-launcher button in native bar');
      if (watchState.injectedItems !== 3) failures.push(`Expected 3 injected items in Subtitles/CC, got ${watchState.injectedItems}`);
      if (!watchState.hasFansubContainer) failures.push('Missing inline .crplus-native-fansubs container inside Subtitles/CC');
    }

    if (failures.length > 0) {
      console.error('LIVE E2E FAILURES:\n - ' + failures.join('\n - '));
      process.exit(1);
    }
    console.log('ALL LIVE E2E CHECKS PASSED');
  } finally {
    await session.close();
  }
}
