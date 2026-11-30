"""HTTP surface tests for the bridge. No browser, no network:
the Camoufox-backed BROWSER is replaced by a stub, and the server still runs the
real Handler and BridgeServer.service_actions.

Run with:
python3 -m unittest discover -s tools/subdivx-bridge -p 'test_*.py'
"""

import http.client
import json
import threading
import time
import unittest

import bridge


class StubBrowser:
    def __init__(self):
        self.searches = []
        self.warms = 0
        self.fail_warm = False

    def health(self):
        return {"ok": True, "bridge": "subdivx", "challenge": False}

    def warmup(self):
        self.warms += 1
        if self.fail_warm:
            raise bridge.CloudflareBlocked("stub challenge")
        payload = self.health()
        payload["warmedMs"] = 1
        return payload

    def search(self, titles, season, episode, series_key=None):
        self.searches.append({"titles": titles, "season": season, "episode": episode, "series_key": series_key})
        return {
            "ok": True,
            "query": titles[0],
            "title": titles[0],
            "tried": [titles[0]],
            "subtitles": [],
        }

    def download(self, subtitle_id, season, episode):
        return {"ok": True, "text": "stub"}

    def close(self):
        pass


class ServerTestCase(unittest.TestCase):
    token = "test-token"

    def setUp(self):
        self.stub = StubBrowser()
        self.original_browser = bridge.BROWSER
        self.original_token = bridge.TOKEN
        bridge.BROWSER = self.stub
        bridge.TOKEN = self.token
        self.server = bridge.BridgeServer(("127.0.0.1", 0), bridge.BridgeHandler, keepalive_interval=0)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        bridge.BROWSER = self.original_browser
        bridge.TOKEN = self.original_token

    def request(self, method, path, body=None, token=None, raw_body=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        payload = raw_body if raw_body is not None else (json.dumps(body) if body is not None else None)
        connection.request(method, path, body=payload, headers=headers)
        response = connection.getresponse()
        data = json.loads(response.read().decode("utf-8") or "{}")
        connection.close()
        return response.status, data


class WarmupTests(ServerTestCase):
    def test_warmup_requires_the_token(self):
        status, data = self.request("POST", "/warmup")
        self.assertEqual(status, 401)
        self.assertEqual(data["code"], "unauthorized")
        self.assertEqual(self.stub.warms, 0)

    def test_warmup_warms_and_reports_health(self):
        status, data = self.request("POST", "/warmup", token=self.token)
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])
        self.assertIn("warmedMs", data)
        self.assertEqual(self.stub.warms, 1)

    def test_health_stays_public(self):
        status, data = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])


class SearchBodyTests(ServerTestCase):
    def test_candidate_titles_reach_the_browser(self):
        status, _ = self.request(
            "POST",
            "/subtitles/search",
            {"query": "Frieren", "titles": ["Frieren", "Sousou no Frieren"], "season": 1, "episode": 2},
            token=self.token,
        )
        self.assertEqual(status, 200)
        self.assertEqual(self.stub.searches[0]["titles"], ["Frieren", "Sousou no Frieren"])
        self.assertEqual(self.stub.searches[0]["episode"], 2)

    def test_series_key_reaches_the_browser(self):
        self.request(
            "POST",
            "/subtitles/search",
            {"query": "Frieren", "titles": ["Frieren"], "seriesKey": "anilist:18886"},
            token=self.token,
        )
        self.assertEqual(self.stub.searches[0]["series_key"], "anilist:18886")

        self.request("POST", "/subtitles/search", {"query": "Frieren"}, token=self.token)
        self.assertEqual(self.stub.searches[1]["series_key"], "")

    def test_query_only_callers_still_work(self):
        status, _ = self.request(
            "POST", "/subtitles/search", {"query": "Sousou.no.Frieren", "season": 1}, token=self.token
        )
        self.assertEqual(status, 200)
        self.assertEqual(self.stub.searches[0]["titles"], ["Sousou.no.Frieren"])

    def test_empty_titles_fall_back_to_the_query(self):
        status, _ = self.request(
            "POST", "/subtitles/search", {"query": "Frieren", "titles": []}, token=self.token
        )
        self.assertEqual(status, 200)
        self.assertEqual(self.stub.searches[0]["titles"], ["Frieren"])

    def test_search_without_a_query_is_rejected(self):
        status, data = self.request("POST", "/subtitles/search", {"titles": []}, token=self.token)
        self.assertEqual(status, 400)
        self.assertEqual(data["code"], "invalid_request")
        self.assertEqual(self.stub.searches, [])

    def test_search_requires_the_token(self):
        status, _ = self.request("POST", "/subtitles/search", {"query": "Frieren"})
        self.assertEqual(status, 401)
        self.assertEqual(self.stub.searches, [])


