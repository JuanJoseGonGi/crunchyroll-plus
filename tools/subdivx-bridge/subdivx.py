"""Pure Subdivx protocol and archive helpers for the bridge service.

No network and no browser here: these functions are safe to unit test and are
shared by bridge.py. The protocol is the one Subdivx's own frontend uses:

    GET  /                                   -> version suffix (index-min.js?v=X.Y)
    GET  /inc/gt.php?gt=1                    -> {"token": "..."}
    POST /inc/ajax.php                       -> {"aaData": [...], "mensaje": "..."}
    GET  /descargar.php?f=1&id=<id>          -> ZIP (usually) with .srt files
"""

from __future__ import annotations

import io
import os
import re
import time
import zipfile
from collections import OrderedDict
from dataclasses import dataclass
from typing import Iterable

SUBTITLE_EXTENSIONS = (".srt", ".ass", ".ssa", ".vtt")
MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024
MAX_TITLE_CANDIDATES = 4

VERSION_RE = re.compile(r"(?:index-min\.js|sdx-min\.css)\?v=([0-9.]+)", re.IGNORECASE)
EPISODE_RE = re.compile(r"\bS(?P<season>\d{1,2})E(?P<episode>\d{1,3})\b", re.IGNORECASE)
EPISODE_X_RE = re.compile(r"\b(?P<season>\d{1,2})x(?P<episode>\d{1,3})\b", re.IGNORECASE)
SEASON_RE = re.compile(r"\bS(?P<season>\d{1,2})\b", re.IGNORECASE)
SEASON_WORD_RE = re.compile(r"\b(?:temporada|season)\s*(?P<season>\d{1,2})\b", re.IGNORECASE)
CAP_RE = re.compile(r"\b(?:cap|cap[ií]tulo|episodio|ep)\s*[._-]?(?P<episode>\d{1,3})\b", re.IGNORECASE)


class UnsupportedArchive(Exception):
    """The response was a RAR (or another archive Python's stdlib cannot read)."""


class SubtitleNotFound(Exception):
    """The response contained no subtitle file."""


@dataclass
class PickedSubtitle:
    name: str
    picked_by: str
    file_count: int


def normalize_query(query: str | None) -> str:
    text = re.sub(r"[._]+", " ", str(query or ""))
    # Subdivx titles rarely carry a disambiguation year; drop a trailing
    # "(2026)" / "2026" so a canonical AnimeTosho name still matches.
    text = re.sub(r"\s*\((?:19|20)\d{2}\)\s*$", "", text)
    text = re.sub(r"\s+(?:19|20)\d{2}\s*$", "", text)
    return re.sub(r"\s+", " ", text).strip()


def parse_version_suffix(html: str) -> str:
    match = VERSION_RE.search(html or "")
    return match.group(1).replace(".", "") if match else ""


def build_queries(title: str | None, season: int | None = None, episode: int | None = None) -> list[str]:
    base = normalize_query(title)
    if not base:
        return []

    out: list[str] = []
    if season and episode:
        out.append(f"{base} S{season:02d}E{episode:02d}")
        out.append(f"{base} {season}x{episode:02d}")
    if season:
        out.append(f"{base} S{season:02d}")
    out.append(base)

    seen: set[str] = set()
    ordered: list[str] = []
    for query in out:
        key = query.lower()
        if key not in seen:
            seen.add(key)
            ordered.append(query)
    return ordered


def normalize_titles(titles: Iterable[str] | None, limit: int = MAX_TITLE_CANDIDATES) -> list[str]:
    """Normalize the caller's title candidates, dedupe case-insensitively, cap them."""
    seen: set[str] = set()
    ordered: list[str] = []
    for candidate in titles or []:
        title = normalize_query(candidate)
        if not title:
            continue
        key = title.lower()
        if key in seen:
            continue
        seen.add(key)
        ordered.append(title)
        if len(ordered) >= max(1, limit):
            break
    return ordered


