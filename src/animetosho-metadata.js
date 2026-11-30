// AnimeTosho metadata resolver.
//
// AnimeTosho no longer serves subtitle files (feed.* and storage.* are NXDOMAIN),
// but its search still maps a release title to a canonical series and AniDB id.
// That is all this module returns: an extra query variant for the real subtitle
// providers, never a downloadable subtitle.

const CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_ALIASES = 6;
const metadataCache = new Map();

const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'no',
  'to',
  'and',
  'season',
  'batch',
  'subs',
  'sub',
  'multi',
  'dual',
  'audio',
  'web',
  'webrip',
  'webdl',
  'bluray',
  'bd',
  'bdrip',
  'dvdrip',
  'tv',
  's',
  'e'
]);

function decodeEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function stripTags(text) {
  return decodeEntities(String(text || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeMetadataTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/\((dub|sub|spanish|español|season\s*\d+)\)/gi, '')
    .replace(/[^a-z0-9\u00c0-\u024f\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text) {
  return normalizeMetadataTitle(text)
    .split(' ')
    .filter((word) => word.length > 1 && !STOPWORDS.has(word));
}

function overlapScore(a, b) {
  const left = new Set(tokens(a));
  const right = new Set(tokens(b));
  if (left.size === 0 || right.size === 0) return 0;
  let common = 0;
  for (const token of left) {
    if (right.has(token)) common += 1;
  }
  return common;
}

export function parseAnimeToshoSearchHtml(html) {
  const source = String(html || '');
  const entries = [];
  const series = new Map();
  const blocks = source.split(/(?=<div class="home_list_entry)/i).slice(1);

  for (const block of blocks) {
    const titleMatch = block.match(/<div class="link"><a\b[^>]*>([\s\S]*?)<\/a><\/div>/i);
    if (!titleMatch) continue;
    const title = stripTags(titleMatch[1]);
    if (!title) continue;

    const seriesMatch = block.match(
      /<span class="serieslink"><a\b[^>]*href="https:\/\/animetosho\.org\/series\/([^"]+?)\.(\d+)"[^>]*>([\s\S]*?)<\/a><\/span>/i
    );
    if (!seriesMatch) {
      entries.push({ title, series: null });
      continue;
    }

    const [, slug, anidbId, seriesNameRaw] = seriesMatch;
    const seriesName = stripTags(seriesNameRaw);
    const seriesEntry = {
      name: seriesName,
      slug,
      anidbId: Number(anidbId),
      url: `https://animetosho.org/series/${slug}.${anidbId}`
    };
    if (!series.has(seriesEntry.anidbId)) series.set(seriesEntry.anidbId, seriesEntry);
    entries.push({ title, series: seriesEntry });
  }

  return { entries, series: [...series.values()] };
}

function scoreEntry(entry, query) {
  const titleNorm = normalizeMetadataTitle(entry.title);
  const queryNorm = normalizeMetadataTitle(query);
  if (!titleNorm || !queryNorm) return 0;

  let score = 0;
  if (titleNorm === queryNorm) score += 100;
  else if (titleNorm.startsWith(queryNorm)) score += 80;
  else if (titleNorm.includes(queryNorm)) score += 60;
  else if (queryNorm.includes(titleNorm)) score += 40;

  score += overlapScore(entry.title, query) * 8;

  const seriesNorm = normalizeMetadataTitle(entry.series?.name || '');
  if (seriesNorm) {
    if (seriesNorm === queryNorm) score += 60;
    else if (seriesNorm.startsWith(queryNorm) || queryNorm.startsWith(seriesNorm)) score += 40;
    else if (seriesNorm.includes(queryNorm) || queryNorm.includes(seriesNorm)) score += 25;
    score += overlapScore(entry.series.name, query) * 6;
  }

  return score;
}

export function pickAnimeToshoSeries(parsed, query) {
  const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
  const series = Array.isArray(parsed?.series) ? parsed.series : [];
  if (entries.length === 0 && series.length === 0) return null;

  let best = null;
  for (const entry of entries) {
    if (!entry.series) continue;
    const score = scoreEntry(entry, query);
    if (!best || score > best.score) best = { score, entry };
  }

  if (!best || best.score <= 0) {
    let bestSeries = null;
    for (const item of series) {
      const score = overlapScore(item.name, query);
      if (!bestSeries || score > bestSeries.score) bestSeries = { score, item };
    }
    if (!bestSeries) return null;
    return {
      ...bestSeries.item,
      matchedTitle: null,
      aliases: series.map((item) => item.name).filter(Boolean).slice(0, MAX_ALIASES)
    };
  }

  const picked = best.entry.series;
  return {
    ...picked,
    matchedTitle: best.entry.title,
    aliases: [...new Set(series.map((item) => item.name).filter(Boolean))].slice(0, MAX_ALIASES)
  };
}

export async function fetchAnimeToshoMetadata(
  query,
  { fetchImpl = fetch, now = Date.now(), ttl = CACHE_TTL_MS, timeoutMs = 8000 } = {}
) {
  const norm = normalizeMetadataTitle(query);
  if (!norm) return null;

  const cached = metadataCache.get(norm);
  if (cached && now - cached.ts < ttl) return cached.data;

  const url = `https://animetosho.org/search?q=${encodeURIComponent(query)}`;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(url, {
      headers: {
        Accept: 'text/html',
        'User-Agent': 'CrunchyrollPlus/1.2 (metadata)'
      },
      signal: controller?.signal
    });
    if (!response.ok) return null;

    const html = await response.text();
    const data = pickAnimeToshoSeries(parseAnimeToshoSearchHtml(html), query);
    metadataCache.set(norm, { ts: now, data });
    return data;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function resetAnimeToshoMetadataCache() {
  metadataCache.clear();
}
