#!/usr/bin/env python3
"""Crunchyroll+ Subdivx bridge.

Subdivx is behind Cloudflare Turnstile. This process keeps a Camoufox browser
alive, passes the challenge once (optionally through a residential proxy), and
exposes the small JSON API the extension calls:

    GET  /health
    POST /warmup                 {}                      (keeps the Cloudflare session warm)
    POST /subtitles/search       {"query": "...", "titles": ["..."], "seriesKey": "anilist:18886", "season": 1, "episode": 2}
    GET  /subtitles/<id>/download?season=1&episode=2

`titles` carries the caller's candidate series names in preference order; the
bridge tries each until one returns results and remembers the winner, keyed by
`seriesKey` so two shows with the same title never share an entry.

It stores nothing: subtitles are read from the ZIP in memory and returned as
text. Run it on a machine with a residential egress or a proxy; a datacenter IP
alone is challenged (see docs/plans/subdivx-animetosho/research.md).
"""

from __future__ import annotations

import argparse
import hmac
import html
import json
import logging
import os
import re
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

from subdivx import (
    SubtitleNotFound,
    TitleCache,
    UnsupportedArchive,
    classify_search,
    extract_season_episode,
    extract_subtitle,
    normalize_titles,
    parse_ajax_items,
    plan_search_attempts,
    score_item,
)

BASE_URL = "https://www.subdivx.com"
DEFAULT_PORT = 8787
MAX_BODY_BYTES = 64 * 1024
MAX_QUERY_CHARS = 200
MAX_SERIES_KEY_CHARS = 80
HTML_TAG_RE = re.compile(r"<[^>]+>")

SEARCH_JS = r"""
async ({query}) => {
  const out = { challenge: false, status: 0, items: [], message: null, version: '' };
  let home = '';
  try {
    home = await (await fetch('/', { credentials: 'include' })).text();
  } catch (err) {
    out.error = String(err);
    return out;
  }
  if (/just a moment|un momento|security verification|verificaci[oó]n de seguridad|verificando/i.test(home)) {
    out.challenge = true;
    return out;
  }
  const match = home.match(/(?:index-min\.js|sdx-min\.css)\?v=([0-9.]+)/i);
  out.version = match ? match[1].replaceAll('.', '') : '';
  if (!out.version) {
    out.error = 'version_suffix_not_found';
    return out;
  }
  let token = '';
  try {
    const tokenResponse = await fetch('/inc/gt.php?gt=1', {
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
    const tokenJson = await tokenResponse.json();
    token = tokenJson.token || '';
  } catch (err) {
    out.error = 'token_failed: ' + String(err);
    return out;
  }
  if (!token) {
    out.error = 'token_missing';
    return out;
  }
  const body = new URLSearchParams();
  body.set('tabla', 'resultados');
  body.set('filtros', '');
  body.set('buscar' + out.version, query);
  body.set('token', token);
  let response;
  try {
    response = await fetch('/inc/ajax.php', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: body.toString()
    });
  } catch (err) {
    out.error = 'search_failed: ' + String(err);
    return out;
  }
  out.status = response.status;
  const text = await response.text();
  try {
    const payload = JSON.parse(text);
    out.items = payload.aaData || [];
    out.message = payload.mensaje || null;
  } catch (err) {
    out.error = 'invalid_json';
    out.body = text.slice(0, 240);
  }
  return out;
}
"""


class CloudflareBlocked(Exception):
    pass


def env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def env_float(name: str, default: float) -> float:
    try:
        return float(env(name, str(default)))
    except ValueError:
        return default


def env_int(name: str, default: int) -> int:
    try:
        return int(env(name, str(default)))
    except ValueError:
        return default


def clean_text(value) -> str:
    text = html.unescape(HTML_TAG_RE.sub(" ", str(value or "")))
    return re.sub(r"\s+", " ", text).strip()


def map_item(item: dict) -> dict:
    title = clean_text(item.get("titulo"))
    description = clean_text(item.get("descripcion"))
    season, episode = extract_season_episode(f"{title} {description}")
    try:
        downloads = int(item.get("descargas") or 0)
    except (TypeError, ValueError):
        downloads = 0
    return {
        "id": item.get("id"),
        "title": title,
        "description": description,
        "downloads": downloads,
        "uploader": clean_text(item.get("nick")) or "Subdivx",
        "format": clean_text(item.get("formato")) or "SRT",
        "season": season,
        "episode": episode,
        "isPack": bool(item.get("pack")) or (season is not None and episode is None),
    }


