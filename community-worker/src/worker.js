// Crunchyroll+ Community Curation Backend (Cloudflare Workers + D1)
// SponsorBlock-style metadata protocol matching src/community-client.js.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Voter-Id',
  'Access-Control-Max-Age': '86400'
};

const MAX_OFFSET_SEC = 600;
const MAX_VIDEO_DURATION_SEC = 86400;
const DURATION_MISMATCH_TOLERANCE_SEC = 2.0;
const EPISODE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PREFIX_HEX4_RE = /^[0-9a-f]{4}$/;
const VALID_TRACK_TYPES = new Set(['fansub', 'fandub']);

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

/**
 * Wilson score lower bound (95% confidence, z = 1.96).
 * Balances positive ratio against sample size so 5/5 beats 1/1 and downvoted entries drop quickly.
 */
export function wilsonLowerBound(upvotes, total) {
  if (!total || total <= 0 || upvotes <= 0) return 0;
  const z = 1.96;
  const z2 = z * z;
  const p = upvotes / total;
  const numerator = p + z2 / (2 * total) - z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  const denominator = 1 + z2 / total;
  return Math.max(0, numerator / denominator);
}

/**
 * Computes the weighted median of { offset_sec, weight } pairs.
 * Resistant to extreme offset outliers while honoring voter weights.
 */
export function weightedMedian(rows) {
  const valid = (rows || [])
    .map((r) => ({
      value: Number(r.offset_sec),
      weight: Number(r.weight) > 0 ? Number(r.weight) : 1
    }))
    .filter((item) => Number.isFinite(item.value) && Number.isFinite(item.weight) && item.weight > 0)
    .sort((a, b) => a.value - b.value);

  if (valid.length === 0) return 0;
  if (valid.length === 1) return roundMs(valid[0].value);

  const totalWeight = valid.reduce((sum, item) => sum + item.weight, 0);
  const half = totalWeight / 2;

  let cumulative = 0;
  for (let i = 0; i < valid.length; i++) {
    cumulative += valid[i].weight;
    if (cumulative > half) {
      return roundMs(valid[i].value);
    }
    if (cumulative === half && i + 1 < valid.length) {
      return roundMs((valid[i].value + valid[i + 1].value) / 2);
    }
  }

  return roundMs(valid[valid.length - 1].value);
}

