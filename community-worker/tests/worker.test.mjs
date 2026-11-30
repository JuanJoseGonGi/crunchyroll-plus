import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import worker from '../src/worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');

/**
 * In-memory Cloudflare D1 adapter backed by Node's built-in SQLite engine.
 * Executes the real schema.sql and real SQL statements locally with zero dependencies.
 */
function createMockD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(SCHEMA_SQL);

  function makeStatement(sql, params = []) {
    return {
      bind(...boundParams) {
        return makeStatement(sql, boundParams);
      },
      async first(colName) {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...params);
        if (!row) return null;
        return colName ? row[colName] : { ...row };
      },
      async all() {
        const stmt = sqlite.prepare(sql);
        const rows = stmt.all(...params).map((r) => ({ ...r }));
        return { results: rows, success: true, meta: {} };
      },
      async run() {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...params);
        return {
          success: true,
          meta: {
            changes: Number(info.changes || 0),
            last_row_id: Number(info.lastInsertRowid || 0)
          }
        };
      }
    };
  }

  return {
    _sqlite: sqlite,
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      const results = [];
      sqlite.exec('BEGIN');
      try {
        for (const s of statements) {
          results.push(await s.run());
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    }
  };
}

function makeEnv(overrides = {}) {
  return {
    DB: createMockD1(),
    VOTER_SALT: 'test-salt-v1',
    RATE_LIMIT_PER_MINUTE: '20',
    ...overrides
  };
}

function jsonRequest(urlPath, { method = 'GET', body, ip = '203.0.113.10', headers = {} } = {}) {
  const reqHeaders = new Headers({
    Accept: 'application/json',
    'CF-Connecting-IP': ip,
    ...headers
  });
  const init = { method, headers: reqHeaders };
  if (body !== undefined) {
    reqHeaders.set('Content-Type', 'application/json');
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(`https://community.example.workers.dev${urlPath}`, init);
}

function sampleVote(overrides = {}) {
  return {
    episodeId: 'G14U4207P',
    provider: 'jimaku',
    fileId: 'file-101',
    downloadUrl: 'https://jimaku.cc/entry/1/download/ep01.ass',
    name: '[AnimeFanSub] Episodio 01 (ES-LA).ass',
    author: 'AnimeFanSub',
    offsetSec: 1.2,
    vote: 1,
    ...overrides
  };
}

test('GET /v1/episodes/:episodeId returns 404 with CORS when empty', async () => {
  const env = makeEnv();
  const res = await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env);

  assert.equal(res.status, 404);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  const data = await res.json();
  assert.equal(data.error, 'not_found');
});

test('OPTIONS preflight and error responses include full CORS headers', async () => {
  const env = makeEnv();
  const preflight = await worker.fetch(
    new Request('https://community.example.workers.dev/v1/votes', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://www.crunchyroll.com',
        'Access-Control-Request-Method': 'POST'
      }
    }),
    env
  );

  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
  assert.match(preflight.headers.get('Access-Control-Allow-Methods') || '', /GET/);
  assert.match(preflight.headers.get('Access-Control-Allow-Methods') || '', /POST/);
  assert.match(preflight.headers.get('Access-Control-Allow-Methods') || '', /OPTIONS/);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers') || '', /Content-Type/i);

  const badMethod = await worker.fetch(jsonRequest('/v1/votes', { method: 'DELETE' }), env);
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get('Access-Control-Allow-Origin'), '*');
});

test('POST /v1/votes stores submission and GET returns community-client.js protocol fields', async () => {
  const env = makeEnv();
  const postRes = await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: sampleVote(), ip: '198.51.100.1' }),
    env
  );

  assert.equal(postRes.status, 200);
  assert.equal(postRes.headers.get('Access-Control-Allow-Origin'), '*');
  const postData = await postRes.json();
  assert.equal(postData.ok, true);

  const getRes = await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('Access-Control-Allow-Origin'), '*');

  const match = await getRes.json();
  assert.equal(match.provider, 'jimaku');
  assert.equal(match.name, '[AnimeFanSub] Episodio 01 (ES-LA).ass');
  assert.equal(match.author, 'AnimeFanSub');
  assert.equal(match.downloadUrl, 'https://jimaku.cc/entry/1/download/ep01.ass');
  assert.equal(match.fileId, 'file-101');
  assert.equal(match.offsetSec, 1.2);
  assert.equal(match.votes, 1);
});

