// Real Chromium (CDP) automated proof harness for Crunchyroll+ catalog UI
// Zero npm dependencies: uses Node 24 built-in http + WebSocket + local Google Chrome.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const TEST_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Crunchyroll DOM Fixture</title>
  <link rel="stylesheet" href="/src/styles/catalog.css" />
  <style>
    body { margin: 0; padding: 24px; background: #000; color: #fff; font-family: sans-serif; }
    .carousel-scroller { display: flex; gap: 16px; }
    .carousel-scroller__card { width: 200px; flex: 0 0 200px; }
    .browse-card { display: flex; flex-direction: column; gap: 8px; }
    .browse-card__poster-wrapper { width: 200px; height: 280px; background: #222; position: relative; }
    .browse-card__poster-wrapper img { width: 100%; height: 100%; display: block; }
    .browse-card__body { display: flex; flex-direction: column; gap: 4px; }
    .browse-card__title { font-size: 14px; }
    .playable-card { width: 280px; display: flex; flex-direction: column; gap: 6px; }
    .playable-card__thumbnail { width: 280px; height: 158px; background: #222; position: relative; }
    .playable-card__thumbnail img { width: 100%; height: 100%; display: block; }
    .playable-card__body { display: flex; flex-direction: column; gap: 4px; }
    .playable-card__show-title { font-size: 11px; text-transform: uppercase; color: #aaa; }
    .playable-card__title { font-size: 14px; font-weight: bold; }
  </style>
  <script>
    // Minimal chrome extension API shim for automated browser testing
    window.__CRPLUS_TEST_RATING_QUERIES__ = [];
    const store = {
      settings: {
        showFilterBar: true,
        showRatingBadges: true,
        hideDroppedInCatalog: true,
        defaultMinRating: 0,
        syncDeleteWithCrunchyroll: false
      },
      activeProfile: { id: 'p1', name: 'TestProfile' },
      droppedAnimeByProfile: { p1: {} }
    };
    window.chrome = {
      storage: {
        local: {
          get: async () => store,
          set: async (obj) => Object.assign(store, obj)
        },
        onChanged: { addListener: () => {} }
      },
      runtime: {
        sendMessage: (msg, cb) => {
          let resp = { ok: true };
          if (msg.type === 'GET_SETTINGS') resp = { ok: true, settings: store.settings };
          else if (msg.type === 'GET_DROPPED_ANIME') resp = { ok: true, activeProfile: store.activeProfile, droppedAnime: store.droppedAnimeByProfile.p1 };
          else if (msg.type === 'GET_ANIME_RATING') {
            window.__CRPLUS_TEST_RATING_QUERIES__.push(msg.title);
            const scores = {
              'THE IDOLM@STER SHINY COLORS': 7.5,
              'Frieren: Beyond Journey\\'s End': 9.1,
              'Love Live! Nijigasaki High School Idol Club': 7.3,
              'THE DEVIL IS A PART-TIMER!': 7.6,
              'Solo Leveling': 8.7
            };
            resp = { ok: true, rating: scores[msg.title] ? { score: scores[msg.title] } : null };
          } else if (msg.type === 'ADD_DROPPED_ANIME') {
            const k = msg.item.id || msg.item.title.toLowerCase();
            store.droppedAnimeByProfile.p1[k] = { key: k, ...msg.item };
            resp = { ok: true, droppedAnime: store.droppedAnimeByProfile.p1 };
          }
          if (cb) cb(resp);
          return Promise.resolve(resp);
        }
      }
    };
  </script>
</head>
<body>
  <section id="profile-picker" data-t="profile-selection" style="display:none">
    <h1>Who's going on an adventure?</h1>
  </section>

  <main id="catalog-root">
    <h2>Top Picks for You</h2>
    <div class="carousel-scroller" id="top-picks">
      <!-- Card 1 -->
      <div class="carousel-scroller__card" id="slot-1">
        <div class="browse-card" data-t="browse-card">
          <div class="browse-card__poster-wrapper">
            <a href="/series/G111/idolmaster-shiny-colors">
              <figure><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Idolmaster" /></figure>
            </a>
          </div>
          <div class="browse-card__body">
            <h4 class="browse-card__title">
              <a href="/series/G111/idolmaster-shiny-colors">THE IDOLM@STER SHINY COLORS</a>
            </h4>
          </div>
        </div>
      </div>

      <!-- Card 2 (middle card to be hidden/dropped) -->
      <div class="carousel-scroller__card" id="slot-2">
        <div class="browse-card" data-t="browse-card">
          <div class="browse-card__poster-wrapper">
            <a href="/series/G222/frieren">
              <figure><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Frieren" /></figure>
            </a>
          </div>
          <div class="browse-card__body">
            <h4 class="browse-card__title">
              <a href="/series/G222/frieren">Frieren: Beyond Journey's End</a>
            </h4>
          </div>
        </div>
      </div>

      <!-- Card 3 -->
      <div class="carousel-scroller__card" id="slot-3">
        <div class="browse-card" data-t="browse-card">
          <div class="browse-card__poster-wrapper">
            <a href="/series/G333/nijigasaki">
              <figure><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Nijigasaki" /></figure>
            </a>
          </div>
          <div class="browse-card__body">
            <h4 class="browse-card__title">
              <a href="/series/G333/nijigasaki">Love Live! Nijigasaki High School Idol Club</a>
            </h4>
          </div>
        </div>
      </div>
    </div>

    <h2>Discover (CSS Modules, no data-t)</h2>
    <div class="carousel-scroller" id="discover-row">
      <div class="carousel-scroller__card" id="discover-slot-1">
        <div class="browse-card--esd23">
          <div class="browse-card__poster-wrapper--p1">
            <a href="/series/G555/solo-leveling">
              <figure><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Solo Leveling" /></figure>
            </a>
          </div>
          <div class="browse-card__body--b2">
            <h4 class="browse-card__title--t3">
              <a href="/series/G555/solo-leveling">Solo Leveling</a>
            </h4>
          </div>
        </div>
      </div>
    </div>

    <h2>Continue Watching</h2>
    <div class="carousel-scroller" id="continue-watching">
      <div class="carousel-scroller__card" id="cw-slot-1">
        <div class="playable-card" data-t="playable-card">
          <div class="playable-card__thumbnail">
            <a href="/watch/G999/the-devil-arrives-in-sasazuka">
              <figure><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Devil" /></figure>
            </a>
          </div>
          <div class="playable-card__body">
            <div class="playable-card__show-title">
              <a href="/series/G444/the-devil-is-a-part-timer" data-t="show-title">THE DEVIL IS A PART-TIMER!</a>
            </div>
            <h4 class="playable-card__title">
              <a href="/watch/G999/the-devil-arrives-in-sasazuka">S1 E1 - The Devil Arrives in Sasazuka</a>
            </h4>
          </div>
        </div>
      </div>
    </div>
  </main>

  <script src="/src/i18n.js"></script>
  <script src="/src/content-catalog.js"></script>
</body>
</html>`;

async function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/' || req.url.startsWith('/?')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(TEST_HTML);
        return;
      }
      const filePath = path.join(ROOT, req.url.split('?')[0]);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        const ct = ext === '.css' ? 'text/css' : ext === '.js' ? 'application/javascript' : 'text/plain';
        res.writeHead(200, { 'Content-Type': ct });
        res.end(fs.readFileSync(filePath));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function runCdpChecks(port) {
  const debugPort = 9333 + Math.floor(Math.random() * 500);
  const chrome = spawn(CHROME_BIN, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--remote-debugging-port=${debugPort}`,
    '--window-size=1280,900',
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    // Wait for CDP HTTP endpoint
    let targetWs = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
        const page = list.find((t) => t.type === 'page');
        if (page?.webSocketDebuggerUrl) {
          targetWs = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // retry
      }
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
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
      return r.result.value;
    };

    await send('Page.enable');
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 900));

    // Inject Crunchyroll API metadata message to populate Sub ES / Sin ES badges
    await evalJs(`
      window.postMessage({
        source: 'CRPLUS_HOOK',
        type: 'CATALOG_META',
        payload: {
          items: [
            { id: 'G111', seriesId: 'G111', title: 'THE IDOLM@STER SHINY COLORS', hasSpanishSubs: true },
            { id: 'G222', seriesId: 'G222', title: "Frieren: Beyond Journey's End", hasSpanishSubs: true },
            { id: 'G333', seriesId: 'G333', title: 'Love Live! Nijigasaki High School Idol Club', hasSpanishSubs: true },
            { id: 'G555', seriesId: 'G555', title: 'Solo Leveling', hasSpanishSubs: true },
            { id: 'G999', seriesId: 'G444', title: 'THE DEVIL IS A PART-TIMER!', hasSpanishSubs: false }
          ]
        }
      }, '*');
      new Promise(r => setTimeout(r, 400));
    `);

    const report = await evalJs(`(() => {
      const slot1Badges = document.querySelectorAll('#slot-1 .crplus-badge-wrap').length;
      const slot1TitleBadges = document.querySelectorAll('#slot-1 .browse-card__body .crplus-badge-wrap').length;
      const slot1DropBtns = document.querySelectorAll('#slot-1 .crplus-drop-btn').length;
      const cwBadges = document.querySelectorAll('#cw-slot-1 .crplus-badge-wrap').length;
      const cwBodyBadges = document.querySelectorAll('#cw-slot-1 .playable-card__body .crplus-badge-wrap').length;
      const cwScoreText = document.querySelector('#cw-slot-1 .crplus-badge-wrap')?.textContent || '';
      const discoverBadges = document.querySelectorAll('#discover-slot-1 .crplus-badge-wrap').length;
      const discoverBodyBadges = document.querySelectorAll('#discover-slot-1 [class*="browse-card__body"] .crplus-badge-wrap').length;
      const discoverScoreText = document.querySelector('#discover-slot-1 .crplus-badge-wrap')?.textContent || '';
      const ratingQueries = window.__CRPLUS_TEST_RATING_QUERIES__;
      return { slot1Badges, slot1TitleBadges, slot1DropBtns, cwBadges, cwBodyBadges, cwScoreText, discoverBadges, discoverBodyBadges, discoverScoreText, ratingQueries };
    })()`);

    // Now click the drop button on middle card (#slot-2) and measure gap between #slot-1 and #slot-3
    const gapReport = await evalJs(`(async () => {
      const btn = document.querySelector('#slot-2 .crplus-drop-btn');
      if (btn) btn.click();
      await new Promise(r => setTimeout(r, 250));
      const r1 = document.querySelector('#slot-1').getBoundingClientRect();
      const r2 = document.querySelector('#slot-2').getBoundingClientRect();
      const r3 = document.querySelector('#slot-3').getBoundingClientRect();
      return {
        slot2Width: Math.round(r2.width),
        gapBetween1And3: Math.round(r3.left - r1.right)
      };
    })()`);

    // Check compact 1-line filter pill UX: default collapsed, active summary, Escape focus return, Reset
    const pillReport = await evalJs(`(async () => {
      const pill = document.getElementById('crplus-fb-pill');
      const panel = document.getElementById('crplus-fb-panel');
      const initialRect = pill.getBoundingClientRect();
      const initialText = pill.querySelector('#crplus-fb-summary').textContent.trim();
      const initialPanelHidden = panel.hidden;

      // Click pill to open
      pill.click();
      const openedPanelHidden = panel.hidden;

      // Apply minRating=7.5 and Solo Sub ES
      const rating = document.getElementById('crplus-fb-rating');
      rating.value = '7.5';
      rating.dispatchEvent(new Event('input', { bubbles: true }));
      const es = document.getElementById('crplus-fb-es');
      es.checked = true;
      es.dispatchEvent(new Event('change', { bubbles: true }));

      // Press Escape to close and verify focus returns to pill
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const closedByEsc = panel.hidden;
      const focusReturnedToPill = document.activeElement === pill;
      const activeSummary = pill.querySelector('#crplus-fb-summary').textContent.trim();
      const activeRect = pill.getBoundingClientRect();

      // Reopen and click Reset
      pill.click();
      document.getElementById('crplus-fb-reset').click();
      const afterResetSummary = pill.querySelector('#crplus-fb-summary').textContent.trim();
      const afterResetRating = document.getElementById('crplus-fb-rating').value;
      const afterResetEs = document.getElementById('crplus-fb-es').checked;
      document.getElementById('crplus-fb-close').click();

      return {
        initialHeight: Math.round(initialRect.height),
        initialText,
        initialPanelHidden,
        openedPanelHidden,
        closedByEsc,
        focusReturnedToPill,
        activeSummary,
        activeHeight: Math.round(activeRect.height),
        afterResetSummary,
        afterResetRating,
        afterResetEs
      };
    })()`);

    // Check profile picker visibility rule
    const pickerReport = await evalJs(`(async () => {
      document.getElementById('profile-picker').style.display = 'block';
      document.getElementById('catalog-root').style.display = 'none';
      await new Promise(r => setTimeout(r, 400));
      const bar = document.getElementById('crplus-filter-bar');
      return {
        filterBarDisplayOnPicker: bar ? getComputedStyle(bar).display : 'missing'
      };
    })()`);

    ws.close();
    return { report, gapReport, pillReport, pickerReport };
  } finally {
    chrome.kill('SIGKILL');
  }
}

