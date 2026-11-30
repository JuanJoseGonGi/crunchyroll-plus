// Node tests for cross-database anime ID mapping (Fribb lookup, 7-day cache TTL,
// offline fallback, and AniList -> IMDb resolution wired into background.js).

import assert from 'node:assert/strict';
import {
  CACHE_KEY,
  CACHE_TTL_MS,
  FRIBB_LIST_URL,
  buildAniListIdMap,
  resetAnimeIdMapCache,
  resolveIdsFromAniList
} from '../src/anime-id-map.js';

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(keys) {
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: store.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) {
          if (store.has(k)) out[k] = store.get(k);
        }
        return out;
      }
      return Object.fromEntries(store.entries());
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) {
        store.set(k, v);
      }
    }
  };
}

const SAMPLE_FRIBB = [
  {
    anilist_id: 21,
    imdb_id: 'tt0388629',
    themoviedb_id: 37854,
    anidb_id: 69,
    mal_id: 21
  },
  {
    anilist_id: 16498,
    imdb_id: 'tt2560140',
    themoviedb_id: 1429,
    anidb_id: 9541,
    mal_id: 16498
  },
  {
    anilist_id: 999999,
    imdb_id: 'not-an-imdb-id',
    themoviedb_id: null,
    anidb_id: 12345,
    mal_id: null
  },
  {
    // Entry without anilist_id should be ignored
    imdb_id: 'tt0000001',
    mal_id: 1
  },
  {
    // Entry with no mapped IDs should be ignored
    anilist_id: 777777
  }
];

async function testBuildAniListIdMap() {
  const map = buildAniListIdMap(SAMPLE_FRIBB);
  assert.equal(map.size, 3);
  assert.deepEqual(map.get(21), {
    imdb_id: 'tt0388629',
    themoviedb_id: 37854,
    anidb_id: 69,
    mal_id: 21
  });
  assert.deepEqual(map.get(999999), {
    imdb_id: null,
    themoviedb_id: null,
    anidb_id: 12345,
    mal_id: null
  });
  assert.equal(map.has(777777), false);
}

async function testFribbLookupAndCacheTtl() {
  resetAnimeIdMapCache();
  const storage = createMemoryStorage();
  let currentTime = 1_700_000_000_000;
  let fetchCount = 0;
  let remotePayload = SAMPLE_FRIBB;

  const mockFetch = async (url) => {
    assert.equal(url, FRIBB_LIST_URL);
    fetchCount++;
    return {
      ok: true,
      status: 200,
      async json() {
        return remotePayload;
      }
    };
  };

  const opts = { fetchImpl: mockFetch, storage, now: () => currentTime };

  // 1. Cold fetch populates memory and storage cache
  const onePiece = await resolveIdsFromAniList(21, opts);
  assert.equal(fetchCount, 1);
  assert.equal(onePiece.imdb_id, 'tt0388629');
  assert.equal(onePiece.themoviedb_id, 37854);
  assert.equal(onePiece.anidb_id, 69);
  assert.equal(onePiece.mal_id, 21);
  assert.ok(storage.store.has(CACHE_KEY));

  // 2. Subsequent lookup within 7-day TTL hits memory cache
  const aot = await resolveIdsFromAniList('16498', opts);
  assert.equal(fetchCount, 1);
  assert.equal(aot.imdb_id, 'tt2560140');

  // 3. Unknown / invalid IDs return null
  assert.equal(await resolveIdsFromAniList(123456789, opts), null);
  assert.equal(await resolveIdsFromAniList(null, opts), null);
  assert.equal(await resolveIdsFromAniList(-5, opts), null);

  // 4. Clearing memory cache still hydrates from storage within 7-day TTL
  resetAnimeIdMapCache();
  currentTime += CACHE_TTL_MS - 60_000;
  const fromStorage = await resolveIdsFromAniList(21, opts);
  assert.equal(fetchCount, 1);
  assert.equal(fromStorage.imdb_id, 'tt0388629');

  // 5. Advancing past 7-day TTL triggers a refresh
  currentTime += 120_000;
  remotePayload = [
    ...SAMPLE_FRIBB,
    { anilist_id: 154587, imdb_id: 'tt22248376', themoviedb_id: 209867, anidb_id: 17617, mal_id: 52991 }
  ];
  const frieren = await resolveIdsFromAniList(154587, opts);
  assert.equal(fetchCount, 2);
  assert.equal(frieren.imdb_id, 'tt22248376');

  // 6. Expired cache + offline network error gracefully serves stale cache
  resetAnimeIdMapCache();
  currentTime += CACHE_TTL_MS + 1000;
  const offlineOpts = {
    fetchImpl: async () => {
      throw new Error('Network offline');
    },
    storage,
    now: () => currentTime
  };
  const staleFrieren = await resolveIdsFromAniList(154587, offlineOpts);
  assert.equal(staleFrieren.imdb_id, 'tt22248376');

  // 7. Cold offline start with empty storage returns null without throwing
  resetAnimeIdMapCache();
  const coldOffline = await resolveIdsFromAniList(21, {
    fetchImpl: async () => ({ ok: false, status: 503 }),
    storage: createMemoryStorage(),
    now: () => currentTime
  });
  assert.equal(coldOffline, null);
}

