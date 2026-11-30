# Research: How can Crunchyroll+ add AnimeTosho and Subdivx as fansub sources, given Cloudflare?

- date: 2026-11-30
- commit: 4a3c67c
- branch: main
- status: reviewed

## Question

Can Crunchyroll+ add AnimeTosho and Subdivx to the unified fansub search, and what is the
minimum reliable way to access each source from an MV3 extension?

## Summary

Subdivx exposes a working keyless AJAX protocol (`/inc/gt.php?gt=1` for a token,
`POST /inc/ajax.php` for JSON results, `GET /descargar.php?f=1&id=` for a ZIP), and its
results map cleanly onto the existing provider shape. Every request is behind Cloudflare
Turnstile: plain `curl` gets 403, headed Chrome (including the real Chrome binary) cannot
pass, Obscura 0.2.7 cannot pass, and Cloudflare Browser Rendering returns the challenge page
even after a 20 s wait. Camoufox passes in 4.4 s from this machine and then the same
cookies (`cf_clearance`, `sdx`) plus the matching User-Agent let plain HTTP requests through.
The only proven access path is therefore a local Camoufox-backed bridge, not the extension's
own browser and not Cloudflare's browser.

AnimeTosho's HTML search works keylessly, and its `disp=attachments` mode is the
"Show: Subtitles" view, but AnimeTosho does not expose subtitle content anymore:
`feed.animetosho.org` and `storage.animetosho.org` are NXDOMAIN authoritatively (Cloudflare
DoH and Google DoH both return status 3), `/storage/<file>` 301s to the dead
`storage.animetosho.org`, the redirected path returns `404 File not found`, and the per-file
DDL links (MultiUp, download.gg, GoFile) serve HTML landing pages or are already 404. The
site is still useful as a release/title index, but it cannot be a subtitle-file provider.

A second experiment found a remote path that works: on Asgard (datacenter IP) Camoufox alone
is blocked, but Camoufox through the existing IPRoyal residential proxy (the same proxy the
`urdlabs/pixshot` deployment already uses) passes Subdivx in 17-30 s, and the full AJAX
search plus ZIP download succeed end to end. Cloudflare Browser Rendering remains blocked.

Recommended shape: ship Subdivx as an optional provider backed by a small bridge service
(Python + Camoufox + residential proxy) that can run on Asgard or locally, and use AnimeTosho
only as a title/AniDB metadata source, never as a subtitle-file provider.

## Sub-question briefs

- `rpi-researcher` (extension): how are fansub providers registered, searched, downloaded,
  labelled and configured today? Pointed at `src/background.js`, `src/content-player.js`,
  `src/popup.*`, `src/i18n.js`, `manifest.json`.
- `rpi-researcher` (Subdivx): what protocol does Subdivx expose, and what does a real search
  and download return? Pointed at the Subdivx AJAX endpoints and third-party clients
  (`fr0gb1t/subx-bridge`, `ramiro/service.subtitles.subdivx`).
- `rpi-researcher` (Cloudflare): which browser/automation path can pass Subdivx's Turnstile
  from this machine? Tested `curl`, headed Chrome via `agent-browser`, Obscura 0.2.7,
  Camoufox 158, and Cloudflare Browser Rendering REST (`/content`, `/crawl`, `/snapshot`).
- `rpi-researcher` (AnimeTosho): can AnimeTosho deliver subtitle file content? Pointed at
  `/search?disp=attachments`, `/view/*`, `/file/*`, `/storage/*`, `feed.*` and `storage.*`.

## Findings

### 1. How the extension registers a fansub provider today

- `src/background.js:465-531` — `handleSearchFansubs` builds a `tasks` array of provider
  promises and merges fulfilled results into `combined`; each item needs
  `{ provider, id, name, author, season, episode, language, downloads, url }`.
- `src/background.js:468-470` — `providers` is the display list returned to the UI
  (`OpenSubtitles`, `Addic7ed`, optional `SubDL`, optional `OpenSubtitles API`).
