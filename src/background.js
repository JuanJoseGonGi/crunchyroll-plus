// Crunchyroll+ Background Service Worker (ES Module)
// Unified fansub search (SubDL + OpenSubtitles), LRU subtitle cache,
// episode detection relay, series preferences, community curation, translation & AniList ratings.

import { fetchCommunityMatch, searchCommunityFansubs, submitCommunityVote } from './community-client.js';
import { resolveIdsFromAniList } from './anime-id-map.js';
import { fetchAnimeToshoMetadata } from './animetosho-metadata.js';
import { SEARCH_TTL_MS, cacheGet, cachePut, searchCacheKey } from './subdivx-cache.js';
import {
  bridgeAuthHeaders,
  bridgeBaseUrl,
  buildSubdivxSeriesKey,
  buildSubdivxTitles,
  mapSubdivxItem,
  normalizeSubdivxDownload,
  subdivxCacheKey
} from './subdivx-bridge.js';
import { fetchAnimeGlossary, translateWithContextWindow } from './context-translator.js';

const DEFAULT_SETTINGS = {
  // Subtitles & Fansubs
  targetLanguage: 'es',
  autoTranslateWhenNoEs: true,
  autoLoadPreferredFansub: true,
  autoSyncWithOfficial: true,
  dualSubtitles: false,
  hideNativeSubsWhenActive: true,
  translatorEngine: 'google', // 'google' | 'deepl'
  deeplApiKey: '',
  subdlApiKey: '',
  openSubtitlesApiKey: '',
  communityApiUrl: '',
  subdivxBridgeUrl: '',
  subdivxBridgeToken: '',
  subtitleFontSize: 22,
  subtitleBgOpacity: 0.72,

  // Catalog filters
  showFilterBar: true,
  showRatingBadges: true,
  hideDroppedInCatalog: true,
  defaultMinRating: 0,

  // History / Dropped
  syncDeleteWithCrunchyroll: true
};

// In-memory LRU caches (lightweight, never bloat disk)
const translationCache = new Map();
const ratingCache = new Map();
const pendingRatingRequests = new Map();
const tabEpisodeMap = new Map(); // tabId -> { seriesTitle, seriesKey, season, episode, episodeId }
const subtitleLruCache = new Map(); // cacheKey -> { filename, format, text }
const MAX_SUBTITLE_LRU = 8;

function lruGet(key) {
  if (!subtitleLruCache.has(key)) return null;
  const val = subtitleLruCache.get(key);
  subtitleLruCache.delete(key);
  subtitleLruCache.set(key, val);
  return val;
}

function lruSet(key, val) {
  if (subtitleLruCache.has(key)) subtitleLruCache.delete(key);
  subtitleLruCache.set(key, val);
  if (subtitleLruCache.size > MAX_SUBTITLE_LRU) {
    const oldest = subtitleLruCache.keys().next().value;
    subtitleLruCache.delete(oldest);
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  tabEpisodeMap.delete(tabId);
});

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get([
    'settings',
    'droppedAnime',
    'droppedAnimeByProfile',
    'seriesPrefs',
    'seriesPrefsByProfile',
    'activeProfile'
  ]);
  const droppedByProfile = existing.droppedAnimeByProfile || {};
  if (existing.droppedAnime && Object.keys(existing.droppedAnime).length > 0 && !droppedByProfile.default) {
    droppedByProfile.default = existing.droppedAnime;
  }
  const prefsByProfile = existing.seriesPrefsByProfile || {};
  if (existing.seriesPrefs && Object.keys(existing.seriesPrefs).length > 0 && !prefsByProfile.default) {
    prefsByProfile.default = existing.seriesPrefs;
  }
  await chrome.storage.local.set({
    settings: { ...DEFAULT_SETTINGS, ...(existing.settings || {}) },
    activeProfile: existing.activeProfile || { id: 'default', name: null },
    droppedAnimeByProfile: droppedByProfile,
    seriesPrefsByProfile: prefsByProfile
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;
  const tabId = sender?.tab?.id;

  switch (message.type) {
    case 'GET_SETTINGS':
      handleGetSettings().then(sendResponse);
      return true;

    case 'SAVE_SETTINGS':
      handleSaveSettings(message.settings).then(sendResponse);
      return true;

    case 'REPORT_CURRENT_EPISODE':
      if (tabId != null && message.episodeInfo) {
        tabEpisodeMap.set(tabId, { ...message.episodeInfo, updatedAt: Date.now() });
      }
      sendResponse({ ok: true });
      return false;

    case 'GET_CURRENT_EPISODE':
      sendResponse({ ok: true, episodeInfo: tabId != null ? tabEpisodeMap.get(tabId) || null : null });
      return false;

    case 'GET_SERIES_PREF':
      handleGetSeriesPref(message.seriesKey).then(sendResponse);
      return true;

    case 'SAVE_SERIES_PREF':
      handleSaveSeriesPref(message.seriesKey, message.pref).then(sendResponse);
      return true;

    case 'GET_COMMUNITY_MATCH':
      handleGetCommunityMatch(message.episodeId).then(sendResponse);
      return true;

    case 'SUBMIT_COMMUNITY_VOTE':
      handleSubmitCommunityVote(message.payload).then(sendResponse);
      return true;

    case 'SEARCH_FANSUBS':
      handleSearchFansubs(message.query, message.season, message.episode)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case 'DOWNLOAD_FANSUB':
      handleDownloadFansub(message.item)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case 'TRANSLATE_BATCH':
      handleTranslateBatch(message.texts, message.sourceLang || 'en', message.targetLang || 'es', {
        seriesTitle: message.seriesTitle || null,
        anilistId: message.anilistId || null,
        previousContext: Array.isArray(message.previousContext) ? message.previousContext : []
      })
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case 'FETCH_SUBTITLE_TEXT':
      handleFetchSubtitleText(message.url)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case 'GET_ANIME_RATING':
      handleGetAnimeRating(message.title)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;

    case 'SET_ACTIVE_PROFILE':
      handleSetActiveProfile(message.profile).then(sendResponse);
      return true;

    case 'GET_ACTIVE_PROFILE':
      handleGetActiveProfile().then(sendResponse);
      return true;

    case 'CLEAR_DROPPED_ANIME':
      handleClearDropped().then(sendResponse);
      return true;

    case 'ADD_DROPPED_ANIME':
      handleAddDropped(message.item).then(sendResponse);
      return true;

    case 'REMOVE_DROPPED_ANIME':
      handleRemoveDropped(message.key).then(sendResponse);
      return true;

    case 'GET_DROPPED_ANIME':
      handleGetDropped().then(sendResponse);
      return true;

    default:
      return false;
  }
});