def plan_search_attempts(
    titles: Iterable[str] | None,
    season: int | None = None,
    episode: int | None = None,
    max_queries: int = 2,
    max_attempts: int = 4,
) -> list[dict]:
    """Order the (title, query) attempts across the caller's candidate titles.

    The first title gets the episode-variant ladder, base title first; the rest
    are only tried when it came back empty. Every later title keeps one attempt,
    so a wide ladder on the primary title cannot starve the fallbacks, and the
    whole search stays inside max_attempts requests.
    """
    candidates = normalize_titles(titles)
    if not candidates:
        return []
    query_budget = max(1, int(max_queries))
    attempt_budget = max(1, int(max_attempts))

    attempts: list[dict] = []
    for index, title in enumerate(candidates):
        remaining = attempt_budget - len(attempts)
        if remaining <= 0:
            break
        built = build_queries(title, season, episode)
        if not built:
            continue
        slots_after = len(candidates) - index - 1
        quota = max(1, min(query_budget, remaining - slots_after))
        base = built[-1]
        ladder = [base] + [item for item in built if item != base]
        for query in ladder[:quota]:
            attempts.append({"title": title, "query": query})
    return attempts


class TitleCache:
    """Remember which candidate title worked, keyed by the series identity.

    The key is a series id (`anilist:<id>` / `imdb:<id>`), never the caller's
    title string: two different shows searched under the same string would share
    an entry, and because the search stops at the first non-empty result one
    show's subtitles could come back for the other. No key means no caching.

    TTL bounds staleness, the LRU cap bounds memory, and a caller-supplied clock
    keeps it unit-testable.
    """

    def __init__(self, ttl: float = 6 * 3600.0, max_entries: int = 256, clock=None) -> None:
        self.ttl = float(ttl)
        self.max_entries = max(1, int(max_entries))
        self._clock = clock or time.monotonic
        self._entries: OrderedDict[str, tuple[float, str]] = OrderedDict()

    @staticmethod
    def _key(key: str | None) -> str:
        return str(key or "").strip().lower()

    def get(self, key: str | None) -> str | None:
        normalized = self._key(key)
        if not normalized:
            return None
        entry = self._entries.get(normalized)
        if entry is None:
            return None
        stored_at, winner = entry
        if self.ttl > 0 and self._clock() - stored_at >= self.ttl:
            self._entries.pop(normalized, None)
            return None
        self._entries.move_to_end(normalized)
        return winner

    def put(self, key: str | None, winner: str | None) -> None:
        normalized = self._key(key)
        value = normalize_query(winner)
        if not normalized or not value or self.ttl <= 0:
            return
        self._entries[normalized] = (self._clock(), value)
        self._entries.move_to_end(normalized)
        while len(self._entries) > self.max_entries:
            self._entries.popitem(last=False)

    def delete(self, key: str | None) -> None:
        normalized = self._key(key)
        if normalized:
            self._entries.pop(normalized, None)


def parse_ajax_items(payload) -> list[dict]:
    if isinstance(payload, dict):
        items = payload.get("aaData")
        return items if isinstance(items, list) else []
    return []


def classify_search(items: list[dict], errors: list[str] | None = None, messages: list[str] | None = None) -> dict:
    """Distinguish a clean empty search from a failed or rate-limited one.

    The bridge must never return ok=true with an empty list when the request
    itself failed; the extension would silently show nothing instead of a
    warning the user can act on.
    """
    if items:
        return {"ok": True, "items": items}

    present_errors = [value for value in (errors or []) if value]
    present_messages = [value for value in (messages or []) if value]
    if present_errors:
        return {"ok": False, "code": "search_failed", "error": present_errors[-1]}
    if present_messages:
        return {"ok": False, "code": "rate_limited", "error": present_messages[-1]}
    return {"ok": True, "items": []}


def extract_season_episode(text: str | None) -> tuple[int | None, int | None]:
    value = str(text or "")
    match = EPISODE_RE.search(value) or EPISODE_X_RE.search(value)
    if match:
        return int(match.group("season")), int(match.group("episode"))
    cap = CAP_RE.search(value)
    if cap:
        return None, int(cap.group("episode"))
    season = SEASON_WORD_RE.search(value) or SEASON_RE.search(value)
    if season:
        return int(season.group("season")), None
    return None, None


def _tokens(text: str) -> set[str]:
    return {token for token in normalize_query(text).lower().split() if len(token) > 1}