async function testBackgroundAniListToImdbResolution() {
  resetAnimeIdMapCache();
  const storage = createMemoryStorage();
  const listeners = [];

  globalThis.chrome = {
    storage: { local: storage },
    tabs: { onRemoved: { addListener() {} } },
    runtime: {
      onInstalled: { addListener() {} },
      onMessage: {
        addListener(fn) {
          listeners.push(fn);
        }
      }
    }
  };

  const fetchedUrls = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (url, init) => {
    const href = String(url);
    fetchedUrls.push(href);

    if (href === 'https://graphql.anilist.co') {
      const body = JSON.parse(init.body);
      const q0 = body.variables?.q0 || '';
      if (/attack on titan/i.test(q0)) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              data: {
                m0: {
                  id: 16498,
                  averageScore: 84,
                  meanScore: 84,
                  popularity: 500000,
                  siteUrl: 'https://anilist.co/anime/16498',
                  title: { romaji: 'Shingeki no Kyojin', english: 'Attack on Titan' }
                }
              }
            };
          }
        };
      }
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            data: {
              m0: {
                id: 555555,
                averageScore: 75,
                meanScore: 75,
                popularity: 1000,
                siteUrl: 'https://anilist.co/anime/555555',
                title: { romaji: 'Fallback Show', english: 'Fallback Show' }
              }
            }
          };
        }
      };
    }

    if (href === FRIBB_LIST_URL) {
      return {
        ok: true,
        status: 200,
        async json() {
          return SAMPLE_FRIBB;
        }
      };
    }

    if (href.startsWith('https://opensubtitles-v3.strem.io/subtitles/series/')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            subtitles: [
              {
                id: 'sub-1',
                lang: 'spa',
                url: 'https://example.com/sub.srt',
                subtitleFileName: 'Attack.on.Titan.S01E05.es.srt',
                season: 1,
                episode: 5,
                g: 42
              }
            ]
          };
        }
      };
    }

    if (href.startsWith('https://v3-cinemeta.strem.io/')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            metas: [{ id: 'tt9999999', name: 'Fallback Show' }]
          };
        }
      };
    }

    if (href.startsWith('https://api.gestdown.info/')) {
      return { ok: true, status: 200, async json() { return { shows: [] }; } };
    }

    throw new Error(`Unexpected fetch URL: ${href}`);
  };

  try {
    await import('../src/background.js');
    assert.equal(listeners.length, 1);
    const onMessage = listeners[0];

    const sendMsg = (msg) =>
      new Promise((resolve) => {
        onMessage(msg, {}, resolve);
      });

    // Exact AniList -> Fribb -> IMDb match should bypass Cinemeta fuzzy search
    const res1 = await sendMsg({
      type: 'SEARCH_FANSUBS',
      query: 'Attack on Titan',
      season: 1,
      episode: 5
    });

    assert.equal(res1.ok, true);
    assert.equal(res1.resolvedIds?.imdb_id, 'tt2560140');
    assert.equal(res1.subtitles.length, 1);
    assert.ok(
      fetchedUrls.includes('https://opensubtitles-v3.strem.io/subtitles/series/tt2560140:1:5.json'),
      'Expected exact IMDb ID tt2560140 in OpenSubtitles request'
    );
    assert.equal(
      fetchedUrls.some((u) => u.startsWith('https://v3-cinemeta.strem.io/')),
      false,
      'Should not call Cinemeta when Fribb provides exact IMDb ID'
    );

    // Unknown AniList ID should gracefully fall back to Cinemeta fuzzy search
    fetchedUrls.length = 0;
    const res2 = await sendMsg({
      type: 'SEARCH_FANSUBS',
      query: 'Fallback Show',
      season: 1,
      episode: 5
    });

    assert.equal(res2.ok, true);
    assert.equal(res2.resolvedIds, null);
    assert.ok(
      fetchedUrls.some((u) => u.startsWith('https://v3-cinemeta.strem.io/')),
      'Expected Cinemeta fallback when AniList ID is absent from Fribb map'
    );
    assert.ok(
      fetchedUrls.includes('https://opensubtitles-v3.strem.io/subtitles/series/tt9999999:1:5.json'),
      'Expected Cinemeta-resolved IMDb ID in OpenSubtitles request'
    );
  } finally {
    globalThis.fetch = origFetch;
  }
}

async function run() {
  await testBuildAniListIdMap();
  console.log('PASS: buildAniListIdMap');

  await testFribbLookupAndCacheTtl();
  console.log('PASS: Fribb lookup, 7-day cache TTL, and offline fallback');

  await testBackgroundAniListToImdbResolution();
  console.log('PASS: background.js AniList -> IMDb resolution & Cinemeta fallback');

  console.log('All id-map tests passed.');
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
