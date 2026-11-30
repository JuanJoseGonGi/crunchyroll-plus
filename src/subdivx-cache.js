// Local Subdivx cache.
//
// A search for (series, season, episode) does not change within the same hour,
// and asking Subdivx again costs a network round trip plus the site's own
// throttle. Caching it locally means a repeated episode costs nothing, which is
// a large part of why doing this in the user's browser beats a shared backend.
//
// Storage is chrome.storage.local on purpose: IndexedDB in a service worker was
// unreliable here, and the entries are small (search results, not subtitle
// bytes). Subtitle text is deliberately not cached.

const PREFIX = 'subdivx:cache:';

export const SEARCH_TTL_MS = 6 * 60 * 60 * 1000;
export const MAX_ENTRIES = 40;

export function normalizeKeyPart(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function searchCacheKey({ query, season, episode }) {
  return `${PREFIX}search:${normalizeKeyPart(query)}:${season ?? ''}:${episode ?? ''}`;
}

export function isFresh(entry, now = Date.now()) {
  return Boolean(entry) && typeof entry.expiresAt === 'number' && entry.expiresAt > now;
}

function storageArea() {
  return chrome.storage.local;
}

export async function cacheGet(key, now = Date.now()) {
  try {
    const stored = await storageArea().get(key);
    const entry = stored?.[key];
    if (!isFresh(entry, now)) return null;
    return entry.value ?? null;
  } catch {
    return null;
  }
}

async function prune(now) {
  const all = await storageArea().get(null);
  const keys = Object.keys(all || {}).filter((key) => key.startsWith(PREFIX));
  const stale = keys.filter((key) => !isFresh(all[key], now));
  const fresh = keys
    .filter((key) => isFresh(all[key], now))
    .sort((a, b) => (all[a].storedAt || 0) - (all[b].storedAt || 0));
  const overflow = fresh.slice(0, Math.max(0, fresh.length - MAX_ENTRIES + 1));
  const remove = [...stale, ...overflow];
  if (remove.length) await storageArea().remove(remove);
}

export async function cachePut(key, value, ttlMs, now = Date.now()) {
  try {
    await storageArea().set({ [key]: { value, storedAt: now, expiresAt: now + ttlMs } });
    await prune(now);
    return true;
  } catch {
    return false;
  }
}

export async function cacheClear() {
  try {
    const all = await storageArea().get(null);
    const keys = Object.keys(all || {}).filter((key) => key.startsWith(PREFIX));
    if (keys.length) await storageArea().remove(keys);
    return true;
  } catch {
    return false;
  }
}