class SubdivxBrowser:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self._manager = None
        self._browser = None
        self._context = None
        self._page = None
        self._last_search = 0.0
        self._last_solve_ms = None
        self._version = ""
        self.search_interval = env_float("SUBDIVX_SEARCH_INTERVAL", 5.0)
        self.max_queries = max(1, env_int("SUBDIVX_MAX_QUERIES", 2))
        self.max_attempts = max(1, env_int("SUBDIVX_MAX_ATTEMPTS", 4))
        self.solve_timeout = env_float("SUBDIVX_SOLVE_TIMEOUT", 90.0)
        self.solve_attempts = max(1, env_int("SUBDIVX_SOLVE_ATTEMPTS", 3))
        self.download_timeout = env_float("SUBDIVX_DOWNLOAD_TIMEOUT", 90.0) * 1000
        self.title_cache = TitleCache(ttl=env_float("SUBDIVX_TITLE_CACHE_TTL", 6 * 3600.0))

        server = env("SUBDIVX_PROXY_URL")
        if server:
            self.proxy = {
                "server": server,
                "username": env("SUBDIVX_PROXY_USERNAME"),
                "password": env("SUBDIVX_PROXY_PASSWORD"),
            }
            self.proxy = {key: value for key, value in self.proxy.items() if value}
        else:
            self.proxy = None

    # -- lifecycle ---------------------------------------------------------

    def _launch(self) -> None:
        from camoufox.sync_api import Camoufox

        headless = "virtual" if sys.platform.startswith("linux") else False
        logging.info("starting Camoufox (headless=%s, proxy=%s)", headless, bool(self.proxy))
        self._manager = Camoufox(
            headless=headless,
            humanize=True,
            geoip=False,
            i_know_what_im_doing=True,
        )
        self._browser = self._manager.__enter__()
        context_options = {}
        if self.proxy:
            context_options["proxy"] = self.proxy
        self._context = self._browser.new_context(**context_options)
        self._page = self._context.new_page()

    def _solve(self) -> None:
        for attempt in range(1, self.solve_attempts + 1):
            try:
                self._solve_once()
                return
            except CloudflareBlocked:
                if attempt >= self.solve_attempts:
                    raise
                logging.warning(
                    "challenge attempt %d/%d failed; rotating the browser for a new proxy IP",
                    attempt,
                    self.solve_attempts,
                )
                self.close()
                self._launch()

    def _is_challenge(self) -> bool:
        if not self._page:
            return True
        try:
            title = (self._page.title() or "").strip().lower()
            content = self._page.content().lower()
        except Exception:
            return True
        return (
            "just a moment" in title
            or "un momento" in title
            or "security verification" in content
            or "verificación de seguridad" in content
            or "verificando" in content
        )

    def _solve_once(self) -> None:
        if not self._page:
            raise CloudflareBlocked("browser not started")
        started = time.time()
        logging.info("passing Cloudflare challenge at %s", BASE_URL)
        self._page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60000)
        while time.time() - started < self.solve_timeout:
            try:
                if (self._page.title() or "").strip().lower() == "subdivx" and not self._is_challenge():
                    self._last_solve_ms = round((time.time() - started) * 1000)
                    logging.info("challenge passed in %sms", self._last_solve_ms)
                    return
            except Exception:
                pass
            self._page.wait_for_timeout(1500)
        raise CloudflareBlocked("Cloudflare challenge did not pass; check the proxy or solve it once in a visible browser")

    def _ensure(self) -> None:
        if not self._page or self._page.is_closed() or not self._browser or not self._browser.is_connected():
            self.close()
            self._launch()
            self._solve()
        elif self._is_challenge():
            self._solve()

    def _throttle(self) -> None:
        wait = self.search_interval - (time.monotonic() - self._last_search)
        if wait > 0:
            time.sleep(wait)
        self._last_search = time.monotonic()

    def close(self) -> None:
        for closer in (
            lambda: self._context and not self._context.is_closed() and self._context.close(),
            lambda: self._manager and self._manager.__exit__(None, None, None),
        ):
            try:
                closer()
            except Exception:
                pass
        self._page = None
        self._context = None
        self._browser = None
        self._manager = None

    # -- API ---------------------------------------------------------------

    def health(self) -> dict:
        return {
            "ok": True,
            "bridge": "subdivx",
            "browser": bool(self._page and not self._page.is_closed()),
            "challenge": self._is_challenge() if self._page else None,
            "lastSolveMs": self._last_solve_ms,
            "proxy": bool(self.proxy),
        }

    def warmup(self) -> dict:
        """Pass the challenge now so a user's search does not have to."""
        with self.lock:
            started = time.monotonic()
            self._ensure()
            warmed_ms = round((time.monotonic() - started) * 1000)
            payload = self.health()
        payload["warmedMs"] = warmed_ms
        return payload

    def search(
        self,
        titles,
        season: int | None,
        episode: int | None,
        series_key: str | None = None,
    ) -> dict:
        candidates = normalize_titles(titles)
        if not candidates:
            raise ValueError("query is required")
        requested = candidates[0]
        cache_key = str(series_key or "").strip()[:MAX_SERIES_KEY_CHARS]
        with self.lock:
            self._ensure()
            # The title that already won for this series goes first: re-trying
            # the losers costs latency, and the extension only grants 8 s when
            # another provider already has the exact episode.
            remembered = self.title_cache.get(cache_key)
            cached = bool(remembered)
            if remembered:
                candidates = [remembered] + [
                    item for item in candidates if item.lower() != remembered.lower()
                ]
            attempts = plan_search_attempts(candidates, season, episode, self.max_queries, self.max_attempts)
            collected: list[dict] = []
            tried: list[str] = []
            errors: list[str] = []
            messages: list[str] = []
            used_query = candidates[0]
            used_title = candidates[0]
            tried_remembered = False
            remembered_had_noise = False

            for attempt in attempts:
                current = attempt["query"]
                attempted_remembered = bool(remembered) and attempt["title"].lower() == remembered.lower()
                if attempted_remembered:
                    tried_remembered = True
                tried.append(current)
                self._throttle()
                result = self._page.evaluate(SEARCH_JS, {"query": current})
                if result.get("challenge"):
                    logging.warning("search hit a Cloudflare challenge; re-solving")
                    self._solve()
                    self._throttle()
                    result = self._page.evaluate(SEARCH_JS, {"query": current})
                if result.get("error"):
                    errors.append(str(result["error"]))
                    logging.warning("search error for %r: %s", current, result.get("error"))
                if result.get("message"):
                    messages.append(str(result["message"]))
                if result.get("version"):
                    self._version = result["version"]
                items = [map_item(item) for item in parse_ajax_items({"aaData": result.get("items") or []})]
                if items:
                    collected = items
                    used_query = current
                    used_title = attempt["title"]
                    break
                if attempted_remembered and (result.get("error") or result.get("message")):
                    # A rate limit or a failed request says nothing about whether
                    # the remembered title still works, so it must never evict it.
                    remembered_had_noise = True
                if result.get("message"):
                    logging.info("subdivx message for %r: %s", current, result.get("message"))

            if cache_key:
                # Evict only a remembered title that was really tried and came back
                # cleanly empty; a transient failure keeps it for the next search.
                if remembered and tried_remembered and not remembered_had_noise:
                    self.title_cache.delete(cache_key)
                if collected and used_title.lower() != requested.lower():
                    self.title_cache.put(cache_key, used_title)

            classified = classify_search(collected, errors, messages)
            if classified["ok"] is False:
                logging.warning("search %r failed: %s", used_query, classified.get("error"))
                return {
                    "ok": False,
                    "code": classified["code"],
                    "error": classified["error"],
                    "query": used_query,
                    "title": used_title,
                    "cached": cached,
                    "tried": tried,
                    "version": self._version,
                    "subtitles": [],
                }

            ranked = sorted(
                classified["items"],
                key=lambda item: (score_item(item, season, episode, used_query), item.get("downloads", 0)),
                reverse=True,
            )
            logging.info(
                "search %r (title %r, cached=%s) -> %d item(s) (tried %s)",
                used_query,
                used_title,
                cached,
                len(ranked),
                tried,
            )
            return {
                "ok": True,
                "query": used_query,
                "title": used_title,
                "cached": cached,
                "tried": tried,
                "version": self._version,
                "subtitles": ranked[:20],
            }

    def download(self, subtitle_id: int, season: int | None, episode: int | None) -> dict:
        with self.lock:
            self._ensure()
            page = self._context.new_page()
            try:
                download = self._download_once(page, subtitle_id, season, episode)
                if download is None:
                    self._solve()
                    download = self._download_once(page, subtitle_id, season, episode)
                if download is None:
                    raise CloudflareBlocked("download did not start")
                return download
            finally:
                try:
                    page.close()
                except Exception:
                    pass

    def _download_once(self, page, subtitle_id: int, season: int | None, episode: int | None):
        try:
            with page.expect_download(timeout=self.download_timeout) as expected:
                try:
                    page.goto(f"{BASE_URL}/descargar.php?f=1&id={int(subtitle_id)}", timeout=self.download_timeout)
                except Exception as err:
                    if "download is starting" not in str(err).lower():
                        logging.debug("download goto note: %s", err)
            download = expected.value
            path = download.path()
            try:
                with open(path, "rb") as handle:
                    raw = handle.read()
            finally:
                # Asgard runs at 98% disk; do not leave Playwright's temp ZIP behind.
                try:
                    os.unlink(path)
                except OSError:
                    pass
            result = extract_subtitle(
                raw,
                download.suggested_filename or "",
                season,
                episode,
            )
            return {"ok": True, **result}
        except Exception as err:
            if isinstance(err, (UnsupportedArchive, SubtitleNotFound)):
                raise
            logging.warning("download failed: %s", err)
            return None