class ActivityTests(ServerTestCase):
    """R3-001 / R4-2: only browser-exercising requests may refresh the idle timer.

    A public /health probe or an unauthorized call says nothing about whether the
    Cloudflare session is still solved; letting it reset the timer suppressed the
    keepalive and pushed the 25-39 s solve back onto the user's next search.
    """

    def age_everything(self):
        aged = time.monotonic() - 10_000
        self.server._last_activity = aged
        self.server._last_warm = aged
        return aged

    def test_health_probe_does_not_reset_the_idle_timer(self):
        aged = self.age_everything()
        self.request("GET", "/health")
        self.assertEqual(self.server._last_activity, aged)

    def test_unknown_path_does_not_reset_the_idle_timer(self):
        aged = self.age_everything()
        self.request("GET", "/nope")
        self.assertEqual(self.server._last_activity, aged)

    def test_unauthorized_search_does_not_reset_the_idle_timer(self):
        aged = self.age_everything()
        self.request("POST", "/subtitles/search", {"query": "Frieren"})
        self.assertEqual(self.server._last_activity, aged)

    def test_authorized_search_resets_the_idle_timer(self):
        self.age_everything()
        self.request("POST", "/subtitles/search", {"query": "Frieren"}, token=self.token)
        self.assertGreater(self.server._last_activity, time.monotonic() - 300)

    def test_explicit_warmup_restamps_the_keepalive(self):
        self.age_everything()
        self.request("POST", "/warmup", token=self.token)
        self.assertGreater(self.server._last_warm, time.monotonic() - 300)


class FakeSearchPage:
    """Just enough page for SubdivxBrowser.search: results per search term."""

    def __init__(self, results):
        self.results = results
        self.queries = []

    def evaluate(self, script, payload):
        self.queries.append(payload["query"])
        answer = self.results.get(payload["query"], [])
        if isinstance(answer, dict):
            return answer
        return {"items": answer, "version": "462"}

    def is_closed(self):
        return False


def pack(title):
    return {"id": 687407, "titulo": title, "descripcion": "28 capítulos", "descargas": 400, "nick": "Nanao"}


def make_browser(results):
    browser = object.__new__(bridge.SubdivxBrowser)
    browser.lock = threading.Lock()
    browser._page = FakeSearchPage(results)
    browser._version = ""
    browser._last_solve_ms = None
    browser.max_queries = 2
    browser.max_attempts = 4
    browser.title_cache = bridge.TitleCache(ttl=1000, max_entries=8)
    browser._ensure = lambda: None
    browser._throttle = lambda: None
    return browser