async function handleGetSettings() {
  const res = await chrome.storage.local.get('settings');
  return { ok: true, settings: { ...DEFAULT_SETTINGS, ...(res.settings || {}) } };
}

let settingsWriteChain = Promise.resolve();

async function handleSaveSettings(partial) {
  const run = settingsWriteChain.then(async () => {
    const res = await chrome.storage.local.get('settings');
    const next = { ...DEFAULT_SETTINGS, ...(res.settings || {}), ...partial };
    await chrome.storage.local.set({ settings: next });
    return { ok: true, settings: next };
  });
  settingsWriteChain = run.catch(() => {});
  return run;
}

async function getActiveProfileObj() {
  const res = await chrome.storage.local.get('activeProfile');
  return res.activeProfile && res.activeProfile.id ? res.activeProfile : { id: 'default', name: null };
}

async function handleGetActiveProfile() {
  const activeProfile = await getActiveProfileObj();
  return { ok: true, activeProfile };
}

async function handleSetActiveProfile(profile) {
  if (!profile?.id) return { ok: false };
  const nextProfile = { id: String(profile.id), name: profile.name ? String(profile.name) : null };
  await chrome.storage.local.set({ activeProfile: nextProfile });
  const res = await chrome.storage.local.get('droppedAnimeByProfile');
  const byProfile = res.droppedAnimeByProfile || {};
  return {
    ok: true,
    activeProfile: nextProfile,
    droppedAnime: byProfile[nextProfile.id] || {}
  };
}

async function handleGetSeriesPref(seriesKey) {
  if (!seriesKey) return { ok: true, pref: null };
  const activeProfile = await getActiveProfileObj();
  const res = await chrome.storage.local.get('seriesPrefsByProfile');
  const profilePrefs = (res.seriesPrefsByProfile || {})[activeProfile.id] || {};
  return { ok: true, pref: profilePrefs[seriesKey] || null };
}

async function handleSaveSeriesPref(seriesKey, pref) {
  if (!seriesKey) return { ok: false };
  const activeProfile = await getActiveProfileObj();
  const res = await chrome.storage.local.get('seriesPrefsByProfile');
  const byProfile = res.seriesPrefsByProfile || {};
  const profilePrefs = byProfile[activeProfile.id] || {};
  profilePrefs[seriesKey] = { ...(profilePrefs[seriesKey] || {}), ...pref, updatedAt: Date.now() };
  byProfile[activeProfile.id] = profilePrefs;
  await chrome.storage.local.set({ seriesPrefsByProfile: byProfile });
  return { ok: true, pref: profilePrefs[seriesKey] };
}

async function handleGetCommunityMatch(episodeId) {
  const { settings } = await handleGetSettings();
  if (!settings.communityApiUrl) {
    return { ok: true, configured: false, match: null };
  }
  const match = await fetchCommunityMatch(settings.communityApiUrl, episodeId);
  return { ok: true, configured: true, match };
}

async function handleSubmitCommunityVote(payload) {
  const { settings } = await handleGetSettings();
  return submitCommunityVote(settings.communityApiUrl, payload);
}

async function handleGetDropped() {
  const activeProfile = await getActiveProfileObj();
  const res = await chrome.storage.local.get('droppedAnimeByProfile');
  const byProfile = res.droppedAnimeByProfile || {};
  return { ok: true, activeProfile, droppedAnime: byProfile[activeProfile.id] || {} };
}

async function handleAddDropped(item) {
  const activeProfile = await getActiveProfileObj();
  const res = await chrome.storage.local.get('droppedAnimeByProfile');
  const byProfile = res.droppedAnimeByProfile || {};
  const dropped = byProfile[activeProfile.id] || {};
  const key = item.id || normalizeTitle(item.title);
  dropped[key] = {
    key,
    id: item.id || null,
    episodeId: item.episodeId || null,
    title: item.title || 'Untitled anime',
    url: item.url || '',
    addedAt: Date.now()
  };
  byProfile[activeProfile.id] = dropped;
  await chrome.storage.local.set({ droppedAnimeByProfile: byProfile });
  return { ok: true, activeProfile, droppedAnime: dropped };
}

async function handleRemoveDropped(key) {
  const activeProfile = await getActiveProfileObj();
  const res = await chrome.storage.local.get('droppedAnimeByProfile');
  const byProfile = res.droppedAnimeByProfile || {};
  const dropped = byProfile[activeProfile.id] || {};
  delete dropped[key];
  byProfile[activeProfile.id] = dropped;
  await chrome.storage.local.set({ droppedAnimeByProfile: byProfile });
  return { ok: true, activeProfile, droppedAnime: dropped };
}

