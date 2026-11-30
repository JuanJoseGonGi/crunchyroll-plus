import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BoundedTtlCache,
  extractGlossaryFromMedia,
  fetchAnimeGlossary,
  buildGlossaryRegex,
  protectGlossaryTerms,
  restoreGlossaryTerms,
  buildSlidingWindows,
  translateWithContextWindow
} from '../src/context-translator.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('extractGlossaryFromMedia extracts deduplicated longest-first character names and skips stop terms', () => {
  const media = {
    id: 154587,
    title: { romaji: 'Sousou no Frieren', english: "Frieren: Beyond Journey's End" },
    characters: {
      nodes: [
        { name: { full: 'Frieren', first: 'Frieren', last: null, alternative: ['Frieren the Slayer'] } },
        { name: { full: 'Fern', first: 'Fern', last: null, alternative: [] } },
        { name: { full: 'Stark', first: 'Stark', last: null, alternative: ['Hero'] } },
        { name: { full: 'Sadao Maou', first: 'Sadao', last: 'Maou', alternative: ['Demon King', 'King'] } }
      ]
    }
  };

  const glossary = extractGlossaryFromMedia(media);
  assert.equal(glossary.anilistId, 154587);
  assert.equal(glossary.title, "Frieren: Beyond Journey's End");
  assert.ok(glossary.terms.includes('Frieren the Slayer'));
  assert.ok(glossary.terms.includes('Sadao Maou'));
  assert.ok(glossary.terms.includes('Frieren'));
  assert.ok(glossary.terms.includes('Fern'));
  assert.ok(glossary.terms.includes('Stark'));
  // Common single-word stop terms must be excluded
  assert.ok(!glossary.terms.includes('Hero'));
  assert.ok(!glossary.terms.includes('King'));
  // Sorted longest-first so multi-word names match before single words
  assert.ok(glossary.terms.indexOf('Sadao Maou') < glossary.terms.indexOf('Sadao'));
  assert.ok(glossary.terms.indexOf('Frieren the Slayer') < glossary.terms.indexOf('Frieren'));
});

test('protectGlossaryTerms and restoreGlossaryTerms preserve names and Japanese honorifics', () => {
  const regex = buildGlossaryRegex(['Sadao Maou', 'Frieren', 'Fern', 'Stark']);
  const line = 'Frieren-sama told Fern-chan that Sadao Maou and Stark-kun are waiting.';
  const { text: protectedText, placeholders } = protectGlossaryTerms(line, regex);

  assert.equal(placeholders.length, 4);
  assert.deepEqual(placeholders, ['Frieren-sama', 'Fern-chan', 'Sadao Maou', 'Stark-kun']);
  assert.ok(!protectedText.includes('Frieren'));
  assert.ok(!protectedText.includes('Fern'));
  assert.ok(protectedText.includes('⟦G0⟧'));

  // Simulate translator adding spaces around brackets
  const translated = '⟦ G0 ⟧ le dijo a ⟦G1⟧ que ⟦G2⟧ y ⟦ G3 ⟧ están esperando.';
  const restored = restoreGlossaryTerms(translated, placeholders);
  assert.equal(
    restored,
    'Frieren-sama le dijo a Fern-chan que Sadao Maou y Stark-kun están esperando.'
  );
});

test('buildSlidingWindows creates overlapping context windows without mutating chunks', () => {
  const cues = ['Line 1', 'Line 2', 'Line 3', 'Line 4', 'Line 5'];
  const windows = buildSlidingWindows(cues, {
    windowSize: 2,
    overlapSize: 2,
    previousContext: ['Prev A', 'Prev B']
  });

  assert.equal(windows.length, 3);
  assert.deepEqual(windows[0].chunk, ['Line 1', 'Line 2']);
  assert.deepEqual(windows[0].contextLines, ['Prev A', 'Prev B']);
  assert.deepEqual(windows[1].chunk, ['Line 3', 'Line 4']);
  assert.deepEqual(windows[1].contextLines, ['Line 1', 'Line 2']);
  assert.deepEqual(windows[2].chunk, ['Line 5']);
  assert.deepEqual(windows[2].contextLines, ['Line 3', 'Line 4']);
});