const { server, port } = await startServer();
try {
  const result = await runCdpChecks(port);
  console.log(JSON.stringify(result, null, 2));

  const failures = [];
  if (result.report.slot1Badges !== 1) failures.push(`Expected 1 badge-wrap in #slot-1, got ${result.report.slot1Badges}`);
  if (result.report.slot1TitleBadges !== 0) failures.push(`Expected 0 badges inside .browse-card__body, got ${result.report.slot1TitleBadges}`);
  if (result.report.cwBadges !== 1) failures.push(`Expected 1 badge-wrap in Continue Watching card, got ${result.report.cwBadges}`);
  if (result.report.cwBodyBadges !== 0) failures.push(`Expected 0 badges inside .playable-card__body, got ${result.report.cwBodyBadges}`);
  if (result.report.discoverBadges !== 1 || result.report.discoverBodyBadges !== 0 || !result.report.discoverScoreText.includes('8.7')) {
    failures.push(`Expected Discover card (no data-t) to have 1 poster badge with 8.7 and 0 body badges, got badges=${result.report.discoverBadges}, body=${result.report.discoverBodyBadges}, text="${result.report.discoverScoreText}"`);
  }
  if (!result.report.cwScoreText.includes('7.6')) failures.push(`Expected Continue Watching score 7.6 (series title lookup), got "${result.report.cwScoreText}" (queries: ${JSON.stringify(result.report.ratingQueries)})`);
  if (result.gapReport.slot2Width !== 0 || result.gapReport.gapBetween1And3 > 20) {
    failures.push(`Expected collapsed slot-2 (width 0) and gap ~16px, got width=${result.gapReport.slot2Width}, gap=${result.gapReport.gapBetween1And3}px`);
  }
  if (result.pillReport.initialHeight > 40 || result.pillReport.initialText !== 'Filters' || !result.pillReport.initialPanelHidden) {
    failures.push(`Expected compact default pill (<=40px, "Filters", collapsed), got ${JSON.stringify(result.pillReport)}`);
  }
  if (result.pillReport.openedPanelHidden || !result.pillReport.closedByEsc || !result.pillReport.focusReturnedToPill) {
    failures.push(`Expected pill click open + Escape close with focus return, got ${JSON.stringify(result.pillReport)}`);
  }
  if (result.pillReport.activeSummary !== 'Filters · ★ 7.5+ · Sub ES' || result.pillReport.activeHeight > 40) {
    failures.push(`Expected 1-line active summary "Filters · ★ 7.5+ · Sub ES", got "${result.pillReport.activeSummary}" (h=${result.pillReport.activeHeight})`);
  }
  if (result.pillReport.afterResetSummary !== 'Filters' || result.pillReport.afterResetRating !== '0' || result.pillReport.afterResetEs) {
    failures.push(`Expected Reset to clear filters, got ${JSON.stringify(result.pillReport)}`);
  }
  if (result.pickerReport.filterBarDisplayOnPicker !== 'none') {
    failures.push(`Expected filter bar display=none on profile picker, got ${result.pickerReport.filterBarDisplayOnPicker}`);
  }

  if (failures.length > 0) {
    console.error('FAILURES:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
  console.log('ALL BROWSER CHECKS PASSED');
} finally {
  server.close();
}
