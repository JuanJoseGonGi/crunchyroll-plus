# Plan: Subdivx provider + AnimeTosho metadata

- research: docs/plans/subdivx-animetosho/research.md
- date: 2026-11-30
- commit: 4a3c67c + working tree
- branch: main
- status: done

## Goal

Crunchyroll+ gains a real Subdivx source for Spanish subtitles, reached through an optional
bridge that runs Camoufox behind a residential proxy, and uses AnimeTosho only to improve
title matching. When the bridge is missing or unreachable, the existing fansub flow keeps
working unchanged.

## Not doing

- No server-side subtitle storage. The bridge returns text and keeps nothing on disk.
- No AnimeTosho subtitle downloads: its storage and feed hosts are NXDOMAIN.
- No new floating UI. Subdivx appears in the native `Subtitles/CC` menu like every other
  provider; configuration lives in the existing popup.
- No RAR extraction in v1. ZIP and raw text only; the bridge reports `unsupported_archive`
  for RAR.

## Current state

- `src/background.js:465-531` builds the provider fan-out; `:621-668` downloads by provider;
  `:690-741` unzips and returns a single `{filename, format, text}`.
- `src/content-player.js:894-905` maps provider ids to labels; `:869-911` prefetches and
  shows up to six results in the native menu.
- `src/popup.html:69-80` + `src/popup.js:67` persist provider settings; strings live in
  `src/i18n.js` and `_locales/{en,es}/messages.json`.
- `manifest.json` has no AnimeTosho or loopback host permissions and no optional permissions.
- `tests/test-id-map.mjs` is the pattern for pure-module Node tests; `tests/e2e-live.mjs
  --local` is the real-Chrome MV3 harness.
- The working Subdivx path was proven on Asgard: Camoufox + IPRoyal residential proxy,
  in-page `fetch` for the AJAX search, `expect_download` for the ZIP.

## Desired end state

1. With `subdivxBridgeUrl` set, `SEARCH_FANSUBS` returns items with `provider: 'subdivx'`
   alongside the other providers, and the native menu labels them `Subdivx`.
2. `DOWNLOAD_FANSUB` for a Subdivx item returns the episode's subtitle text, choosing the
   file that matches `SxxExx` inside a season pack.
3. With the bridge down, search still returns the other providers and the Subdivx task only
   contributes a warning.
4. AnimeTosho's canonical series name expands the query variants used by every provider, and
   never creates a result the user can click to download.
5. The bridge exposes `/health`, `/subtitles/search`, `/subtitles/<id>/download` with bearer
   auth, rate limiting, and no subtitle persistence.

## Patterns to follow

- Pure helpers in `src/anime-id-map.js` with `tests/test-id-map.mjs`.
- Provider shape and soft failure in `handleSearchFansubs` (`Promise.allSettled`).
- Popup fields and `savePartial` in `src/popup.js`.
- Real-Chrome proof in `tests/e2e-live.mjs --local`.

## Resolved decisions

- Subdivx bridge lives in this repo under `tools/subdivx-bridge/` so the protocol ships with
  the extension; it is deployed to Asgard but can run locally.
- Bridge URL and token are user settings. The popup requests the optional host permission for
  the configured origin; loopback is granted statically.
- Season packs resolve to the file matching the requested episode; if nothing matches, the
  bridge returns the first subtitle and marks `pickedBy: 'first'`.
- AnimeTosho metadata scope: canonical series name + AniDB id, used only to add query
  variants.

## Open questions

None.

## Approach

One slice per layer, each with a command proof: pure parsing/selection first, then the bridge
service, then the extension wiring, then a real Chrome run against the Asgard bridge. The
bridge is the only new process; the extension degrades to its current behavior when the
bridge is absent.

Phases:

- **P1** Pure helpers and fixtures: AnimeTosho parser, Subdivx query/mapping helpers, Python
  zip/episode selection. Proof: Node and Python unit tests.
- **P2** Bridge service: HTTP API, Camoufox session, proxy, auth, rate limit. Proof: run it
  against the real Subdivx and fetch a real ZIP.
- **P3** Extension integration: background providers, download, popup, i18n, manifest,
  README. Proof: Node unit tests + real-Chrome MV3 search/download.
- **P4** Asgard deployment and end-to-end proof: run the bridge on Asgard, call it from the
  extension in Chrome for Testing, show the native menu / loaded subtitle.

## Phase P1: Pure helpers and fixtures