async function handleClearDropped() {
  const activeProfile = await getActiveProfileObj();
  const res = await chrome.storage.local.get('droppedAnimeByProfile');
  const byProfile = res.droppedAnimeByProfile || {};
  byProfile[activeProfile.id] = {};
  await chrome.storage.local.set({ droppedAnimeByProfile: byProfile });
  return { ok: true, activeProfile, droppedAnime: {} };
}

function assertHttpsUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('HTTPS URLs only');
  }
  return parsed.href;
}

async function handleFetchSubtitleText(url) {
  const safeUrl = assertHttpsUrl(url);
  const resp = await fetch(safeUrl);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const text = await resp.text();
  return { ok: true, text };
}

// --- Unified Fansub Search (Keyless OpenSubtitles v3 + SubDL + OpenSubtitles + AniList Romaji) ---

const LANG_PROFILES = {
  es: { os3: /^(spa|es)/i, subdl: 'ES', os: 'es,es-mx', code: 'es' },
  en: { os3: /^(eng|en)/i, subdl: 'EN', os: 'en', code: 'en' },
  pt: { os3: /^(por|pob|pt)/i, subdl: 'PT,BR_PT', os: 'pt-br,pt-pt', code: 'pt' },
  fr: { os3: /^(fre|fra|fr)/i, subdl: 'FR', os: 'fr', code: 'fr' },
  de: { os3: /^(ger|deu|de)/i, subdl: 'DE', os: 'de', code: 'de' },
  it: { os3: /^(ita|it)/i, subdl: 'IT', os: 'it', code: 'it' },
  ar: { os3: /^(ara|ar)/i, subdl: 'AR', os: 'ar', code: 'ar' },
  id: { os3: /^(ind|id)/i, subdl: 'ID', os: 'id', code: 'id' },
  vi: { os3: /^(vie|vi)/i, subdl: 'VI', os: 'vi', code: 'vi' }
};

function getLangProfile(lang) {
  return LANG_PROFILES[String(lang || 'es').toLowerCase()] || LANG_PROFILES.es;
}

const imdbIdCache = new Map(); // normalized title -> imdbId | null
const gestdownShowCache = new Map(); // normalized title -> showId | null

async function resolveGestdownShowId(query) {
  const norm = normalizeTitle(query);
  if (!norm) return null;
  if (gestdownShowCache.has(norm)) return gestdownShowCache.get(norm);
  try {
    const resp = await fetch(
      `https://api.gestdown.info/shows/search/${encodeURIComponent(query)}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!resp.ok) {
      gestdownShowCache.set(norm, null);
      return null;
    }
    const data = await resp.json();
    const shows = Array.isArray(data.shows) ? data.shows : [];
    const exact = shows.find((s) => normalizeTitle(s.name).startsWith(norm)) || shows[0];
    const id = exact?.id || null;
    gestdownShowCache.set(norm, id);
    return id;
  } catch {
    return null;
  }
}

async function searchGestdown(query, season, episode, langProfile) {
  if (!episode) return [];
  const showId = await resolveGestdownShowId(query);
  if (!showId) return [];
  const s = Number(season || 1);
  const e = Number(episode);
  const resp = await fetch(
    `https://api.gestdown.info/subtitles/get/${encodeURIComponent(showId)}/${s}/${e}/${encodeURIComponent(langProfile.code)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  const list = Array.isArray(data.matchingSubtitles) ? data.matchingSubtitles : [];
  return list
    .filter((sub) => sub.completed && sub.downloadUri)
    .slice(0, 8)
    .map((sub) => ({
      provider: 'gestdown',
      id: `gd:${sub.subtitleId}`,
      name: `${data.episode?.show || query} S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')} (${sub.version || 'Addic7ed'}).srt`,
      author: sub.source || 'Addic7ed',
      season: s,
      episode: e,
      language: langProfile.code,
      downloads: Number(sub.downloadCount || 0),
      url: `https://api.gestdown.info${sub.downloadUri}`
    }));
}

async function resolveImdbId(query) {
  const norm = normalizeTitle(query);
  if (!norm) return null;
  if (imdbIdCache.has(norm)) return imdbIdCache.get(norm);
  try {
    const resp = await fetch(
      `https://v3-cinemeta.strem.io/catalog/series/top/search=${encodeURIComponent(query)}.json`
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    const metas = Array.isArray(data.metas) ? data.metas : [];
    const exact = metas.find((m) => normalizeTitle(m.name) === norm) || metas[0];
    const imdbId = exact?.id && /^tt\d+$/i.test(exact.id) ? exact.id : null;
    imdbIdCache.set(norm, imdbId);
    return imdbId;
  } catch {
    return null;
  }
}

async function searchOpenSubtitlesKeyless(query, season, episode, langProfile, exactImdbId = null) {
  if (!episode) return [];
  const imdbId =
    exactImdbId && /^tt\d+$/i.test(String(exactImdbId))
      ? String(exactImdbId)
      : await resolveImdbId(query);
  if (!imdbId) return [];
  const s = Number(season || 1);
  const e = Number(episode);
  const resp = await fetch(
    `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(imdbId)}:${s}:${e}.json`
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  const subs = Array.isArray(data.subtitles) ? data.subtitles : [];
  return subs
    .filter((sub) => langProfile.os3.test(sub.lang || '') && sub.url)
    .slice(0, 10)
    .map((sub) => ({
      provider: 'opensubtitles-v3',
      id: `osv3:${sub.id}`,
      name: sub.subtitleFileName || sub.movieReleaseName || 'Subtitle',
      author: sub.releaseGroup || 'OpenSubtitles',
      season: sub.season || s,
      episode: sub.episode || e,
      language: sub.lang || langProfile.code,
      downloads: Number(sub.g || 0),
      url: sub.url
    }));
}

function isAiGeneratedSub(item) {
  return /\b(subdl\s*ai|ai[\s._-]*translat|machine[\s._-]*translat)\b/i.test(
    `${item.author || ''} ${item.name || ''}`
  );
}

function matchesRequestedEpisode(item, season, episode) {
  if (season && item.season && Number(item.season) !== Number(season)) return false;
  if (episode && item.episode && Number(item.episode) !== Number(episode)) return false;
  return true;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise.then(
      (value) => ({ status: 'fulfilled', value }),
      (reason) => ({ status: 'rejected', reason })
    ),
    new Promise((resolve) => setTimeout(() => resolve({ status: 'timeout' }), ms))
  ]);
}

// --- Subdivx client transport -------------------------------------------------
// No bridge and no backend: a content script on subdivx.com does the work in the
// user's own browser, so there is no proxy, no token and no shared secret. A
// configured bridge URL still wins, which keeps the old path available.

const SUBDIVX_ORIGIN = 'https://www.subdivx.com/';
const SUBDIVX_TAB_WAIT_MS = 25000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function subdivxTabId() {
  const [existing] = await chrome.tabs.query({ url: 'https://www.subdivx.com/*' });
  if (existing?.id) return existing.id;

  const tab = await chrome.tabs.create({ url: SUBDIVX_ORIGIN, active: false });
  const deadline = Date.now() + SUBDIVX_TAB_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const state = await chrome.tabs.sendMessage(tab.id, { type: 'SUBDIVX_STATE' });
      if (state?.ok) return tab.id;
    } catch {
      // the content script is not ready yet
    }
    await delay(400);
  }
  return tab.id;
}

