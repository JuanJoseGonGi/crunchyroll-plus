# Plan: Subdivx provider + AnimeTosho metadata

> **Superseded (2026-11-30).** The bridge this plan built was replaced by the client path in
> `docs/plans/subdivx-client-scraping/plan.md`. It is switched off, and its code was deleted from
> the repository: this document stays as the record of what was measured and reviewed.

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

## Phase P5: Title candidates and the successful-title cache

The extension used to send one title (`romajiTitle || animeToshoTitle || query`) and the
bridge derived every attempt from that single string. A Spanish user typing "Frieren"
never sent "Sousou no Frieren" unless AniList answered first, and every retry re-paid for
candidate order the bridge already knew was wrong. P5 makes the caller send the candidate
list and lets the bridge remember the winner.

```yaml
id: P5
nodes:
  - id: P5.1
    agent: parent-inline
    depends_on: [P4.2]
    prompt: |
      In tools/subdivx-bridge/subdivx.py add TitleCache (TTL + LRU + injected clock) and
      candidate normalization; in bridge.py accept an optional `titles` array, try each
      base title in caller order stopping at the first non-empty, keep the primary title's
      episode-variant ladder capped by SUBDIVX_MAX_QUERIES, and cap total requests with
      SUBDIVX_MAX_ATTEMPTS (default 4). Cache the winning title per requested series.
  - id: P5.2
    agent: parent-inline
    depends_on: [P5.1]
    prompt: |
      In src/subdivx-bridge.js add buildSubdivxTitles (normalize + dedupe, max 4); in
      src/background.js pass queriesToTry as `titles` and use the bridge's winning query
      for item metadata. Do not change the other providers' loop.
  - id: P5.3
    agent: rpi-verifier
    depends_on: [P5.1, P5.2]
    prompt: |
      Prove it: python and node suites green, and a second identical search on the live
      bridge skips the losing candidates (one request, not three).
```

- [x] P5.1
- [x] P5.2
- [x] P5.3

## Phase P6: Warmup endpoint and Cloudflare keepalive

The bridge can be back in a challenge after a few idle minutes; a search then pays an
18-35 s solve and overruns the extension's 8 s grace, which is exactly the case where the
native menu silently ends up without a Spanish option. P6 keeps the browser warm on idle
and warms it once at boot.

```yaml
id: P6
nodes:
  - id: P6.1
    agent: parent-inline
    depends_on: [P5.1]
    prompt: |
      Add SubdivxBrowser.warmup() and POST /warmup (bearer token required). Drive the
      periodic keepalive from BridgeServer.service_actions, never from a worker thread:
      Playwright's sync objects are thread-affine and the browser is owned by the server
      thread. SUBDIVX_KEEPALIVE_INTERVAL (default 180, 0 disables) with an idle check.
  - id: P6.2
    agent: parent-inline
    depends_on: [P6.1]
    prompt: |
      On asgard: copy the new bridge.py, add ExecStartPost= POST /warmup with the token
      from the unit environment (failure-tolerant prefix), restart, and confirm the
      keepalive fires on its own in the journal.
  - id: P6.3
    agent: rpi-verifier
    depends_on: [P6.2]
    prompt: |
      Prove the warm path: idle the bridge past the keepalive interval, then time a search
      and show it stays under the 8 s grace with challenge=false.
```

- [x] P6.1
- [x] P6.2
- [ ] P6.3

## Native review of P5/P6 (2026-11-30)

Assess put the committed range (`48c8776..1ef9888`) at **high** risk
(`process_boundary: shell_process` on `bridge.py`), so review was due. Three lenses
(risk, resilience, reliability) ran on `review-4ca301e4216fde87`. The first attempt died in
`reviewer-empty-output` (the reliability reviewer spent all 65,536 output tokens on reasoning
and emitted no text); STATUS reoffered the group, the second attempt was admitted, and the
lineage closed **approved**. The acknowledgement was executed and the authority burned.

