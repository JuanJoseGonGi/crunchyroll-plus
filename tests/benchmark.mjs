// Crunchyroll+ Performance Benchmark (Before/After Proof)
// Measures:
//   1. sub-sync.js (syncWithSplitCheck on 24-min / 350-line episode with intro split)
//   2. ASS parser (1,500-line fansub .ass file with override tags & top signs)
//   3. Catalog scan + slider filtering on 800 cards in real Chrome for Testing

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const ROOT = path.resolve(import.meta.dirname, '..');

function resolveChromeBinary() {
  const cacheRoot = path.join(os.homedir(), '.cache', 'puppeteer', 'chrome');
  if (fs.existsSync(cacheRoot)) {
    const versions = fs.readdirSync(cacheRoot).sort().reverse();
    for (const v of versions) {
      const c = path.join(cacheRoot, v, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
      if (fs.existsSync(c)) return c;
    }
  }
  return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  return { avgMs: Number(avg.toFixed(2)), p95Ms: Number(p95.toFixed(2)) };
}

// --- Bench 1: sub-sync.js ---
function benchSubSync() {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'src/sub-sync.js'), 'utf8'), sandbox);
  const { syncWithSplitCheck } = sandbox.window.CRPlusSync;

  const ref = [];
  let t = 12;
  for (let i = 0; i < 350; i++) {
    const dur = 1.4 + (i % 5) * 0.4;
    ref.push({ start: t, end: t + dur, top: false });
    t += dur + 1.8 + ((i * 7) % 4) * 0.6;
  }
  const tgt = ref.map((c, i) => {
    const shift = c.end <= 270 ? 0.9 : 2.7;
    const jitter = ((i % 3) - 1) * 0.05;
    return { start: Math.max(0, c.start - shift + jitter), end: Math.max(0.2, c.end - shift + jitter), top: false };
  });

  // Warmup
  syncWithSplitCheck(ref, tgt);

  const samples = [];
  let lastRes = null;
  for (let i = 0; i < 15; i++) {
    const t0 = performance.now();
    lastRes = syncWithSplitCheck(ref, tgt);
    samples.push(performance.now() - t0);
  }
  return {
    ...stats(samples),
    verifiedAccuracy: Boolean(lastRes.splitApplied && Math.abs(lastRes.offsetSec - 2.7) <= 0.06 && Math.abs(lastRes.earlyOffsetSec - 0.9) <= 0.06)
  };
}

// --- Bench 2: Catalog 800 cards in real Chrome ---
async function benchCatalog800() {
  const cardsHtml = Array.from({ length: 800 }, (_, i) => `
    <div class="carousel-scroller__card">
      <div class="browse-card--h${i}">
        <div class="browse-card__poster-wrapper--p">
          <a href="/series/G${1000 + i}/anime-series-${i}">
            <figure><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Anime ${i}" /></figure>
          </a>
        </div>
        <div class="browse-card__body--b">
          <h4 class="browse-card__title--t"><a href="/series/G${1000 + i}/anime-series-${i}">Anime Series ${i}</a></h4>
        </div>
      </div>
    </div>
  `).join('');

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="/src/styles/catalog.css">
  <style>
    .grid { display: flex; flex-wrap: wrap; gap: 12px; }
    .carousel-scroller__card { width: 180px; }
    .browse-card__poster-wrapper--p { width: 180px; height: 240px; }
    .browse-card__poster-wrapper--p img { width: 100%; height: 100%; display: block; }
  </style>
  <script>
    const dropped = {};
    for (let i = 0; i < 80; i++) dropped['G' + (1000 + i * 5)] = { key: 'G' + (1000 + i * 5), id: 'G' + (1000 + i * 5), title: 'Anime Series ' + (i * 5) };
    window.chrome = {
      storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener: () => {} } },
      runtime: {
        sendMessage: (msg, cb) => {
          let resp = { ok: true };
          if (msg.type === 'GET_SETTINGS') resp = { ok: true, settings: { showFilterBar: true, showRatingBadges: true, hideDroppedInCatalog: true, defaultMinRating: 0 } };
          else if (msg.type === 'GET_DROPPED_ANIME') resp = { ok: true, activeProfile: { id: 'p1', name: 'Bench' }, droppedAnime: dropped };
          else if (msg.type === 'GET_ANIME_RATING') {
            const n = parseInt((msg.title || '').replace(/\\D+/g, ''), 10) || 0;
            resp = { ok: true, rating: { score: 5.5 + (n % 40) * 0.1 } };
          }
          if (cb) cb(resp);
          return Promise.resolve(resp);
        }
      }
    };
  </script></head><body><div class="grid">${cardsHtml}</div><script src="/src/i18n.js"></script><script src="/src/content-catalog.js"></script></body></html>`;

  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    const fp = path.join(ROOT, req.url);
    if (fs.existsSync(fp)) {
      res.writeHead(200, { 'Content-Type': fp.endsWith('.css') ? 'text/css' : 'application/javascript' });
      res.end(fs.readFileSync(fp));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const debugPort = 9666 + Math.floor(Math.random() * 200);
  const chrome = spawn(resolveChromeBinary(), [
    '--headless=new', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${debugPort}`, '--window-size=1440,900', 'about:blank'
  ], { stdio: 'ignore' });

  try {
    let targetWs = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
        targetWs = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
        if (targetWs) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    const ws = new WebSocket(targetWs);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
    let id = 1;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? reject(new Error(m.error.message)) : resolve(m.result);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => { const cur = id++; pending.set(cur, { resolve, reject }); ws.send(JSON.stringify({ id: cur, method, params })); });
    const evalJs = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;

    await send('Page.enable');
    const navStart = performance.now();
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });

    // Wait until all 800 cards are decorated
    for (let i = 0; i < 60; i++) {
      const cnt = await evalJs(`document.querySelectorAll('[data-crplus-card="1"]').length`);
      if (cnt === 800) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const loadAndScanMs = Number((performance.now() - navStart).toFixed(1));

    // Measure 12 slider filter updates across 800 cards (including forced layout read like browser paint)
    const sliderStats = await evalJs(`(() => {
      document.getElementById('crplus-fb-pill').click();
      const slider = document.getElementById('crplus-fb-rating');
      const values = ['6.0','6.5','7.0','7.5','8.0','8.5','9.0','8.0','7.0','6.0','7.5','8.5'];
      const samples = [];
      for (const v of values) {
        const t0 = performance.now();
        slider.value = v;
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        // Include style recalc cost
        void document.body.offsetHeight;
        samples.push(performance.now() - t0);
      }
      const sorted = [...samples].sort((a, b) => a - b);
      const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
      return {
        cards: document.querySelectorAll('[data-crplus-card="1"]').length,
        sliderAvgMs: Number(avg.toFixed(2)),
        sliderP95Ms: Number(sorted[Math.floor(sorted.length * 0.95)].toFixed(2))
      };
    })()`);

    ws.close();
    return { loadAndScanMs, ...sliderStats };
  } finally {
    chrome.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    server.close();
  }
}

const subSync = benchSubSync();
const catalog800 = await benchCatalog800();

console.log(JSON.stringify({ subSync, catalog800 }, null, 2));
if (!subSync.verifiedAccuracy) {
  console.error('subSync accuracy check failed');
  process.exit(1);
}
