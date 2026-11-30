// Player subtitle overlay, fansub loader (libass WASM + DOM fallback), auto-sync, and translation.
(function () {
  if (window.__CRPLUS_PLAYER_LOADED__) return;
  window.__CRPLUS_PLAYER_LOADED__ = true;

  const t = window.CRPlusI18n ? window.CRPlusI18n.t : (k) => k;

  async function sendMsg(payload) {
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch {
      return null;
    }
  }

  let settings = {
    targetLanguage: 'es',
    autoTranslateWhenNoEs: true,
    autoLoadPreferredFansub: true,
    autoSyncWithOfficial: true,
    dualSubtitles: false,
    hideNativeSubsWhenActive: true,
    communityApiUrl: '',
    subtitleFontSize: 22,
    subtitleBgOpacity: 0.72
  };

  const LANG_NAMES = {
    es: 'Español',
    en: 'English',
    pt: 'Português',
    fr: 'Français',
    de: 'Deutsch',
    it: 'Italiano',
    ar: 'العربية',
    id: 'Bahasa Indonesia',
    vi: 'Tiếng Việt'
  };

  function getTargetLang() {
    return settings.targetLanguage || 'es';
  }

  function getTargetLangName() {
    return LANG_NAMES[getTargetLang()] || getTargetLang().toUpperCase();
  }

  let videoEl = null;
  let subtitlesShadow = null;
  let uiShadow = null;
  let overlayBottomEl = null;
  let overlayTopEl = null;
  let launcherBtnEl = null;
  let menuEl = null;
  let noticeEl = null;
  let dropZoneEl = null;

  let episodeInfo = null; // { episodeId, seriesTitle, seriesKey, season, episode }
  let availableTracks = {};
  let referenceCues = []; // Official Crunchyroll track (e.g. en-US) used for Auto-Sync & translation
  let cues = []; // Active displayed cues
  let activeFansubMeta = null; // { provider, id, fileId, url, name, author }

  let currentMediaKey = null;
  let hasOfficialSpanish = false;
  let activeMode = 'off'; // 'off' | 'translate' | 'fansub'
  let menuViewMode = 'off'; // 'off' | 'translate' | 'fansub'
  let dualMode = false;
  let offsetSec = 0;
  let tapToSyncArmed = false;
  let syncSectionOpen = false;
  let lastSearchSignature = '';

  let translatingIndices = new Set();
  let lastRenderedKey = '';
  let hideLauncherTimer = null;
  let noticeTimer = null;

  let libassRenderer = null;
  let activeRendererMode = 'dom'; // 'dom' | 'libass'
  let activeAssRawText = null;
  let assLoadToken = 0;
  let fandubController = null;

  let prefetchedFansubs = [];
  let fansubFetchState = 'idle'; // 'idle' | 'loading' | 'ready' | 'no_key' | 'error'
  let prefetchedForSig = '';

  // --- Init ---
  chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (resp) => {
    if (resp?.ok && resp.settings) {
      settings = { ...settings, ...resp.settings };
      dualMode = Boolean(settings.dualSubtitles);
      applyOverlayStyle();
      syncNativeSubsVisibility();
      updateMenuUI();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings?.newValue) {
      const prevLang = settings.targetLanguage;
      settings = { ...settings, ...changes.settings.newValue };
      dualMode = Boolean(settings.dualSubtitles);
      applyOverlayStyle();
      syncNativeSubsVisibility();
      updateMenuUI();
      if (settings.targetLanguage !== prevLang) {
        fansubFetchState = 'idle';
        prefetchedForSig = '';
        prefetchEpisodeFansubs();
      }
    }
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'CRPLUS_HOOK') return;

    if (event.data.type === 'SUBTITLES_FOUND') {
      handleSubtitlesFound(event.data.payload);
    } else if (event.data.type === 'RAW_SUBTITLE_LOADED') {
      if (referenceCues.length === 0 && event.data.payload?.text) {
        referenceCues = parseSubtitles(event.data.payload.text, event.data.payload.format);
        if (cues.length === 0 && activeMode === 'translate') {
          cues = referenceCues.map((c) => ({ ...c, translated: null }));
          scheduleBatchTranslation(0);
        }
      }
    }
  });

  function readJsonLdEpisode() {
    try {
      const scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (const s of scripts) {
        const data = JSON.parse(s.textContent || '');
        if (data && data['@type'] === 'TVEpisode') {
          const seriesTitle = data.partOfSeries?.name || data.partOfSeason?.name || '';
          const season = Number(data.partOfSeason?.seasonNumber || 1);
          const episode = data.episodeNumber ? Number(data.episodeNumber) : null;
          const epMatch = location.pathname.match(/\/watch\/([A-Z0-9]+)/i);
          if (seriesTitle) {
            return {
              episodeId: epMatch ? epMatch[1] : null,
              seriesTitle,
              seriesKey: seriesTitle.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f\s]/gi, ' ').replace(/\s+/g, ' ').trim(),
              season,
              episode
            };
          }
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  async function refreshEpisodeInfo() {
    const fromJsonLd = readJsonLdEpisode();
    if (fromJsonLd) {
      episodeInfo = fromJsonLd;
      prefillSearchInputs();
      return episodeInfo;
    }
    const resp = await sendMsg({ type: 'GET_CURRENT_EPISODE' });
    if (resp?.ok && resp.episodeInfo) {
      episodeInfo = resp.episodeInfo;
      prefillSearchInputs();
    }
    return episodeInfo;
  }

  async function handleSubtitlesFound(payload) {
    const tracks = payload?.tracks || {};
    availableTracks = tracks;
    await refreshEpisodeInfo();

    const epKey = episodeInfo?.episodeId || payload?.mediaId || location.pathname;
    currentMediaKey = `offset:${epKey}`;
    await restoreSavedOffset();

    const targetCode = getTargetLang();
    const targetTrack = findLocaleTrack(tracks, new RegExp(`^${targetCode}`, 'i'));
    const enTrack = tracks['en-US'] || tracks['en-GB'] || findLocaleTrack(tracks, /^en/i);
    hasOfficialSpanish = Boolean(targetTrack);

    // Load official reference track silently so Auto-Sync & translation are ready
    const refTrack =
      (targetCode !== 'en' ? enTrack : null) ||
      targetTrack ||
      Object.values(tracks)[0];
    if (refTrack) {
      await loadReferenceTrack(refTrack);
    }

    ensurePlayerUI();
    prefetchEpisodeFansubs();

    // 1. Check community curation (SponsorBlock-style) if configured
    if (settings.communityApiUrl && episodeInfo?.episodeId) {
      const comm = await chrome.runtime.sendMessage({
        type: 'GET_COMMUNITY_MATCH',
        episodeId: episodeInfo.episodeId
      });
      if (comm?.ok && comm.match) {
        const applied = await downloadAndApplyFansub(comm.match, {
          forcedOffset: comm.match.offsetSec,
          sourceLabel: 'Community'
        });
        if (applied) return;
      }
    }

    // 2. Check remembered series preference (auto-load next episode from same fansub group)
    if (settings.autoLoadPreferredFansub && episodeInfo?.seriesKey && episodeInfo?.episode) {
      const prefResp = await chrome.runtime.sendMessage({
        type: 'GET_SERIES_PREF',
        seriesKey: episodeInfo.seriesKey
      });
      const pref = prefResp?.pref;
      if (pref?.preferredAuthor || pref?.preferredProvider) {
        const autoLoaded = await tryAutoLoadPreferredFansub(pref);
        if (autoLoaded) return;
      }
    }

    // 3. Fallback: auto-translate if official Spanish is missing
    if (!hasOfficialSpanish && settings.autoTranslateWhenNoEs && referenceCues.length > 0) {
      activateTranslateMode();
      showNotice(t('noticeAutoTranslated'), [
        { label: t('playerFansubsHeading'), onClick: () => openMenu(false) }
      ]);
    } else if (dualMode && referenceCues.length > 0) {
      activateTranslateMode();
    } else {
      activeMode = 'off';
    }

    syncNativeSubsVisibility();
    updateLauncherUI();
    updateMenuUI();
  }

  async function loadReferenceTrack(track) {
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'FETCH_SUBTITLE_TEXT',
        url: track.url
      });
      if (resp?.ok && resp.text) {
        referenceCues = parseSubtitles(resp.text, track.format);
      }
    } catch {
      // ignore
    }
  }

  async function tryAutoLoadPreferredFansub(pref) {
    const resp = await chrome.runtime.sendMessage({
      type: 'SEARCH_FANSUBS',
      query: episodeInfo.seriesTitle,
      season: episodeInfo.season,
      episode: episodeInfo.episode
    });
    if (!resp?.ok || !Array.isArray(resp.subtitles) || resp.subtitles.length === 0) return false;

    const match =
      resp.subtitles.find(
        (s) =>
          pref.preferredAuthor &&
          s.author &&
          s.author.toLowerCase() === pref.preferredAuthor.toLowerCase()
      ) ||
      resp.subtitles.find((s) => Number(s.episode) === Number(episodeInfo.episode)) ||
      null;

    if (!match) return false;
    return downloadAndApplyFansub(match, { sourceLabel: match.author || 'Fansub' });
  }

  async function downloadAndApplyFansub(item, opts = {}) {
    const dl = await chrome.runtime.sendMessage({
      type: 'DOWNLOAD_FANSUB',
      item
    });
    if (!dl?.ok || !dl.text) return false;

    activeFansubMeta = item;
    applyFansubText(dl.text, dl.filename || item.name, dl.format, opts);

    if (episodeInfo?.seriesKey) {
      chrome.runtime.sendMessage({
        type: 'SAVE_SERIES_PREF',
        seriesKey: episodeInfo.seriesKey,
        pref: {
          preferredProvider: item.provider || null,
          preferredAuthor: item.author || null,
          lastOffset: offsetSec
        }
      });
    }
    return true;
  }

  function isAssSubtitle(rawText, filename, format) {
    const fmt = String(format || '').toLowerCase();
    if (fmt === 'ass' || fmt === 'ssa') return true;
    if (fmt === 'srt' || fmt === 'vtt') return false;
    if (/\.(ass|ssa)$/i.test(filename || '')) return true;
    if (/\.(srt|vtt)$/i.test(filename || '')) return false;
    return /^\s*\[Script Info\]/im.test(String(rawText || ''));
  }

  function ensureLibassRenderer() {
    if (!videoEl || !window.CRPlusLibass) return null;
    if (!libassRenderer) {
      libassRenderer = window.CRPlusLibass.createRenderer({
        video: videoEl,
        container: videoEl.parentElement || document.body,
        onFallback: () => {
          if (activeRendererMode === 'libass') {
            activeRendererMode = 'dom';
            lastRenderedKey = '';
            renderCurrentCues();
          }
        }
      });
    }
    return libassRenderer;
  }

  function deactivateLibass() {
    assLoadToken++;
    activeRendererMode = 'dom';
    if (libassRenderer) {
      libassRenderer.hide();
    }
  }

  function activateLibassForText(rawText) {
    const token = ++assLoadToken;
    const renderer = ensureLibassRenderer();
    if (!renderer) {
      activeRendererMode = 'dom';
      return;
    }
    renderer.loadAss(rawText, { offsetSec }).then((res) => {
      if (token !== assLoadToken || activeMode !== 'fansub') return;
      if (res?.ok) {
        activeRendererMode = 'libass';
        lastRenderedKey = '';
        renderCurrentCues();
      } else {
        activeRendererMode = 'dom';
        lastRenderedKey = '';
        renderCurrentCues();
      }
    });
  }

  function activateTranslateMode() {
    if (referenceCues.length === 0) return;
    deactivateLibass();
    activeAssRawText = null;
    cues = referenceCues.map((c) => ({ ...c, translated: null }));
    translatingIndices.clear();
    activeFansubMeta = null;
    activeMode = 'translate';
    offsetSec = 0;
    lastRenderedKey = '';
    syncNativeSubsVisibility();
    const idx = findCueIndexAtTime(videoEl ? videoEl.currentTime : 0);
    scheduleBatchTranslation(Math.max(0, idx));
    renderCurrentCues();
    updateLauncherUI();
    updateMenuUI();
  }

  function applyFansubText(rawText, filename, format, opts = {}) {
    const isAss = isAssSubtitle(rawText, filename, format);
    const detectedFormat = format || (isAss ? 'ass' : 'vtt');
    const parsed = parseSubtitles(rawText, detectedFormat);
    if (parsed.length === 0) {
      showNotice(t('noticeInvalidSubFile'));
      return;
    }

    for (const c of parsed) c.translated = c.text;
    cues = parsed;
    translatingIndices.clear();
    activeMode = 'fansub';
    lastRenderedKey = '';

    let syncNote = '';
    let splitApplied = false;
    if (typeof opts.forcedOffset === 'number') {
      offsetSec = opts.forcedOffset;
      syncNote = `Sync ${formatOffset(offsetSec)}`;
    } else if (settings.autoSyncWithOfficial && referenceCues.length >= 10 && window.CRPlusSync) {
      const syncResult = runAutoSyncOnActiveCues();
      if (syncResult.applied) {
        splitApplied = Boolean(syncResult.split);
        syncNote = `Auto-sync ${formatOffset(syncResult.offsetSec)}`;
      }
    }

    if (isAss && !splitApplied) {
      activeAssRawText = rawText;
      activateLibassForText(rawText);
    } else {
      activeAssRawText = null;
      deactivateLibass();
    }

    syncNativeSubsVisibility();
    updateOffsetUI();
    updateLauncherUI();
    updateMenuUI();
    renderCurrentCues();

    const label = opts.sourceLabel || filename || t('modeFansub');
    const msg = syncNote ? `${label} · ${syncNote}` : t('noticeLoadedCues', [label, cues.length]);
    showNotice(msg, [
      { label: t('noticeOutOfSync'), onClick: () => openMenu(true) },
      { label: t('noticeChange'), onClick: () => openMenu(false) }
    ]);
  }

  function runAutoSyncOnActiveCues() {
    if (!window.CRPlusSync || referenceCues.length < 10 || cues.length < 10) {
      return { applied: false, confidence: 0, offsetSec: 0 };
    }
    const res = window.CRPlusSync.syncWithSplitCheck(referenceCues, cues);
    if (res.confidence >= 0.35) {
      cues = res.cues;
      offsetSec = res.offsetSec;
      lastRenderedKey = '';
      if (res.splitApplied) {
        deactivateLibass();
      } else if (libassRenderer) {
        libassRenderer.setOffset(offsetSec);
      }
      saveOffset();
      updateOffsetUI();
      renderCurrentCues();
      return { applied: true, confidence: res.confidence, offsetSec: res.offsetSec, split: res.splitApplied };
    }
    return { applied: false, confidence: res.confidence, offsetSec: res.offsetSec };
  }

  // --- Offset & Tap-to-Sync ---

  async function restoreSavedOffset() {
    if (!currentMediaKey) return;
    const res = await chrome.storage.local.get(currentMediaKey);
    offsetSec = typeof res[currentMediaKey] === 'number' ? res[currentMediaKey] : 0;
    if (libassRenderer) libassRenderer.setOffset(offsetSec);
    updateOffsetUI();
  }

  async function saveOffset() {
    if (!currentMediaKey) return;
    await chrome.storage.local.set({ [currentMediaKey]: Number(offsetSec.toFixed(2)) });
  }

  function adjustOffset(delta) {
    offsetSec = Math.round((offsetSec + delta) * 100) / 100;
    lastRenderedKey = '';
    if (libassRenderer) libassRenderer.setOffset(offsetSec);
    updateOffsetUI();
    renderCurrentCues();
    saveOffset();
  }

  function resetOffset() {
    offsetSec = 0;
    lastRenderedKey = '';
    if (libassRenderer) libassRenderer.setOffset(offsetSec);
    updateOffsetUI();
    renderCurrentCues();
    saveOffset();
  }

  function getNextCueForTapSync() {
    if (!videoEl || cues.length === 0) return null;
    const t = videoEl.currentTime - offsetSec;
    // Pick the nearest dialogue cue (skip top signs)
    const idx = findCueIndexAtTime(t);
    for (let i = Math.max(0, idx); i < Math.min(cues.length, idx + 8); i++) {
      if (!cues[i].top && cues[i].end >= t - 2) return cues[i];
    }
    return cues[idx] || null;
  }

  function executeTapToSync() {
    if (!videoEl || activeMode !== 'fansub') return;
    const cue = getNextCueForTapSync();
    if (!cue) return;
    // We want cue.start + newOffset === videoEl.currentTime => newOffset = videoEl.currentTime - cue.start
    offsetSec = Math.round((videoEl.currentTime - cue.start) * 100) / 100;
    tapToSyncArmed = false;
    lastRenderedKey = '';
    if (libassRenderer) libassRenderer.setOffset(offsetSec);
    saveOffset();
    updateOffsetUI();
    updateTapSyncPreview();
    renderCurrentCues();
    showNotice(t('noticeSyncedAt', formatOffset(offsetSec)));
  }

  function formatOffset(sec) {
    const sign = sec > 0 ? '+' : '';
    return `${sign}${sec.toFixed(1)}s`;
  }

  function findLocaleTrack(tracks, regex) {
    const key = Object.keys(tracks).find((k) => regex.test(k));
    return key ? tracks[key] : null;
  }

  // --- Subtitle Parsers (.ASS with top-alignment & italics, .SRT / .VTT) ---

  function parseSubtitles(rawText, format) {
    const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trimStart();
    if (
      format === 'vtt' ||
      trimmed.startsWith('WEBVTT') ||
      /^\d+\r?\n\d{2}:\d{2}:\d{2}/.test(trimmed)
    ) {
      return parseVttOrSrt(trimmed);
    }
    return parseAss(trimmed);
  }

  function parseAss(raw) {
    const lines = raw.split(/\r?\n/);
    const parsed = [];
    let formatOrder = null;

    for (const line of lines) {
      if (line.startsWith('Format:')) {
        formatOrder = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
        continue;
      }
      if (!line.startsWith('Dialogue:')) continue;

      const body = line.slice(9).trim();
      const fieldCount = formatOrder ? formatOrder.length : 10;
      const parts = splitWithLimit(body, ',', fieldCount);

      const startIdx = formatOrder ? formatOrder.indexOf('start') : 1;
      const endIdx = formatOrder ? formatOrder.indexOf('end') : 2;
      const styleIdx = formatOrder ? formatOrder.indexOf('style') : 3;
      const textIdx = formatOrder ? formatOrder.indexOf('text') : 9;

      const style = (parts[styleIdx] || '').toLowerCase();
      const rawText = parts[textIdx] || '';
      if (/\\p[1-9]/.test(rawText)) continue;

      const isTop =
        /\\an[789]\b/.test(rawText) ||
        style.includes('top') ||
        style.includes('nota') ||
        style.includes('note') ||
        style.includes('cartel') ||
        style.includes('sign');

      const isItalic = /\\i1\b/.test(rawText);
      const cleanText = cleanAssText(rawText);
      if (!cleanText) continue;

      const start = parseAssTime(parts[startIdx]);
      const end = parseAssTime(parts[endIdx]);
      if (isNaN(start) || isNaN(end) || end <= start) continue;

      parsed.push({ start, end, text: cleanText, translated: null, top: isTop, italic: isItalic });
    }

    parsed.sort((a, b) => a.start - b.start);
    return parsed;
  }

  function parseVttOrSrt(raw) {
    const blocks = raw.replace(/\r/g, '').split(/\n\n+/);
    const parsed = [];
    for (const block of blocks) {
      const lines = block.split('\n').filter(Boolean);
      const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
      if (timeLineIdx === -1) continue;
      const [startStr, endStr] = lines[timeLineIdx].split('-->').map((s) => s.trim().split(' ')[0]);
      const start = parseVttTime(startStr);
      const end = parseVttTime(endStr);
      const rawBlock = lines.slice(timeLineIdx + 1).join('\n');
      const isItalic = /<i>/i.test(rawBlock);
      const isTop = /\{\\an[789]\}/.test(rawBlock);
      const text = rawBlock.replace(/\{[^}]*\}/g, '').replace(/<[^>]+>/g, '').trim();
      if (!text || isNaN(start) || isNaN(end)) continue;
      parsed.push({ start, end, text, translated: null, top: isTop, italic: isItalic });
    }
    parsed.sort((a, b) => a.start - b.start);
    return parsed;
  }

  function splitWithLimit(str, sep, limit) {
    const parts = [];
    let idx = 0;
    for (let i = 0; i < limit - 1; i++) {
      const next = str.indexOf(sep, idx);
      if (next === -1) break;
      parts.push(str.slice(idx, next).trim());
      idx = next + sep.length;
    }
    parts.push(str.slice(idx).trim());
    return parts;
  }

  function cleanAssText(str) {
    return str
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .replace(/\s+\n/g, '\n')
      .trim();
  }

  function parseAssTime(t) {
    const m = String(t || '').match(/(\d+):(\d{2}):(\d{2})[.,](\d{2,3})/);
    if (!m) return NaN;
    const ms = m[4].length === 2 ? Number(m[4]) * 10 : Number(m[4]);
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + ms / 1000;
  }

  function parseVttTime(t) {
    const parts = String(t || '').replace(',', '.').split(':');
    if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
    if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
    return NaN;
  }

  // --- Sliding-Window Batch Translation ---

  function findCueIndexAtTime(timeSec) {
    let lo = 0;
    let hi = cues.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= timeSec) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  async function scheduleBatchTranslation(startIndex) {
    if (activeMode !== 'translate' || cues.length === 0) return;

    const batchSize = 25;
    const indices = [];
    const texts = [];

    for (let i = startIndex; i < Math.min(cues.length, startIndex + batchSize); i++) {
      if (cues[i].translated === null && !translatingIndices.has(i)) {
        translatingIndices.add(i);
        indices.push(i);
        texts.push(cues[i].text);
      }
    }
    if (indices.length === 0) return;

    const firstIdx = indices[0];
    const previousContext = cues
      .slice(Math.max(0, firstIdx - 2), firstIdx)
      .map((c) => c.text)
      .filter(Boolean);

    try {
      const resp = await sendMsg({
        type: 'TRANSLATE_BATCH',
        texts,
        sourceLang: 'auto',
        targetLang: getTargetLang(),
        seriesTitle: episodeInfo?.seriesTitle || null,
        anilistId: episodeInfo?.anilistId || null,
        previousContext
      });

      if (resp?.ok && Array.isArray(resp.translations)) {
        for (let j = 0; j < indices.length; j++) {
          cues[indices[j]].translated = resp.translations[j] || cues[indices[j]].text;
        }
        lastRenderedKey = '';
      }
    } catch {
      // ignore
    } finally {
      for (const idx of indices) translatingIndices.delete(idx);
    }
  }

  // --- Video Detection & Sync Loop ---

  function watchForVideo() {
    const found = document.querySelector('video');
    if (found && found !== videoEl) {
      if (libassRenderer) {
        libassRenderer.dispose();
        libassRenderer = null;
        activeRendererMode = 'dom';
      }
      if (fandubController) {
        fandubController.dispose();
        fandubController = null;
      }
      videoEl = found;
      ensurePlayerUI();
    prefetchEpisodeFansubs();
      videoEl.addEventListener('timeupdate', onTimeUpdate);
      videoEl.addEventListener('seeked', onVideoSeeked);
    } else if (videoEl) {
      syncNativeSubtitlesMenu();
      syncNativeAudioMenu();
      mountLauncherFallbackIfNeeded();
    }
  }

  const domObserver = new MutationObserver(watchForVideo);
  domObserver.observe(document.documentElement, { childList: true, subtree: true });
  watchForVideo();

  function onVideoSeeked() {
    if (!videoEl || activeMode === 'off' || cues.length === 0) return;
    if (activeMode === 'translate') {
      const idx = findCueIndexAtTime(videoEl.currentTime - offsetSec);
      scheduleBatchTranslation(Math.max(0, idx - 2));
    }
    renderCurrentCues();
    if (syncSectionOpen) updateTapSyncPreview();
  }

  function onTimeUpdate() {
    renderCurrentCues();
    if (syncSectionOpen && menuEl && !menuEl.hidden) {
      updateTapSyncPreview();
    }
  }

  function renderCurrentCues() {
    if (!overlayBottomEl || !overlayTopEl || !videoEl) return;

    if (activeMode === 'off' || cues.length === 0 || (activeMode === 'fansub' && activeRendererMode === 'libass')) {
      if (overlayBottomEl.innerHTML !== '') overlayBottomEl.innerHTML = '';
      if (overlayTopEl.innerHTML !== '') overlayTopEl.innerHTML = '';
      return;
    }

    const t = videoEl.currentTime - offsetSec;
    const activeTop = [];
    const activeBottom = [];
    let firstActiveIdx = -1;

    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (c.start > t + 0.05) break;
      if (c.end >= t - 0.05) {
        if (firstActiveIdx === -1) firstActiveIdx = i;
        if (c.top) activeTop.push({ cue: c, idx: i });
        else activeBottom.push({ cue: c, idx: i });
      }
    }

    if (activeMode === 'translate') {
      const anchor = firstActiveIdx !== -1 ? firstActiveIdx : findCueIndexAtTime(t);
      const needsAhead = cues
        .slice(anchor, anchor + 12)
        .some((c, offset) => c.translated === null && !translatingIndices.has(anchor + offset));
      if (needsAhead) scheduleBatchTranslation(anchor);
    }

    const renderKey = [...activeTop, ...activeBottom]
      .map((a) => `${a.idx}:${a.cue.translated || a.cue.text}:${dualMode}:${activeMode}`)
      .join('|');
    if (renderKey === lastRenderedKey) return;
    lastRenderedKey = renderKey;

    overlayTopEl.innerHTML = renderCueGroup(activeTop, false);
    overlayBottomEl.innerHTML = renderCueGroup(activeBottom, activeMode === 'translate' && dualMode);
  }

  function renderCueGroup(list, showOriginal) {
    if (list.length === 0) return '';
    return list
      .map(({ cue }) => {
        const mainText = escapeHtml(cue.translated || cue.text).replace(/\n/g, '<br>');
        const italicClass = cue.italic ? ' crplus-italic' : '';
        const origHtml = showOriginal
          ? `<div class="crplus-sub-orig">${escapeHtml(cue.text).replace(/\n/g, '<br>')}</div>`
          : '';
        return `<div class="crplus-sub-line"><div class="crplus-sub-es${italicClass}">${mainText}</div>${origHtml}</div>`;
      })
      .join('');
  }

  function syncNativeSubsVisibility() {
    const shouldHide = activeMode !== 'off' && Boolean(settings.hideNativeSubsWhenActive);
    document.documentElement.classList.toggle('crplus-hide-native-subs', shouldHide);
  }

  // --- Keyboard Shortcuts (G / H offset, S Tap-to-Sync when armed, Escape closes menu) ---

  document.addEventListener('keydown', (e) => {
    const isTyping = window.CRPlusShadowUI
      ? window.CRPlusShadowUI.isTypingEvent(e)
      : (() => {
          const tag = (e.target?.tagName || '').toLowerCase();
          return tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
        })();

    if (e.key === 'Escape' && menuEl && !menuEl.hidden) {
      closeMenu();
      return;
    }
    if (isTyping || e.metaKey || e.ctrlKey || e.altKey) return;

    if (activeMode !== 'off') {
      if (e.key === 'g' || e.key === 'G') {
        e.preventDefault();
        adjustOffset(-0.1);
        showNotice(t('noticeSyncStatus', formatOffset(offsetSec)));
      } else if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        adjustOffset(0.1);
        showNotice(t('noticeSyncStatus', formatOffset(offsetSec)));
      } else if ((e.key === 's' || e.key === 'S') && tapToSyncArmed && activeMode === 'fansub') {
        e.preventDefault();
        executeTapToSync();
      }
    }
  });

  // --- Zero-UI Launcher, Subtle Notice & Progressive Single Menu ---

  function getPlayerRootContainer() {
    return (
      document.fullscreenElement ||
      document.getElementById('player-container') ||
      document.querySelector('[data-testid="player-controls-root"]')?.parentElement ||
      videoEl?.closest('.player-container') ||
      videoEl?.parentElement ||
      document.body
    );
  }

  const CHECK_ICON_SVG =
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#ffffff"/><path d="M8.5 12.5L10.8 14.8L15.8 9.5" stroke="#141519" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function hasNativeTrackMenuButton() {
    return Boolean(document.querySelector('[data-testid="track-selection-button"]'));
  }

  function closeNativeTrackMenuIfOpen() {
    const btn = document.querySelector('[data-testid="track-selection-button"][aria-expanded="true"]');
    if (btn) btn.click();
  }

  function findNativeSubtitlesMenu() {
    const root = getPlayerRootContainer() || document;
    const direct = root.querySelector(
      'div[role="menu"][aria-label*="Subtitle" i], div[role="menu"][aria-label*="Subtítulo" i], div[role="menu"][aria-label*="Closed caption" i]'
    );
    if (direct) return direct;
    const menus = root.querySelectorAll('div[role="menu"]');
    for (const m of menus) {
      const sep = m.querySelector('[role="separator"]');
      if (sep && /subtitles|subt[ií]tulos|cc/i.test(sep.textContent || '')) return m;
    }
    return null;
  }

  async function prefetchEpisodeFansubs() {
    // Subdivx runs in the user's own browser: warm its tab while the episode
    // loads, so opening the subtitle menu does not pay a Cloudflare challenge.
    try {
      chrome.runtime.sendMessage({ type: 'SUBDIVX_PREPARE' }, () => void chrome.runtime.lastError);
    } catch {
      // the worker may not be listening yet
    }

    const info = episodeInfo || (await refreshEpisodeInfo());
    if (!info?.seriesTitle) return;
    const sig = `${info.seriesTitle}|${info.season || ''}|${info.episode || ''}`;
    if (sig === prefetchedForSig && (fansubFetchState === 'loading' || fansubFetchState === 'ready')) {
      return;
    }
    prefetchedForSig = sig;
    fansubFetchState = 'loading';
    prefetchedFansubs = [];
    syncNativeSubtitlesMenu();

    const resp = await sendMsg({
      type: 'SEARCH_FANSUBS',
      query: info.seriesTitle,
      season: info.season || null,
      episode: info.episode || null
    });

    if (sig !== prefetchedForSig) return;
    if (!resp?.ok) {
      fansubFetchState = resp?.code === 'NO_API_KEY' ? 'no_key' : 'error';
      prefetchedFansubs = [];
    } else {
      fansubFetchState = 'ready';
      prefetchedFansubs = (resp.subtitles || []).slice(0, 6);
    }
    syncNativeSubtitlesMenu();
  }

  function formatFansubMenuLabel(item) {
    const providerTag =
      item.provider === 'opensubtitles' || item.provider === 'opensubtitles-v3'
        ? 'OpenSubtitles'
        : item.provider === 'gestdown'
          ? 'Addic7ed'
          : item.provider === 'wyzie'
            ? 'Wyzie'
            : item.provider === 'subdivx'
              ? 'Subdivx'
              : 'SubDL';
    const who = item.author || providerTag;
    const fmt = /\.(ass|ssa)$/i.test(item.name || '') ? 'ASS' : 'SRT';
    const season = item.season ?? item.requestedSeason;
    const episode = item.episode ?? item.requestedEpisode;
    // The provider is not what tells two rows apart, and how many episodes a pack
    // holds does not change the choice: the download picks this episode's file
    // anyway. What does help is the author and how used the entry is.
    const downloads = Number(item.downloads) > 0 ? `${Number(item.downloads)}↓` : '';
    return {
      title: `Fansub · ${who}`,
      meta: [season ? `S${season}` : '', episode ? `E${episode}` : '', fmt, downloads]
        .filter(Boolean)
        .join(' · ')
    };
  }

  function renderNativeFansubItems(container) {
    if (!container) return;
    const sig = `${fansubFetchState}:${prefetchedFansubs.map((x) => x.id).join(',')}:${activeFansubMeta?.id || ''}:${activeMode}:${formatOffset(offsetSec)}`;
    if (container.dataset.crplusRenderSig === sig) return;
    container.dataset.crplusRenderSig = sig;
    container.innerHTML = '';

    if (fansubFetchState === 'loading') {
      const row = document.createElement('div');
      row.className = 'crplus-native-status';
      row.textContent = t('menuItemSearchingFansubs');
      isolatePlayerEvents(row);
      container.appendChild(row);
    } else if (fansubFetchState === 'ready' && prefetchedFansubs.length > 0) {
      for (const item of prefetchedFansubs) {
        const { title, meta } = formatFansubMenuLabel(item);
        const isSelected = activeMode === 'fansub' && activeFansubMeta?.id === item.id;
        const row = document.createElement('div');
        row.className = `crplus-native-item${isSelected ? ' is-checked' : ''}`;
        row.setAttribute('role', 'menuitemradio');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-label', `${title} (${meta})`);
        row.setAttribute('aria-checked', String(isSelected));
        row.dataset.crplusFansubId = item.id;
        row.innerHTML = `<span class="crplus-native-item-label"><span class="crplus-native-item-title">${escapeHtml(title)}</span><span class="crplus-native-item-sub">${escapeHtml(meta)}</span></span><span class="crplus-native-item-check">${isSelected ? CHECK_ICON_SVG : ''}</span>`;
        isolatePlayerEvents(row);

        const onPick = async (e) => {
          e.preventDefault();
          e.stopPropagation();
          row.classList.add('is-loading');
          const ok = await downloadAndApplyFansub(item, { sourceLabel: title });
          row.classList.remove('is-loading');
          if (ok) {
            closeNativeTrackMenuIfOpen();
            syncNativeSubtitlesMenu();
          }
        };
        row.addEventListener('click', onPick);
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') onPick(e);
        });
        container.appendChild(row);
      }
    } else if (fansubFetchState === 'no_key') {
      const row = document.createElement('div');
      row.className = 'crplus-native-status';
      row.textContent = t('menuItemNoKey');
      isolatePlayerEvents(row);
      container.appendChild(row);
    } else if (fansubFetchState === 'ready' || fansubFetchState === 'error') {
      const row = document.createElement('div');
      row.className = 'crplus-native-status';
      row.textContent = t('menuItemNoFansubs');
      isolatePlayerEvents(row);
      container.appendChild(row);
    }

    if (activeMode === 'fansub') {
      const syncRow = document.createElement('div');
      syncRow.className = 'crplus-native-item';
      syncRow.setAttribute('role', 'menuitem');
      syncRow.setAttribute('tabindex', '0');
      syncRow.dataset.crplusItem = 'sync';
      syncRow.innerHTML = `<span class="crplus-native-item-label">${escapeHtml(t('menuItemSync', formatOffset(offsetSec)))}</span><span class="crplus-native-item-check"></span>`;
      isolatePlayerEvents(syncRow);
      const onSync = (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeNativeTrackMenuIfOpen();
        openMenu(true, 'fansub');
      };
      syncRow.addEventListener('click', onSync);
      syncRow.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') onSync(e);
      });
      container.appendChild(syncRow);
    }
  }

  function syncNativeSubtitlesMenu() {
    const subMenu = findNativeSubtitlesMenu();
    if (!subMenu) return;

    const listEl = subMenu.querySelector('[class*="overflow-y-auto"]') || subMenu.lastElementChild;
    if (!listEl) return;

    if (fansubFetchState === 'idle') {
      prefetchEpisodeFansubs();
    }

    // Bind native items once so selecting English / None turns off Crunchyroll+ overlay
    if (!listEl.dataset.crplusNativeBound) {
      listEl.dataset.crplusNativeBound = '1';
      listEl.addEventListener('click', (e) => {
        const nativeItem = e.target?.closest?.('[role="menuitemradio"]:not([data-crplus-item]):not([data-crplus-fansub-id])');
        if (nativeItem && activeMode !== 'off') {
          activeMode = 'off';
          dualMode = false;
          deactivateLibass();
          syncNativeSubsVisibility();
          renderCurrentCues();
          updateNativeMenuChecks(listEl);
          updateMenuUI();
        }
      });
    }

    if (!listEl.querySelector('[data-crplus-item]')) {
      const sep = document.createElement('div');
      sep.className = 'crplus-native-sep';
      sep.setAttribute('role', 'separator');
      sep.textContent = 'Crunchyroll+';
      isolatePlayerEvents(sep);
      listEl.appendChild(sep);

      const langName = getTargetLangName();
      const items = [
        { key: 'translate', label: t('menuItemAutoTranslate', langName) },
        { key: 'dual', label: t('menuItemDual', langName) }
      ];

      for (const def of items) {
        const row = document.createElement('div');
        row.className = 'crplus-native-item';
        row.setAttribute('role', 'menuitemradio');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-label', def.label);
        row.setAttribute('aria-checked', 'false');
        row.dataset.crplusItem = def.key;
        row.innerHTML = `<span class="crplus-native-item-label">${escapeHtml(def.label)}</span><span class="crplus-native-item-check"></span>`;
        isolatePlayerEvents(row);

        const onActivate = (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (def.key === 'translate') {
            dualMode = false;
            if (referenceCues.length > 0) activateTranslateMode();
            else showNotice(t('noticePlayToDetect'));
            closeNativeTrackMenuIfOpen();
          } else if (def.key === 'dual') {
            dualMode = true;
            if (referenceCues.length > 0) activateTranslateMode();
            else showNotice(t('noticePlayToDetect'));
            closeNativeTrackMenuIfOpen();
          }
          updateNativeMenuChecks(listEl);
        };

        row.addEventListener('click', onActivate);
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') onActivate(e);
        });
        listEl.appendChild(row);
      }

      const fansubContainer = document.createElement('div');
      fansubContainer.className = 'crplus-native-fansubs';
      listEl.appendChild(fansubContainer);

      const uploadRow = document.createElement('div');
      uploadRow.className = 'crplus-native-item';
      uploadRow.setAttribute('role', 'menuitem');
      uploadRow.setAttribute('tabindex', '0');
      uploadRow.setAttribute('aria-label', t('menuItemUpload'));
      uploadRow.dataset.crplusItem = 'upload';
      uploadRow.innerHTML = `<span class="crplus-native-item-label">${escapeHtml(t('menuItemUpload'))}</span><span class="crplus-native-item-check"></span>`;
      isolatePlayerEvents(uploadRow);
      const onUpload = (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeNativeTrackMenuIfOpen();
        menuEl?.querySelector('#crplus-file-sub')?.click();
      };
      uploadRow.addEventListener('click', onUpload);
      uploadRow.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') onUpload(e);
      });
      listEl.appendChild(uploadRow);
    }

    renderNativeFansubItems(listEl.querySelector('.crplus-native-fansubs'));
    updateNativeMenuChecks(listEl);
  }

  function updateNativeMenuChecks(listEl) {
    if (!listEl) return;
    const tr = listEl.querySelector('[data-crplus-item="translate"]');
    const du = listEl.querySelector('[data-crplus-item="dual"]');
    const fa = listEl.querySelector('[data-crplus-item="fansub"]');

    const setState = (el, checked) => {
      if (!el) return;
      const next = String(checked);
      if (el.getAttribute('aria-checked') === next) return;
      el.setAttribute('aria-checked', next);
      el.classList.toggle('is-checked', checked);
      const icon = el.querySelector('.crplus-native-item-check');
      if (icon) icon.innerHTML = checked ? CHECK_ICON_SVG : '';
    };

    setState(tr, activeMode === 'translate' && !dualMode);
    setState(du, activeMode === 'translate' && dualMode);
    setState(fa, activeMode === 'fansub');
  }

  // --- Native Audio Menu & Local Fandub Integration ---

  function isAudioFile(file) {
    if (window.CRPlusFandub?.isSupportedAudioFile) {
      return window.CRPlusFandub.isSupportedAudioFile(file);
    }
    return /\.(mp3|m4a|opus|ogg|wav)$/i.test(file?.name || '');
  }

  function ensureFandubController() {
    if (!videoEl || !window.CRPlusFandub) return null;
    if (!fandubController) {
      fandubController = window.CRPlusFandub.createController({
        video: videoEl,
        onStateChange: () => syncNativeAudioMenu()
      });
    }
    return fandubController;
  }

  function openFandubFilePicker() {
    const input = menuEl?.querySelector('#crplus-file-fandub');
    if (input) input.click();
  }

  function loadLocalFandubFile(file) {
    const ctrl = ensureFandubController();
    if (!ctrl) {
      showNotice(t('noticeFandubError'));
      return;
    }
    const res = ctrl.loadFile(file);
    if (res?.ok) {
      closeNativeTrackMenuIfOpen();
      syncNativeAudioMenu();
      showNotice(t('noticeFandubLoaded', file.name));
    } else {
      showNotice(t('noticeFandubError'));
    }
  }

  function findNativeAudioMenu() {
    const root = getPlayerRootContainer() || document;
    const direct = root.querySelector('div[role="menu"][aria-label*="Audio" i]');
    if (direct) return direct;
    const menus = root.querySelectorAll('div[role="menu"]');
    for (const m of menus) {
      const sep = m.querySelector('[role="separator"]');
      if (sep && /^audio$/i.test((sep.textContent || '').trim())) return m;
    }
    return null;
  }

  function syncNativeAudioMenu() {
    const audioMenu = findNativeAudioMenu();
    if (!audioMenu) return;

    const listEl = audioMenu.querySelector('[class*="overflow-y-auto"]') || audioMenu.lastElementChild;
    if (!listEl) return;

    // Selecting any native Audio item disables fandub and restores original video audio.
    if (!listEl.dataset.crplusAudioNativeBound) {
      listEl.dataset.crplusAudioNativeBound = '1';
      const onNativeAudioPick = (e) => {
        const nativeItem = e.target?.closest?.('[role="menuitemradio"]:not([data-crplus-audio-item])');
        if (nativeItem && fandubController?.getState().active) {
          fandubController.disable();
          updateNativeAudioMenu(listEl);
          showNotice(t('noticeFandubDisabled'));
        }
      };
      listEl.addEventListener('click', onNativeAudioPick);
      listEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') onNativeAudioPick(e);
      });
    }

    if (!listEl.querySelector('[data-crplus-audio-item]')) {
      const sep = document.createElement('div');
      sep.className = 'crplus-native-sep';
      sep.setAttribute('role', 'separator');
      sep.textContent = 'Crunchyroll+';
      isolatePlayerEvents(sep);
      listEl.appendChild(sep);

      const fandubRow = document.createElement('div');
      fandubRow.className = 'crplus-native-item';
      fandubRow.setAttribute('role', 'menuitemradio');
      fandubRow.setAttribute('tabindex', '0');
      fandubRow.setAttribute('aria-checked', 'false');
      fandubRow.dataset.crplusAudioItem = 'fandub';
      fandubRow.innerHTML =
        '<span class="crplus-native-item-label">' +
        `<span class="crplus-native-item-title">${escapeHtml(t('menuItemFandub'))}</span>` +
        `<span class="crplus-native-item-sub">${escapeHtml(t('menuItemUploadFandub'))}</span>` +
        '</span><span class="crplus-native-item-check"></span>';
      isolatePlayerEvents(fandubRow);

      const onFandubActivate = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const state = fandubController?.getState();
        if (state?.loaded && !state.active) {
          fandubController.enable();
          updateNativeAudioMenu(listEl);
          closeNativeTrackMenuIfOpen();
          showNotice(t('noticeFandubLoaded', state.filename));
        } else {
          closeNativeTrackMenuIfOpen();
          openFandubFilePicker();
        }
      };
      fandubRow.addEventListener('click', onFandubActivate);
      fandubRow.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') onFandubActivate(e);
      });
      listEl.appendChild(fandubRow);

      const changeRow = document.createElement('div');
      changeRow.className = 'crplus-native-item';
      changeRow.setAttribute('role', 'menuitem');
      changeRow.setAttribute('tabindex', '0');
      changeRow.setAttribute('aria-label', t('menuItemChangeFandub'));
      changeRow.dataset.crplusAudioItem = 'fandub-change';
      changeRow.hidden = true;
      changeRow.innerHTML = `<span class="crplus-native-item-label">${escapeHtml(t('menuItemChangeFandub'))}</span><span class="crplus-native-item-check"></span>`;
      isolatePlayerEvents(changeRow);

      const onChangeFandub = (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeNativeTrackMenuIfOpen();
        openFandubFilePicker();
      };
      changeRow.addEventListener('click', onChangeFandub);
      changeRow.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') onChangeFandub(e);
      });
      listEl.appendChild(changeRow);
    }

    updateNativeAudioMenu(listEl);
  }

  function updateNativeAudioMenu(listEl) {
    if (!listEl) return;
    const fandubRow = listEl.querySelector('[data-crplus-audio-item="fandub"]');
    const changeRow = listEl.querySelector('[data-crplus-audio-item="fandub-change"]');
    if (!fandubRow) return;

    const state = fandubController?.getState() || { active: false, loaded: false, filename: '' };
    const titleText = t('menuItemFandub');
    const subText = state.loaded ? state.filename : t('menuItemUploadFandub');
    const checked = Boolean(state.active);

    const titleEl = fandubRow.querySelector('.crplus-native-item-title');
    const subEl = fandubRow.querySelector('.crplus-native-item-sub');
    const checkEl = fandubRow.querySelector('.crplus-native-item-check');

    if (titleEl && titleEl.textContent !== titleText) titleEl.textContent = titleText;
    if (subEl && subEl.textContent !== subText) subEl.textContent = subText;

    const ariaLabel = `${titleText} (${subText})`;
    if (fandubRow.getAttribute('aria-label') !== ariaLabel) {
      fandubRow.setAttribute('aria-label', ariaLabel);
    }
    if (fandubRow.getAttribute('aria-checked') !== String(checked)) {
      fandubRow.setAttribute('aria-checked', String(checked));
      fandubRow.classList.toggle('is-checked', checked);
      if (checkEl) checkEl.innerHTML = checked ? CHECK_ICON_SVG : '';
    }

    if (changeRow) {
      changeRow.hidden = !state.loaded;
    }
  }

  function mountLauncherFallbackIfNeeded() {
    if (!launcherBtnEl) return;
    if (hasNativeTrackMenuButton()) {
      // Native Subtitles/CC menu exists -> no redundant CC+ button in the bar
      launcherBtnEl.hidden = true;
      if (launcherBtnEl.parentElement?.classList.contains('crplus-native-slot')) {
        launcherBtnEl.parentElement.remove();
      }
      return;
    }
    launcherBtnEl.hidden = false;
    const playerRoot = getPlayerRootContainer();
    if (uiShadow) {
      if (playerRoot) uiShadow.mount(playerRoot);
      if (!uiShadow.shadowRoot.contains(launcherBtnEl)) {
        uiShadow.shadowRoot.appendChild(launcherBtnEl);
      }
    } else if (playerRoot && !playerRoot.contains(launcherBtnEl)) {
      playerRoot.appendChild(launcherBtnEl);
    }
  }

  function ensureShadowRoots(videoContainer, playerRoot) {
    if (!window.CRPlusShadowUI) {
      return { subRoot: videoContainer, uiRoot: playerRoot };
    }
    if (!subtitlesShadow || !subtitlesShadow.host.isConnected) {
      subtitlesShadow = window.CRPlusShadowUI.createShadowHost({
        id: 'crplus-subtitles-host',
        container: videoContainer,
        styles: window.CRPlusShadowUI.SUBTITLE_OVERLAY_STYLES
      });
    } else {
      subtitlesShadow.mount(videoContainer);
    }

    if (!uiShadow || !uiShadow.host.isConnected) {
      uiShadow = window.CRPlusShadowUI.createShadowHost({
        id: 'crplus-ui-host',
        container: playerRoot,
        styles: window.CRPlusShadowUI.PLAYER_OVERLAY_STYLES
      });
    } else {
      uiShadow.mount(playerRoot);
    }

    return { subRoot: subtitlesShadow.shadowRoot, uiRoot: uiShadow.shadowRoot };
  }

  function ensurePlayerUI() {
    if (!videoEl) return;
    const videoContainer = videoEl.parentElement || document.body;
    const playerRoot = getPlayerRootContainer();
    if (!videoContainer || !playerRoot) return;

    if (getComputedStyle(videoContainer).position === 'static') {
      videoContainer.style.position = 'relative';
    }
    if (getComputedStyle(playerRoot).position === 'static') {
      playerRoot.style.position = 'relative';
    }

    const { subRoot, uiRoot } = ensureShadowRoots(videoContainer, playerRoot);

    if (!overlayTopEl || !overlayTopEl.isConnected) {
      overlayTopEl = document.createElement('div');
      overlayTopEl.id = 'crplus-subtitle-top';
      subRoot.appendChild(overlayTopEl);
    }

    if (!overlayBottomEl || !overlayBottomEl.isConnected) {
      overlayBottomEl = document.createElement('div');
      overlayBottomEl.id = 'crplus-subtitle-overlay';
      subRoot.appendChild(overlayBottomEl);
      applyOverlayStyle();
    }

    if (!dropZoneEl || !dropZoneEl.isConnected) {
      dropZoneEl = document.createElement('div');
      dropZoneEl.id = 'crplus-dropzone';
      dropZoneEl.hidden = true;
      dropZoneEl.textContent = t('dropzonePrompt');
      uiRoot.appendChild(dropZoneEl);
      wireDragAndDrop(playerRoot);
    }

    if (!noticeEl || !noticeEl.isConnected) {
      noticeEl = document.createElement('div');
      noticeEl.id = 'crplus-notice';
      noticeEl.setAttribute('role', 'status');
      noticeEl.setAttribute('aria-live', 'polite');
      uiRoot.appendChild(noticeEl);
    }

    if (!launcherBtnEl || !launcherBtnEl.isConnected) {
      launcherBtnEl = document.createElement('button');
      launcherBtnEl.id = 'crplus-launcher';
      launcherBtnEl.type = 'button';
      launcherBtnEl.setAttribute('aria-expanded', 'false');
      launcherBtnEl.setAttribute('aria-controls', 'crplus-menu');
      launcherBtnEl.setAttribute('aria-label', 'Crunchyroll+ Subtitles');
      launcherBtnEl.textContent = 'CC+';
      uiRoot.appendChild(launcherBtnEl);
      mountLauncherFallbackIfNeeded();

      menuEl = document.createElement('div');
      menuEl.id = 'crplus-menu';
      menuEl.setAttribute('role', 'dialog');
      menuEl.setAttribute('aria-label', 'Crunchyroll+ Subtitles');
      menuEl.hidden = true;
      menuEl.innerHTML = `
        <div class="crplus-menu-header">
          <strong id="crplus-menu-title">${escapeHtml(t('playerFansubsHeading'))}</strong>
          <div class="crplus-menu-header-actions">
            <label class="crplus-link-btn" tabindex="0" role="button">
              ${escapeHtml(t('playerUploadSub'))}
              <input type="file" id="crplus-file-sub" accept=".srt,.ass,.ssa,.vtt,.mkv" hidden />
            </label>
            <input type="file" id="crplus-file-fandub" accept=".mp3,.m4a,.opus,.ogg,.wav" hidden />
            <button type="button" id="crplus-menu-close" class="crplus-icon-btn" aria-label="Close">✕</button>
          </div>
        </div>

        <div class="crplus-section" id="crplus-mode-section">
          <div class="crplus-mode-group" role="radiogroup" aria-label="Subtitle source">
            <button type="button" class="crplus-mode-btn" data-mode="off">${escapeHtml(t('modeOfficial'))}</button>
            <button type="button" class="crplus-mode-btn" data-mode="translate">${escapeHtml(t('modeTranslate'))}</button>
            <button type="button" class="crplus-mode-btn" data-mode="fansub">${escapeHtml(t('modeFansub'))}</button>
          </div>
          <label class="crplus-inline-check" id="crplus-dual-wrap">
            <input type="checkbox" id="crplus-dual-check" />
            <span>${escapeHtml(t('playerDualCheck'))}</span>
          </label>
        </div>

        <div class="crplus-section" id="crplus-fansub-section" hidden>
          <div class="crplus-ep-context">
            <span id="crplus-ep-label" class="crplus-ep-label"></span>
            <button type="button" id="crplus-toggle-search" class="crplus-subtle-btn" aria-expanded="false">${escapeHtml(t('btnEdit'))}</button>
          </div>
          <form id="crplus-search-form" class="crplus-search-form" hidden>
            <input type="text" id="crplus-q-title" placeholder="${escapeHtml(t('placeholderAnimeTitle'))}" required />
            <div class="crplus-search-row">
              <label class="crplus-num-field">
                <span>${escapeHtml(t('placeholderSeason'))}</span>
                <input type="number" id="crplus-q-season" min="1" aria-label="Season" />
              </label>
              <label class="crplus-num-field">
                <span>${escapeHtml(t('placeholderEpisode'))}</span>
                <input type="number" id="crplus-q-ep" min="1" aria-label="Episode" />
              </label>
              <button type="submit" id="crplus-q-submit" class="crplus-btn-primary">${escapeHtml(t('btnSearch'))}</button>
            </div>
          </form>
          <div id="crplus-search-results" class="crplus-results" aria-live="polite">
            <p class="crplus-muted">${escapeHtml(t('hintSearchOrDrop'))}</p>
          </div>
        </div>

        <div class="crplus-section" id="crplus-sync-section" hidden>
          <button type="button" id="crplus-sync-toggle" class="crplus-accordion-btn" aria-expanded="false">
            <span>${escapeHtml(t('syncHeading'))} (<strong id="crplus-sync-summary" class="crplus-tabular">0.0s</strong>)</span>
            <span id="crplus-sync-arrow">▾</span>
          </button>
          <div id="crplus-sync-body" class="crplus-sync-body" hidden>
            <div class="crplus-sync-actions">
              <button type="button" id="crplus-btn-autosync" class="crplus-btn-secondary">${escapeHtml(t('btnAutoSync'))}</button>
              <button type="button" id="crplus-btn-tapsync" class="crplus-btn-secondary">${escapeHtml(t('btnTapSync'))}</button>
            </div>
            <div id="crplus-tapsync-box" class="crplus-tapsync-box" hidden>
              <div class="crplus-tapsync-line" id="crplus-tapsync-line"></div>
              <button type="button" id="crplus-btn-tapsync-now" class="crplus-btn-primary">${escapeHtml(t('btnSpeakingNow'))}</button>
            </div>
            <div class="crplus-sync-fine" role="group" aria-label="Fine sync adjustment">
              <button type="button" id="crplus-sync-m5" class="crplus-fine-btn">−0.5s</button>
              <button type="button" id="crplus-sync-m1" class="crplus-fine-btn">−0.1s</button>
              <button type="button" id="crplus-sync-reset" class="crplus-fine-readout crplus-tabular" title="Reset to 0.0s">0.0s</button>
              <button type="button" id="crplus-sync-p1" class="crplus-fine-btn">+0.1s</button>
              <button type="button" id="crplus-sync-p5" class="crplus-fine-btn">+0.5s</button>
            </div>
            <p class="crplus-tiny-hint">${escapeHtml(t('hintKeys'))}</p>
            <div id="crplus-community-vote" class="crplus-vote-row" hidden>
              <span>${escapeHtml(t('noticeVotePrompt'))}</span>
              <button type="button" id="crplus-vote-up" class="crplus-fine-btn">👍 ${escapeHtml(t('btnVoteUp'))}</button>
              <button type="button" id="crplus-vote-down" class="crplus-fine-btn">👎 ${escapeHtml(t('btnVoteDown'))}</button>
            </div>
          </div>
        </div>
      `;
      uiRoot.appendChild(menuEl);

      wireMenuEvents();
      document.addEventListener('mousemove', showLauncherTemporarily, { passive: true });
      showLauncherTemporarily();
    } else {
      mountLauncherFallbackIfNeeded();
    }

    syncNativeSubtitlesMenu();
    syncNativeAudioMenu();
    updateLauncherUI();
    updateMenuUI();
  }

  function isolatePlayerEvents(el, { isolateKeyboard = false } = {}) {
    if (!el || el.dataset.crplusIsolated) return;
    el.dataset.crplusIsolated = '1';
    for (const evt of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick']) {
      el.addEventListener(evt, (e) => e.stopPropagation());
    }
    if (isolateKeyboard) {
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && menuEl && !menuEl.hidden) {
          e.preventDefault();
          e.stopPropagation();
          closeMenu();
          return;
        }
        e.stopPropagation();
      });
      for (const evt of ['keyup', 'keypress']) {
        el.addEventListener(evt, (e) => e.stopPropagation());
      }
    }
  }

  function wireMenuEvents() {
    isolatePlayerEvents(launcherBtnEl);
    isolatePlayerEvents(menuEl, { isolateKeyboard: true });
    isolatePlayerEvents(noticeEl);

    launcherBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuEl.hidden) openMenu(false);
      else closeMenu();
    });

    menuEl.querySelector('#crplus-menu-close').addEventListener('click', closeMenu);

    menuEl.querySelectorAll('.crplus-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        menuViewMode = mode;
        if (mode === 'off') {
          activeMode = 'off';
          deactivateLibass();
          syncNativeSubsVisibility();
          renderCurrentCues();
          updateLauncherUI();
          updateMenuUI();
        } else if (mode === 'translate') {
          if (referenceCues.length > 0) {
            activateTranslateMode();
          } else {
            updateMenuUI();
            showNotice(t('noticeNoOfficialTrack'));
          }
        } else if (mode === 'fansub') {
          if (activeFansubMeta || (cues.length > 0 && cues[0].translated === cues[0].text)) {
            activeMode = 'fansub';
            if (activeAssRawText) activateLibassForText(activeAssRawText);
            syncNativeSubsVisibility();
            renderCurrentCues();
            updateLauncherUI();
          }
          updateMenuUI();
          triggerAutoSearchIfNeeded();
        }
      });
    });

    const dualCheck = menuEl.querySelector('#crplus-dual-check');
    dualCheck.addEventListener('change', () => {
      dualMode = dualCheck.checked;
      lastRenderedKey = '';
      renderCurrentCues();
    });

    const fileInput = menuEl.querySelector('#crplus-file-sub');
    const uploadLabel = menuEl.querySelector('.crplus-link-btn');
    uploadLabel.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      readLocalSubtitleFile(file);
      fileInput.value = '';
    });

    const fandubFileInput = menuEl.querySelector('#crplus-file-fandub');
    if (fandubFileInput) {
      fandubFileInput.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        loadLocalFandubFile(file);
        fandubFileInput.value = '';
      });
    }

    menuEl.querySelector('#crplus-search-form').addEventListener('submit', onSearchSubmit);

    const toggleSearchBtn = menuEl.querySelector('#crplus-toggle-search');
    const searchFormEl = menuEl.querySelector('#crplus-search-form');
    if (toggleSearchBtn && searchFormEl) {
      toggleSearchBtn.addEventListener('click', () => {
        const nextOpen = searchFormEl.hidden;
        searchFormEl.hidden = !nextOpen;
        toggleSearchBtn.setAttribute('aria-expanded', String(nextOpen));
        if (nextOpen) menuEl.querySelector('#crplus-q-title')?.focus();
      });
    }

    // Sync accordion
    menuEl.querySelector('#crplus-sync-toggle').addEventListener('click', () => {
      setSyncSectionOpen(!syncSectionOpen);
    });

    menuEl.querySelector('#crplus-btn-autosync').addEventListener('click', () => {
      if (activeMode !== 'fansub') {
        showNotice(t('noticeLoadFansubFirst'));
        return;
      }
      const res = runAutoSyncOnActiveCues();
      if (res.applied) {
        showNotice(t('noticeAutoSyncResult', [formatOffset(res.offsetSec), Math.round(res.confidence * 100)]));
      } else {
        showNotice(t('noticeAutoSyncLowConf'));
      }
    });

    menuEl.querySelector('#crplus-btn-tapsync').addEventListener('click', () => {
      if (activeMode !== 'fansub') {
        showNotice(t('noticeLoadFansubFirst'));
        return;
      }
      tapToSyncArmed = !tapToSyncArmed;
      updateTapSyncPreview();
    });

    menuEl.querySelector('#crplus-btn-tapsync-now').addEventListener('click', executeTapToSync);
    menuEl.querySelector('#crplus-sync-m5').addEventListener('click', () => adjustOffset(-0.5));
    menuEl.querySelector('#crplus-sync-m1').addEventListener('click', () => adjustOffset(-0.1));
    menuEl.querySelector('#crplus-sync-reset').addEventListener('click', resetOffset);
    menuEl.querySelector('#crplus-sync-p1').addEventListener('click', () => adjustOffset(0.1));
    menuEl.querySelector('#crplus-sync-p5').addEventListener('click', () => adjustOffset(0.5));

    menuEl.querySelector('#crplus-vote-up').addEventListener('click', () => sendVote(1));
    menuEl.querySelector('#crplus-vote-down').addEventListener('click', () => sendVote(-1));
  }

  async function sendVote(value) {
    if (!episodeInfo?.episodeId || !activeFansubMeta) return;
    const resp = await chrome.runtime.sendMessage({
      type: 'SUBMIT_COMMUNITY_VOTE',
      payload: {
        episodeId: episodeInfo.episodeId,
        provider: activeFansubMeta.provider,
        fileId: activeFansubMeta.fileId || activeFansubMeta.id,
        downloadUrl: activeFansubMeta.url || null,
        name: activeFansubMeta.name,
        author: activeFansubMeta.author,
        offsetSec,
        vote: value
      }
    });
    showNotice(resp?.ok ? t('noticeVoteSent') : t('noticeVoteFailed'));
  }

  function setSyncSectionOpen(open) {
    syncSectionOpen = open;
    if (!menuEl) return;
    menuEl.querySelector('#crplus-sync-body').hidden = !open;
    menuEl.querySelector('#crplus-sync-toggle').setAttribute('aria-expanded', String(open));
    menuEl.querySelector('#crplus-sync-arrow').textContent = open ? '▴' : '▾';
    if (open) updateTapSyncPreview();
  }

  function updateTapSyncPreview() {
    if (!menuEl) return;
    const box = menuEl.querySelector('#crplus-tapsync-box');
    const lineEl = menuEl.querySelector('#crplus-tapsync-line');
    box.hidden = !tapToSyncArmed;
    if (!tapToSyncArmed) return;
    const nextCue = getNextCueForTapSync();
    lineEl.textContent = nextCue ? `“${nextCue.text.replace(/\n/g, ' ')}”` : t('tapSyncPlayPrompt');
  }

  function triggerAutoSearchIfNeeded() {
    if (!menuEl) return;
    const q = menuEl.querySelector('#crplus-q-title')?.value.trim() || '';
    const s = menuEl.querySelector('#crplus-q-season')?.value.trim() || '';
    const ep = menuEl.querySelector('#crplus-q-ep')?.value.trim() || '';
    const sig = `${q}|${s}|${ep}`;
    if (q && sig !== lastSearchSignature) {
      lastSearchSignature = sig;
      runFansubSearch(q, s, ep);
    }
  }

  async function openMenu(expandSync, forcedView) {
    if (!menuEl || !menuEl.isConnected) {
      ensurePlayerUI();
      prefetchEpisodeFansubs();
    }
    if (!menuEl) return;
    const targetRoot = getPlayerRootContainer();
    if (targetRoot) {
      if (uiShadow) {
        uiShadow.mount(targetRoot);
      } else if (menuEl.parentElement !== targetRoot) {
        if (getComputedStyle(targetRoot).position === 'static') {
          targetRoot.style.position = 'relative';
        }
        targetRoot.appendChild(menuEl);
      }
    }
    menuEl.hidden = false;
    menuViewMode = forcedView || (expandSync ? 'fansub' : activeMode);
    if (launcherBtnEl) {
      launcherBtnEl.setAttribute('aria-expanded', 'true');
      launcherBtnEl.classList.add('crplus-visible');
    }
    setSyncSectionOpen(Boolean(expandSync));
    updateMenuUI();

    await refreshEpisodeInfo();
    prefillSearchInputs();

    if (menuViewMode === 'fansub') {
      triggerAutoSearchIfNeeded();
    }
  }

  function closeMenu() {
    if (!menuEl) return;
    menuEl.hidden = true;
    tapToSyncArmed = false;
    if (launcherBtnEl && !launcherBtnEl.hidden) {
      launcherBtnEl.setAttribute('aria-expanded', 'false');
      launcherBtnEl.focus();
    } else {
      document.querySelector('[data-testid="track-selection-button"]')?.focus();
    }
  }

  function updateEpisodeContextLabel(title, season, episode) {
    if (!menuEl) return;
    const el = menuEl.querySelector('#crplus-ep-label');
    if (!el) return;
    const epTag = [season ? `S${season}` : '', episode ? `E${episode}` : ''].filter(Boolean).join(' ');
    el.textContent = [title || '', epTag].filter(Boolean).join(' · ');
  }

  function prefillSearchInputs() {
    if (!menuEl || !episodeInfo) return;
    const qInput = menuEl.querySelector('#crplus-q-title');
    const sInput = menuEl.querySelector('#crplus-q-season');
    const eInput = menuEl.querySelector('#crplus-q-ep');
    if (qInput && !qInput.value && episodeInfo.seriesTitle) qInput.value = episodeInfo.seriesTitle;
    if (sInput && !sInput.value && episodeInfo.season) sInput.value = String(episodeInfo.season);
    if (eInput && !eInput.value && episodeInfo.episode) eInput.value = String(episodeInfo.episode);
    updateEpisodeContextLabel(qInput?.value, sInput?.value, eInput?.value);
  }

  function onSearchSubmit(e) {
    e.preventDefault();
    const q = menuEl.querySelector('#crplus-q-title').value.trim();
    const s = menuEl.querySelector('#crplus-q-season').value.trim();
    const ep = menuEl.querySelector('#crplus-q-ep').value.trim();
    if (!q) return;
    updateEpisodeContextLabel(q, s, ep);
    const searchFormEl = menuEl.querySelector('#crplus-search-form');
    const toggleBtn = menuEl.querySelector('#crplus-toggle-search');
    if (searchFormEl) searchFormEl.hidden = true;
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
    lastSearchSignature = `${q}|${s}|${ep}`;
    runFansubSearch(q, s, ep);
  }

  function renderEmptyFansubState(resultsEl, message) {
    resultsEl.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'crplus-empty-state';
    const p = document.createElement('p');
    p.className = 'crplus-muted';
    p.textContent = message;
    box.appendChild(p);

    const actions = document.createElement('div');
    actions.className = 'crplus-empty-actions';

    if (referenceCues.length > 0) {
      const trBtn = document.createElement('button');
      trBtn.type = 'button';
      trBtn.className = 'crplus-btn-secondary';
      trBtn.textContent = t('btnTranslateNow');
      trBtn.addEventListener('click', () => {
        dualMode = false;
        activateTranslateMode();
        closeMenu();
      });
      actions.appendChild(trBtn);
    }

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'crplus-btn-secondary';
    upBtn.textContent = t('playerUploadSub');
    upBtn.addEventListener('click', () => {
      menuEl?.querySelector('#crplus-file-sub')?.click();
    });
    actions.appendChild(upBtn);

    box.appendChild(actions);
    resultsEl.appendChild(box);
  }

  async function runFansubSearch(query, season, episode) {
    const resultsEl = menuEl.querySelector('#crplus-search-results');
    const submitBtn = menuEl.querySelector('#crplus-q-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = t('btnSearching');
    resultsEl.innerHTML = `<p class="crplus-muted">${escapeHtml(t('hintSearching'))}</p>`;

    try {
      const resp = await sendMsg({
        type: 'SEARCH_FANSUBS',
        query,
        season: season || null,
        episode: episode || null
      });

      if (!resp?.ok) {
        if (resp?.code === 'NO_API_KEY') {
          renderEmptyFansubState(resultsEl, t('hintNoProviders'));
        } else {
          renderEmptyFansubState(resultsEl, resp?.error || t('errorSearchFailed'));
        }
        return;
      }

      const list = resp.subtitles || [];
      if (list.length === 0) {
        renderEmptyFansubState(resultsEl, t('hintNoResults'));
        return;
      }

      resultsEl.innerHTML = '';
      const ul = document.createElement('ul');
      ul.className = 'crplus-subdl-list';

      for (const item of list) {
        const li = document.createElement('li');
        li.className = 'crplus-subdl-item';
        const providerTag =
          item.provider === 'opensubtitles' ? 'OS' : item.provider === 'animetosho' ? 'AT' : 'SubDL';
        const meta = [
          providerTag,
          item.season ? `S${item.season}` : '',
          item.episode ? `E${item.episode}` : '',
          item.author || ''
        ]
          .filter(Boolean)
          .join(' · ');

        li.innerHTML = `
          <div class="crplus-subdl-info">
            <span class="crplus-subdl-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
            <span class="crplus-subdl-meta">${escapeHtml(meta)}</span>
          </div>
          <button type="button" class="crplus-btn-use">${escapeHtml(t('btnUse'))}</button>
        `;

        const useBtn = li.querySelector('.crplus-btn-use');
        useBtn.addEventListener('click', async () => {
          useBtn.disabled = true;
          useBtn.textContent = '...';
          const ok = await downloadAndApplyFansub(item, { sourceLabel: item.author || providerTag });
          if (ok) {
            closeMenu();
          } else {
            useBtn.disabled = false;
            useBtn.textContent = t('btnRetry');
          }
        });

        ul.appendChild(li);
      }

      resultsEl.appendChild(ul);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = t('btnSearch');
    }
  }

  function wireDragAndDrop(container) {
    if (!container || container.dataset.crplusDndWired) return;
    container.dataset.crplusDndWired = '1';
    let dragDepth = 0;

    container.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      dropZoneEl.hidden = false;
    });

    container.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault();
    });

    container.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropZoneEl.hidden = true;
    });

    container.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropZoneEl.hidden = true;
      const file = e.dataTransfer?.files?.[0];
      if (file && (/\.(ass|ssa|srt|vtt)$/i.test(file.name) || isMkvFile(file))) {
        readLocalSubtitleFile(file);
      } else if (file && isAudioFile(file)) {
        loadLocalFandubFile(file);
      } else if (file) {
        showNotice(t('noticeUnsupportedFormat'));
      }
    });
  }

  function isMkvFile(file) {
    if (window.CRPlusMkv?.isSupportedMkvFile) {
      return window.CRPlusMkv.isSupportedMkvFile(file);
    }
    return /\.mkv$/i.test(file?.name || '');
  }

  async function readLocalMkvSubtitleFile(file) {
    if (!window.CRPlusMkv?.extractMkvSubtitles) {
      showNotice(t('noticeMkvError', 'MKV extractor unavailable'));
      return;
    }

    showNotice(t('noticeMkvExtracting', file.name));
    let lastPct = -1;

    try {
      const res = await window.CRPlusMkv.extractMkvSubtitles(file, {
        targetLanguage: getTargetLang(),
        onProgress: (ratio) => {
          const pct = Math.min(99, Math.floor(ratio * 100));
          if (pct >= lastPct + 10) {
            lastPct = pct;
            showNotice(t('noticeMkvExtractingProgress', [file.name, pct]));
          }
        }
      });

      const track = res?.bestTrack;
      if (!track || !track.content || track.cueCount === 0) {
        showNotice(t('noticeMkvNoSubtitles'));
        return;
      }

      const ext = track.format === 'ass' ? 'ass' : 'srt';
      const baseName = file.name.replace(/\.mkv$/i, '');
      const extractedName = `${baseName}.${ext}`;
      const trackLabel = [track.name, track.language && track.language !== 'und' ? track.language.toUpperCase() : '']
        .filter(Boolean)
        .join(' · ');
      const sourceLabel = trackLabel ? `${file.name} (${trackLabel})` : file.name;

      activeFansubMeta = { provider: 'local', name: extractedName, author: 'MKV' };
      applyFansubText(track.content, extractedName, track.format, { sourceLabel });
      closeMenu();
    } catch (err) {
      showNotice(t('noticeMkvError', err?.message || 'Invalid MKV'));
    }
  }

  function readLocalSubtitleFile(file) {
    if (isMkvFile(file)) {
      readLocalMkvSubtitleFile(file);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      activeFansubMeta = { provider: 'local', name: file.name, author: 'Local' };
      applyFansubText(String(reader.result || ''), file.name);
      closeMenu();
    };
    reader.readAsText(file);
  }

  function showNotice(text, actions = []) {
    if (!noticeEl) return;
    noticeEl.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = text;
    noticeEl.appendChild(span);

    for (const act of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'crplus-notice-btn';
      btn.textContent = act.label;
      btn.addEventListener('click', () => {
        noticeEl.classList.remove('show');
        act.onClick();
      });
      noticeEl.appendChild(btn);
    }

    noticeEl.classList.add('show');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      noticeEl.classList.remove('show');
    }, actions.length > 0 ? 4500 : 2600);
  }

  function showLauncherTemporarily() {
    if (!launcherBtnEl) return;
    launcherBtnEl.classList.add('crplus-visible');
    clearTimeout(hideLauncherTimer);
    hideLauncherTimer = setTimeout(() => {
      if (
        launcherBtnEl &&
        !launcherBtnEl.matches(':hover') &&
        !launcherBtnEl.matches(':focus-visible') &&
        (!menuEl || menuEl.hidden)
      ) {
        launcherBtnEl.classList.remove('crplus-visible');
      }
    }, 2800);
  }

  function updateLauncherUI() {
    if (!launcherBtnEl) return;
    launcherBtnEl.classList.toggle('active', activeMode !== 'off');
    if (launcherBtnEl.classList.contains('crplus-in-stack')) {
      launcherBtnEl.textContent = activeMode === 'off' ? 'CC+' : 'ES+';
    } else {
      launcherBtnEl.textContent =
        activeMode === 'fansub' ? 'Fansub ES' : activeMode === 'translate' ? 'Sub ES' : 'CC+';
    }
  }

  function updateMenuUI() {
    if (!menuEl) return;
    menuEl.querySelectorAll('.crplus-mode-btn').forEach((btn) => {
      const isCurrent = btn.dataset.mode === menuViewMode;
      btn.classList.toggle('active', isCurrent);
      btn.setAttribute('aria-checked', String(isCurrent));
    });
    const modeSec = menuEl.querySelector('#crplus-mode-section');
    const titleEl = menuEl.querySelector('#crplus-menu-title');
    const hasNative = hasNativeTrackMenuButton();
    if (modeSec) modeSec.hidden = hasNative;
    if (titleEl) titleEl.textContent = hasNative ? t('playerFansubsHeading') : t('playerMenuTitle');

    const dualWrap = menuEl.querySelector('#crplus-dual-wrap');
    const dualCheck = menuEl.querySelector('#crplus-dual-check');
    const fansubSec = menuEl.querySelector('#crplus-fansub-section');
    const syncSec = menuEl.querySelector('#crplus-sync-section');
    if (dualWrap) dualWrap.hidden = menuViewMode !== 'translate';
    if (dualCheck) dualCheck.checked = dualMode;
    if (fansubSec) fansubSec.hidden = !hasNative && menuViewMode !== 'fansub';
    if (syncSec) syncSec.hidden = menuViewMode !== 'fansub' && activeMode !== 'fansub';

    const voteRow = menuEl.querySelector('#crplus-community-vote');
    if (voteRow) {
      voteRow.hidden = !(settings.communityApiUrl && activeMode === 'fansub' && activeFansubMeta?.provider !== 'local');
    }
    updateOffsetUI();
  }

  function updateOffsetUI() {
    if (!menuEl) return;
    const text = formatOffset(offsetSec);
    const s1 = menuEl.querySelector('#crplus-sync-summary');
    const s2 = menuEl.querySelector('#crplus-sync-reset');
    if (s1) s1.textContent = text;
    if (s2) s2.textContent = text;
  }

  function applyOverlayStyle() {
    const fontSize = `${settings.subtitleFontSize || 22}px`;
    const bgOpacity = String(settings.subtitleBgOpacity ?? 0.72);
    for (const el of [overlayBottomEl, overlayTopEl]) {
      if (!el) continue;
      el.style.setProperty('--crplus-font-size', fontSize);
      el.style.setProperty('--crplus-bg-opacity', bgOpacity);
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
})();
