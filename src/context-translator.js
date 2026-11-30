// Contextual subtitle translation helpers:
// 1. Bounded LRU + TTL cache for AniList character glossaries.
// 2. AniList GraphQL character glossary fetcher (`characters(sort: ROLE, perPage: 25)`).
// 3. Glossary & honorific protection (placeholder wrap/restore).
// 4. Sliding context window batching for Google Translate & DeepL without leaking context markers.

const DEFAULT_GLOSSARY_MAX_ENTRIES = 50;
const DEFAULT_GLOSSARY_TTL_MS = 24 * 60 * 60 * 1000;
const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const HONORIFIC_PATTERN = '(?:-(?:san|kun|chan|sama|sensei|senpai|dono|nii|nee|niisan|neesan|chan|tan))?';

// Common English nouns that sometimes appear as character aliases or single-word names.
// Skipping them avoids freezing ordinary dialogue words.
const STOP_TERMS = new Set([
  'the', 'king', 'queen', 'prince', 'princess', 'hero', 'lord', 'lady', 'master',
  'demon', 'devil', 'angel', 'god', 'goddess', 'girl', 'boy', 'man', 'woman',
  'child', 'kid', 'doctor', 'professor', 'captain', 'chief', 'boss', 'leader',
  'knight', 'mage', 'wizard', 'witch', 'priest', 'monk', 'ninja', 'samurai',
  'mother', 'father', 'brother', 'sister', 'grandpa', 'grandma', 'teacher',
  'student', 'sensei', 'senpai', 'narrator', 'voice', 'stranger', 'soldier',
  'guard', 'merchant', 'blacksmith', 'hunter', 'assassin', 'shadow', 'light',
  'dark', 'black', 'white', 'red', 'blue', 'green', 'gold', 'silver', 'zero',
  'one', 'two', 'three', 'four', 'five', 'alpha', 'beta', 'gamma', 'omega'
]);

export class BoundedTtlCache {
  constructor({ maxEntries = DEFAULT_GLOSSARY_MAX_ENTRIES, ttlMs = DEFAULT_GLOSSARY_TTL_MS, now = () => Date.now() } = {}) {
    this.maxEntries = Math.max(1, Number(maxEntries) || DEFAULT_GLOSSARY_MAX_ENTRIES);
    this.ttlMs = Math.max(1, Number(ttlMs) || DEFAULT_GLOSSARY_TTL_MS);
    this.now = now;
    this.map = new Map();
  }

  get size() {
    return this.map.size;
  }

  get(key) {
    if (!this.map.has(key)) return undefined;
    const entry = this.map.get(key);
    if (this.now() - entry.ts >= this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { ts: this.now(), value });
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
    }
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  delete(key) {
    return this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }
}

export const defaultGlossaryCache = new BoundedTtlCache();

export function normalizeSeriesKey(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/\((dub|sub|spanish|español|season\s*\d+)\)/gi, '')
    .replace(/[^a-z0-9\u00c0-\u024f\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isUsefulTerm(term) {
  const clean = String(term || '').trim();
  if (clean.length < 3 || clean.length > 48) return false;
  if (/^\d+$/.test(clean)) return false;
  if (STOP_TERMS.has(clean.toLowerCase())) return false;
  return true;
}

/**
 * Extract a deduplicated, longest-first character name glossary from an AniList Media object.
 */
export function extractGlossaryFromMedia(media) {
  if (!media) return null;
  const nodes = media.characters?.nodes || [];
  const seenLower = new Set();
  const terms = [];

  const pushTerm = (raw) => {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!isUsefulTerm(clean)) return;
    const key = clean.toLowerCase();
    if (seenLower.has(key)) return;
    seenLower.add(key);
    terms.push(clean);
  };

  for (const node of nodes) {
    const name = node?.name;
    if (!name) continue;
    pushTerm(name.full);
    pushTerm(name.first);
    pushTerm(name.last);
    if (Array.isArray(name.alternative)) {
      for (const alt of name.alternative.slice(0, 3)) {
        // Skip overly verbose or parenthetical titles
        if (typeof alt === 'string' && !alt.includes('(') && alt.split(/\s+/).length <= 3) {
          pushTerm(alt);
        }
      }
    }
  }

  // Sort longest-first so full names match before single first/last names
  terms.sort((a, b) => b.length - a.length);

  return {
    anilistId: media.id || null,
    title: media.title?.english || media.title?.romaji || null,
    terms
  };
}

const ANILIST_GLOSSARY_BY_ID_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id
    title { romaji english }
    characters(sort: ROLE, perPage: 25) {
      nodes {
        name { full first last native alternative }
      }
    }
  }
}`;

const ANILIST_GLOSSARY_BY_SEARCH_QUERY = `
query ($search: String) {
  Media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
    id
    title { romaji english }
    characters(sort: ROLE, perPage: 25) {
      nodes {
        name { full first last native alternative }
      }
    }
  }
}`;

/**
 * Fetch and cache AniList character glossary for an anime.
 * Never throws: returns null on network/API failure so callers fall back cleanly.
 */
export async function fetchAnimeGlossary({
  anilistId = null,
  seriesTitle = '',
  fetchImpl = globalThis.fetch,
  cache = defaultGlossaryCache,
  timeoutMs = 2500
} = {}) {
  const numId = anilistId ? Number(anilistId) : null;
  const normTitle = normalizeSeriesKey(seriesTitle);
  if (!numId && !normTitle) return null;

  const idKey = numId ? `id:${numId}` : null;
  const titleKey = normTitle ? `title:${normTitle}` : null;

  if (idKey) {
    const hit = cache.get(idKey);
    if (hit !== undefined) return hit;
  }
  if (titleKey) {
    const hit = cache.get(titleKey);
    if (hit !== undefined) return hit;
  }

  if (typeof fetchImpl !== 'function') return null;

  const query = numId ? ANILIST_GLOSSARY_BY_ID_QUERY : ANILIST_GLOSSARY_BY_SEARCH_QUERY;
  const variables = numId ? { id: numId } : { search: String(seriesTitle).trim() };

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const resp = await fetchImpl(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: controller?.signal
    });
    if (!resp.ok) return null;
    const json = await resp.json();
    const media = json?.data?.Media || null;
    const glossary = extractGlossaryFromMedia(media);
    if (glossary) {
      if (glossary.anilistId) cache.set(`id:${glossary.anilistId}`, glossary);
      if (idKey) cache.set(idKey, glossary);
      if (titleKey) cache.set(titleKey, glossary);
    }
    return glossary;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compile a single regex matching any glossary term (longest-first) with optional Japanese honorific.
 */
export function buildGlossaryRegex(terms) {
  const clean = (Array.isArray(terms) ? terms : [])
    .map((t) => String(t || '').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (clean.length === 0) return null;
  const alts = clean.map(escapeRegex).join('|');
  // Use lookbehind/lookahead so non-ASCII letters and apostrophes aren't split mid-word
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts})${HONORIFIC_PATTERN}(?![\\p{L}\\p{N}_])`, 'giu');
}