- `src/background.js:533-548` — results are filtered by requested episode, de-duplicated by
  `id`, then sorted human-before-AI, exact-episode, ASS-first, downloads.
- `src/background.js:621-668` — `handleDownloadFansub` uses `item.provider` to resolve a
  download URL, then fetches bytes and either unzips (`extractSubtitleFromZip`) or treats the
  body as text. It returns `{ ok, filename, format: 'ass'|'vtt', text, fromCache }`.
- `src/background.js:690-741` — `extractSubtitleFromZip` reads the ZIP central directory,
  keeps `.ass/.ssa/.srt/.vtt`, prefers ASS, and returns a single file. It does not choose by
  episode.
- `src/content-player.js:894-905` — `formatFansubMenuLabel` maps `provider` to a display tag
  (`OpenSubtitles`, `Addic7ed`, `Wyzie`, else `SubDL`).
- `src/content-player.js:869-911` — `prefetchEpisodeFansubs` calls `SEARCH_FANSUBS`, maps
  `resp.code === 'NO_API_KEY'` to the `no_key` state, then shows at most 6 items.
- `src/content-player.js:920-975` — native menu states: `loading`, `ready` with items,
  `no_key`, `error`.
- `src/popup.html:69-80` — provider keys/URLs are plain settings inputs; `src/popup.js:67`
  lists the fields persisted.
- `manifest.json:10-28` — every external origin must be listed in `host_permissions`;
  there is no `tabs`, `scripting` or `cookies` permission today.

### 2. Subdivx protocol (real, verified)

Verified with Camoufox 158 headed on 2026-11-30, real responses:

- `GET https://www.subdivx.com/` → HTML containing `index-min.js?v=4.62` (version suffix
  `462`, i.e. remove dots). Title after Cloudflare: `subdivx`.
- `GET /inc/gt.php?gt=1` with `X-Requested-With: XMLHttpRequest` →
  `{"token":"<64 hex>"}`.
- `POST /inc/ajax.php` (`application/x-www-form-urlencoded`) with
  `tabla=resultados&filtros=&buscar462=<query>&token=<token>` →
  `application/json`, body:
  `{"sEcho","estrategia","iTotalRecords","iTotalDisplayRecords","aaData":[...],"mensaje"?}`.
  Each item: `{ id, titulo, descripcion, cds, pack, imdb, descargas, comentarios, formato,
  tipo, fecha_subida, promedio, nick, pais, tags }`. `titulo`/`descripcion` are HTML-escaped.
  Empty result with `mensaje: "Por favor espera unos segundos antes de realizar otra
  busqueda."` means rate limiting; the bridge must space searches (third-party client uses
  5 s).
- `GET /descargar.php?f=1&id=<id>` → `application/zip`, e.g. 1,288,326 bytes with
  `Content-Disposition: attachment; filename="... [Nanao] [687407].zip"`. The sample ZIP
  contained 28 `.srt` files named `[DB]Sousou no Frieren_-_01_(...).srt`.
- Required cookies after passing Cloudflare: `sdx` (session) and `cf_clearance`
  (HttpOnly, domain `.subdivx.com`). A plain `curl` with those cookies and the matching
  User-Agent got `200` on `/` and on `/inc/gt.php`.
- Third-party client `fr0gb1t/subx-bridge` (`subx_bridge/subdivx.py`) implements the same
  protocol plus a `Consolas`-style bridge API; `subdivx-browser` documents that Cloudflare
  clearance is captured by a **manual click** in Playwright, then written into the bridge
  env. This confirms there is no public API and no unattended HTTP path without a browser.
- `ramiro/service.subtitles.subdivx` (Kodi) parses the older HTML search page, not this AJAX
  endpoint; do not use it as the primary path.

### 3. Cloudflare experiments (what passes and what does not)

