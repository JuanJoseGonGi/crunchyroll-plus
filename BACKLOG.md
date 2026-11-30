# Backlog

## Completed
- [x] **Fandub Audio Tracks (`Audio` menu integration)** — `src/fandub-audio.js`, native `Audio` menu injection, drag & drop audio support, and `track_type` (`fansub` | `fandub`) in `community-worker`.
- [x] **Cross-Database Anime ID Mapping** — `src/anime-id-map.js` (`Fribb/anime-lists` 7-day cache) + `/content/v2/cms/series/*/seasons` hook.
- [x] **Community Curation Hardening** — `GET /v1/episodes/prefix/:hex4` (k-anonymous SHA-256 prefix lookup) and `videoDuration` mismatch validation (>2s).

## Remaining
1. **UI Isolation & Contextual Translation**
   - Move custom panels into Shadow DOM to isolate from host stylesheet changes.
   - Use AniList character glossaries and sliding context windows for higher-accuracy translation.
2. **Client-Side MKV Subtitle Extraction**
   - Lightweight EBML/Matroska parser in JS so dragging a local `.mkv` extracts `S_TEXT/ASS` / `S_TEXT/UTF8` directly in the browser.
3. **Cross-Browser Packaging**
   - Automated Firefox (MV2) + Chrome (MV3) manifest build and release workflow.
