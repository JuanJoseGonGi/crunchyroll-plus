"""Unit tests for the pure Subdivx helpers. Run with:
python3 -m unittest discover -s tools/subdivx-bridge -p 'test_*.py'
"""

import io
import unittest
import zipfile

from subdivx import (
    SubtitleNotFound,
    TitleCache,
    UnsupportedArchive,
    build_queries,
    classify_search,
    extract_season_episode,
    extract_subtitle,
    format_for_name,
    normalize_titles,
    parse_ajax_items,
    parse_version_suffix,
    plan_search_attempts,
    score_item,
    select_subtitle_file,
)

SRT = """1
00:00:01,000 --> 00:00:02,500
Hola, mundo

2
00:00:03,000 --> 00:00:04,000
Segunda línea
"""

ASS = """[Script Info]
Title: Test

[Events]
Format: Layer, Start, End, Style, Text
Dialogue: 0,0:00:01.00,0:00:02.00,Default,Hola
"""


def make_zip(files: dict[str, str]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, text in files.items():
            archive.writestr(name, text)
    return buffer.getvalue()


class ProtocolTests(unittest.TestCase):
    def test_version_suffix(self):
        html = '<script src="/inc/index-min.js?v=4.62"></script>'
        self.assertEqual(parse_version_suffix(html), "462")
        self.assertEqual(parse_version_suffix("<html></html>"), "")

    def test_build_queries(self):
        self.assertEqual(
            build_queries("Sousou.no.Frieren", 1, 1),
            ["Sousou no Frieren S01E01", "Sousou no Frieren 1x01", "Sousou no Frieren S01", "Sousou no Frieren"],
        )
        self.assertEqual(build_queries("Frieren", None, None), ["Frieren"])
        self.assertEqual(build_queries("Sousou no Frieren (2026)", 1, 1)[-1], "Sousou no Frieren")
        self.assertEqual(build_queries("   "), [])

    def test_parse_ajax_items(self):
        self.assertEqual(parse_ajax_items({"aaData": [{"id": 1}]}), [{"id": 1}])
        self.assertEqual(parse_ajax_items({"aaData": None}), [])
        self.assertEqual(parse_ajax_items([]), [])

    def test_extract_season_episode(self):
        self.assertEqual(extract_season_episode("Show S01E02"), (1, 2))
        self.assertEqual(extract_season_episode("Show 1x02"), (1, 2))
        self.assertEqual(extract_season_episode("Show Cap 5"), (None, 5))
        self.assertEqual(extract_season_episode("Show S02"), (2, None))
        self.assertEqual(extract_season_episode("Show"), (None, None))

    def test_classify_search_separates_empty_from_failure(self):
        self.assertEqual(classify_search([{"id": 1}])["items"], [{"id": 1}])
        self.assertEqual(classify_search([], [], [])["ok"], True)
        failed = classify_search([], ["invalid_json"], [])
        self.assertEqual(failed["ok"], False)
        self.assertEqual(failed["code"], "search_failed")
        limited = classify_search([], [], ["Por favor espera unos segundos"])
        self.assertEqual(limited["ok"], False)
        self.assertEqual(limited["code"], "rate_limited")
        self.assertEqual(classify_search([], ["boom"], ["wait"])["code"], "search_failed")

    def test_score_item_prefers_exact_episode(self):
        exact = {"titulo": "Show S01E02", "descripcion": "", "descargas": 10, "comentarios": 0}
        pack = {"titulo": "Show S01", "descripcion": "28 capítulos", "descargas": 500, "comentarios": 5}
        self.assertGreater(score_item(exact, 1, 2, "Show"), score_item(pack, 1, 2, "Show"))


class SelectionTests(unittest.TestCase):
    def test_selects_matching_episode_from_pack(self):
        names = [
            "Show_-_01_(1080p).srt",
            "Show_-_02_(1080p).srt",
            "Show_-_03_(1080p).srt",
        ]
        picked = select_subtitle_file(names, 1, 2)
        self.assertEqual(picked.name, "Show_-_02_(1080p).srt")
        self.assertEqual(picked.picked_by, "episode")

    def test_selects_explicit_sxxexx(self):
        names = ["Show.S01E01.srt", "Show.S01E02.srt", "Show.S01E03.srt"]
        picked = select_subtitle_file(names, 1, 3)
        self.assertEqual(picked.name, "Show.S01E03.srt")

    def test_does_not_confuse_season_number_with_episode(self):
        names = ["Show.S01E02.srt", "Show.S01E03.srt"]
        picked = select_subtitle_file(names, 1, 1)
        self.assertEqual(picked.picked_by, "first")
        self.assertEqual(picked.name, "Show.S01E02.srt")

    def test_single_and_first_fallback(self):
        self.assertEqual(select_subtitle_file(["only.srt"], 1, 1).picked_by, "single")
        picked = select_subtitle_file(["b.srt", "a.srt"], 1, 9)
        self.assertEqual(picked.name, "a.srt")
        self.assertEqual(picked.picked_by, "first")

    def test_rejects_empty_pack(self):
        with self.assertRaises(SubtitleNotFound):
            select_subtitle_file(["readme.txt"], 1, 1)


class ExtractionTests(unittest.TestCase):
    def test_zip_extracts_episode(self):
        data = make_zip({"Show_-_01.srt": SRT, "Show_-_02.srt": SRT + "\n02\n"})
        result = extract_subtitle(data, season=1, episode=2)
        self.assertEqual(result["filename"], "Show_-_02.srt")
        self.assertEqual(result["format"], "srt")
        self.assertIn("Hola", result["text"])
        self.assertEqual(result["pickedBy"], "episode")
        self.assertEqual(result["fileCount"], 2)

    def test_zip_ass(self):
        data = make_zip({"Show 01.ass": ASS})
        result = extract_subtitle(data, season=1, episode=1)
        self.assertEqual(result["format"], "ass")
        self.assertIn("[Script Info]", result["text"])

    def test_raw_srt_and_ass(self):
        srt = extract_subtitle(SRT.encode("utf-8"), "episode.srt")
        self.assertEqual(srt["format"], "srt")
        self.assertEqual(srt["pickedBy"], "raw")

        ass = extract_subtitle(ASS.encode("utf-8"), "episode.ass")
        self.assertEqual(ass["format"], "ass")

    def test_rar_is_rejected(self):
        with self.assertRaises(UnsupportedArchive):
            extract_subtitle(b"Rar!\x1a\x07\x00rest", "pack.rar")

    def test_zip_without_subtitles(self):
        with self.assertRaises(SubtitleNotFound):
            extract_subtitle(make_zip({"readme.txt": "nope"}), "pack.zip")

    def test_format_detection(self):
        self.assertEqual(format_for_name("x.srt"), "srt")
        self.assertEqual(format_for_name("x.ass"), "ass")
        self.assertEqual(format_for_name("x.vtt"), "vtt")
        self.assertEqual(format_for_name("x", WEBVTT), "vtt")
        self.assertEqual(format_for_name("x", ASS), "ass")


class TitleCandidateTests(unittest.TestCase):
    def test_normalize_titles_dedupes_and_caps(self):
        self.assertEqual(
            normalize_titles(["Frieren", "Frieren", "Sousou.no.Frieren", "", None, "Sousou no Frieren"]),
            ["Frieren", "Sousou no Frieren"],
        )
        # Subdivx stores series without a year, so the year variant collapses too.
        self.assertEqual(normalize_titles(["Sousou no Frieren (2026)", "Sousou no Frieren"]), ["Sousou no Frieren"])
        self.assertEqual(normalize_titles(["a", "b", "c", "d", "e"]), ["a", "b", "c", "d"])
        self.assertEqual(normalize_titles([]), [])

    def test_plan_orders_the_base_title_first(self):
        attempts = plan_search_attempts(["Sousou no Frieren"], 1, 1, max_queries=2, max_attempts=4)
        self.assertEqual(
            [(item["title"], item["query"]) for item in attempts],
            [("Sousou no Frieren", "Sousou no Frieren"), ("Sousou no Frieren", "Sousou no Frieren S01E01")],
        )

    def test_plan_gives_every_candidate_a_chance(self):
        # The regression this pins: one wide ladder on the first title must not
        # starve the fallback titles the extension sent on purpose.
        attempts = plan_search_attempts(
            ["Frieren", "Sousou no Frieren", "Frieren Beyond Journeys End"], 1, 1, max_queries=4, max_attempts=4
        )
        titles = [item["title"] for item in attempts]
        self.assertEqual(titles[0], "Frieren")
        self.assertEqual(set(titles), {"Frieren", "Sousou no Frieren", "Frieren Beyond Journeys End"})
        self.assertEqual(len(attempts), 4)
        self.assertEqual(attempts[-1]["query"], "Frieren Beyond Journeys End")

    def test_plan_without_season_tries_each_title_once(self):
        attempts = plan_search_attempts(["Frieren", "Sousou no Frieren"], None, None, max_queries=2, max_attempts=4)
        self.assertEqual([item["query"] for item in attempts], ["Frieren", "Sousou no Frieren"])

    def test_plan_honours_the_hard_attempt_cap(self):
        attempts = plan_search_attempts(["a", "b", "c"], 1, 1, max_queries=4, max_attempts=1)
        self.assertEqual([item["query"] for item in attempts], ["a"])
        self.assertEqual(plan_search_attempts([], 1, 1), [])


class TitleCacheTests(unittest.TestCase):
    def test_remembers_under_the_series_key(self):
        cache = TitleCache(ttl=100, max_entries=2, clock=lambda: 1000.0)
        cache.put("anilist:18886", "Sousou no Frieren")
        self.assertEqual(cache.get("anilist:18886"), "Sousou no Frieren")
        self.assertEqual(cache.get("ANILIST:18886"), "Sousou no Frieren")
        self.assertIsNone(cache.get("anilist:999"))

    def test_requires_a_key(self):
        # R3-002: without a series identity two shows searched under the same
        # title string would share an entry, so no key means no cache at all.
        cache = TitleCache(ttl=100, max_entries=2, clock=lambda: 1000.0)
        cache.put(None, "Sousou no Frieren")
        cache.put("   ", "Sousou no Frieren")
        self.assertIsNone(cache.get(None))
        self.assertIsNone(cache.get(""))

    def test_expires_after_the_ttl(self):
        now = [1000.0]
        cache = TitleCache(ttl=100, max_entries=4, clock=lambda: now[0])
        cache.put("anilist:1", "Sousou no Frieren")
        now[0] += 99
        self.assertEqual(cache.get("anilist:1"), "Sousou no Frieren")
        now[0] += 2
        self.assertIsNone(cache.get("anilist:1"))

    def test_evicts_the_least_recently_used(self):
        cache = TitleCache(ttl=1000, max_entries=2, clock=lambda: 1000.0)
        cache.put("a", "alpha")
        cache.put("b", "beta")
        cache.get("a")
        cache.put("c", "gamma")
        self.assertEqual(cache.get("a"), "alpha")
        self.assertIsNone(cache.get("b"))
        self.assertEqual(cache.get("c"), "gamma")

    def test_delete_removes_the_entry(self):
        cache = TitleCache(ttl=1000, max_entries=4, clock=lambda: 1000.0)
        cache.put("anilist:1", "Sousou no Frieren")
        cache.delete("anilist:1")
        self.assertIsNone(cache.get("anilist:1"))
        cache.delete("missing")


WEBVTT = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n"


if __name__ == "__main__":
    unittest.main()