test('duplicate vote from same voter_hash does not inflate votes and allows changing vote', async () => {
  const env = makeEnv();

  // Same voter upvotes twice with updated offset
  await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: sampleVote({ offsetSec: 1.0 }), ip: '198.51.100.5' }),
    env
  );
  await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: sampleVote({ offsetSec: 1.5 }), ip: '198.51.100.5' }),
    env
  );

  const afterDup = await (await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env)).json();
  assert.equal(afterDup.votes, 1);
  assert.equal(afterDup.offsetSec, 1.5);

  // Same voter changes vote to -1 -> net score becomes -1 -> demoted (404)
  await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: sampleVote({ vote: -1 }), ip: '198.51.100.5' }),
    env
  );

  const afterFlip = await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env);
  assert.equal(afterFlip.status, 404);
});

test('weighted median offsetSec resists outliers and respects vote weights', async () => {
  const env = makeEnv();

  // 4 distinct voters: 1.0, 1.2, 1.3, and outlier 45.0 -> equal-weight median = (1.2 + 1.3) / 2 = 1.25
  const offsets = [1.0, 1.2, 1.3, 45.0];
  for (let i = 0; i < offsets.length; i++) {
    const res = await worker.fetch(
      jsonRequest('/v1/votes', {
        method: 'POST',
        body: sampleVote({ offsetSec: offsets[i] }),
        ip: `203.0.113.${20 + i}`
      }),
      env
    );
    assert.equal(res.status, 200);
  }

  const equalRes = await (await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env)).json();
  assert.equal(equalRes.votes, 4);
  assert.equal(equalRes.offsetSec, 1.25);

  // Increase weight of the 1.0 voter to 5.0 -> total weight = 5 + 1 + 1 + 1 = 8, half = 4 -> weighted median = 1.0
  env.DB._sqlite.prepare('UPDATE votes SET weight = 5.0 WHERE offset_sec = 1.0').run();
  const weightedRes = await (await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env)).json();
  assert.equal(weightedRes.offsetSec, 1.0);
});

test('downvote demotion promotes higher-confidence submission and hides net <= 0', async () => {
  const env = makeEnv();
  const subA = sampleVote({
    provider: 'subdl',
    fileId: 'sub-a',
    downloadUrl: 'https://subdl.com/dl/a.zip',
    name: 'Sub A (desincronizado)',
    offsetSec: 0
  });
  const subB = sampleVote({
    provider: 'jimaku',
    fileId: 'sub-b',
    downloadUrl: 'https://jimaku.cc/dl/b.ass',
    name: 'Sub B (bueno)',
    offsetSec: -0.4
  });

  // Sub A gets 2 upvotes, Sub B gets 1 upvote -> Sub A leads initially
  await worker.fetch(jsonRequest('/v1/votes', { method: 'POST', body: subA, ip: '198.51.100.10' }), env);
  await worker.fetch(jsonRequest('/v1/votes', { method: 'POST', body: subA, ip: '198.51.100.11' }), env);
  await worker.fetch(jsonRequest('/v1/votes', { method: 'POST', body: subB, ip: '198.51.100.12' }), env);

  const initialWinner = await (await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env)).json();
  assert.equal(initialWinner.fileId, 'sub-a');

  // Two voters downvote Sub A -> net score becomes 0 -> Sub B takes over
  await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: { ...subA, vote: -1 }, ip: '198.51.100.13' }),
    env
  );
  await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: { ...subA, vote: -1 }, ip: '198.51.100.14' }),
    env
  );

  const demotedWinner = await (await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env)).json();
  assert.equal(demotedWinner.fileId, 'sub-b');
  assert.equal(demotedWinner.votes, 1);

  // Downvoting Sub B leaves no positive submissions -> 404
  await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: { ...subB, vote: -1 }, ip: '198.51.100.15' }),
    env
  );
  const noneLeft = await worker.fetch(jsonRequest('/v1/episodes/G14U4207P'), env);
  assert.equal(noneLeft.status, 404);
});