async function subdivxClientSend(message) {
  const tabId = await subdivxTabId();
  let result;
  try {
    result = await chrome.tabs.sendMessage(tabId, message);
  } catch (err) {
    throw new Error(`Subdivx tab unavailable: ${err?.message || err}`);
  }
  if (result?.ok === false && result.challenged) {
    throw new Error('Subdivx wants a verification click; open the subdivx.com tab once');
  }
  return result;
}

async function searchSubdivxClient(query, season, episode) {
  const key = searchCacheKey({ query, season, episode });
  const cached = await cacheGet(key);
  // An empty array is truthy: caching "no results" would hide a title for the
  // whole TTL after a single transient failure.
  if (Array.isArray(cached) && cached.length) return cached;

  const result = await subdivxClientSend({ type: 'SUBDIVX_SEARCH', query, season, episode });
  if (!result?.ok) throw new Error(result?.error || 'Subdivx search failed');
  const items = (result.items || [])
    .map((item) => mapSubdivxItem(item, query, season, episode))
    .filter(Boolean);
  if (items.length) await cachePut(key, items, SEARCH_TTL_MS);
  return items;
}

async function downloadSubdivxClient(item) {
  const rawId = item.subdivxId ?? String(item.id || '').replace(/^subdivx:/, '');
  if (!rawId) throw new Error('Invalid Subdivx item');
  const result = await subdivxClientSend({
    type: 'SUBDIVX_DOWNLOAD',
    id: rawId,
    season: item.requestedSeason ?? item.season ?? null,
    episode: item.requestedEpisode ?? item.episode ?? null
  });
  return normalizeSubdivxDownload(result);
}