def score_item(item: dict, season: int | None, episode: int | None, query: str = "") -> int:
    haystack = f"{item.get('titulo', '')} {item.get('descripcion', '')}"
    score = 0

    parsed_season, parsed_episode = extract_season_episode(haystack)
    if season and parsed_season == season:
        score += 60
    if episode and parsed_episode == episode:
        score += 120
    if episode and parsed_episode is None:
        score += 20  # packs are still useful: the download picks the episode

    query_tokens = _tokens(query)
    if query_tokens:
        score += 5 * len(query_tokens & _tokens(haystack))

    try:
        score += min(int(item.get("descargas") or 0) // 25, 50)
    except (TypeError, ValueError):
        pass
    try:
        score += min(int(item.get("comentarios") or 0) * 2, 10)
    except (TypeError, ValueError):
        pass
    return score


def _has_explicit_episode(name: str) -> bool:
    return bool(EPISODE_RE.search(name) or EPISODE_X_RE.search(name))


def _episode_score(name: str, season: int | None, episode: int | None) -> int:
    if not episode:
        return 0

    explicit = EPISODE_RE.search(name) or EPISODE_X_RE.search(name)
    if explicit:
        found_season = int(explicit.group("season"))
        found_episode = int(explicit.group("episode"))
        if found_episode != episode:
            return 0
        if season and found_season != season:
            return 0
        return 120

    cap = CAP_RE.search(name)
    if cap and int(cap.group("episode")) == episode:
        return 100

    # A bare number between separators, e.g. "... Frieren_-_01_(Dual Audio).srt".
    bare = re.search(rf"(?<!\d)0?{episode}(?!\d)", name)
    if bare:
        return 70
    return 0


def select_subtitle_file(
    names: Iterable[str],
    season: int | None = None,
    episode: int | None = None,
) -> PickedSubtitle:
    candidates = [
        name
        for name in names
        if name
        and not name.endswith("/")
        and "__MACOSX" not in name
        and name.lower().endswith(SUBTITLE_EXTENSIONS)
    ]
    if not candidates:
        raise SubtitleNotFound("archive contains no .srt/.ass/.ssa/.vtt file")

    if len(candidates) == 1:
        return PickedSubtitle(candidates[0], "single", 1)

    scored = sorted(
        ((_episode_score(name, season, episode), name) for name in candidates),
        key=lambda pair: (-pair[0], pair[1].lower()),
    )
    if scored and scored[0][0] > 0:
        return PickedSubtitle(scored[0][1], "episode", len(candidates))
    return PickedSubtitle(sorted(candidates, key=str.lower)[0], "first", len(candidates))


def format_for_name(name: str, text: str = "") -> str:
    lower = str(name or "").lower()
    if lower.endswith((".ass", ".ssa")):
        return "ass"
    if lower.endswith(".vtt"):
        return "vtt"
    if lower.endswith(".srt"):
        return "srt"
    trimmed = str(text or "").lstrip("\ufeff \t\r\n")
    if trimmed.startswith("[Script Info]") or re.search(r"^Dialogue:", trimmed, re.MULTILINE):
        return "ass"
    if trimmed.upper().startswith("WEBVTT"):
        return "vtt"
    return "srt"


def decode_subtitle_bytes(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace")


def extract_subtitle(
    data: bytes,
    filename: str = "",
    season: int | None = None,
    episode: int | None = None,
) -> dict:
    """Return {filename, format, text, pickedBy, fileCount} from ZIP or raw text."""
    if data[:4] == b"Rar!":
        raise UnsupportedArchive("RAR archives are not supported; upload or use a ZIP")

    if data[:2] == b"PK" and zipfile.is_zipfile(io.BytesIO(data)):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = archive.namelist()
            picked = select_subtitle_file(names, season, episode)
            info = archive.getinfo(picked.name)
            if info.file_size > MAX_UNCOMPRESSED_BYTES:
                raise SubtitleNotFound("subtitle file is too large")
            raw = archive.read(picked.name)
        text = decode_subtitle_bytes(raw)
        return {
            "filename": os.path.basename(picked.name),
            "format": format_for_name(picked.name, text),
            "text": text,
            "pickedBy": picked.picked_by,
            "fileCount": picked.file_count,
        }

    text = decode_subtitle_bytes(data)
    name = filename or "subdivx.srt"
    return {
        "filename": os.path.basename(name),
        "format": format_for_name(name, text),
        "text": text,
        "pickedBy": "raw",
        "fileCount": 1,
    }