test('translateWithContextWindow protects names across windows and never leaks context lines or markers', async () => {
  const seenCalls = [];
  const cues = [
    'Frieren-sama, wake up!',
    'Stark is already outside.',
    'Fern made breakfast for us.'
  ];

  const { translations, usedGlossary, windowCount } = await translateWithContextWindow(cues, {
    previousContext: ['It is morning already.'],
    glossaryTerms: ['Frieren', 'Stark', 'Fern'],
    windowSize: 2,
    overlapSize: 1,
    engine: 'google',
    translateChunkFn: async (chunkTexts, { contextLines }) => {
      seenCalls.push({ chunkTexts, contextLines });
      // Simulate Google Translate prepending context + returning only chunk translations
      // with a stray marker that must be stripped defensively
      return chunkTexts.map((line) => `ES(${line}) ⟦CRSEP⟧`);
    }
  });

  assert.equal(usedGlossary, true);
  assert.equal(windowCount, 2);
  assert.equal(seenCalls.length, 2);
  // First window receives previousContext; second window receives overlapping cue from first window (protected)
  assert.deepEqual(seenCalls[0].contextLines, ['It is morning already.']);
  assert.equal(seenCalls[1].contextLines.length, 1);
  assert.ok(seenCalls[1].contextLines[0].includes('⟦G0⟧'));

  // Final translations restore character names + honorifics and strip stray context markers
  assert.equal(translations.length, 3);
  assert.equal(translations[0], 'ES(Frieren-sama, wake up!)');
  assert.equal(translations[1], 'ES(Stark is already outside.)');
  assert.equal(translations[2], 'ES(Fern made breakfast for us.)');
  for (const line of translations) {
    assert.ok(!line.includes('⟦CRSEP⟧'));
    assert.ok(!line.includes('⟦G'));
    assert.ok(!line.includes('It is morning already.'));
  }
});

test('BoundedTtlCache enforces LRU eviction and TTL expiration', () => {
  let clock = 1000;
  const cache = new BoundedTtlCache({ maxEntries: 2, ttlMs: 500, now: () => clock });

  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.size, 2);

  // Touch 'a' so 'b' becomes least-recently-used
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3);
  assert.equal(cache.size, 2);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);

  // Advance clock past TTL
  clock += 600;
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('c'), undefined);
  assert.equal(cache.size, 0);
});

test('fetchAnimeGlossary caches AniList results and falls back cleanly to null on network/HTTP failure', async () => {
  const cache = new BoundedTtlCache({ maxEntries: 10, ttlMs: 60_000 });
  let fetchCalls = 0;

  const okFetch = async (_url, opts) => {
    fetchCalls++;
    const body = JSON.parse(opts.body);
    assert.ok(body.query.includes('characters(sort: ROLE, perPage: 25)'));
    return {
      ok: true,
      json: async () => ({
        data: {
          Media: {
            id: 15809,
            title: { romaji: 'Hataraku Maou-sama!', english: 'The Devil is a Part-Timer!' },
            characters: {
              nodes: [
                { name: { full: 'Sadao Maou', first: 'Sadao', last: 'Maou', alternative: [] } },
                { name: { full: 'Emi Yusa', first: 'Emi', last: 'Yusa', alternative: ['Emilia'] } }
              ]
            }
          }
        }
      })
    };
  };

  const g1 = await fetchAnimeGlossary({ seriesTitle: 'The Devil is a Part-Timer!', fetchImpl: okFetch, cache });
  assert.equal(g1.anilistId, 15809);
  assert.ok(g1.terms.includes('Sadao Maou'));
  assert.ok(g1.terms.includes('Emilia'));
  assert.equal(fetchCalls, 1);

  // Second call by title or by resolved anilistId hits cache without fetching
  const g2 = await fetchAnimeGlossary({ seriesTitle: 'The Devil is a Part-Timer!', fetchImpl: okFetch, cache });
  const g3 = await fetchAnimeGlossary({ anilistId: 15809, fetchImpl: okFetch, cache });
  assert.equal(g2, g1);
  assert.equal(g3, g1);
  assert.equal(fetchCalls, 1);

  // Failure fallback: rejected fetch returns null without throwing
  const failFetch = async () => {
    throw new Error('Network down');
  };
  const failed = await fetchAnimeGlossary({ seriesTitle: 'Unknown Anime', fetchImpl: failFetch, cache });
  assert.equal(failed, null);

  // Non-OK HTTP status returns null without throwing
  const http500Fetch = async () => ({ ok: false, status: 500 });
  const failed500 = await fetchAnimeGlossary({ anilistId: 999999, fetchImpl: http500Fetch, cache });
  assert.equal(failed500, null);
});

test('EN and ES locale files maintain exact key parity', () => {
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales/en/messages.json'), 'utf8'));
  const es = JSON.parse(fs.readFileSync(path.join(ROOT, '_locales/es/messages.json'), 'utf8'));
  const enKeys = Object.keys(en).sort();
  const esKeys = Object.keys(es).sort();
  assert.deepEqual(enKeys, esKeys);
});