async function searchSubdivx(settings, query, season, episode, titles = [], seriesKey = null) {
  const base = bridgeBaseUrl(settings.subdivxBridgeUrl);
  if (!base) return searchSubdivxClient(query, season, episode);

  const candidates = buildSubdivxTitles(titles.length ? titles : [query]);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 240000);
  try {
    const resp = await fetch(`${base}/subtitles/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...bridgeAuthHeaders(settings.subdivxBridgeToken)
      },
      body: JSON.stringify({
        query,
        titles: candidates,
        seriesKey,
        season: Number(season) || null,
        episode: Number(episode) || null
      }),
      signal: controller.signal
    });
    if (!resp.ok) {
      let detail = '';
      try {
        detail = (await resp.json()).error || '';
      } catch {
        // ignore
      }
      throw new Error(`Subdivx bridge HTTP ${resp.status}${detail ? `: ${detail}` : ''}`);
    }
    const data = await resp.json();
    if (data?.ok === false) {
      throw new Error(data.error || `Subdivx bridge error (${data.code || 'unknown'})`);
    }
    return (data.subtitles || [])
      .map((item) => mapSubdivxItem(item, query, season, episode))
      .filter(Boolean);
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('Subdivx bridge timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

async function downloadSubdivxSubtitle(settings, item) {
  const base = bridgeBaseUrl(settings.subdivxBridgeUrl);
  if (!base) return downloadSubdivxClient(item);

  const rawId = item.subdivxId ?? String(item.id || '').replace(/^subdivx:/, '');
  if (!rawId) throw new Error('Invalid Subdivx item');

  const params = new URLSearchParams();
  const season = item.requestedSeason ?? item.season;
  const episode = item.requestedEpisode ?? item.episode;
  if (season) params.set('season', String(season));
  if (episode) params.set('episode', String(episode));
  const suffix = params.toString() ? `?${params.toString()}` : '';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180000);
  try {
    const resp = await fetch(`${base}/subtitles/${encodeURIComponent(rawId)}/download${suffix}`, {
      headers: { Accept: 'application/json', ...bridgeAuthHeaders(settings.subdivxBridgeToken) },
      signal: controller.signal
    });
    if (!resp.ok) {
      let detail = '';
      try {
        detail = (await resp.json()).error || '';
      } catch {
        // ignore
      }
      throw new Error(`Subdivx download HTTP ${resp.status}${detail ? `: ${detail}` : ''}`);
    }
    return normalizeSubdivxDownload(await resp.json());
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('Subdivx download timed out');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

async function handleSearchFansubs(query, season, episode) {
  const { settings } = await handleGetSettings();
  const langProfile = getLangProfile(settings.targetLanguage);
  const subdlKey = (settings.subdlApiKey || '').trim();
  const osKey = (settings.openSubtitlesApiKey || '').trim();

  const providers = ['OpenSubtitles', 'Addic7ed'];
  if (subdlKey) providers.push('SubDL');
  if (osKey) providers.push('OpenSubtitles API');
  // Subdivx is Spanish-only; any other target language filters it out. It needs
  // no configuration: the client path uses the user's own browser.
  const subdivxConfigured = String(settings.targetLanguage || 'es').toLowerCase().startsWith('es');
  if (subdivxConfigured) providers.push('Subdivx');

  let romajiTitle = null;
  let anilistId = null;
  let resolvedIds = null;
  let animeTosho = null;
  const [ratingResult, animeToshoResult] = await Promise.allSettled([
    handleGetAnimeRating(query),
    fetchAnimeToshoMetadata(query)
  ]);
  try {
    const meta = ratingResult.status === 'fulfilled' ? ratingResult.value : null;
    animeTosho = animeToshoResult.status === 'fulfilled' ? animeToshoResult.value : null;
    if (meta?.rating?.id) {
      anilistId = meta.rating.id;
      resolvedIds = await resolveIdsFromAniList(meta.rating.id);
    }
    if (meta?.rating?.romaji && normalizeTitle(meta.rating.romaji) !== normalizeTitle(query)) {
      romajiTitle = meta.rating.romaji;
    }
  } catch {
    // ignore
  }

  const animeToshoTitle =
    animeTosho?.name && normalizeTitle(animeTosho.name) !== normalizeTitle(query) ? animeTosho.name : null;
  const queriesToTry = [query];
  if (romajiTitle) queriesToTry.push(romajiTitle);
  if (animeToshoTitle && !queriesToTry.some((q) => normalizeTitle(q) === normalizeTitle(animeToshoTitle))) {
    queriesToTry.push(animeToshoTitle);
  }
  const exactImdbId = resolvedIds?.imdb_id || null;

  // One Subdivx call per episode. The bridge tries the candidate titles in the
  // order sent and picks the episode from the pack at download time, so it does
  // not need the per-query loop below.
  const subdivxTitles = buildSubdivxTitles(query, romajiTitle, animeToshoTitle);
  // The bridge caches the winning title per series; without a stable series id it
  // refuses to cache, because two shows sharing a query string must not collide.
  const subdivxSeriesKey = buildSubdivxSeriesKey(anilistId, resolvedIds?.imdb_id, animeTosho?.anidbId);
  const isBridgeConfigured = Boolean(bridgeBaseUrl(settings.subdivxBridgeUrl));
  const subdivxPromise = subdivxConfigured
    ? searchSubdivx(settings, subdivxTitles[0] || query, season, episode, subdivxTitles, subdivxSeriesKey)
    : null;

  const combined = [];
  const seenIds = new Set();
  const errors = [];

  for (let idx = 0; idx < queriesToTry.length; idx++) {
    const q = queriesToTry[idx];
    const imdbOverride = idx === 0 ? exactImdbId : null;
    const tasks = [
      searchOpenSubtitlesKeyless(q, season, episode, langProfile, imdbOverride),
      searchGestdown(q, season, episode, langProfile)
    ];
    if (settings.communityApiUrl) {
      tasks.push(
        searchCommunityFansubs(settings.communityApiUrl, {
          query: q,
          season,
          episode,
          lang: langProfile.code
        })
      );
    }
    if (subdlKey) tasks.push(searchSubDL(subdlKey, q, season, episode, langProfile));
    if (osKey) tasks.push(searchOpenSubtitles(osKey, q, season, episode, langProfile));

    const settled = await Promise.allSettled(tasks);
    for (const res of settled) {
      if (res.status === 'fulfilled') {
        for (const item of res.value) {
          if (!matchesRequestedEpisode(item, season, episode)) continue;
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          combined.push({ ...item, isAi: isAiGeneratedSub(item) });
        }
      } else {
        errors.push(res.reason?.message || 'Provider error');
      }
    }

    const hasExactHuman = combined.some(
      (x) => !x.isAi && (!episode || Number(x.episode) === Number(episode))
    );
    if (hasExactHuman) break;
  }

  if (subdivxPromise) {
    // If another provider already found the exact episode, give a warm bridge a
    // short grace period instead of holding the native menu for a cold solve.
    const hasExact = combined.some(
      (x) => !x.isAi && (!episode || Number(x.episode) === Number(episode))
    );
    // The client path may have to open its tab first, so it gets a longer grace
    // than a warm bridge; a configured bridge keeps the tight window.
    const graceMs = isBridgeConfigured
      ? hasExact
        ? 8000
        : 90000
      : hasExact
        ? 20000
        : 90000;
    const settled = await withTimeout(subdivxPromise, graceMs);
    if (settled.status === 'fulfilled') {
      for (const item of settled.value) {
        if (!matchesRequestedEpisode(item, season, episode)) continue;
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        combined.push({ ...item, isAi: isAiGeneratedSub(item) });
      }
    } else if (settled.status === 'rejected') {
      errors.push(settled.reason?.message || 'Subdivx bridge error');
    } else {
      errors.push('Subdivx is still warming up; try the next episode or retry');
    }
  }

  combined.sort((a, b) => {
    if (a.isAi !== b.isAi) return a.isAi ? 1 : -1;

    const aEpMatch = episode && Number(a.episode) === Number(episode) ? 1 : 0;
    const bEpMatch = episode && Number(b.episode) === Number(episode) ? 1 : 0;
    if (bEpMatch !== aEpMatch) return bEpMatch - aEpMatch;

    const aAss = /\.ass$/i.test(a.name) ? 1 : 0;
    const bAss = /\.ass$/i.test(b.name) ? 1 : 0;
    if (bAss !== aAss) return bAss - aAss;

    return (b.downloads || 0) - (a.downloads || 0);
  });

  return {
    ok: true,
    subtitles: combined.slice(0, 25),
    providers,
    triedRomaji: romajiTitle,
    resolvedIds,
    animeTosho: animeTosho ? { name: animeTosho.name, anidbId: animeTosho.anidbId } : null,
    warnings: errors
  };
}

async function searchSubDL(apiKey, query, season, episode, langProfile = LANG_PROFILES.es) {
  const attempt = async (s, e) => {
    const params = new URLSearchParams({
      api_key: apiKey,
      film_name: query,
      type: 'tv',
      languages: langProfile.subdl
    });
    if (s) params.set('season_number', String(s));
    if (e) params.set('episode_number', String(e));

    const resp = await fetch(`https://api.subdl.com/api/v1/subtitles?${params.toString()}`);
    if (!resp.ok) throw new Error(`SubDL HTTP ${resp.status}`);
    const data = await resp.json();
    return data.status && Array.isArray(data.subtitles) ? data.subtitles : [];
  };

  let raw = await attempt(season, episode);
  // Fallback to season-level search (for season packs), but NEVER drop season when season was requested
  if (raw.length === 0 && episode) {
    raw = await attempt(season, null);
  }

  return raw.slice(0, 15).map((s) => ({
    provider: 'subdl',
    id: `subdl:${s.url}`,
    name: s.release_name || s.name || 'Subtitle',
    author: s.author || '',
    season: s.season || null,
    episode: s.episode || null,
    language: s.language || 'ES',
    downloads: Number(s.downloads || 0),
    url: s.url && s.url.startsWith('http') ? s.url : `https://dl.subdl.com${s.url}`
  }));
}

