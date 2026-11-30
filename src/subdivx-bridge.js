// Subdivx bridge client helpers.
//
// Subdivx itself is behind Cloudflare Turnstile. The extension never talks to
// subdivx.com: it talks to a bridge that runs Camoufox behind a residential
// proxy and speaks the small JSON protocol below.

export const SUBDIVX_PROVIDER = 'subdivx';

export function isSubdivxConfigured(settings) {
  return Boolean(String(settings?.subdivxBridgeUrl || '').trim());
}

export function bridgeBaseUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  return value.replace(/\/+$/, '');
}

export function bridgeAuthHeaders(token) {
  const value = String(token || '').trim();
  return value ? { Authorization: `Bearer ${value}` } : {};
}

export function cleanSubdivxTitle(raw) {
  return String(raw || '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Subdivx stores a series under one title, and which one it is (the user's
// query, the AniList romaji, the AnimeTosho canonical name) is not knowable
// here. Send the candidates in preference order and let the bridge try them.
// Subdivx stores a series under one title, and which one it is (the user's
// query, the AniList romaji, the AnimeTosho canonical name) is not knowable
// here. Send the candidates in preference order and let the bridge try them.
export function buildSubdivxTitles(...candidates) {
  const seen = new Set();
  const titles = [];
  for (const candidate of candidates.flat()) {
    const title = cleanSubdivxTitle(candidate);
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    titles.push(title);
    if (titles.length >= 4) break;
  }
  return titles;
}

// The bridge remembers which candidate title worked, and it must not share that
// entry between two shows that happen to be searched under the same string.
// A stable series id is the only safe key; without one the bridge caches nothing.
// AniDB comes from AnimeTosho and still works when the AniList lookup fails.
export function buildSubdivxSeriesKey(anilistId, imdbId = null, anidbId = null) {
  const anilist = String(anilistId ?? '').trim();
  if (anilist && anilist !== '0') return `anilist:${anilist}`;
  const anidb = String(anidbId ?? '').trim();
  if (anidb && anidb !== '0') return `anidb:${anidb}`;
  const imdb = String(imdbId ?? '').trim();
  if (imdb && imdb !== '0') return `imdb:${imdb}`;
  return null;
}

export function buildSubdivxQueries(query, season, episode) {
  const title = cleanSubdivxTitle(query);
  if (!title) return [];

  const out = [];
  const seasonNumber = Number(season) || null;
  const episodeNumber = Number(episode) || null;

  if (seasonNumber && episodeNumber) {
    out.push(`${title} S${String(seasonNumber).padStart(2, '0')}E${String(episodeNumber).padStart(2, '0')}`);
    out.push(`${title} ${seasonNumber}x${String(episodeNumber).padStart(2, '0')}`);
  }
  if (seasonNumber) {
    out.push(`${title} S${String(seasonNumber).padStart(2, '0')}`);
  }
  out.push(title);

  return [...new Set(out)];
}

export function mapSubdivxItem(item, query, season, episode) {
  if (!item) return null;
  const rawId = item.id ?? item.subdivxId;
  if (rawId == null || rawId === '') return null;

  const isPack = Boolean(item.isPack ?? item.pack);
  const requestedSeason = Number(season) || null;
  const requestedEpisode = Number(episode) || null;
  const title = String(item.title || item.titulo || '').trim();

  return {
    provider: SUBDIVX_PROVIDER,
    id: `${SUBDIVX_PROVIDER}:${rawId}`,
    subdivxId: Number(rawId) || rawId,
    name: title || `Subdivx #${rawId}`,
    author: String(item.uploader || item.nick || 'Subdivx').trim(),
    season: item.season ?? requestedSeason,
    episode: isPack ? item.episode ?? null : item.episode ?? requestedEpisode,
    language: 'es',
    downloads: Number(item.downloads || item.descargas || 0),
    url: null,
    description: String(item.description || item.descripcion || '').trim(),
    isPack,
    requestedSeason,
    requestedEpisode,
    format: String(item.format || item.formato || 'SRT').trim(),
    query: String(query || '').trim()
  };
}

export function subdivxCacheKey(item) {
  const season = item?.requestedSeason ?? item?.season ?? '';
  const episode = item?.requestedEpisode ?? item?.episode ?? '';
  return `${item?.id || item?.subdivxId || 'subdivx'}:${season}:${episode}`;
}

export function normalizeSubdivxDownload(payload) {
  if (!payload || payload.ok === false) {
    throw new Error(payload?.error || 'Subdivx download failed');
  }
  const text = String(payload.text || '');
  if (!text.trim()) throw new Error('Subdivx bridge returned an empty subtitle');

  const rawFormat = String(payload.format || '').toLowerCase();
  return {
    filename: String(payload.filename || 'subdivx.srt').trim() || 'subdivx.srt',
    format: rawFormat === 'ass' || rawFormat === 'ssa' ? 'ass' : 'vtt',
    text,
    pickedBy: payload.pickedBy || null
  };
}