Advisory findings, all non-blocking and none of them reopening this candidate:

- **R3-001 / R4-2** — `note_activity()` ran before the auth check and on the public `/health`
  path, so a liveness probe or an unauthorized call kept the idle timer fresh and suppressed
  the keepalive, pushing the 25-39 s solve back onto the next user search. **Fixed**: only an
  authenticated search or download marks activity, and an explicit `/warmup` re-stamps
  `_last_warm`. Five `ActivityTests` pin it; four of them fail against the pre-fix handler.
- **R3-002** — `TitleCache` is keyed by the caller's first candidate string, so two different
  series searched under the same string can cross-contaminate within the TTL, and because the
  search stops at the first non-empty result one show's subtitles can come back for another.
  Open: the fix is a series identity (`anilist:<id>` / `imdb:<id>`) sent by the extension, with
  the cache used only when it is present.
- **R4-1** — no invalidation path: a remembered winner that stops returning results keeps its
  preferred slot and its ladder until the TTL expires or another candidate happens to win,
  and each wasted attempt pays the 5 s throttle. Open; dropping the entry when the cached
  title returns nothing is the cheap fix.
- **R4-3** — the keepalive warm runs on the accept loop, so a cold solve that starts at idle
  occupies it for the whole solve and a search arriving mid-warm waits in the backlog.
  Accepted for now: the browser is owned by that thread and a worker thread breaks
  Playwright's thread affinity.

### Second review round (`review-65a3c1ae98a5e7f5`)

Review of the R3-002/R4-1 fix (`1ef9888..HEAD`) was approved with four advisory findings, three
of them on that fix itself:

- **R3-1 / R4-001** — the invalidation branch fired whenever nothing was collected, including
  when every attempt failed for a transient reason (rate limit, challenge, network). That
  evicted a good entry and re-paid the 12.2 s ladder. **Fixed**: eviction now requires the
  remembered title to have actually been tried and to have produced no error or rate-limit
  message; `test_a_transient_failure_keeps_the_cached_winner` pins it.
- **R4-002** — the IMDb fallback was unreachable (`resolvedIds` is only filled when the AniList
  id exists), so an AniList outage disabled caching entirely. **Fixed**: the AnimeTosho AniDB
  id is a third key source, so the cache survives an AniList outage.
- **R4-003** — the AniList `'0'` sentinel was guarded but IMDb's was not. **Fixed** for both,
  with tests for the sentinel cases.

### Third review round (`review-e69429076d7b87de`)

`95e3cc0..0d51c73` (67 lines) needed its own review. Two capture attempts died on the reviewer
provider (`reviewer-empty-output`, then `connection reset` twice, both at zero billed tokens), and
the retry's START was first rejected with `atomic_start_conflict` on `request_context_hash`: the
lineage had been started with the plan file as request context, so re-supplying
`requestContextPath` replayed START cleanly. The third attempt was admitted and closed **approved
with no findings**; the acknowledgement burned the authority.

Operational note for later runs: `gentle_review_capture_group` takes `collectBindings` as parsed
JSON objects; a re-escaped string copy is rejected as "not the complete distinct current reviewer
group".

## Commit slices

P5 and P6 are one goal (a Subdivx search that lands inside the 8 s grace) but two reviewable
units, committed separately on `feat/subdivx-warm-searches`:

- `cce74bb` — candidates and cache: `subdivx.py`, `subdivx-bridge.js`, `background.js` and
their tests. 229 authored lines.
- `1ef9888` — server surface: `bridge.py` (`titles`, `/warmup`, `service_actions` keepalive),
`test_bridge.py`, README. 358 authored lines.
- `802c60d` — review fix R3-001/R4-2: only browser-exercising requests refresh the keepalive.

The split follows ownership, not effort: the pure helpers and the extension contract can be
reviewed without the server, and the server changes can be reviewed without re-reading the
query planning.