```yaml
id: P1
nodes:
  - id: P1.1
    agent: rpi-implementer
    files: [tests/fixtures/animetosho-frieren.html, tests/test-fansub-providers.mjs]
    depends_on: []
    prompt: |
      Add the AnimeTosho search fixture and a failing Node test that parses it.
      The fixture already exists at tests/fixtures/animetosho-frieren.html (copy from
      /tmp/animetosho-frieren.html if missing). The test imports
      parseAnimeToshoSearchHtml and pickAnimeToshoSeries from src/animetosho-metadata.js,
      asserts at least one series with anidbId 18886 and a canonical name containing
      "Sousou no Frieren", and asserts the pick for "Frieren" returns that series.
      Prove it fails: `node --test tests/test-fansub-providers.mjs` exits 1.
  - id: P1.2
    agent: rpi-implementer
    files: [src/animetosho-metadata.js]
    depends_on: [P1.1]
    prompt: |
      Implement src/animetosho-metadata.js: parse serieslink anchors and entry titles from
      AnimeTosho search HTML, pick the series whose entry title best matches the query
      (exact, startsWith, includes, token overlap), and export
      fetchAnimeToshoMetadata(query, {fetchImpl, now, ttl}) with a 1-hour in-memory cache.
      Follow the pure-module style of src/anime-id-map.js. Prove:
      `node --test tests/test-fansub-providers.mjs` exits 0.
  - id: P1.3
    agent: rpi-implementer
    files: [src/subdivx-bridge.js, tests/test-fansub-providers.mjs]
    depends_on: [P1.1]
    prompt: |
      Add src/subdivx-bridge.js with buildSubdivxQueries(query, season, episode),
      mapSubdivxItem(item, query, season, episode), and normalizeSubdivxDownload(payload).
      mapSubdivxItem returns the existing provider shape with provider 'subdivx',
      id 'subdivx:<id>', language 'es', and null episode for packs. Add concrete tests to
      tests/test-fansub-providers.mjs for the query order, a pack, and an SRT download.
      Prove: `node --test tests/test-fansub-providers.mjs` exits 0.
  - id: P1.4
    agent: rpi-implementer
    files: [tools/subdivx-bridge/subdivx.py, tools/subdivx-bridge/test_subdivx.py]
    depends_on: []
    prompt: |
      Add tools/subdivx-bridge/subdivx.py with pure helpers: parse_version_suffix,
      build_queries, parse_ajax_items, score_item, select_subtitle_file, and
      extract_subtitle. extract_subtitle accepts a ZIP or raw text and returns
      {filename, format, text}; select_subtitle_file prefers the SxxExx/episode match,
      then a single file, then the first, and reports picked_by. Add unittest tests with
      a synthetic ZIP containing three SRTs (S01E01, S01E02, S01E03) and a pack. Prove:
      `python3 -m unittest discover -s tools/subdivx-bridge -p 'test_*.py'` exits 0.
  - id: P1.5
    agent: rpi-verifier
    depends_on: [P1.2, P1.3, P1.4]
    prompt: |
      Prove P1: run `node --test tests/test-fansub-providers.mjs` and
      `python3 -m unittest discover -s tools/subdivx-bridge -p 'test_*.py'`. Check that no
      product file outside the node list changed and that the tests fail if the parser
      returns an empty list. Report blocking findings with the responsible node.
```

- [x] P1.1
- [x] P1.2
- [x] P1.3
- [x] P1.4
- [x] P1.5

## Phase P2: Bridge service

```yaml
id: P2
nodes:
  - id: P2.1
    agent: rpi-implementer
    files: [tools/subdivx-bridge/bridge.py, tools/subdivx-bridge/requirements.txt, tools/subdivx-bridge/.env.example]
    depends_on: [P1.4]
    prompt: |
      Build the HTTP bridge: GET /health, POST /subtitles/search, GET
      /subtitles/<id>/download. Use stdlib http.server, bearer auth from
      SUBDIVX_BRIDGE_TOKEN, CORS, JSON errors with codes, and a single browser lock.
      Camoufox launches headless virtual on Linux and headed elsewhere; proxy comes from
      SUBDIVX_PROXY_URL/USERNAME/PASSWORD. Search uses in-page fetch to /inc/gt.php and
      /inc/ajax.php with 5 s spacing; download uses page.expect_download. Prove:
      `python3 -m py_compile tools/subdivx-bridge/bridge.py` and start it with
      SUBDIVX_BRIDGE_TOKEN=test; `curl /health` returns ok.
  - id: P2.2
    agent: rpi-implementer
    files: [tools/subdivx-bridge/README.md, tools/subdivx-bridge/Dockerfile, tools/subdivx-bridge/docker-compose.yml]
    depends_on: [P2.1]
    prompt: |
      Document local and Asgard deployment: uv venv, camoufox==0.5.9, proxy env, token,
      systemd/nohup, Docker alternative. Mention that RAR is unsupported and that no
      subtitles are stored. Prove: `docker compose config` parses and the README commands
      match the real entrypoint.
  - id: P2.3
    agent: rpi-verifier
    depends_on: [P2.1, P2.2]
    prompt: |
      Prove P2 against the real Subdivx: start the bridge with the IPRoyal proxy on this
      machine (or Asgard), then curl /health, POST /subtitles/search for
      {"query":"Sousou no Frieren","season":1,"episode":1}, and download the returned id
      with episode=1. Require a 200 with at least one subtitle and a text body containing
      dialogue. Report the commands and observed output.
```