| Path | Result |
| --- | --- |
| `curl` with browser UA to `https://www.subdivx.com/` | `403`, HTML `Just a moment...` |
| `agent-browser` headless Chrome 152 (`open`, click checkbox `@e9`) | stays on `Performing security verification` |
| `agent-browser --headed` Chrome 152 (`Verifying you are human...`) | does not resolve within 30 s |
| Obscura 0.2.7 `fetch --stealth --wait 25 --wait-until networkidle2` | `Just a moment...` |
| Cloudflare Browser Rendering `POST /browser-rendering/content` | `200` JSON containing the challenge page, `status: 403` |
| Cloudflare Browser Rendering `POST /snapshot` with 20 s wait | challenge page (`Un momento…`) |
| Cloudflare Browser Rendering `POST /crawl` | `400 Crawl completely disallowed by robots.txt` |
| **Camoufox 158 headed, `humanize=True`, `geoip=True`** | **passes in 4.4 s, `title === "subdivx"`; `context.request` can then search and download** |

Camoufox reported a Firefox-like UA (`Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:158.0)
Gecko/20100101 Firefox/158.0`) and solved the challenge on the same machine/IP. Cloudflare
Browser Rendering runs on Cloudflare's IPs and its browser is detected, so a cookie solved
locally cannot be transplanted to it (cf_clearance is IP- and UA-bound).

### 4. AnimeTosho (search works, files do not)

- `GET https://animetosho.org/search?q=one+piece` → `200`, real HTML (no Cloudflare).
- `GET /search?q=<q>&disp=attachments` is the "Show: Subtitles" view. It returns release
  entries, and with Sphinx syntax (`qx=1&q=.srt` or `q=*.ass`) it surfaces subtitle-only
  releases (e.g. `[WhisperSubs] ... [ENG].srt`, `zoku_official_translation.srt`).
- Those entries link to `/view/<slug>`, which lists external DDL hosts, not a file.
  `/file/<slug>.<id>` is also an HTML page; `?raw=1`, `?download=1`, `/dl`, `/raw` all
  return the same HTML.
- `/storage/<slug>` returns `301 → https://storage.animetosho.org/<slug>`. The redirect
  target is NXDOMAIN (Cloudflare DoH and Google DoH both `Status 3`), and the path on the
  main host returns `404 File not found`.
- `feed.animetosho.org` (the documented JSON API) is also NXDOMAIN.
- DDL hosts from a real subtitle-only release: `multiup.io` returns an HTML download page
  (`Télécharger ...`, 57 KB, no file), `download.gg` returns `302 → /404`, GoFile/Kraken
  require their own flows. None is a direct file URL.
- Conclusion: AnimeTosho can resolve titles/series/releases, but cannot deliver subtitle
  bytes. Using it as a provider would produce results that never download.

### 5. Remote path on Asgard (works with the existing residential proxy)

Asgard is reachable at `asgard` (tailnet `100.65.153.64`), Ubuntu 26.04, 8 vCPU, 22 GB RAM.
There is an existing scraper deployment (`urdlabs/scraper`, Dokploy compose project
`compose-override-redundant-interface-kl4a2q`) with a Camoufox sidecar, and the adjacent
`urdlabs/pixshot` deployment already holds an IPRoyal residential proxy in
`/etc/dokploy/compose/urdlabs-pixshot-w4y27g/code/.env` (`PROXY_URL=http://geo.iproyal.com:12321`,
`PROXY_USERNAME`, `PROXY_PASSWORD`).

Experiments run on Asgard on 2026-11-30:

| Path | Result |
| --- | --- |
| Camoufox `headless="virtual"`, no proxy | still `Just a moment...` after 120 s |
| Camoufox `headless="virtual"` + IPRoyal residential proxy | `title === "subdivx"` after 17-30 s |
| same context, `fetch('/inc/gt.php?gt=1')` + `POST /inc/ajax.php` inside the page | `200`, token + `aaData` with 1 result |
| same context, `page.expect_download()` on `/descargar.php?f=1&id=687407` | `1,288,326` bytes, `PK\x03\x04`, ZIP with `.srt` files |
| `context.request` with the proxy attached to the context | token endpoint returned non-JSON; the request API does not share the page's proxy path, so use in-page `fetch` and `expect_download` |