test('POST /v1/votes rejects invalid inputs with honest 400 errors', async () => {
  const env = makeEnv();

  const invalidCases = [
    { label: 'malformed JSON', body: '{not-json' },
    { label: 'missing episodeId', body: sampleVote({ episodeId: '' }) },
    { label: 'missing provider', body: sampleVote({ provider: '' }) },
    { label: 'missing downloadUrl', body: sampleVote({ downloadUrl: null }) },
    { label: 'non-http downloadUrl', body: sampleVote({ downloadUrl: 'javascript:alert(1)' }) },
    { label: 'invalid vote 0', body: sampleVote({ vote: 0 }) },
    { label: 'invalid vote 2', body: sampleVote({ vote: 2 }) },
    { label: 'string vote', body: sampleVote({ vote: '1' }) },
    { label: 'string offsetSec', body: sampleVote({ offsetSec: '1.2' }) },
    { label: 'out-of-range offsetSec', body: sampleVote({ offsetSec: 99999 }) }
  ];

  for (const tc of invalidCases) {
    const res = await worker.fetch(
      jsonRequest('/v1/votes', { method: 'POST', body: tc.body, ip: '198.51.100.99' }),
      env
    );
    assert.equal(res.status, 400, `Expected 400 for ${tc.label}, got ${res.status}`);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
    const data = await res.json();
    assert.equal(data.error, 'invalid_input', `Expected invalid_input error for ${tc.label}`);
  }
});

test('POST /v1/votes enforces per-voter rate limit with 429', async () => {
  const env = makeEnv({ RATE_LIMIT_PER_MINUTE: '2' });

  const r1 = await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: sampleVote({ episodeId: 'EP1' }), ip: '198.51.100.77' }),
    env
  );
  const r2 = await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: sampleVote({ episodeId: 'EP2' }), ip: '198.51.100.77' }),
    env
  );
  const r3 = await worker.fetch(
    jsonRequest('/v1/votes', { method: 'POST', body: sampleVote({ episodeId: 'EP3' }), ip: '198.51.100.77' }),
    env
  );

  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r3.status, 429);
  assert.equal(r3.headers.get('Access-Control-Allow-Origin'), '*');
  const data = await r3.json();
  assert.equal(data.error, 'rate_limited');
});

