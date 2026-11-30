// Crunchyroll+ Community Curation Backend (Cloudflare Workers + D1)
// SponsorBlock-style metadata protocol matching src/community-client.js.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Voter-Id',
  'Access-Control-Max-Age': '86400'
};

const MAX_OFFSET_SEC = 600;
const EPISODE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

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

async function computeVoterHash(request, env) {
  const explicitVoter = request.headers.get('X-Voter-Id')?.trim();
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  const forwardedIp = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  const identity = explicitVoter || cfIp || forwardedIp || 'anonymous';
  const salt = env?.VOTER_SALT || 'crunchyroll-plus-community-v1';

  const bytes = new TextEncoder().encode(`${salt}:${identity}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function validateVotePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, details: 'Payload must be a JSON object' };
  }

  const episodeId = typeof payload.episodeId === 'string' ? payload.episodeId.trim() : '';
  if (!EPISODE_ID_RE.test(episodeId)) {
    return { ok: false, details: 'Invalid or missing episodeId' };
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
      : 'Fansub comunitario';

  const author =
    typeof payload.author === 'string' ? payload.author.trim().slice(0, 120) : '';

  return {
    ok: true,
    value: {
      episodeId,
      provider,
      fileId,
      downloadUrl,
      name,
      author,
      offsetSec,
      vote: payload.vote
    }
  };
}

async function handleGetEpisode(episodeIdRaw, env) {
  let episodeId;
  try {
    episodeId = decodeURIComponent(episodeIdRaw || '').trim();
  } catch {
    return jsonResponse({ error: 'invalid_input', details: 'Malformed episodeId' }, 400);
  }

  if (!EPISODE_ID_RE.test(episodeId)) {
    return jsonResponse({ error: 'invalid_input', details: 'Invalid episodeId' }, 400);
  }

  const { results } = await env.DB.prepare(
    `SELECT id, episode_id, provider, file_id, download_url, name, author,
            upvotes, downvotes, updated_at
     FROM episode_submissions
     WHERE episode_id = ? AND (upvotes - downvotes) > 0`
  )
    .bind(episodeId)
    .all();

  if (!results || results.length === 0) {
    return jsonResponse({ error: 'not_found' }, 404);
  }

  const ranked = results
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

  const winner = ranked[0];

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
    provider: winner.provider,
    name: winner.name || 'Fansub comunitario',
    author: winner.author || '',
    downloadUrl: winner.download_url,
    fileId: winner.file_id || null,
    offsetSec,
    votes: winner.netVotes,
    upvotes: winner.upvotes,
    downvotes: winner.downvotes,
    confidence: Number(winner.confidence.toFixed(4))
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

  const { episodeId, provider, fileId, downloadUrl, name, author, offsetSec, vote } =
    validated.value;
  const now = Date.now();
  const voterHash = await computeVoterHash(request, env);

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
       episode_id, provider, file_id, download_url, name, author, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(episode_id, provider, download_url) DO UPDATE SET
       file_id = COALESCE(excluded.file_id, episode_submissions.file_id),
       name = CASE WHEN excluded.name != '' THEN excluded.name ELSE episode_submissions.name END,
       author = CASE WHEN excluded.author != '' THEN excluded.author ELSE episode_submissions.author END,
       updated_at = excluded.updated_at`
  )
    .bind(episodeId, provider, fileId, downloadUrl, name, author, now, now)
    .run();

  const submission = await env.DB.prepare(
    `SELECT id FROM episode_submissions
     WHERE episode_id = ? AND provider = ? AND download_url = ?`
  )
    .bind(episodeId, provider, downloadUrl)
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

      const episodeMatch = pathname.match(/^\/v1\/episodes\/([^/]+)$/);
      if (episodeMatch) {
        if (request.method !== 'GET') {
          return jsonResponse({ error: 'method_not_allowed' }, 405);
        }
        return await handleGetEpisode(episodeMatch[1], env);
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