function roundMs(value) {
  return Math.round(value * 1000) / 1000;
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function computeVoterHash(request, env) {
  const explicitVoter = request.headers.get('X-Voter-Id')?.trim();
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  const forwardedIp = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  const identity = explicitVoter || cfIp || forwardedIp || 'anonymous';
  const salt = env?.VOTER_SALT || 'crunchyroll-plus-community-v1';

  return sha256Hex(`${salt}:${identity}`);
}

function validateVotePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, details: 'Payload must be a JSON object' };
  }

  const episodeId = typeof payload.episodeId === 'string' ? payload.episodeId.trim() : '';
  if (!EPISODE_ID_RE.test(episodeId)) {
    return { ok: false, details: 'Invalid or missing episodeId' };
  }

  let trackType = 'fansub';
  if (payload.trackType !== undefined && payload.trackType !== null) {
    if (typeof payload.trackType !== 'string' || !VALID_TRACK_TYPES.has(payload.trackType)) {
      return { ok: false, details: 'trackType must be fansub or fandub' };
    }
    trackType = payload.trackType;
  }

  const provider = typeof payload.provider === 'string' ? payload.provider.trim() : '';
  if (!provider || provider.length > 64) {
    return { ok: false, details: 'Invalid or missing provider' };
  }

  const downloadUrl = typeof payload.downloadUrl === 'string' ? payload.downloadUrl.trim() : '';
  if (!downloadUrl || downloadUrl.length > 2048) {
    return { ok: false, details: 'Invalid or missing downloadUrl' };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(downloadUrl);
  } catch {
    return { ok: false, details: 'downloadUrl must be a valid URL' };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, details: 'downloadUrl must use http or https' };
  }

  if (payload.vote !== 1 && payload.vote !== -1) {
    return { ok: false, details: 'vote must be 1 or -1' };
  }

  let offsetSec = 0;
  if (payload.offsetSec !== undefined && payload.offsetSec !== null) {
    if (
      typeof payload.offsetSec !== 'number' ||
      !Number.isFinite(payload.offsetSec) ||
      Math.abs(payload.offsetSec) > MAX_OFFSET_SEC
    ) {
      return {
        ok: false,
        details: `offsetSec must be a finite number between -${MAX_OFFSET_SEC} and ${MAX_OFFSET_SEC}`
      };
    }
    offsetSec = roundMs(payload.offsetSec);
  }

  let videoDuration = null;
  if (payload.videoDuration !== undefined && payload.videoDuration !== null) {
    if (
      typeof payload.videoDuration !== 'number' ||
      !Number.isFinite(payload.videoDuration) ||
      payload.videoDuration <= 0 ||
      payload.videoDuration > MAX_VIDEO_DURATION_SEC
    ) {
      return {
        ok: false,
        details: `videoDuration must be a finite number between 0 and ${MAX_VIDEO_DURATION_SEC}`
      };
    }
    videoDuration = roundMs(payload.videoDuration);
  }

  let fileId = null;
  if (payload.fileId !== undefined && payload.fileId !== null && payload.fileId !== '') {
    if (typeof payload.fileId !== 'string' && typeof payload.fileId !== 'number') {
      return { ok: false, details: 'fileId must be a string or number' };
    }
    fileId = String(payload.fileId).trim().slice(0, 256) || null;
  }

  const name =
    typeof payload.name === 'string' && payload.name.trim()
      ? payload.name.trim().slice(0, 200)
      : 'Community fansub';

  const author =
    typeof payload.author === 'string' ? payload.author.trim().slice(0, 120) : '';

  return {
    ok: true,
    value: {
      episodeId,
      trackType,
      provider,
      fileId,
      downloadUrl,
      name,
      author,
      offsetSec,
      videoDuration,
      vote: payload.vote
    }
  };
}

function rankSubmissions(rows) {
  return (rows || [])
    .map((row) => {
      const upvotes = Number(row.upvotes || 0);
      const downvotes = Number(row.downvotes || 0);
      const netVotes = upvotes - downvotes;
      const confidence = wilsonLowerBound(upvotes, upvotes + downvotes);
      return { ...row, upvotes, downvotes, netVotes, confidence };
    })
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      if (b.netVotes !== a.netVotes) return b.netVotes - a.netVotes;
      return Number(b.updated_at || 0) - Number(a.updated_at || 0);
    });
}

function parseTrackTypeParam(url) {
  const raw = url.searchParams.get('trackType');
  if (raw === null || raw === '') return { ok: true, value: null };
  if (!VALID_TRACK_TYPES.has(raw)) {
    return { ok: false, details: 'trackType must be fansub or fandub' };
  }
  return { ok: true, value: raw };
}

function parseVideoDurationParam(url) {
  const raw = url.searchParams.get('videoDuration');
  if (raw === null || raw === '') return { ok: true, value: null };
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_VIDEO_DURATION_SEC) {
    return {
      ok: false,
      details: `videoDuration must be a finite number between 0 and ${MAX_VIDEO_DURATION_SEC}`
    };
  }
  return { ok: true, value: parsed };
}