## Remaining work outside this plan's scope

- Live native-menu proof on Crunchyroll needs the user's login: the local e2e proves the
  service worker, search, download and popup, not the Subtitles/CC row rendering.
- The user's real Chrome still needs the bridge URL (`http://100.65.153.64:8787`) and the
  token from `asgard:~/subdivx-bridge/.env`; the popup requests the optional origin
  permission. Outside Tailscale, `ssh -L 8787:100.65.153.64:8787 asgard` and use
  `http://127.0.0.1:8787`. The bridge binds the tailnet address only, so the loopback
  form needs that forward.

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

### P5 (title candidates and the successful-title cache)

- `python3 -m unittest discover -s tools/subdivx-bridge -p 'test_*.py'` -> 38 tests OK: the 17
  from P1-P4 plus `normalize_titles`, `plan_search_attempts`, `TitleCache` (TTL, LRU, injected
  clock, no identity entries), and the new HTTP surface (`test_bridge.py`: `/warmup` auth,
  candidate titles reaching the browser, `query`-only callers, empty-titles fallback, missing
  query -> 400, keepalive idle/failure behaviour).
- `node --test tests/test-fansub-providers.mjs` -> pass, including `buildSubdivxTitles`.
- Live, on Asgard, one-off probe through the unit's own environment (temporary `ExecStartPost`,
  removed afterwards), body
  `{"query":"Frieren Nonexistent Edition","titles":["Frieren Nonexistent Edition","Sousou no Frieren"],"season":1,"episode":1}`:
  - run 1 -> `tried: ["Frieren Nonexistent Edition", "Frieren Nonexistent Edition S01E01", "Sousou no Frieren"]`,
    `title: "Sousou no Frieren"`, `cached: false`, **12,237 ms**: the fallback title is reached
    and the winner is cached.
  - run 2 -> `tried: ["Sousou no Frieren"]`, `cached: true`, **4,801 ms**: one attempt, inside
    the extension's 8 s grace instead of over it.
  - A control probe with `["Frieren","Sousou no Frieren"]` showed the flakiness this fixes: run 1
    answered "Frieren" in 4,090 ms from a single attempt, run 2 got nothing for the same title
    and paid 13,352 ms across three attempts, falling through to "Sousou no Frieren".

### P6 (warmup endpoint and keepalive)

- Unit now carries `TimeoutStartSec=300` and
  `ExecStartPost=-/bin/sh -c 'for i in 1 2 3; do curl ... /warmup && exit 0; sleep 3; done; exit 0'`.
- Boot proof from the journal: the first post-start attempt raced the listening socket
  (`curl: (7) Failed to connect`), the retry solved the challenge in **38,777 ms** and got
  `POST /warmup -> 200`; a later restart over a rotating proxy needed 31,168 ms and 25,455 ms.
  Those are the cold costs that used to land on the user's first search.
- `keepalive every 180.0s (0 disables)` is logged at startup; the idle warm is recorded below.
- Idle proof, 180 s after boot with no client request in between:
  `2026-11-30 12:00:10,658 INFO keepalive warm (20ms, challenge=False)`. The session stayed
  solved, so the warm cost 20 ms instead of a 25-39 s solve. `GET /health` right after:
  `{"ok":true,"browser":true,"challenge":false,"lastSolveMs":13715,"proxy":true}`.
- Native review note: the first review attempt of this candidate ended in
  `reviewer-empty-output` (`review-4ca301e4216fde87`, reliability reviewer `stopReason: length`,
  65,536 output tokens, no text). Authority stayed at `collect` and reoffered the group; nothing
  was admitted and no evidence was invented in its place.
- `test_bridge.py` pins that the keepalive runs from `service_actions` (same thread that owns the
  browser, because Playwright's sync objects are thread-affine), that a recently used bridge is
  skipped, that `0` disables it, and that a failing warm is not retried on every poll.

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