This is the only tested configuration that works outside a residential connection. The proxy
is metered by IPRoyal; a search + one download is a few hundred KB. The Camoufox package and
browser are already cached on Asgard (`~/.cache/camoufox`, 7.2 GB across versions), so a
deployment does not need to download the 1.3 GB browser again.

### 6. Download/format facts that constrain integration

- Subdivx returns ZIP (occasionally RAR in the wild; the sampled pack was ZIP with 28 SRTs).
  The extension's ZIP reader supports stored (0) and deflate (8); the bridge can use Python
  `zipfile` and pick the file matching `SxxExx` or the episode number.
- The extension expects a single `{ filename, format, text }` per download. A season pack
  must be narrowed to one episode before returning.
- Subdivx result titles often carry the season (`S01`) and the description carries the pack
  scope; `pack`/`cds` fields are hints. Episode filtering must be tolerant (parse `S01E01`,
  `1x01`, `Cap 01`, `01`).
- Subdivx search is rate-limited to a few seconds between queries; the existing provider
  fan-out must not fire one query per romaji variant back-to-back.

## Constraints found

- MV3 service worker cannot launch a local process; a companion HTTP service is the only way
  to ship Camoufox. `host_permissions` must include the loopback origin for the SW to call it.
- The extension has no `tabs`/`scripting`/`cookies` permissions; adding a tab bridge would
  require changing the manifest and would still fail Cloudflare per Section 3.
- Existing providers fail soft: `Promise.allSettled`, per-provider errors are warnings, and a
  missing key produces `NO_API_KEY` only when no provider is configured. Subdivx must not
  turn a missing bridge into a hard error.
- Downloads are cached in `subtitleLruCache` by `item.id`; provider ids must be stable and
  namespaced (`subdivx:<id>`).
- Provider display labels live in `content-player.js`; user-facing strings live in
  `src/i18n.js` (fallback) and `_locales/{en,es}/messages.json`.
- The repo's e2e harness loads the unpacked extension in Chrome for Testing
  (`tests/e2e-live.mjs --local`); a bridge test can reuse that.
- The project is non-commercial (PolyForm), so a local helper is acceptable; avoid shipping
  credentials or a hosted third-party API.

## Not found

- No official or unauthenticated Subdivx API. Searched npm (`subdivx` CLI only), PyPI
  (none), GitHub projects (`subx-bridge`, `subdivx-browser`, `service.subtitles.subdivx`,
  `stremio-subdivx`); all either scrape or require a manually captured Cloudflare cookie.
- No working AnimeTosho JSON API: `feed.animetosho.org` is NXDOMAIN (DoH), and `/api`,
  `/api/search`, `/api/v1/*`, `/search.json` are 404 on the main host.
- No AnimeTosho file storage: `storage.animetosho.org` is NXDOMAIN; `/storage/*` and
  `/file/*/download` do not serve bytes.
- No Cloudflare path that passes Subdivx: Chrome (headless/headed), Obscura, Cloudflare
  Browser Rendering all returned the challenge.

## Resolved open questions

1. The bridge lives in this repo at `tools/subdivx-bridge/` (self-contained, deployable to
   Asgard or locally). The existing `urdlabs/scraper` was not extended.
2. The extension reaches Asgard at `http://100.65.153.64:8787` over Tailscale with a bearer
   token; the popup requests the optional host permission for the configured origin.
   `http://127.0.0.1:*` stays statically permitted for a local bridge/tunnel.
3. Season packs choose the file matching `SxxExx`/`Cap N` inside the ZIP; when nothing
   matches, the first subtitle is returned and `pickedBy` reports it.
4. AnimeTosho scope is the canonical series title + AniDB id, used only to add a query
   variant; no release-group scraping and no subtitle downloads.