async function searchOpenSubtitles(apiKey, query, season, episode, langProfile = LANG_PROFILES.es) {
  const params = new URLSearchParams({
    query,
    languages: langProfile.os
  });
  if (season) params.set('season_number', String(season));
  if (episode) params.set('episode_number', String(episode));

  const resp = await fetch(`https://api.opensubtitles.com/api/v1/subtitles?${params.toString()}`, {
    headers: {
      'Api-Key': apiKey,
      'User-Agent': 'CrunchyrollPlus v1.2',
      Accept: 'application/json'
    }
  });
  if (!resp.ok) throw new Error(`OpenSubtitles HTTP ${resp.status}`);
  const data = await resp.json();

  const out = [];
  for (const entry of (data.data || []).slice(0, 15)) {
    const attrs = entry.attributes || {};
    const file = (attrs.files || [])[0];
    if (!file?.file_id) continue;
    out.push({
      provider: 'opensubtitles',
      id: `os:${file.file_id}`,
      fileId: file.file_id,
      name: file.file_name || attrs.release || 'Subtitle',
      author: attrs.uploader?.name || '',
      season: attrs.feature_details?.season_number || null,
      episode: attrs.feature_details?.episode_number || null,
      language: attrs.language || 'es',
      downloads: Number(attrs.download_count || 0),
      url: null
    });
  }
  return out;
}

async function handleDownloadFansub(item) {
  if (!item) throw new Error('Invalid item');
  // A Subdivx season pack is one item reused for every episode, so the
  // requested episode must be part of the cache key.
  const cacheKey =
    item.provider === 'subdivx' ? subdivxCacheKey(item) : item.id || item.url || `os:${item.fileId}`;
  const cached = lruGet(cacheKey);
  if (cached) return { ok: true, ...cached, fromCache: true };

  if (item.provider === 'subdivx') {
    const { settings } = await handleGetSettings();
    const result = await downloadSubdivxSubtitle(settings, item);
    lruSet(cacheKey, result);
    return { ok: true, ...result };
  }

  let downloadUrl = item.url;

  if (item.provider === 'opensubtitles' && item.fileId) {
    const { settings } = await handleGetSettings();
    const osKey = (settings.openSubtitlesApiKey || '').trim();
    if (!osKey) throw new Error('Missing OpenSubtitles API key');

    const dlResp = await fetch('https://api.opensubtitles.com/api/v1/download', {
      method: 'POST',
      headers: {
        'Api-Key': osKey,
        'User-Agent': 'CrunchyrollPlus v1.2',
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ file_id: item.fileId })
    });
    if (!dlResp.ok) throw new Error(`OpenSubtitles download HTTP ${dlResp.status}`);
    const dlData = await dlResp.json();
    downloadUrl = dlData.link;
  }

  const safeDownloadUrl = assertHttpsUrl(downloadUrl);

  const resp = await fetch(safeDownloadUrl);
  if (!resp.ok) throw new Error(`Download failed (HTTP ${resp.status})`);
  const buf = new Uint8Array(await resp.arrayBuffer());

  let result;
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    const extracted = await extractSubtitleFromZip(buf);
    if (!extracted) throw new Error('ZIP contained no .ass, .srt, or .vtt file');
    result = extracted;
  } else {
    const text = new TextDecoder('utf-8').decode(buf);
    const isAss = /\.(ass|ssa)$/i.test(item.name || downloadUrl);
    result = {
      filename: item.name || (isAss ? 'fansub.ass' : 'fansub.srt'),
      format: isAss ? 'ass' : 'vtt',
      text
    };
  }

  lruSet(cacheKey, result);
  return { ok: true, ...result };
}