async function handleGetEpisode(episodeIdRaw, url, env) {
  let episodeId;
  try {
    episodeId = decodeURIComponent(episodeIdRaw || '').trim();
  } catch {
    return jsonResponse({ error: 'invalid_input', details: 'Malformed episodeId' }, 400);
  }

  if (!EPISODE_ID_RE.test(episodeId)) {
    return jsonResponse({ error: 'invalid_input', details: 'Invalid episodeId' }, 400);
  }

  const trackTypeParam = parseTrackTypeParam(url);
  if (!trackTypeParam.ok) {
    return jsonResponse({ error: 'invalid_input', details: trackTypeParam.details }, 400);
  }

  const durationParam = parseVideoDurationParam(url);
  if (!durationParam.ok) {
    return jsonResponse({ error: 'invalid_input', details: durationParam.details }, 400);
  }

  const queryDuration = durationParam.value;
  const sql = trackTypeParam.value
    ? `SELECT id, episode_id, track_type, provider, file_id, download_url, name, author,
              video_duration, upvotes, downvotes, updated_at
       FROM episode_submissions
       WHERE episode_id = ? AND track_type = ? AND (upvotes - downvotes) > 0`
    : `SELECT id, episode_id, track_type, provider, file_id, download_url, name, author,
              video_duration, upvotes, downvotes, updated_at
       FROM episode_submissions
       WHERE episode_id = ? AND (upvotes - downvotes) > 0`;

  const stmt = trackTypeParam.value
    ? env.DB.prepare(sql).bind(episodeId, trackTypeParam.value)
    : env.DB.prepare(sql).bind(episodeId);

  const { results } = await stmt.all();

  if (!results || results.length === 0) {
    return jsonResponse({ error: 'not_found' }, 404);
  }

  const ranked = rankSubmissions(results).map((row) => {
    const storedDuration = row.video_duration != null ? Number(row.video_duration) : null;
    const isMismatch =
      queryDuration !== null &&
      storedDuration !== null &&
      Math.abs(storedDuration - queryDuration) > DURATION_MISMATCH_TOLERANCE_SEC;
    return { ...row, storedDuration, isMismatch };
  });

  // Prefer entries without a duration mismatch when at least one matches
  const nonMismatched = ranked.filter((row) => !row.isMismatch);
  const winner = nonMismatched.length > 0 ? nonMismatched[0] : ranked[0];

  const voteRows = await env.DB.prepare(
    `SELECT offset_sec, weight
     FROM votes
     WHERE submission_id = ? AND vote = 1`
  )
    .bind(winner.id)
    .all();

  const offsetSec = weightedMedian(voteRows.results);

  return jsonResponse({
    episodeId: winner.episode_id,
    trackType: winner.track_type || 'fansub',
    provider: winner.provider,
    name: winner.name || 'Community fansub',
    author: winner.author || '',
    downloadUrl: winner.download_url,
    fileId: winner.file_id || null,
    offsetSec,
    videoDuration: winner.storedDuration,
    durationMismatch: Boolean(winner.isMismatch),
    votes: winner.netVotes,
    upvotes: winner.upvotes,
    downvotes: winner.downvotes,
    confidence: Number(winner.confidence.toFixed(4))
  });
}

