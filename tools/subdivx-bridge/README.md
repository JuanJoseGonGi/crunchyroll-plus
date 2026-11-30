# Subdivx bridge (retired)

> **Retired (2026-11-30).** The extension now runs this protocol in the user's own browser
> (`src/subdivx-client.js`), so this service is not needed and is disabled. The code and its
> tests stay as a reference and as a fallback for non-extension use.

Optional companion service for the **Subdivx** fansub source. The extension
never talks to `subdivx.com` directly: Subdivx sits behind Cloudflare Turnstile,
and the only tested way through is Camoufox behind a residential egress.

The bridge keeps one Camoufox browser alive, passes the challenge once, and
speaks a tiny JSON API:

- `GET /health`
- `POST /warmup` — keeps the Cloudflare session warm; the systemd unit calls it at
  boot so the first search does not pay a 18-35 s solve
- `POST /subtitles/search` — `{"query": "...", "titles": ["..."], "season": 1, "episode": 2}`
- `GET /subtitles/<id>/download?season=1&episode=2`

`titles` carries the caller's candidate series names in preference order (the
user's query, the AniList romaji, the AnimeTosho canonical name). The bridge
tries each base title until one returns results, remembers the winner for that
series, and tries the winner first on the next search.

It stores nothing. Subtitles are read from the ZIP in memory and returned as
text; season packs are narrowed to the requested `SxxExx` (or `Cap N`).

## Run locally (macOS/Linux)

```bash
cd tools/subdivx-bridge
uv venv .venv
uv pip install --python .venv/bin/python -r requirements.txt
source .venv/bin/activate
python -m camoufox fetch          # first run, ~1.3 GB
cp .env.example .env              # set the proxy and token
set -a; . ./.env; set +a
python bridge.py
```

The browser is headless on Linux (virtual display) and visible on macOS. If
Subdivx asks for a click, the visible window lets you solve it once; later
requests reuse the cookies.

Check it:

```bash
curl -s http://127.0.0.1:8787/health
curl -s -X POST http://127.0.0.1:8787/subtitles/search \
  -H "Authorization: Bearer $SUBDIVX_BRIDGE_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"query":"Frieren","titles":["Frieren","Sousou no Frieren"],"season":1,"episode":1}'
curl -s -X POST http://127.0.0.1:8787/warmup \
  -H "Authorization: Bearer $SUBDIVX_BRIDGE_TOKEN"
```

## Run on Asgard (datacenter IP)

Asgard already caches Camoufox and already holds an IPRoyal residential proxy
for the pixshot deployment. Bind to the tailnet address so the Mac can reach it:

```bash
# on asgard
cd ~/subdivx-bridge
# .env: SUBDIVX_HOST=100.65.153.64, SUBDIVX_PORT=8787,
#       SUBDIVX_BRIDGE_TOKEN=<random>, and the SUBDIVX_PROXY_* values
set -a; . ./.env; set +a
nohup .venv/bin/python bridge.py >> bridge.log 2>&1 &
curl -s http://100.65.153.64:8787/health
```

For a persistent service, write `~/.config/systemd/user/subdivx-bridge.service`
with `EnvironmentFile=%h/subdivx-bridge/.env`, `ExecStart=%h/subdivx-bridge/.venv/bin/python %h/subdivx-bridge/bridge.py`,
`Restart=on-failure`, `MemoryMax=1536M`, then `systemctl --user enable --now subdivx-bridge` and
`loginctl enable-linger $USER` so it starts after logout. Read the logs with
`journalctl --user -u subdivx-bridge -f`, and warm the session at boot with a
failure-tolerant post-start hook:

```ini
TimeoutStartSec=300
ExecStartPost=-/bin/sh -c 'for i in 1 2 3; do curl -fsS -m 180 -o /dev/null -X POST -H "Authorization: Bearer $SUBDIVX_BRIDGE_TOKEN" http://100.65.153.64:8787/warmup && exit 0; sleep 3; done; exit 0'
```

Keep the token and proxy values out of the repository.

The extension settings need the same URL and token:

- **Subdivx bridge**: `http://100.65.153.64:8787`
- **Bridge token**: the `SUBDIVX_BRIDGE_TOKEN` value

The popup asks Chrome for permission for that origin the first time you save it.
If the Mac is outside the tailnet, point the URL at any reachable host running
this service (or leave it empty to disable Subdivx).

## Docker

```bash
cp .env.example .env
# set SUBDIVX_HOST=0.0.0.0 and the proxy/token
docker compose up -d --build
curl -s http://127.0.0.1:8787/health
```

The image installs Camoufox and downloads the browser at build time. A
residential proxy is still required on a datacenter host.

## Auth and limits

- `SUBDIVX_BRIDGE_TOKEN` is **required**; the service exits with code 2 when it
  is missing. Use `SUBDIVX_ALLOW_NO_AUTH=1` only for a loopback dev bridge.
- The token is sent as `Authorization: Bearer <token>`; `/health` stays public.
- **RAR** is rejected with `unsupported_archive`; Subdivx mostly returns ZIP.
- **One browser, one request at a time.** The service serialises searches and
  downloads; concurrent calls queue.
- **No persistence.** Cookies live in the Camoufox profile only; subtitles are
  returned and forgotten.
- **Subdivx rate limit** is respected with `SUBDIVX_SEARCH_INTERVAL` (5 s by
  default). A search may take two intervals when the episode-specific query is
  empty and the title query is needed.
- `SUBDIVX_MAX_QUERIES` (2) caps the episode-variant ladder for the first
  candidate title; `SUBDIVX_MAX_ATTEMPTS` (4) caps the whole search across
  candidate titles, so one wide ladder cannot starve the fallbacks.
- `SUBDIVX_TITLE_CACHE_TTL` (6 h) bounds how long the winning title is
  remembered for a series.
- `SUBDIVX_KEEPALIVE_INTERVAL` (180 s, `0` disables) re-passes the challenge when
  the bridge has been idle. The keepalive runs from the server's
  `service_actions`, on the same thread that owns the browser: Playwright's sync
  objects are thread-affine, so a worker thread would break the browser.

## Tests

The pure protocol/archive helpers need no browser:

```bash
python3 -m unittest discover -s tools/subdivx-bridge -p 'test_*.py'
```