- [x] P2.1
- [x] P2.2
- [x] P2.3

## Phase P3: Extension integration

```yaml
id: P3
nodes:
  - id: P3.1
    agent: rpi-implementer
    files: [src/background.js]
    depends_on: [P1.2, P1.3, P2.1]
    prompt: |
      Wire Subdivx and AnimeTosho into handleSearchFansubs: add subdivxBridgeUrl and
      subdivxBridgeToken to DEFAULT_SETTINGS, fetch AnimeTosho metadata in parallel with
      the AniList lookup and add its canonical name to queriesToTry, add searchSubdivx to
      the task list only when configured, and add the Subdivx branch to
      handleDownloadFansub. Keep failures soft and the provider id stable. Prove:
      `node --test tests/test-fansub-providers.mjs` and a manual SW message from the MV3
      harness once P3.4 exists.
  - id: P3.2
    agent: rpi-implementer
    files: [src/content-player.js, src/i18n.js, src/popup.html, src/popup.js, _locales/en/messages.json, _locales/es/messages.json]
    depends_on: [P3.1]
    prompt: |
      Label Subdivx in formatFansubMenuLabel, add the bridge URL/token fields to the popup,
      persist them in popup.js, request the optional host permission for the configured
      origin on change, and add EN/ES strings. Keep the popup layout free of helper text.
      Prove: the popup HTML has both ids and `node -e` JSON.parse of both locale files
      succeeds.
  - id: P3.3
    agent: rpi-implementer
    files: [manifest.json, README.md, BACKLOG.md]
    depends_on: [P3.1]
    prompt: |
      Add https://animetosho.org/*, http://127.0.0.1/* and http://localhost/* to
      host_permissions, add optional_host_permissions for http(s) bridge origins, and fix
      README/BACKLOG so AnimeTosho is described as metadata and Subdivx as an optional
      bridge. Prove: `python3 -m json.tool manifest.json` and README mentions both.
  - id: P3.4
    agent: rpi-implementer
    files: [tests/e2e-live.mjs]
    depends_on: [P3.1, P3.2, P3.3]
    prompt: |
      Extend the local MV3 test with a Subdivx bridge check: set subdivxBridgeUrl and token
      in chrome.storage.local, call SEARCH_FANSUBS for a known title, assert at least one
      provider 'subdivx' when the bridge is reachable, then call DOWNLOAD_FANSUB for that
      item and assert non-empty text. Skip the assertion with a clear message only if the
      bridge health check fails, and make the skip visible in the output.
      Prove: `node tests/e2e-live.mjs --local` exits 0.
  - id: P3.5
    agent: rpi-verifier
    depends_on: [P3.4]
    prompt: |
      Prove P3: run `node --test tests/test-fansub-providers.mjs`,
      `python3 -m unittest discover -s tools/subdivx-bridge -p 'test_*.py'`, and
      `node tests/e2e-live.mjs --local`. Inspect the diff for hardcoded credentials or a
      provider that can return a dead result. Report blocking findings.
```

- [x] P3.1
- [x] P3.2
- [x] P3.3
- [x] P3.4
- [x] P3.5

## Phase P4: Asgard deployment and end-to-end proof