async function handleGetEpisodesByPrefix(hex4Raw, url, env) {
  if (!PREFIX_HEX4_RE.test(hex4Raw || '')) {
    return jsonResponse(
      { error: 'invalid_input', details: 'prefix must be 4 lowercase hex characters' },
      400
    );
  }

  const trackTypeParam = parseTrackTypeParam(url);
  if (!trackTypeParam.ok) {
    return jsonResponse({ error: 'invalid_input', details: trackTypeParam.details }, 400);
  }

  const sql = trackTypeParam.value
    ? `SELECT id, episode_id, track_type, provider, file_id, download_url, name, author,
              video_duration, upvotes, downvotes, updated_at
       FROM episode_submissions
       WHERE episode_hash_prefix = ? AND track_type = ? AND (upvotes - downvotes) > 0`
    : `SELECT id, episode_id, track_type, provider, file_id, download_url, name, author,
              video_duration, upvotes, downvotes, updated_at
       FROM episode_submissions
       WHERE episode_hash_prefix = ? AND (upvotes - downvotes) > 0`;

  const stmt = trackTypeParam.value
    ? env.DB.prepare(sql).bind(hex4Raw, trackTypeParam.value)
    : env.DB.prepare(sql).bind(hex4Raw);

  const { results } = await stmt.all();

  // Group by (episode_id, track_type) and pick highest-confidence submission per group
  const groups = new Map();
  for (const row of results || []) {
    const key = `${row.episode_id}:${row.track_type || 'fansub'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const episodes = [];
  for (const rows of groups.values()) {
    const winner = rankSubmissions(rows)[0];
    const voteRows = await env.DB.prepare(
      `SELECT offset_sec, weight
       FROM votes
       WHERE submission_id = ? AND vote = 1`
    )
      .bind(winner.id)
      .all();

    episodes.push({
      episodeId: winner.episode_id,
      trackType: winner.track_type || 'fansub',
      provider: winner.provider,
      name: winner.name || 'Community fansub',
      author: winner.author || '',
      downloadUrl: winner.download_url,
      fileId: winner.file_id || null,
      offsetSec: weightedMedian(voteRows.results),
      videoDuration: winner.video_duration != null ? Number(winner.video_duration) : null,
      votes: winner.netVotes,
      upvotes: winner.upvotes,
      downvotes: winner.downvotes,
      confidence: Number(winner.confidence.toFixed(4))
    });
  }

  return jsonResponse({ prefix: hex4Raw, episodes }, 200, {
    'Cache-Control': 'public, max-age=120'
  });
}

const LANG_MAP = {
  es: { os3: /^(spa|es)/i, subdl: 'ES', code: 'es' },
  en: { os3: /^(eng|en)/i, subdl: 'EN', code: 'en' },
  pt: { os3: /^(por|pob|pt)/i, subdl: 'PT,BR_PT', code: 'pt' },
  fr: { os3: /^(fre|fra|fr)/i, subdl: 'FR', code: 'fr' },
  de: { os3: /^(ger|deu|de)/i, subdl: 'DE', code: 'de' },
  it: { os3: /^(ita|it)/i, subdl: 'IT', code: 'it' },
  ar: { os3: /^(ara|ar)/i, subdl: 'AR', code: 'ar' },
  id: { os3: /^(ind|id)/i, subdl: 'ID', code: 'id' },
  vi: { os3: /^(vie|vi)/i, subdl: 'VI', code: 'vi' }
};

async function fetchImdbFromCinemeta(query, fetchFn) {
  const resp = await fetchFn(
    `https://v3-cinemeta.strem.io/catalog/series/top/search=${encodeURIComponent(query)}.json`
  );
  if (!resp.ok) return null;
  const data = await resp.json();
  const first = (data.metas || [])[0];
  return first?.id && /^tt\d+$/i.test(first.id) ? first.id : null;
}

