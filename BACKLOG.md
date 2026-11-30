# Backlog

1. **Fandub Audio Tracks (`Audio` menu integration)**
   - Inject a `Fandub…` entry inside the native `Audio` menu (auto-disables when switching back to official audio).
   - Synchronized `<audio>` playback (`play`, `pause`, `waiting`, `seeked`, `ratechange`, volume sync, drift correction >120ms) with local file upload / Drag & Drop (`.mp3`, `.m4a`, `.opus`, `.ogg`, `.wav`) and direct HTTPS URLs.
   - Extend `community-worker` with `type: 'fansub' | 'fandub'` curation.

2. **Cross-Database Anime ID Mapping**
   - Map `anilist_id -> anidb_id / tmdb_id + episode_offset` via `Fribb/anime-lists` (7-day cache) for absolute episode numbering and split-cour seasons.
   - Intercept `/content/v2/cms/series/*/seasons` for exact season metadata.
   - Filter forced-only tracks on AnimeTosho and distinguish `es-419` vs `es-ES`.

3. **UI Isolation & Contextual Translation**
   - Move custom panels into Shadow DOM to isolate from host stylesheet changes.
   - Use AniList character glossaries and sliding context windows for higher-accuracy translation.

4. **Community Curation Hardening**
   - Prefix-hashed episode lookups (4-hex SHA-256) for k-anonymity and edge caching.
   - `videoDuration` validation to invalidate mismatched stream offsets.

5. **Cross-Browser Packaging**
   - Automated Firefox (MV2) + Chrome (MV3) manifest build and release workflow.
