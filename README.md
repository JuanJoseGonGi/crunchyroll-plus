# Crunchyroll+

Chrome / Brave / Edge / Arc / Opera (Manifest V3) extension for Crunchyroll:

- **Fansubs & Subtitles:** Integrated inside Crunchyroll's native `Subtitles/CC` menu. Supports local `libass` WASM rendering for `.ass`/`.ssa` (with DOM fallback for `.srt`/`.vtt`), unified search (SubDL, OpenSubtitles, Addic7ed/Gestdown, optional Subdivx bridge, AniList + AnimeTosho title metadata), auto-sync against the official track, Tap-to-Sync (`S`), fine offset (`G`/`H`), on-the-fly translation (Google Translate / DeepL), and Dual Subtitles.
- **Catalog Filters & Ratings:** Collapsible floating `Filters` pill, AniList community ratings (`★ 0–10`), subtitle availability badges, and React-safe sorting.
- **Per-Profile Watch History Cleanup:** One-click hide/dismiss with Undo, optional Crunchyroll watch-history deletion, and isolated storage per Crunchyroll profile.
- **i18n:** Localized via Chrome Extensions `_locales` (`en` default, `es`).

## Install (Developer Mode)

1. Open `chrome://extensions/`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository folder.
4. Reload [crunchyroll.com](https://www.crunchyroll.com).

## License

Licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)** (free for personal and non-commercial use; commercial use is not permitted).

Third-party files in `vendor/libass/` retain their original licenses (see `vendor/libass/COPYRIGHT`).

## Subdivx (no setup)

Subdivx sits behind Cloudflare Turnstile, which a Chrome service worker cannot
pass: it has no page in which to solve the challenge. The extension therefore does
the work **in your own browser**: on an episode page it warms a `subdivx.com` tab
in the background, runs the same three requests Subdivx's frontend runs, and
unzips the subtitle in place. Nothing is proxied, there is no token, and no
server of ours is involved.

The first visit may show that tab for a few seconds while Turnstile clears (it
usually solves itself); if it ever asks for a click, the tab is surfaced so you
can clear it once. After that the clearance cookie keeps searches silent, and an
episode's results are cached locally for six hours.

Subdivx only appears for a Spanish target language. `tools/subdivx-bridge/` still
holds the older self-hosted companion service; it is no longer required, it is
switched off, and it is kept only as a reference.
