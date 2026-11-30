# Principles

## Product Invariants

1. **Native first, zero chrome.** Live inside Crunchyroll's existing controls (`Subtitles/CC`, `Audio`) instead of adding buttons, modals, or forms.
2. **Don't fight React.** Never move host DOM nodes; sort via CSS `order`, isolate custom UI in Shadow DOM, isolate injected events, and prefer API/JSON-LD data over fragile selectors.
3. **Exact identity over fuzzy text.** Resolve `episodeId` and `anilist_id -> imdb_id / tmdb_id` first, and check season, episode, and duration. Better "none found" than the wrong episode.
4. **Always have a 1-click fallback.** Render (`libass` WASM -> DOM), source (community -> keyless APIs -> keyed APIs -> contextual auto-translate -> local `.ass`/`.srt`/`.mkv`), sync (community -> auto-sync -> tap -> `G`/`H`).
5. **Stay invisible at 60 fps.** Keep catalog work $O(N)$ (`rAF`, `WeakMap`, `Set`), run WASM off the main thread, batch network calls, and bound all caches.
6. **Metadata only, isolated by profile.** Scope user state by Crunchyroll `profile_id`; store only public metadata, offsets, and anonymized votes on the server—never media files or credentials.

## Engineering Discipline

7. **Subtract before you add.** Delete dead paths, redundant layers, and obsolete fallbacks before building on top of a cleaner base.
8. **Attack the premise.** When a bug recurs, question the shared assumption or redesign the boundary contract from first principles instead of stacking another patch.
9. **Enforce in code, not prose.** Turn recurring rules (i18n parity, manifest integrity, secret hygiene, Worker contracts) into deterministic checks (`pnpm run check`, `pnpm run test`), not reminders in docs.
10. **Be honest and prove it in real Chromium.** Never fake success states; verify UI, MV3/MV2 packaging, and 60 fps benchmarks in real Chromium before shipping.