async function extractSubtitleFromZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return null;

  const cdEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const candidates = [];
  const decoder = new TextDecoder('utf-8');

  for (let i = 0; i < cdEntries; i++) {
    if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));

    cdOffset += 46 + nameLen + extraLen + commentLen;

    const lower = name.toLowerCase();
    if (lower.endsWith('.ass') || lower.endsWith('.ssa') || lower.endsWith('.srt') || lower.endsWith('.vtt')) {
      candidates.push({ name, lower, method, compSize, localHeaderOffset });
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.lower.endsWith('.ass') ? 1 : 0) - (a.lower.endsWith('.ass') ? 1 : 0));
  const target = candidates[0];

  const lh = target.localHeaderOffset;
  const lhNameLen = view.getUint16(lh + 26, true);
  const lhExtraLen = view.getUint16(lh + 28, true);
  const dataStart = lh + 30 + lhNameLen + lhExtraLen;
  const compressed = bytes.subarray(dataStart, dataStart + target.compSize);

  let rawBytes;
  if (target.method === 0) {
    rawBytes = compressed;
  } else if (target.method === 8) {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressed);
    writer.close();
    const outBuf = await new Response(ds.readable).arrayBuffer();
    rawBytes = new Uint8Array(outBuf);
  } else {
    throw new Error(`Unsupported ZIP compression (${target.method})`);
  }

  const text = new TextDecoder('utf-8').decode(rawBytes);
  const format = target.lower.endsWith('.ass') || target.lower.endsWith('.ssa') ? 'ass' : 'vtt';
  return { filename: target.name.split('/').pop(), format, text };
}

// --- Translation (Contextual Sliding Window + AniList Character Glossaries) ---

async function resolveGlossaryForTranslation({ anilistId, seriesTitle } = {}) {
  try {
    let resolvedId = anilistId || null;
    if (!resolvedId && seriesTitle) {
      const norm = normalizeTitle(seriesTitle);
      resolvedId = ratingCache.get(norm)?.id || null;
    }
    if (!resolvedId && !seriesTitle) return null;
    return await fetchAnimeGlossary({ anilistId: resolvedId, seriesTitle });
  } catch {
    return null;
  }
}

async function handleTranslateBatch(texts, sourceLang, targetLang, contextOpts = {}) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return { ok: true, translations: [] };
  }

  const { settings } = await handleGetSettings();
  const glossary = await resolveGlossaryForTranslation(contextOpts);
  const glossaryTerms = glossary?.terms || [];
  const glossaryScope = glossary?.anilistId
    ? `al:${glossary.anilistId}`
    : normalizeTitle(contextOpts.seriesTitle || '');

  const results = new Array(texts.length);
  const toTranslate = [];
  const toTranslateIndices = [];

  for (let i = 0; i < texts.length; i++) {
    const raw = (texts[i] || '').trim();
    if (!raw) {
      results[i] = '';
      continue;
    }
    const cacheKey = `${settings.translatorEngine}:${sourceLang}:${targetLang}:${glossaryScope}:${raw}`;
    if (translationCache.has(cacheKey)) {
      results[i] = translationCache.get(cacheKey);
    } else {
      toTranslate.push(raw);
      toTranslateIndices.push(i);
    }
  }

  if (toTranslate.length === 0) {
    return { ok: true, translations: results, usedGlossary: glossaryTerms.length > 0 };
  }

  const useDeepL = Boolean(
    settings.translatorEngine === 'deepl' && settings.deeplApiKey && settings.deeplApiKey.trim()
  );
  const deeplKey = useDeepL ? settings.deeplApiKey.trim() : '';

  const { translations: translated } = await translateWithContextWindow(toTranslate, {
    previousContext: contextOpts.previousContext || [],
    glossaryTerms,
    engine: useDeepL ? 'deepl' : 'google',
    translateChunkFn: async (chunkTexts, { contextLines }) => {
      if (useDeepL) {
        try {
          return await translateWithDeepL(chunkTexts, targetLang, deeplKey, contextLines);
        } catch (err) {
          console.warn('[Crunchyroll+] DeepL failed, falling back to Google Translate:', err);
          return translateWithGoogle(chunkTexts, sourceLang, targetLang, contextLines);
        }
      }
      return translateWithGoogle(chunkTexts, sourceLang, targetLang, contextLines);
    }
  });

  for (let j = 0; j < toTranslateIndices.length; j++) {
    const idx = toTranslateIndices[j];
    const value = translated[j] || toTranslate[j];
    results[idx] = value;
    const cacheKey = `${settings.translatorEngine}:${sourceLang}:${targetLang}:${glossaryScope}:${toTranslate[j]}`;
    translationCache.set(cacheKey, value);
    if (translationCache.size > 4000) {
      const firstKey = translationCache.keys().next().value;
      translationCache.delete(firstKey);
    }
  }

  return { ok: true, translations: results, usedGlossary: glossaryTerms.length > 0 };
}