test('GET /health returns 200 ok with CORS', async () => {
  const env = makeEnv();
  const res = await worker.fetch(jsonRequest('/health'), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  const data = await res.json();
  assert.equal(data.ok, true);
});

test('end-to-end compatibility with src/community-client.js', async () => {
  const { fetchCommunityMatch, submitCommunityVote } = await import('../../src/community-client.js');
  const env = makeEnv();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    req.headers.set('CF-Connecting-IP', '198.51.100.200');
    return worker.fetch(req, env);
  };

  try {
    const apiUrl = 'https://community.example.workers.dev';
    const empty = await fetchCommunityMatch(apiUrl, 'G99TEST01');
    assert.equal(empty, null);

    const voteRes = await submitCommunityVote(apiUrl, sampleVote({ episodeId: 'G99TEST01', offsetSec: -0.75 }));
    assert.equal(voteRes.ok, true);
    assert.equal(voteRes.status, 200);

    const match = await fetchCommunityMatch(apiUrl, 'G99TEST01');
    assert.deepEqual(match, {
      provider: 'jimaku',
      name: '[AnimeFanSub] Episodio 01 (ES-LA).ass',
      author: 'AnimeFanSub',
      downloadUrl: 'https://jimaku.cc/entry/1/download/ep01.ass',
      fileId: 'file-101',
      offsetSec: -0.75,
      votes: 1
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

async function sha256Prefix4(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 4);
}

test('track_type supports fandub alongside default fansub and validates input', async () => {
  const env = makeEnv();

  // Default submission (no trackType) defaults to 'fansub'
  const fansubPost = await worker.fetch(
    jsonRequest('/v1/votes', {
      method: 'POST',
      body: sampleVote({ episodeId: 'EP_TRACK1', fileId: 'fs-1' }),
      ip: '198.51.100.30'
    }),
    env
  );
  assert.equal(fansubPost.status, 200);

  // Fandub submission on the same episode
  const fandubPost = await worker.fetch(
    jsonRequest('/v1/votes', {
      method: 'POST',
      body: sampleVote({
        episodeId: 'EP_TRACK1',
        trackType: 'fandub',
        provider: 'community-audio',
        fileId: 'fd-1',
        downloadUrl: 'https://cdn.example.com/fandub/ep01.opus',
        name: 'Fandub ES-LA (Estudio Fan)',
        author: 'EstudioFan',
        offsetSec: 0.35
      }),
      ip: '198.51.100.31'
    }),
    env
  );
  assert.equal(fandubPost.status, 200);

  const fandubRes = await worker.fetch(
    jsonRequest('/v1/episodes/EP_TRACK1?trackType=fandub'),
    env
  );
  assert.equal(fandubRes.status, 200);
  const fandub = await fandubRes.json();
  assert.equal(fandub.trackType, 'fandub');
  assert.equal(fandub.fileId, 'fd-1');
  assert.equal(fandub.offsetSec, 0.35);

  const fansubRes = await worker.fetch(
    jsonRequest('/v1/episodes/EP_TRACK1?trackType=fansub'),
    env
  );
  assert.equal(fansubRes.status, 200);
  const fansub = await fansubRes.json();
  assert.equal(fansub.trackType, 'fansub');
  assert.equal(fansub.fileId, 'fs-1');

  // Invalid trackType returns 400
  const badPost = await worker.fetch(
    jsonRequest('/v1/votes', {
      method: 'POST',
      body: sampleVote({ trackType: 'dub-invalid' }),
      ip: '198.51.100.32'
    }),
    env
  );
  assert.equal(badPost.status, 400);

  const badGet = await worker.fetch(
    jsonRequest('/v1/episodes/EP_TRACK1?trackType=invalid'),
    env
  );
  assert.equal(badGet.status, 400);
});

test('videoDuration detects >2.0s mismatch and prefers matching entries when available', async () => {
  const env = makeEnv();

  // Entry A: 2 upvotes, stored videoDuration = 1400.0s (e.g. TV cut)
  const cutA = sampleVote({
    episodeId: 'EP_DUR1',
    fileId: 'cut-a',
    downloadUrl: 'https://jimaku.cc/dl/cut-a.ass',
    videoDuration: 1400.0
  });
  await worker.fetch(jsonRequest('/v1/votes', { method: 'POST', body: cutA, ip: '198.51.100.40' }), env);
  await worker.fetch(jsonRequest('/v1/votes', { method: 'POST', body: cutA, ip: '198.51.100.41' }), env);

  // Within 2.0s tolerance -> durationMismatch: false
  const withinTol = await (
    await worker.fetch(jsonRequest('/v1/episodes/EP_DUR1?videoDuration=1401.8'), env)
  ).json();
  assert.equal(withinTol.fileId, 'cut-a');
  assert.equal(withinTol.videoDuration, 1400.0);
  assert.equal(withinTol.durationMismatch, false);

  // > 2.0s difference with no matching alternative -> returns best entry flagged durationMismatch: true
  const onlyMismatched = await (
    await worker.fetch(jsonRequest('/v1/episodes/EP_DUR1?videoDuration=1425.0'), env)
  ).json();
  assert.equal(onlyMismatched.fileId, 'cut-a');
  assert.equal(onlyMismatched.durationMismatch, true);

  // Add Entry B (1 upvote) matching 1425.0s -> mismatched Entry A is excluded in favor of Entry B
  const cutB = sampleVote({
    episodeId: 'EP_DUR1',
    fileId: 'cut-b',
    downloadUrl: 'https://jimaku.cc/dl/cut-b.ass',
    videoDuration: 1424.5
  });
  await worker.fetch(jsonRequest('/v1/votes', { method: 'POST', body: cutB, ip: '198.51.100.42' }), env);

  const matched = await (
    await worker.fetch(jsonRequest('/v1/episodes/EP_DUR1?videoDuration=1425.0'), env)
  ).json();
  assert.equal(matched.fileId, 'cut-b');
  assert.equal(matched.videoDuration, 1424.5);
  assert.equal(matched.durationMismatch, false);

  // Invalid videoDuration in POST or GET returns 400
  const badPost = await worker.fetch(
    jsonRequest('/v1/votes', {
      method: 'POST',
      body: sampleVote({ videoDuration: -10 }),
      ip: '198.51.100.43'
    }),
    env
  );
  assert.equal(badPost.status, 400);

  const badGet = await worker.fetch(
    jsonRequest('/v1/episodes/EP_DUR1?videoDuration=notanumber'),
    env
  );
  assert.equal(badGet.status, 400);
});

test('GET /v1/episodes/prefix/:hex4 returns k-anonymous summaries with Cache-Control', async () => {
  const env = makeEnv();
  const epId = 'G14U4207P';
  const hex4 = await sha256Prefix4(epId);

  // Empty prefix returns 200 with empty list and Cache-Control header
  const emptyRes = await worker.fetch(jsonRequest(`/v1/episodes/prefix/${hex4}`), env);
  assert.equal(emptyRes.status, 200);
  assert.equal(emptyRes.headers.get('Cache-Control'), 'public, max-age=120');
  assert.equal(emptyRes.headers.get('Access-Control-Allow-Origin'), '*');
  const emptyData = await emptyRes.json();
  assert.deepEqual(emptyData, { prefix: hex4, episodes: [] });

  // Add a fansub and a fandub for the episode
  await worker.fetch(
    jsonRequest('/v1/votes', {
      method: 'POST',
      body: sampleVote({ episodeId: epId, offsetSec: 1.5, videoDuration: 1420 }),
      ip: '198.51.100.50'
    }),
    env
  );
  await worker.fetch(
    jsonRequest('/v1/votes', {
      method: 'POST',
      body: sampleVote({
        episodeId: epId,
        trackType: 'fandub',
        provider: 'community-audio',
        fileId: 'fd-pref',
        downloadUrl: 'https://cdn.example.com/fandub/pref.mp3',
        offsetSec: -0.25,
        videoDuration: 1420
      }),
      ip: '198.51.100.51'
    }),
    env
  );

  const res = await worker.fetch(jsonRequest(`/v1/episodes/prefix/${hex4}`), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=120');
  const data = await res.json();
  assert.equal(data.prefix, hex4);
  assert.equal(data.episodes.length, 2);

  const fansubEntry = data.episodes.find((e) => e.trackType === 'fansub');
  const fandubEntry = data.episodes.find((e) => e.trackType === 'fandub');
  assert.equal(fansubEntry.episodeId, epId);
  assert.equal(fansubEntry.offsetSec, 1.5);
  assert.equal(fansubEntry.videoDuration, 1420);
  assert.equal(fandubEntry.fileId, 'fd-pref');
  assert.equal(fandubEntry.offsetSec, -0.25);

  // Filter prefix lookup by trackType
  const filteredRes = await worker.fetch(
    jsonRequest(`/v1/episodes/prefix/${hex4}?trackType=fandub`),
    env
  );
  const filtered = await filteredRes.json();
  assert.equal(filtered.episodes.length, 1);
  assert.equal(filtered.episodes[0].trackType, 'fandub');

  // Invalid prefix rejected with 400
  for (const bad of ['abc', 'abcde', 'ABCD', 'zzzz']) {
    const badRes = await worker.fetch(jsonRequest(`/v1/episodes/prefix/${bad}`), env);
    assert.equal(badRes.status, 400, `Expected 400 for prefix ${bad}`);
  }
});

test('GET /v1/search aggregates community D1 matches with upstream providers by language', async () => {
  const mockFetch = async (urlStr) => {
    if (urlStr.includes('v3-cinemeta.strem.io')) {
      return new Response(JSON.stringify({ metas: [{ id: 'tt2560140', name: 'Attack on Titan' }] }), { status: 200 });
    }
    if (urlStr.includes('opensubtitles-v3.strem.io')) {
      return new Response(
        JSON.stringify({
          subtitles: [
            { id: '1', lang: 'spa', url: 'https://subs5.strem.io/1', subtitleFileName: 'AoT.S01E01.spa.srt', releaseGroup: 'gg', season: 1, episode: 1, g: 5 },
            { id: '2', lang: 'eng', url: 'https://subs5.strem.io/2', subtitleFileName: 'AoT.S01E01.eng.srt', releaseGroup: 'HorribleSubs', season: 1, episode: 1, g: 10 }
          ]
        }),
        { status: 200 }
      );
    }
    return new Response('not found', { status: 404 });
  };

  const env = makeEnv({ FETCH: mockFetch });
  await worker.fetch(
    jsonRequest('/v1/votes', {
      method: 'POST',
      body: sampleVote({ episodeId: 'AOT_E1', offsetSec: 1.5, downloadUrl: 'https://dl.subdl.com/aot-1.zip', name: 'Curated AoT E1' }),
      ip: '198.51.100.50'
    }),
    env
  );

  const res = await worker.fetch(
    jsonRequest('/v1/search?q=Attack+on+Titan&s=1&e=1&lang=es&episodeId=AOT_E1'),
    env
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.subtitles.length, 2);
  assert.equal(data.subtitles[0].communityVerified, true);
  assert.equal(data.subtitles[0].offsetSec, 1.5);
  assert.equal(data.subtitles[1].provider, 'opensubtitles-v3');
  assert.equal(data.subtitles[1].language, 'spa');
});