```yaml
id: P4
nodes:
  - id: P4.1
    agent: rpi-implementer
    depends_on: [P3.5]
    prompt: |
      Deploy tools/subdivx-bridge to asgard: sync the files, create a 0600 env file with
      the IPRoyal proxy from the pixshot deployment, generate a bearer token, start the
      bridge bound to the tailnet address on a free port, and verify /health from this
      machine. Persist it with a systemd user unit or nohup and report the unit path.
      Do not commit credentials.
  - id: P4.2
    agent: rpi-verifier
    depends_on: [P4.1]
    prompt: |
      Prove the real path: from this Mac, call the Asgard bridge /subtitles/search for
      "Sousou no Frieren" and download episode 1; then run the MV3 harness pointed at the
      Asgard URL and show SEARCH_FANSUBS contains a subdivx item and DOWNLOAD_FANSUB
      returns non-empty text. Capture the exact commands and output.
```

- [x] P4.1
- [x] P4.2

## References

- docs/plans/subdivx-animetosho/research.md
- src/anime-id-map.js, tests/test-id-map.mjs
- tools/subdivx-bridge/ (new)
- https://github.com/fr0gb1t/subx-bridge (protocol reference)

## Execution evidence

- `node --test tests/test-fansub-providers.mjs` -> 8 groups pass (AnimeTosho parser/picker/cache, Subdivx queries/mapping/download/cache key).
- `python3 -m unittest discover -s tools/subdivx-bridge -p 'test_*.py'` -> 16 tests OK (protocol, season-pack selection, ZIP/ASS/SRT, RAR rejection).
- `node --test tests/test-id-map.mjs` -> pass (no regression in AniList/IMDb resolution).
- `node tests/run-browser-proof.mjs` -> `ALL BROWSER CHECKS PASSED` (catalog UI unchanged).
- Asgard bridge (`~/subdivx-bridge`, `SUBDIVX_HOST=100.65.153.64`, port 8787, IPRoyal proxy):
  - `GET /health` -> `{"ok":true,"browser":true,"challenge":false,"lastSolveMs":23614,"proxy":true}`
  - `POST /subtitles/search {"query":"Sousou no Frieren","season":1,"episode":1}` -> 200 in 29.7 s, one pack (`id 687407`).
  - `GET /subtitles/687407/download?season=1&episode=1` -> 200 in 4.6 s, `[DB]Sousou no Frieren_-_01_(Dual Audio_10bit_1080p_x265).srt`, 28 files scanned, 391,366 chars.
  - After the systemd restart, a cold E02 run took 37.2 s and returned `_02_` (389,353 chars); the same pack is narrowed per episode.
- `SUBDIVX_BRIDGE_TOKEN=... node tests/e2e-live.mjs --local` (real Chrome for Testing, real extension):
  - popup fields present and visible (`popup-subdivx.png`).
  - `SEARCH_FANSUBS` returned `subdivx:687407`; `DOWNLOAD_FANSUB` returned 391,366 chars.
  - `ALL REAL MV3 EXTENSION TESTS PASSED`.
- The bridge runs as the `subdivx-bridge` systemd user unit (enabled, `Linger=yes`); logs via `journalctl --user -u subdivx-bridge`. The token and proxy live in `~/subdivx-bridge/.env` (0600), never in the repo.

## Hermes review on Asgard (2026-11-30)

Hermes on Asgard (via `hc run --on asgard`) confirmed the machine and project context and
reviewed the bridge. Applied from that review:

- `SUBDIVX_BRIDGE_TOKEN` is now required; the bridge exits 2 when it is missing.
  `SUBDIVX_ALLOW_NO_AUTH=1` is the explicit loopback-dev escape hatch.
- `classify_search` separates a clean empty search from `search_failed` and
  `rate_limited`; the extension throws on `ok:false` instead of silently showing nothing.
- `playwright==1.62.0` is pinned next to `camoufox==0.5.9` (the working pair on Asgard).
- The Asgard unit now has `MemoryMax=1536M`; the README sample matches.
- Playwright's temporary download file is unlinked after reading, because Asgard is at 98% disk.

Deliberately not applied: a CORS allowlist (the bearer token is the boundary and the
extension id varies), admission cache/backoff (single-user bridge; the 5 s upstream limit
already applies), and `ThreadingHTTPServer` (Playwright sync objects are thread-affine; one
browser owner is the safe design). Operational note: Asgard was at 98% disk (5.6 GB free);
the 2026-11-30 cleanup removed stale Camoufox 152/156 (4.8 GB), npm and Go build caches, and
stale Playwright temp profiles, leaving 94% (13 GB free). Swap stays full; the bridge peaks
around 984 MB and a pack download is ~1.2 MB. Chromium 1217 was kept because preicfesteam's
Playwright 1.59.1 browsers.json requires it.
