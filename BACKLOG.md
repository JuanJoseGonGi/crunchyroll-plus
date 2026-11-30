# Backlog

## Completed
- [x] **Fandub Audio Tracks (`Audio` menu integration)** — `src/fandub-audio.js`, native `Audio` menu injection, drag & drop audio support, and `track_type` (`fansub` | `fandub`) in `community-worker`.
- [x] **Cross-Database Anime ID Mapping** — `src/anime-id-map.js` (`Fribb/anime-lists` 7-day cache) + `/content/v2/cms/series/*/seasons` hook.
- [x] **Community Curation Hardening** — `GET /v1/episodes/prefix/:hex4` (k-anonymous SHA-256 prefix lookup) and `videoDuration` mismatch validation (>2s), migrated & deployed on Cloudflare D1 + Worker.
- [x] **UI Isolation & Contextual Translation** — `src/shadow-ui.js` (Shadow DOM isolation for custom floating panels + subtitle overlay) and `src/context-translator.js` (AniList character glossaries, honorific protection, sliding context windows).
- [x] **Client-Side MKV Subtitle Extraction** — `src/mkv-extractor.js` (zero-dependency EBML/Matroska parser extracting `S_TEXT/ASS`, `S_TEXT/SSA`, and `S_TEXT/UTF8` directly in browser).
- [x] **Cross-Browser Packaging & Mechanical Principles Gate** — `scripts/build-packages.mjs` (Chrome MV3 + Firefox MV2 zips), `scripts/check-principles.mjs` (EN/ES i18n parity + manifest/hygiene gate), and `.github/workflows/release.yml`.

## Remaining
- None — all planned backlog waves are complete.
