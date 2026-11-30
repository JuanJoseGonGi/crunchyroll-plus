// Pure Subdivx protocol helpers shared by the content script and the worker.
//
// Subdivx's own frontend does:
//   GET  /                          -> version suffix (index-min.js?v=X.Y)
//   GET  /inc/gt.php?gt=1           -> {"token": "..."}
//   POST /inc/ajax.php              -> {"aaData": [...], "mensaje": "..."}
//   GET  /descargar.php?f=1&id=<id> -> ZIP with one subtitle per episode
//
// Ported from tools/subdivx-bridge/subdivx.py so both paths rank identically.

const VERSION_RE = /(?:index-min\.js|sdx-min\.css)\?v=([0-9.]+)/i;
const CHALLENGE_RE = /just a moment|un momento|security verification|verificaci[oó]n de seguridad|verificando/i;
const HTML_TAG_RE = /<[^>]+>/g;

const EPISODE_RE = /\bS(\d{1,2})E(\d{1,3})\b/i;
const EPISODE_X_RE = /\b(\d{1,2})x(\d{1,3})\b/i;
const SEASON_RE = /\bS(\d{1,2})\b/i;
const SEASON_WORD_RE = /\b(?:temporada|season)\s*(\d{1,2})\b/i;
const CAP_RE = /\b(?:cap|cap[ií]tulo|episodio|ep)\s*[._-]?(\d{1,3})\b/i;

export function parseVersionFromHtml(html) {
  const match = VERSION_RE.exec(String(html || ''));
  return match ? match[1].replace(/\./g, '') : '';
}

export function isChallengeHtml(html) {
  return CHALLENGE_RE.test(String(html || ''));
}

export function buildSearchBody({ version, query, token }) {
  const body = new URLSearchParams();
  body.set('tabla', 'resultados');
  body.set('filtros', '');
  body.set(`buscar${version}`, String(query ?? ''));
  body.set('token', String(token ?? ''));
  return body.toString();
}

function cleanText(value) {
  const decoded = String(value ?? '').replace(HTML_TAG_RE, ' ');
  // The browser decodes entities for us; tests may not have a DOM parser.
  const text = typeof document !== 'undefined' ? stripEntities(decoded) : decoded;
  return text.replace(/\s+/g, ' ').trim();
}

function stripEntities(text) {
  if (!text.includes('&')) return text;
  const el = document.createElement('textarea');
  el.innerHTML = text;
  return el.value;
}

export function extractSeasonEpisode(text) {
  const value = String(text || '');
  const explicit = EPISODE_RE.exec(value) || EPISODE_X_RE.exec(value);
  if (explicit) return { season: Number(explicit[1]), episode: Number(explicit[2]) };
  const cap = CAP_RE.exec(value);
  if (cap) return { season: null, episode: Number(cap[1]) };
  const season = SEASON_WORD_RE.exec(value) || SEASON_RE.exec(value);
  if (season) return { season: Number(season[1]), episode: null };
  return { season: null, episode: null };
}

export function mapSearchItems(aaData) {
  if (!Array.isArray(aaData)) return [];
  return aaData.map((item) => {
    const title = cleanText(item?.titulo);
    const description = cleanText(item?.descripcion);
    const { season, episode } = extractSeasonEpisode(`${title} ${description}`);
    const downloads = Number.parseInt(item?.descargas, 10);
    return {
      id: item?.id,
      title,
      description,
      downloads: Number.isFinite(downloads) ? downloads : 0,
      uploader: cleanText(item?.nick) || 'Subdivx',
      format: cleanText(item?.formato) || 'SRT',
      season,
      episode,
      isPack: Boolean(item?.pack) || (season !== null && episode === null)
    };
  });
}

function tokens(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[._]+/g, ' ')
      .split(/\s+/)
      .filter((token) => token.length > 1)
  );
}

export function scoreItem(item, season, episode, query = '') {
  const haystack = `${item?.title || ''} ${item?.description || ''}`;
  const parsed = extractSeasonEpisode(haystack);
  let score = 0;

  if (season && parsed.season === season) score += 60;
  if (episode && parsed.episode === episode) score += 120;
  if (episode && parsed.episode === null) score += 20;

  const queryTokens = tokens(query);
  if (queryTokens.size) {
    const haystackTokens = tokens(haystack);
    for (const token of queryTokens) if (haystackTokens.has(token)) score += 5;
  }

  score += Math.min(Math.floor((item?.downloads || 0) / 25), 50);
  return score;
}

export function rankItems(items, season, episode, query = '') {
  return [...items].sort(
    (a, b) => scoreItem(b, season, episode, query) - scoreItem(a, season, episode, query)
  );
}