async function translateWithGoogle(texts, sourceLang, targetLang, contextLines = []) {
  const SEP = '\n⟦CRSEP⟧\n';
  const ctx = Array.isArray(contextLines) ? contextLines.filter(Boolean) : [];

  if (ctx.length > 0) {
    const combined = [...ctx, ...texts];
    const joined = combined.join(SEP);
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
      sourceLang
    )}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(joined)}`;

    const resp = await fetch(url);
    if (resp.ok) {
      const data = await resp.json();
      const fullTranslated = (data[0] || []).map((seg) => seg[0] || '').join('');
      const parts = fullTranslated.split(/\s*⟦\s*CRSEP\s*⟧\s*/g);
      if (parts.length === combined.length) {
        return parts.slice(ctx.length).map((p) => p.trim());
      }
    }
  }

  const joined = texts.join(SEP);
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
    sourceLang
  )}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(joined)}`;

  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Google Translate HTTP ${resp.status}`);
  const data = await resp.json();

  const fullTranslated = (data[0] || []).map((seg) => seg[0] || '').join('');
  const parts = fullTranslated.split(/\s*⟦\s*CRSEP\s*⟧\s*/g);

  if (parts.length === texts.length) {
    return parts.map((p) => p.trim());
  }

  const individual = [];
  for (const t of texts) {
    const singleUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
      sourceLang
    )}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(t)}`;
    const r = await fetch(singleUrl);
    if (!r.ok) {
      individual.push(t);
      continue;
    }
    const d = await r.json();
    individual.push((d[0] || []).map((s) => s[0] || '').join('').trim());
  }
  return individual;
}

async function translateWithDeepL(texts, targetLang, apiKey, contextLines = []) {
  const isFree = apiKey.endsWith(':fx');
  const endpoint = isFree
    ? 'https://api-free.deepl.com/v2/translate'
    : 'https://api.deepl.com/v2/translate';

  const body = {
    text: texts,
    target_lang: targetLang.toUpperCase()
  };
  const ctx = Array.isArray(contextLines) ? contextLines.filter(Boolean) : [];
  if (ctx.length > 0) {
    body.context = ctx.join('\n');
  }

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `DeepL-Auth-Key ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (!resp.ok) throw new Error(`DeepL HTTP ${resp.status}`);
  const data = await resp.json();
  return (data.translations || []).map((item) => item.text);
}

// --- AniList Rating Lookup with GraphQL Alias Batching (up to 10 titles / request) & 7-day Cache ---

const RATING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let lastAniListCall = 0;
const aniListQueue = [];
let aniListFlushTimer = null;

function normalizeTitle(title) {
  return (title || '')
    .toLowerCase()
    .replace(/\((dub|sub|spanish|español|season\s*\d+)\)/gi, '')
    .replace(/[^a-z0-9\u00c0-\u024f\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function enqueueAniListLookup(rawTitle, norm) {
  return new Promise((resolve) => {
    aniListQueue.push({ rawTitle, norm, resolve });
    if (aniListQueue.length >= 10) {
      clearTimeout(aniListFlushTimer);
      aniListFlushTimer = null;
      flushAniListBatch();
    } else if (!aniListFlushTimer) {
      aniListFlushTimer = setTimeout(() => {
        aniListFlushTimer = null;
        flushAniListBatch();
      }, 120);
    }
  });
}

async function flushAniListBatch() {
  if (aniListQueue.length === 0) return;
  const batch = aniListQueue.splice(0, 10);

  // Respect AniList rate limits (~750ms between batch requests)
  const now = Date.now();
  const wait = Math.max(0, 750 - (now - lastAniListCall));
  lastAniListCall = now + wait;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));

  const varDefs = batch.map((_, i) => `$q${i}: String`).join(', ');
  const fields = batch
    .map(
      (_, i) =>
        `m${i}: Media(search: $q${i}, type: ANIME, sort: SEARCH_MATCH) { id averageScore meanScore popularity siteUrl title { romaji english } }`
    )
    .join('\n');
  const variables = {};
  batch.forEach((item, i) => {
    variables[`q${i}`] = item.rawTitle;
  });

  try {
    const resp = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: `query (${varDefs}) {\n${fields}\n}`, variables })
    });

    const json = resp.ok ? await resp.json() : null;
    const toPersist = {};

    batch.forEach((item, i) => {
      const media = json?.data?.[`m${i}`];
      let data = null;
      if (media) {
        const score100 = media.averageScore || media.meanScore || null;
        data = {
          id: media.id || null,
          score: score100 ? Number((score100 / 10).toFixed(1)) : null,
          popularity: media.popularity || 0,
          siteUrl: media.siteUrl || null,
          romaji: media.title?.romaji || null,
          english: media.title?.english || null
        };
        ratingCache.set(item.norm, data);
        toPersist[`rating:${item.norm}`] = { ts: Date.now(), data };
      }
      pendingRatingRequests.delete(item.norm);
      item.resolve(data);
    });

    if (Object.keys(toPersist).length > 0) {
      await chrome.storage.local.set(toPersist);
    }
  } catch {
    for (const item of batch) {
      pendingRatingRequests.delete(item.norm);
      item.resolve(null);
    }
  }

  if (aniListQueue.length > 0) {
    flushAniListBatch();
  }
}

async function handleGetAnimeRating(rawTitle) {
  const norm = normalizeTitle(rawTitle);
  if (!norm) return { ok: true, rating: null };

  if (ratingCache.has(norm)) {
    return { ok: true, rating: ratingCache.get(norm) };
  }

  const storageKey = `rating:${norm}`;
  const stored = await chrome.storage.local.get(storageKey);
  if (stored[storageKey] && Date.now() - stored[storageKey].ts < RATING_TTL_MS) {
    ratingCache.set(norm, stored[storageKey].data);
    return { ok: true, rating: stored[storageKey].data };
  }

  if (pendingRatingRequests.has(norm)) {
    const data = await pendingRatingRequests.get(norm);
    return { ok: true, rating: data };
  }

  const promise = enqueueAniListLookup(rawTitle, norm);
  pendingRatingRequests.set(norm, promise);
  const data = await promise;
  return { ok: true, rating: data };
}
