# Crunchyroll+

Chrome / Brave / Edge / Arc / Opera (Manifest V3) extension for Crunchyroll:

- **Fansubs & Subtitles:** Integrated inside Crunchyroll's native `Subtitles/CC` menu. Supports local `libass` WASM rendering for `.ass`/`.ssa` (with DOM fallback for `.srt`/`.vtt`), unified search (SubDL, OpenSubtitles, AnimeTosho, AniList romaji fallback), auto-sync against the official track, Tap-to-Sync (`S`), fine offset (`G`/`H`), on-the-fly translation (Google Translate / DeepL), and Dual Subtitles.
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
