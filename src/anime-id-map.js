// Crunchyroll+ Cross-Database Anime ID Mapper
// Fetches and caches Fribb/anime-lists (7-day TTL) to map AniList IDs
// to IMDb, TMDB, AniDB, and MAL IDs with graceful offline fallback.

export const FRIBB_LIST_URL =
  'https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-mini.json';
export const CACHE_KEY = 'fribbAnimeIdMap';
export const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let memoryMap = null;
let memoryLoadedAt = 0;
let pendingLoad = null;

function toPositiveInt(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function toImdbId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^tt\d+$/i.test(trimmed) ? trimmed : null;
}

/**
 * Builds a Map<number, { imdb_id, themoviedb_id, anidb_id, mal_id }> from
 * either raw Fribb JSON objects or compact cached tuples.
 */
export function buildAniListIdMap(list) {
  const map = new Map();
  if (!Array.isArray(list)) return map;

  for (const entry of list) {
    if (!entry) continue;

    if (Array.isArray(entry)) {
      const anilistId = toPositiveInt(entry[0]);
      if (!anilistId) continue;
      map.set(anilistId, {
        imdb_id: toImdbId(entry[1]),
        themoviedb_id: toPositiveInt(entry[2]),
        anidb_id: toPositiveInt(entry[3]),
        mal_id: toPositiveInt(entry[4])
      });
      continue;
    }

    if (typeof entry !== 'object') continue;
    const anilistId = toPositiveInt(entry.anilist_id);
    if (!anilistId) continue;

    const record = {
      imdb_id: toImdbId(entry.imdb_id),
      themoviedb_id: toPositiveInt(entry.themoviedb_id),
      anidb_id: toPositiveInt(entry.anidb_id),
      mal_id: toPositiveInt(entry.mal_id)
    };

    if (record.imdb_id || record.themoviedb_id || record.anidb_id || record.mal_id) {
      map.set(anilistId, record);
    }
  }

  return map;
}

function serializeMap(map) {
  const entries = [];
  for (const [anilistId, rec] of map.entries()) {
    entries.push([
      anilistId,
      rec.imdb_id || null,
      rec.themoviedb_id || null,
      rec.anidb_id || null,
      rec.mal_id || null
    ]);
  }
  return entries;
}

function getStorage(override) {
  if (override) return override;
  if (typeof chrome !== 'undefined' && chrome?.storage?.local) {
    return chrome.storage.local;
  }
  return null;
}

export function resetAnimeIdMapCache() {
  memoryMap = null;
  memoryLoadedAt = 0;
  pendingLoad = null;
}

async function loadFromSource({ fetchImpl, storage, now }) {
  let staleCached = null;

  if (storage) {
    try {
      const stored = await storage.get(CACHE_KEY);
      const cached = stored?.[CACHE_KEY];
      if (cached && Array.isArray(cached.entries) && typeof cached.ts === 'number') {
        if (now - cached.ts < CACHE_TTL_MS) {
          const hydrated = buildAniListIdMap(cached.entries);
          memoryMap = hydrated;
          memoryLoadedAt = cached.ts;
          return hydrated;
        }
        staleCached = cached;
      }
    } catch {
      // Ignore storage read errors and fall through to network fetch.
    }
  }

  try {
    const resp = await fetchImpl(FRIBB_LIST_URL, {
      headers: { Accept: 'application/json' }
    });
    if (!resp.ok) {
      throw new Error(`Fribb list HTTP ${resp.status}`);
    }
    const rawList = await resp.json();
    const map = buildAniListIdMap(rawList);
    memoryMap = map;
    memoryLoadedAt = now;

    if (storage) {
      try {
        await storage.set({
          [CACHE_KEY]: { ts: now, entries: serializeMap(map) }
        });
      } catch {
        // Ignore storage write errors (e.g., quota exceeded).
      }
    }
    return map;
  } catch {
    // Graceful offline fallback: serve stale cache if available.
    if (staleCached) {
      const hydrated = buildAniListIdMap(staleCached.entries);
      memoryMap = hydrated;
      memoryLoadedAt = staleCached.ts;
      return hydrated;
    }
    return memoryMap;
  }
}

export async function loadAniListIdMap(options = {}) {
  const now = typeof options.now === 'function' ? options.now() : Date.now();
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const storage = getStorage(options.storage);

  if (!options.forceRefresh && memoryMap && now - memoryLoadedAt < CACHE_TTL_MS) {
    return memoryMap;
  }

  if (pendingLoad) {
    return pendingLoad;
  }

  pendingLoad = loadFromSource({ fetchImpl, storage, now }).finally(() => {
    pendingLoad = null;
  });

  return pendingLoad;
}

/**
 * Resolves cross-database IDs from an AniList media ID.
 * Returns { imdb_id, themoviedb_id, anidb_id, mal_id } or null.
 */
export async function resolveIdsFromAniList(anilistId, options = {}) {
  const id = toPositiveInt(anilistId);
  if (!id) return null;

  const map = await loadAniListIdMap(options);
  if (!map) return null;
  return map.get(id) || null;
}
