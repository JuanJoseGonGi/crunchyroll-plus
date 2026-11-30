// Lightweight i18n helper wrapping chrome.i18n with English fallback for local tests.
(function () {
  if (window.CRPlusI18n) return;

  const FALLBACK_EN = {
    tabSubtitles: 'Subtitles',
    tabFilters: 'Filters',
    tabHidden: 'Hidden',
    btnClear: 'Clear',
    btnConfirm: 'Confirm?',
    btnRestore: 'Restore',
    statusSaved: 'Saved',
    statusError: 'Error',
    statusCleared: 'Hidden list cleared',
    filtersTitle: 'Filters',
    filtersReset: 'Reset',
    filtersMinRating: 'Min rating',
    filtersSort: 'Sort',
    sortDefault: 'Default',
    sortRatingDesc: 'Highest rated',
    sortRatingAsc: 'Lowest rated',
    filtersOnlyTargetSub: 'Only Spanish subs',
    filtersHideDismissed: 'Hide dismissed',
    badgeHasSub: 'Sub ES',
    badgeNoSub: 'No ES',
    btnHideAnime: 'Hide / Dismiss',
    btnUndo: 'Undo',
    toastHiddenDeleting: 'Hidden: "$1" (removing from history...)',
    toastHiddenLocal: 'Hidden locally: "$1"',
    toastHiddenDeleted: 'Hidden and removed from history: "$1"',
    toastHiddenDeleteFailed: 'Hidden locally (could not delete on Crunchyroll): "$1"',
    playerMenuTitle: 'Subtitles',
    modeOfficial: 'Official',
    modeTranslate: 'Translate',
    modeFansub: 'Fansub',
    playerDualCheck: 'Dual subtitles',
    playerFansubsHeading: 'Fansubs',
    playerUploadSub: 'Upload .ASS/.SRT/.MKV',
    placeholderAnimeTitle: 'Anime title',
    placeholderSeason: 'S',
    placeholderEpisode: 'Ep',
    btnSearch: 'Search',
    btnEdit: 'Edit',
    btnSearching: 'Searching...',
    btnUse: 'Use',
    btnRetry: 'Retry',
    hintSearchOrDrop: 'Search above or drop a .ASS/.SRT/.MKV file.',
    hintSearching: 'Searching SubDL / OpenSubtitles...',
    hintNoResults: 'No Spanish fansub found for this episode.',
    btnTranslateNow: 'Auto-translate instead',
    hintNoProviders: 'Add a free SubDL or OpenSubtitles key in settings, or use an option below.',
    hintKeys: 'Keys: G (-0.1s) · H (+0.1s)',
    syncHeading: 'Sync',
    btnAutoSync: 'Auto-sync (official track)',
    btnTapSync: 'Tap-to-Sync (S)',
    btnSpeakingNow: 'Speaking now (S)',
    dropzonePrompt: 'Drop a fansub (.ASS/.SRT/.VTT/.MKV) or fandub audio (.MP3/.M4A/.OPUS/.OGG/.WAV)',
    menuItemAutoTranslate: '$1 (Auto)',
    menuItemDual: '$1 + EN (Dual)',
    menuItemFansub: 'Fansub…',
    menuItemUpload: 'Upload .ASS/.SRT/.MKV…',
    menuItemFandub: 'Fandub…',
    menuItemUploadFandub: 'Upload .MP3/.M4A…',
    menuItemChangeFandub: 'Change fandub audio…',
    menuItemSearchingFansubs: 'Searching fansubs…',
    menuItemNoFansubs: 'No fansubs found',
    menuItemNoKey: 'Fansubs (add SubDL/OS key in popup)',
    menuItemSync: 'Sync ($1)…',
    noticeAutoTranslated: 'Auto-translated subtitles active',
    noticeOutOfSync: 'Out of sync',
    noticeChange: 'Change',
    noticeSyncStatus: 'Sync $1',
    noticeVotePrompt: 'Good sync?',
    btnVoteUp: 'Submit',
    btnVoteDown: 'Report',
    noticeInvalidSubFile: 'Subtitle file has no valid lines.',
    noticeLoadedCues: '$1 loaded ($2 lines)',
    noticeFandubLoaded: 'Fandub active: $1',
    noticeFandubDisabled: 'Fandub disabled (original audio restored)',
    noticeFandubError: 'Could not load fandub audio.',
    noticeSyncedAt: 'Synced at $1',
    noticePlayToDetect: 'Play the video to detect the official track.',
    noticeNoOfficialTrack: 'Official track not detected yet.',
    noticeLoadFansubFirst: 'Load a fansub first.',
    noticeAutoSyncResult: 'Auto-sync $1 ($2% confidence)',
    noticeAutoSyncLowConf: 'Low auto-sync confidence. Use Tap-to-Sync or G/H.',
    noticeVoteSent: 'Thanks, submitted to community curation.',
    noticeVoteFailed: 'Could not submit vote.',
    tapSyncPlayPrompt: 'Play the video to see the next line...',
    errorNoApiKey: 'Configure a free SubDL or OpenSubtitles API key in settings, or drop an .ASS/.SRT file.',
    errorSearchFailed: 'Search failed.',
    noticeUnsupportedFormat: 'Unsupported format (use .ASS/.SRT/.VTT/.MKV or .MP3/.M4A/.OPUS/.OGG/.WAV).',
    noticeMkvExtracting: 'Extracting subtitles from $1…',
    noticeMkvExtractingProgress: 'Extracting subtitles from $1 ($2%)…',
    noticeMkvNoSubtitles: 'No supported subtitle tracks found in this .MKV file.',
    noticeMkvError: 'Could not read .MKV file: $1'
  };

  function t(key, subs) {
    const subList = subs == null ? undefined : Array.isArray(subs) ? subs.map(String) : [String(subs)];
    if (typeof chrome !== 'undefined' && chrome.i18n?.getMessage) {
      const msg = chrome.i18n.getMessage(key, subList);
      if (msg) return msg;
    }
    let out = FALLBACK_EN[key] || key;
    if (subList) {
      subList.forEach((val, idx) => {
        out = out.replace(`$${idx + 1}`, val);
      });
    }
    return out;
  }

  function applyDom(root = document) {
    root.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
    });
    root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
    });
  }

  window.CRPlusI18n = { t, applyDom };
})();
