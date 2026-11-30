# Principles

1. **Native first, zero chrome.** Live inside Crunchyroll's existing controls (`Subtitles/CC`, `Audio`) instead of adding buttons, modals, or forms.
2. **Don't fight React.** Never move host DOM nodes; sort via CSS `order`, isolate injected events, and prefer API/JSON-LD data over fragile selectors.
3. **Exact identity over fuzzy text.** Resolve `episodeId` and `anilist_id -> imdb_id / tmdb_id` first, and check season, episode, and duration. Better "none found" than the wrong episode.
4. **Always have a 1-click fallback.** Render (`libass` WASM -> DOM), source (community -> keyless APIs -> keyed APIs -> auto-translate -> local file), sync (community -> auto-sync -> tap -> `G`/`H`).
5. **Stay invisible at 60 fps.** Keep catalog work $O(N)$ (`rAF`, `WeakMap`, `Set`), run WASM off the main thread, batch network calls, and bound all caches.
6. **Metadata only, isolated by profile.** Scope user state by Crunchyroll `profile_id`; store only public metadata, offsets, and anonymized votes on the server—never media files or credentials.
7. **Be honest and prove it in a real browser.** Never fake success states; keep EN/ES i18n in parity and verify changes in real Chromium (MV3 + benchmarks) before shipping.