class TitleCacheWiringTests(unittest.TestCase):
    """R3-002 / R4-1 at the call site, not just in the cache class."""

    def test_a_winning_fallback_title_is_cached_under_the_series_key(self):
        browser = make_browser({"Frieren": [], "Frieren S01E01": [], "Sousou no Frieren": [pack("Sousou no Frieren S01")]})
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key="anilist:18886")
        self.assertEqual(browser.title_cache.get("anilist:18886"), "Sousou no Frieren")
        self.assertEqual(
            browser._page.queries,
            ["Frieren", "Frieren S01E01", "Sousou no Frieren"],
        )

    def test_without_a_series_key_nothing_is_cached(self):
        browser = make_browser({"Frieren": [], "Frieren S01E01": [], "Sousou no Frieren": [pack("Sousou no Frieren S01")]})
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key=None)
        self.assertEqual(len(browser.title_cache._entries), 0)

    def test_the_cached_winner_is_tried_first(self):
        results = {"Frieren": [], "Frieren S01E01": [], "Sousou no Frieren": [pack("Sousou no Frieren S01")]}
        browser = make_browser(results)
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key="anilist:18886")
        browser._page.queries.clear()
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key="anilist:18886")
        self.assertEqual(browser._page.queries, ["Sousou no Frieren"])

    def test_a_dead_cached_winner_is_dropped(self):
        # R4-1: this is what kept a stale title in the preferred slot for 6 h.
        results = {"Frieren": [], "Frieren S01E01": [], "Sousou no Frieren": [pack("Sousou no Frieren S01")]}
        browser = make_browser(results)
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key="anilist:18886")
        results["Sousou no Frieren"] = []
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key="anilist:18886")
        self.assertIsNone(browser.title_cache.get("anilist:18886"))

    def test_a_transient_failure_keeps_the_cached_winner(self):
        # R3-1 / R4-001: a rate limit or a challenge must not evict an entry that
        # is still good, or the next search re-pays the full ladder past the grace.
        results = {"Frieren": [], "Frieren S01E01": [], "Sousou no Frieren": [pack("Sousou no Frieren S01")]}
        browser = make_browser(results)
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key="anilist:18886")
        failure = {"items": [], "error": "search_failed: boom", "version": "462"}
        # A real outage fails every query of the ladder, including the variants.
        for query in ("Frieren", "Frieren S01E01", "Sousou no Frieren", "Sousou no Frieren S01E01"):
            results[query] = failure
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key="anilist:18886")
        self.assertEqual(browser.title_cache.get("anilist:18886"), "Sousou no Frieren")

    def test_two_series_with_the_same_title_do_not_share_an_entry(self):
        results = {"Frieren": [], "Frieren S01E01": [], "Sousou no Frieren": [pack("Sousou no Frieren S01")]}
        browser = make_browser(results)
        browser.search(["Frieren", "Sousou no Frieren"], 1, 1, series_key="anilist:18886")
        self.assertIsNone(browser.title_cache.get("anilist:999"))


class KeepaliveTests(unittest.TestCase):
    def setUp(self):
        self.stub = StubBrowser()
        self.original_browser = bridge.BROWSER
        bridge.BROWSER = self.stub
        self.server = bridge.BridgeServer(("127.0.0.1", 0), bridge.BridgeHandler, keepalive_interval=180)

    def tearDown(self):
        self.server.server_close()
        bridge.BROWSER = self.original_browser

    def age(self, seconds):
        now = time.monotonic() - seconds
        self.server._last_activity = now
        self.server._last_warm = now

    def test_skips_a_recently_used_bridge(self):
        self.server.service_actions()
        self.assertEqual(self.stub.warms, 0)

    def test_warms_an_idle_bridge(self):
        self.age(181)
        self.server.service_actions()
        self.assertEqual(self.stub.warms, 1)

    def test_disabled_interval_never_warms(self):
        self.server.keepalive_interval = 0
        self.age(10_000)
        self.server.service_actions()
        self.assertEqual(self.stub.warms, 0)

    def test_a_failing_warm_is_not_retried_on_every_poll(self):
        self.stub.fail_warm = True
        self.age(181)
        for _ in range(20):
            self.server.service_actions()
        self.assertEqual(self.stub.warms, 1)


if __name__ == "__main__":
    unittest.main()