async function fetchOs3Subs(query, season, episode, lang, fetchFn) {
  if (!episode) return [];
  const imdbId = await fetchImdbFromCinemeta(query, fetchFn);
  if (!imdbId) return [];
  const s = Number(season || 1);
  const e = Number(episode);
  const resp = await fetchFn(
    `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(imdbId)}:${s}:${e}.json`
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  return (data.subtitles || [])
    .filter((sub) => lang.os3.test(sub.lang || '') && sub.url)
    .slice(0, 10)
    .map((sub) => ({
      provider: 'opensubtitles-v3',
      id: `osv3:${sub.id}`,
      name: sub.subtitleFileName || sub.movieReleaseName || 'Subtitle',
      author: sub.releaseGroup || 'OpenSubtitles',
      season: sub.season || s,
      episode: sub.episode || e,
      language: sub.lang || lang.code,
      downloads: Number(sub.g || 0),
      url: sub.url
    }));
}

async function fetchSubdlSubs(apiKey, query, season, episode, lang, fetchFn) {
  const params = new URLSearchParams({
    api_key: apiKey,
    film_name: query,
    type: 'tv',
    languages: lang.subdl
  });
  if (season) params.set('season_number', String(season));
  if (episode) params.set('episode_number', String(episode));
  const resp = await fetchFn(`https://api.subdl.com/api/v1/subtitles?${params.toString()}`);
  if (!resp.ok) return [];
  const data = await resp.json();
  const list = data.status && Array.isArray(data.subtitles) ? data.subtitles : [];
  return list
    .filter((s) => (!season || !s.season || Number(s.season) === Number(season)) && (!episode || !s.episode || Number(s.episode) === Number(episode)))
    .slice(0, 10)
    .map((s) => ({
      provider: 'subdl',
      id: `subdl:${s.url}`,
      name: s.release_name || s.name || 'Subtitle',
      author: s.author || 'SubDL',
      season: s.season || null,
      episode: s.episode || null,
      language: s.language || lang.code,
      downloads: Number(s.downloads || 0),
      url: s.url && s.url.startsWith('http') ? s.url : `https://dl.subdl.com${s.url}`
    }));
}

async function fetchGestdownSubs(query, season, episode, lang, fetchFn) {
  if (!episode) return [];
  const showResp = await fetchFn(
    `https://api.gestdown.info/shows/search/${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!showResp.ok) return [];
  const showData = await showResp.json();
  const showId = (showData.shows || [])[0]?.id;
  if (!showId) return [];
  const s = Number(season || 1);
  const e = Number(episode);
  const resp = await fetchFn(
    `https://api.gestdown.info/subtitles/get/${encodeURIComponent(showId)}/${s}/${e}/${encodeURIComponent(lang.code)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  return (data.matchingSubtitles || [])
    .filter((sub) => sub.completed && sub.downloadUri)
    .slice(0, 8)
    .map((sub) => ({
      provider: 'gestdown',
      id: `gd:${sub.subtitleId}`,
      name: `${data.episode?.show || query} S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')} (${sub.version || 'Addic7ed'}).srt`,
      author: sub.source || 'Addic7ed',
      season: s,
      episode: e,
      language: lang.code,
      downloads: Number(sub.downloadCount || 0),
      url: `https://api.gestdown.info${sub.downloadUri}`
    }));
}

async function fetchWyzieSubs(apiKey, query, season, episode, lang, fetchFn) {
  if (!episode) return [];
  const imdbId = await fetchImdbFromCinemeta(query, fetchFn);
  if (!imdbId) return [];
  const s = Number(season || 1);
  const e = Number(episode);
  const params = new URLSearchParams({
    id: imdbId,
    season: String(s),
    episode: String(e),
    language: lang.code,
    key: apiKey
  });
  const resp = await fetchFn(`https://sub.wyzie.io/search?${params.toString()}`);
  if (!resp.ok) return [];
  const list = await resp.json();
  if (!Array.isArray(list)) return [];
  return list
    .filter((sub) => sub?.url)
    .slice(0, 10)
    .map((sub) => ({
      provider: 'wyzie',
      id: `wyzie:${sub.id || sub.url}`,
      name: sub.fileName || sub.display || 'Subtitle',
      author: sub.source || 'Wyzie',
      season: s,
      episode: e,
      language: sub.language || lang.code,
      downloads: 0,
      url: sub.url
    }));
}

async function handleSearch(url, env) {
  const q = (url.searchParams.get('q') || '').trim();
  const season = url.searchParams.get('s') ? Number(url.searchParams.get('s')) : null;
  const episode = url.searchParams.get('e') ? Number(url.searchParams.get('e')) : null;
  const langKey = (url.searchParams.get('lang') || 'es').toLowerCase();
  const episodeId = (url.searchParams.get('episodeId') || '').trim();
  const lang = LANG_MAP[langKey] || LANG_MAP.es;

  if (!q && !episodeId) {
    return jsonResponse({ error: 'invalid_input', details: 'q or episodeId is required' }, 400);
  }

  const out = [];
  const seen = new Set();

  // 1. Pre-synced community-curated entries from D1
  if (episodeId && EPISODE_ID_RE.test(episodeId)) {
    const { results } = await env.DB.prepare(
      `SELECT id, episode_id, provider, file_id, download_url, name, author, upvotes, downvotes
       FROM episode_submissions
       WHERE episode_id = ? AND (upvotes - downvotes) > 0
       ORDER BY (upvotes - downvotes) DESC
       LIMIT 3`
    )
      .bind(episodeId)
      .all();

    for (const row of results || []) {
      const voteRows = await env.DB.prepare(
        `SELECT offset_sec, weight FROM votes WHERE submission_id = ? AND vote = 1`
      )
        .bind(row.id)
        .all();
      const key = `community:${row.download_url}`;
      seen.add(row.download_url);
      out.push({
        provider: row.provider,
        id: key,
        fileId: row.file_id || null,
        name: row.name || 'Community fansub',
        author: row.author || 'Community',
        season,
        episode,
        language: lang.code,
        downloads: Number(row.upvotes || 0),
        url: row.download_url,
        offsetSec: weightedMedian(voteRows.results),
        communityVerified: true
      });
    }
  }

  // 2. Server-side subtitle aggregation (OpenSubtitles v3 + Gestdown/Addic7ed + optional SubDL/Wyzie secrets)
  const fetchFn = env?.FETCH || fetch;
  if (q && env?.DISABLE_UPSTREAM_SEARCH !== '1') {
    const tasks = [
      fetchOs3Subs(q, season, episode, lang, fetchFn),
      fetchGestdownSubs(q, season, episode, lang, fetchFn)
    ];
    if (env?.SUBDL_API_KEY) {
      tasks.push(fetchSubdlSubs(env.SUBDL_API_KEY, q, season, episode, lang, fetchFn));
    }
    if (env?.WYZIE_API_KEY) {
      tasks.push(fetchWyzieSubs(env.WYZIE_API_KEY, q, season, episode, lang, fetchFn));
    }
    const settled = await Promise.allSettled(tasks);
    for (const res of settled) {
      if (res.status !== 'fulfilled') continue;
      for (const item of res.value) {
        if (!item.url || seen.has(item.url)) continue;
        seen.add(item.url);
        out.push(item);
      }
    }
  }

  return jsonResponse({ ok: true, subtitles: out.slice(0, 20) }, 200, {
    'Cache-Control': 'public, max-age=300'
  });
}

async function handlePostVote(request, env) {
  let rawBody;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: 'invalid_input', details: 'Malformed JSON body' }, 400);
  }

  const validated = validateVotePayload(rawBody);
  if (!validated.ok) {
    return jsonResponse({ error: 'invalid_input', details: validated.details }, 400);
  }

  const {
    episodeId,
    trackType,
    provider,
    fileId,
    downloadUrl,
    name,
    author,
    offsetSec,
    videoDuration,
    vote
  } = validated.value;
  const now = Date.now();
  const voterHash = await computeVoterHash(request, env);
  const episodeHashPrefix = (await sha256Hex(episodeId)).slice(0, 4);

  const rateLimit = Number(env?.RATE_LIMIT_PER_MINUTE ?? 20);
  if (Number.isFinite(rateLimit) && rateLimit > 0) {
    const windowStart = now - 60_000;
    const recent = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt
       FROM votes
       WHERE voter_hash = ? AND updated_at >= ?`
    )
      .bind(voterHash, windowStart)
      .first();

    if (Number(recent?.cnt || 0) >= rateLimit) {
      return jsonResponse(
        { error: 'rate_limited', details: 'Too many votes in the last minute' },
        429
      );
    }
  }

  await env.DB.prepare(
    `INSERT INTO episode_submissions (
       episode_id, episode_hash_prefix, track_type, provider, file_id, download_url,
       name, author, video_duration, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(episode_id, track_type, provider, download_url) DO UPDATE SET
       episode_hash_prefix = excluded.episode_hash_prefix,
       file_id = COALESCE(excluded.file_id, episode_submissions.file_id),
       name = CASE WHEN excluded.name != '' THEN excluded.name ELSE episode_submissions.name END,
       author = CASE WHEN excluded.author != '' THEN excluded.author ELSE episode_submissions.author END,
       video_duration = COALESCE(excluded.video_duration, episode_submissions.video_duration),
       updated_at = excluded.updated_at`
  )
    .bind(
      episodeId,
      episodeHashPrefix,
      trackType,
      provider,
      fileId,
      downloadUrl,
      name,
      author,
      videoDuration,
      now,
      now
    )
    .run();

  const submission = await env.DB.prepare(
    `SELECT id FROM episode_submissions
     WHERE episode_id = ? AND track_type = ? AND provider = ? AND download_url = ?`
  )
    .bind(episodeId, trackType, provider, downloadUrl)
    .first();

  if (!submission?.id) {
    return jsonResponse({ error: 'internal_error' }, 500);
  }

  await env.DB.prepare(
    `INSERT INTO votes (
       submission_id, episode_id, voter_hash, vote, offset_sec, weight, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 1.0, ?, ?)
     ON CONFLICT(submission_id, voter_hash) DO UPDATE SET
       vote = excluded.vote,
       offset_sec = excluded.offset_sec,
       updated_at = excluded.updated_at`
  )
    .bind(submission.id, episodeId, voterHash, vote, offsetSec, now, now)
    .run();

  await env.DB.prepare(
    `UPDATE episode_submissions
     SET
       upvotes = (SELECT COUNT(*) FROM votes WHERE submission_id = ? AND vote = 1),
       downvotes = (SELECT COUNT(*) FROM votes WHERE submission_id = ? AND vote = -1),
       updated_at = ?
     WHERE id = ?`
  )
    .bind(submission.id, submission.id, now, submission.id)
    .run();

  const updated = await env.DB.prepare(
    `SELECT upvotes, downvotes FROM episode_submissions WHERE id = ?`
  )
    .bind(submission.id)
    .first();

  const upvotes = Number(updated?.upvotes || 0);
  const downvotes = Number(updated?.downvotes || 0);

  return jsonResponse({
    ok: true,
    submissionId: submission.id,
    episodeId,
    votes: upvotes - downvotes,
    upvotes,
    downvotes
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (pathname === '/health') {
        if (request.method !== 'GET') {
          return jsonResponse({ error: 'method_not_allowed' }, 405);
        }
        return jsonResponse({ ok: true });
      }

      if (!env?.DB) {
        return jsonResponse({ error: 'service_unavailable', details: 'D1 database not bound' }, 503);
      }

      const prefixMatch = pathname.match(/^\/v1\/episodes\/prefix\/([^/]+)$/);
      if (prefixMatch) {
        if (request.method !== 'GET') {
          return jsonResponse({ error: 'method_not_allowed' }, 405);
        }
        return await handleGetEpisodesByPrefix(prefixMatch[1], url, env);
      }

      const episodeMatch = pathname.match(/^\/v1\/episodes\/([^/]+)$/);
      if (episodeMatch) {
        if (request.method !== 'GET') {
          return jsonResponse({ error: 'method_not_allowed' }, 405);
        }
        return await handleGetEpisode(episodeMatch[1], url, env);
      }

      if (pathname === '/v1/search') {
        if (request.method !== 'GET') {
          return jsonResponse({ error: 'method_not_allowed' }, 405);
        }
        return await handleSearch(url, env);
      }

      if (pathname === '/v1/votes') {
        if (request.method !== 'POST') {
          return jsonResponse({ error: 'method_not_allowed' }, 405);
        }
        return await handlePostVote(request, env);
      }

      return jsonResponse({ error: 'not_found' }, 404);
    } catch {
      return jsonResponse({ error: 'internal_error' }, 500);
    }
  }
};