/**
 * Replace glossary terms (and attached honorifics) with translation-safe placeholders.
 */
export function protectGlossaryTerms(text, glossaryRegex) {
  if (!text || !glossaryRegex) return { text: String(text || ''), placeholders: [] };
  const placeholders = [];
  const replaced = String(text).replace(glossaryRegex, (match) => {
    const idx = placeholders.length;
    placeholders.push(match);
    return `⟦G${idx}⟧`;
  });
  return { text: replaced, placeholders };
}

/**
 * Restore placeholders back to the original character names + honorifics.
 */
export function restoreGlossaryTerms(text, placeholders) {
  if (!text || !Array.isArray(placeholders) || placeholders.length === 0) {
    return String(text || '');
  }
  return String(text).replace(/⟦\s*G\s*(\d+)\s*⟧/gi, (full, rawIdx) => {
    const idx = Number(rawIdx);
    return idx >= 0 && idx < placeholders.length ? placeholders[idx] : full;
  });
}

export function stripContextArtifacts(text) {
  return String(text || '')
    .replace(/\s*⟦\s*CRSEP\s*⟧\s*/gi, ' ')
    .replace(/\s*⟦\s*CTX\s*⟧\s*/gi, ' ')
    .trim();
}

/**
 * Split a list of subtitle cues into sliding windows with overlapping previous-line context.
 */
export function buildSlidingWindows(texts, { windowSize = 12, overlapSize = 2, previousContext = [] } = {}) {
  const list = Array.isArray(texts) ? texts : [];
  if (list.length === 0) return [];
  const safeWindow = Math.max(1, Number(windowSize) || 12);
  const safeOverlap = Math.max(0, Number(overlapSize) || 0);
  const initialCtx = (Array.isArray(previousContext) ? previousContext : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .slice(-safeOverlap);

  const windows = [];
  for (let start = 0; start < list.length; start += safeWindow) {
    const end = Math.min(list.length, start + safeWindow);
    const chunk = list.slice(start, end);
    let contextLines = [];
    if (safeOverlap > 0) {
      if (start === 0) {
        contextLines = initialCtx;
      } else {
        contextLines = list
          .slice(Math.max(0, start - safeOverlap), start)
          .map((s) => String(s || '').trim())
          .filter(Boolean);
      }
    }
    windows.push({ start, end, chunk, contextLines });
  }
  return windows;
}

/**
 * Translate subtitle cues in sliding context windows while preserving AniList glossary terms.
 * `translateChunkFn(protectedChunk, { contextLines, engine })` must return an array of the same length.
 */
export async function translateWithContextWindow(
  texts,
  {
    previousContext = [],
    glossaryTerms = [],
    windowSize = 12,
    overlapSize = 2,
    engine = 'google',
    translateChunkFn
  } = {}
) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return { translations: [], usedGlossary: false, windowCount: 0 };
  }
  if (typeof translateChunkFn !== 'function') {
    throw new Error('translateChunkFn is required');
  }

  const glossaryRegex = buildGlossaryRegex(glossaryTerms);
  const windows = buildSlidingWindows(texts, { windowSize, overlapSize, previousContext });
  const translations = new Array(texts.length);

  for (const win of windows) {
    const protectedChunkEntries = win.chunk.map((line) => protectGlossaryTerms(line, glossaryRegex));
    const protectedChunk = protectedChunkEntries.map((e) => e.text);
    const protectedContext = win.contextLines.map((line) => protectGlossaryTerms(line, glossaryRegex).text);

    const rawTranslated = await translateChunkFn(protectedChunk, {
      contextLines: protectedContext,
      engine
    });

    for (let i = 0; i < win.chunk.length; i++) {
      const translatedLine = Array.isArray(rawTranslated) && typeof rawTranslated[i] === 'string'
        ? rawTranslated[i]
        : protectedChunk[i];
      const restored = restoreGlossaryTerms(translatedLine, protectedChunkEntries[i].placeholders);
      translations[win.start + i] = stripContextArtifacts(restored) || win.chunk[i];
    }
  }

  return {
    translations,
    usedGlossary: Boolean(glossaryRegex),
    windowCount: windows.length
  };
}
