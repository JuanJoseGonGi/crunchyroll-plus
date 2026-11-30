// Subdivx client: runs on subdivx.com itself and does the work the hosted
// bridge used to do from a Camoufox browser.
//
// Why this exists: a service worker cannot pass Cloudflare Turnstile (no DOM),
// but a content script on a real subdivx.com tab uses the same page context
// Subdivx's own frontend uses. Measured in a real browser: search 780 ms,
// download 462 ms for a 1.29 MB pack.

(() => {
  if (window.top !== window) return;

  const MIN_SEARCH_INTERVAL_MS = 5000;
  let lastSearchAt = 0;
  let modulesPromise = null;

  function loadModules() {
    modulesPromise ??= Promise.all([
      import(chrome.runtime.getURL('src/subdivx-protocol.js')),
      import(chrome.runtime.getURL('src/subdivx-zip.js'))
    ]).then(([protocol, zip]) => ({ protocol, zip }));
    return modulesPromise;
  }

  function pageIsChallenged(html = '') {
    const haystack = `${document.title || ''} ${(document.body?.innerText || '').slice(0, 400)} ${html}`;
    return /just a moment|un momento|security verification|verificaci[oó]n de seguridad|verificando/i.test(haystack);
  }

  async function readHome() {
    const response = await fetch('/', { credentials: 'include' });
    return response.text();
  }

  async function search({ query, season, episode }) {
    const { protocol } = await loadModules();
    const wait = MIN_SEARCH_INTERVAL_MS - (Date.now() - lastSearchAt);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastSearchAt = Date.now();

    const home = await readHome();
    if (protocol.isChallengeHtml(home) || pageIsChallenged()) {
      return { ok: false, challenged: true, error: 'subdivx_challenge' };
    }

    const version = protocol.parseVersionFromHtml(home);
    if (!version) return { ok: false, error: 'version_suffix_not_found' };

    let token = '';
    try {
      const tokenResponse = await fetch('/inc/gt.php?gt=1', {
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      });
      token = (await tokenResponse.json())?.token || '';
    } catch (err) {
      return { ok: false, error: `token_failed: ${err}` };
    }
    if (!token) return { ok: false, error: 'token_missing' };

    const response = await fetch('/inc/ajax.php', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: protocol.buildSearchBody({ version, query, token })
    });

    const text = await response.text();
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      return { ok: false, challenged: protocol.isChallengeHtml(text), error: 'invalid_json' };
    }

    const items = protocol.mapSearchItems(payload?.aaData);
    const message = payload?.mensaje || null;
    if (!items.length && message) {
      return { ok: false, code: 'rate_limited', error: String(message) };
    }

    return {
      ok: true,
      version,
      items: protocol.rankItems(items, season ?? null, episode ?? null, query).slice(0, 20)
    };
  }

  async function fetchZip(id) {
    const response = await fetch(`/descargar.php?f=1&id=${encodeURIComponent(id)}`, {
      credentials: 'include'
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, bytes };
  }

  async function download({ id, season, episode }) {
    const { zip } = await loadModules();

    let attempt = await fetchZip(id);
    // For a moment right after the challenge clears, Subdivx can answer the ZIP
    // request with an HTML page instead of the archive. One short retry keeps the
    // user's very first download working.
    if (attempt.status !== 200 || !zip.isZip(attempt.bytes)) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      attempt = await fetchZip(id);
    }

    if (attempt.status !== 200) {
      return { ok: false, challenged: pageIsChallenged(), error: `download_failed: HTTP ${attempt.status}` };
    }
    if (!attempt.bytes.length) {
      return { ok: false, challenged: pageIsChallenged(), error: 'empty_response' };
    }
    if (zip.isRar(attempt.bytes)) {
      return { ok: false, error: 'RAR archives are not supported' };
    }
    if (!zip.isZip(attempt.bytes)) {
      return { ok: false, challenged: pageIsChallenged(), error: 'download_not_a_zip' };
    }

    try {
      const result = await zip.extractSubtitle(attempt.bytes, {
        season: season ?? null,
        episode: episode ?? null
      });
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  async function state() {
    const challenged = pageIsChallenged();
    return { ok: true, ready: !challenged, challenged, url: location.origin };
  }

  const handlers = {
    SUBDIVX_STATE: state,
    SUBDIVX_SEARCH: search,
    SUBDIVX_DOWNLOAD: download
  };

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    const handler = handlers[message?.type];
    if (!handler) return false;
    handler(message)
      .then(respond)
      .catch((err) => respond({ ok: false, error: String(err?.message || err) }));
    return true;
  });

  // Tell the worker this tab is ready, so it does not have to poll blindly.
  try {
    chrome.runtime.sendMessage({ type: 'SUBDIVX_TAB_READY', challenged: pageIsChallenged() }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    /* the worker may not be listening yet */
  }
})();