BROWSER = SubdivxBrowser()
TOKEN = env("SUBDIVX_BRIDGE_TOKEN")
ALLOW_NO_AUTH = env("SUBDIVX_ALLOW_NO_AUTH", "0") == "1"
CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
}


class BridgeServer(HTTPServer):
    """Single-threaded on purpose: Playwright's sync objects are thread-affine.

    The keepalive therefore runs from service_actions, on this same thread,
    where the browser was created, never from a worker thread.
    """

    def __init__(self, *args, keepalive_interval: float = 0.0, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.keepalive_interval = keepalive_interval
        self._last_activity = time.monotonic()
        self._last_warm = time.monotonic()

    def note_activity(self) -> None:
        self._last_activity = time.monotonic()

    def mark_warm(self) -> None:
        self._last_warm = time.monotonic()

    def service_actions(self) -> None:
        self._maybe_keepalive()

    def _maybe_keepalive(self) -> None:
        if self.keepalive_interval <= 0:
            return
        now = time.monotonic()
        if now - max(self._last_activity, self._last_warm) < self.keepalive_interval:
            return
        # Stamp before warming: a warmup that keeps failing must not retry every
        # poll interval, and serve_forever polls twice a second.
        self._last_warm = now
        try:
            result = BROWSER.warmup()
            logging.info(
                "keepalive warm (%sms, challenge=%s)", result.get("warmedMs"), result.get("challenge")
            )
        except Exception as err:  # noqa: BLE001
            logging.warning("keepalive failed: %s", err)


class BridgeHandler(BaseHTTPRequestHandler):
    server_version = "CrunchyrollPlusSubdivxBridge/1.0"

    def log_message(self, fmt: str, *args) -> None:
        logging.info("%s - %s", self.address_string(), fmt % args)

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for key, value in CORS_HEADERS.items():
            self.send_header(key, value)
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass

    def _authorized(self) -> bool:
        if not TOKEN:
            return True
        header = self.headers.get("Authorization", "")
        return hmac.compare_digest(header, f"Bearer {TOKEN}")

    def _reject_auth(self) -> None:
        self._send_json(401, {"ok": False, "error": "unauthorized", "code": "unauthorized"})

    def _handle_error(self, err: Exception) -> None:
        if isinstance(err, CloudflareBlocked):
            self._send_json(503, {"ok": False, "error": str(err), "code": "cloudflare_blocked"})
        elif isinstance(err, UnsupportedArchive):
            self._send_json(415, {"ok": False, "error": str(err), "code": "unsupported_archive"})
        elif isinstance(err, SubtitleNotFound):
            self._send_json(404, {"ok": False, "error": str(err), "code": "subtitle_not_found"})
        elif isinstance(err, (ValueError, TypeError, KeyError)):
            self._send_json(400, {"ok": False, "error": str(err), "code": "invalid_request"})
        else:
            logging.error("bridge error: %s\n%s", err, traceback.format_exc())
            self._send_json(500, {"ok": False, "error": "bridge error", "code": "bridge_error"})

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        for key, value in CORS_HEADERS.items():
            self.send_header(key, value)
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._send_json(200, BROWSER.health())
            return

        match = re.fullmatch(r"/subtitles/(\d+)/download", parsed.path)
        if not match:
            self._send_json(404, {"ok": False, "error": "not found", "code": "not_found"})
            return
        if not self._authorized():
            self._reject_auth()
            return
        # Only a request that actually exercises the browser counts as activity:
        # /health is public and does nothing for the Cloudflare session, so letting
        # it reset the idle timer would suppress the keepalive indefinitely.
        self.server.note_activity()

        query = parse_qs(parsed.query)
        season = _optional_int(query.get("season", [None])[0])
        episode = _optional_int(query.get("episode", [None])[0])
        try:
            self._send_json(200, BROWSER.download(int(match.group(1)), season, episode))
        except Exception as err:  # noqa: BLE001
            self._handle_error(err)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/warmup":
            if not self._authorized():
                self._reject_auth()
                return
            try:
                payload = BROWSER.warmup()
                self.server.mark_warm()
                self._send_json(200, payload)
            except Exception as err:  # noqa: BLE001
                self._handle_error(err)
            return
        if parsed.path != "/subtitles/search":
            self._send_json(404, {"ok": False, "error": "not found", "code": "not_found"})
            return
        if not self._authorized():
            self._reject_auth()
            return
        self.server.note_activity()

        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY_BYTES:
                raise ValueError("invalid body length")
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            query = str(payload.get("query") or "").strip()[:MAX_QUERY_CHARS]
            raw_titles = payload.get("titles")
            if isinstance(raw_titles, list):
                titles = [str(value).strip()[:MAX_QUERY_CHARS] for value in raw_titles if value is not None]
            else:
                titles = [query] if query else []
            if not query:
                # Older callers send only `query`; the candidates carry the rest.
                query = next((title for title in titles if title), "")
            if not query:
                raise ValueError("query is required")
            season = _optional_int(payload.get("season"))
            episode = _optional_int(payload.get("episode"))
            series_key = str(payload.get("seriesKey") or "").strip()
            self._send_json(200, BROWSER.search(titles or [query], season, episode, series_key))
        except Exception as err:  # noqa: BLE001
            self._handle_error(err)


def _optional_int(value) -> int | None:
    if value is None or value == "":
        return None
    number = int(value)
    if number < 0 or number > 10000:
        raise ValueError("episode/season out of range")
    return number


def main() -> int:
    parser = argparse.ArgumentParser(description="Crunchyroll+ Subdivx bridge")
    parser.add_argument("--host", default=env("SUBDIVX_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=env_int("SUBDIVX_PORT", DEFAULT_PORT))
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        stream=sys.stderr,
    )
    if not TOKEN and not ALLOW_NO_AUTH:
        logging.error("SUBDIVX_BRIDGE_TOKEN is required; set it, or SUBDIVX_ALLOW_NO_AUTH=1 only for a local dev bridge")
        return 2
    if not TOKEN:
        logging.warning("auth disabled by SUBDIVX_ALLOW_NO_AUTH=1")
    logging.info("listening on http://%s:%s (auth=%s, proxy=%s)", args.host, args.port, bool(TOKEN), bool(BROWSER.proxy))

    server = BridgeServer(
        (args.host, args.port),
        BridgeHandler,
        keepalive_interval=env_float("SUBDIVX_KEEPALIVE_INTERVAL", 180.0),
    )
    logging.info(
        "keepalive every %ss (0 disables)", server.keepalive_interval
    )
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        logging.info("shutting down")
    finally:
        server.server_close()
        BROWSER.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
