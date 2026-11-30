// Subdivx item mapping.
//
// Subdivx results now come from the user's own browser (see subdivx-client.js),
// so this module no longer talks to a bridge: it only normalises what Subdivx
// returns into the shape the player and the cache expect.

export const SUBDIVX_PROVIDER = 'subdivx';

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
