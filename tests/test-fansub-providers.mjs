// Node tests for the pure fansub-provider helpers: AnimeTosho metadata parsing
// and the Subdivx bridge client mapping. No network and no chrome APIs.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  fetchAnimeToshoMetadata,
  normalizeMetadataTitle,
  parseAnimeToshoSearchHtml,
  pickAnimeToshoSeries,
  resetAnimeToshoMetadataCache
} from '../src/animetosho-metadata.js';
import {
  bridgeAuthHeaders,
  bridgeBaseUrl,
  buildSubdivxQueries,
  buildSubdivxSeriesKey,
  buildSubdivxTitles,
  isSubdivxConfigured,
  mapSubdivxItem,
  normalizeSubdivxDownload,
  subdivxCacheKey
} from '../src/subdivx-bridge.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURE = fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'animetosho-frieren.html'), 'utf8');

function testParseFixture() {
  const parsed = parseAnimeToshoSearchHtml(FIXTURE);
  assert.ok(parsed.entries.length >= 3, 'expected several release entries');
  const frieren = parsed.series.find((item) => item.anidbId === 18886);
  assert.ok(frieren, 'expected AniDB 18886 in the fixture');
  assert.equal(frieren.slug, 'sousou-no-frieren-2026');
  assert.match(frieren.name, /Sousou no Frieren/i);

  const firstEntry = parsed.entries[0];
  assert.ok(firstEntry.title.includes('Frieren'), 'entry title should be decoded');
  assert.equal(firstEntry.series?.anidbId, 18886);
}

function testPickSeries() {
  const parsed = parseAnimeToshoSearchHtml(FIXTURE);

  const byEnglish = pickAnimeToshoSeries(parsed, 'Frieren');
  assert.equal(byEnglish?.anidbId, 18886);
  assert.match(byEnglish.matchedTitle || '', /Frieren/i);

  const byRomaji = pickAnimeToshoSeries(parsed, 'Sousou no Frieren');
  assert.equal(byRomaji?.anidbId, 18886);

  const unrelated = pickAnimeToshoSeries(parsed, 'ZZZ Not An Anime');
  assert.ok(unrelated, 'fallback should still return a series for a live page');
  assert.equal(unrelated.anidbId, 18886);
}

async function testFetchAndCache() {
  resetAnimeToshoMetadataCache();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return {
      ok: true,
      async text() {
        return FIXTURE;
      }
    };
  };

  const first = await fetchAnimeToshoMetadata('Frieren', { fetchImpl, now: 1000 });
  assert.equal(first?.anidbId, 18886);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /animetosho\.org\/search\?q=Frieren/);

  const second = await fetchAnimeToshoMetadata('Frieren', { fetchImpl, now: 2000 });
  assert.deepEqual(second, first);
  assert.equal(calls.length, 1, 'second call should hit the in-memory cache');

  const afterTtl = await fetchAnimeToshoMetadata('Frieren', { fetchImpl, now: 1000 + 60 * 60 * 1000 + 1 });
  assert.equal(afterTtl?.anidbId, 18886);
  assert.equal(calls.length, 2, 'expired cache should refetch');
  resetAnimeToshoMetadataCache();
}

function testNormalizeMetadataTitle() {
  assert.equal(normalizeMetadataTitle("Frieren: Beyond Journey's End"), 'frieren beyond journey s end');
  assert.equal(normalizeMetadataTitle('Sousou no Frieren (2026)'), 'sousou no frieren 2026');
}

function testSubdivxQueries() {
  assert.deepEqual(buildSubdivxQueries('Sousou no Frieren', 1, 1), [
    'Sousou no Frieren S01E01',
    'Sousou no Frieren 1x01',
    'Sousou no Frieren S01',
    'Sousou no Frieren'
  ]);
  assert.deepEqual(buildSubdivxQueries('Sousou.no.Frieren', null, null), ['Sousou no Frieren']);
  assert.deepEqual(buildSubdivxQueries('   ', 1, 1), []);
}

function testSubdivxTitles() {
  assert.deepEqual(buildSubdivxTitles('Frieren', 'Sousou no Frieren', null), ['Frieren', 'Sousou no Frieren']);
  assert.deepEqual(buildSubdivxTitles('Frieren', 'frieren', '  FRIEREN  '), ['Frieren']);
  assert.deepEqual(buildSubdivxTitles('  Frieren..  ', '', undefined), ['Frieren']);
  assert.deepEqual(buildSubdivxTitles('a', 'b', 'c', 'd', 'e'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(buildSubdivxTitles(null, '', '   '), []);
}

function testSubdivxSeriesKey() {
  assert.equal(buildSubdivxSeriesKey(18886, 'tt1234567'), 'anilist:18886');
  assert.equal(buildSubdivxSeriesKey(null, 'tt1234567'), 'imdb:tt1234567');
  assert.equal(buildSubdivxSeriesKey(0, '  tt1234567  '), 'imdb:tt1234567');
  assert.equal(buildSubdivxSeriesKey(null, null), null);
  assert.equal(buildSubdivxSeriesKey('', '   '), null);
  // AniDB survives an AniList outage; IMDb ids are strings, not sentinel 0.
  assert.equal(buildSubdivxSeriesKey(null, null, 18886), 'anidb:18886');
  assert.equal(buildSubdivxSeriesKey(18886, 'tt1', 18886), 'anilist:18886');
  assert.equal(buildSubdivxSeriesKey(null, '0', '0'), null);
  assert.equal(buildSubdivxSeriesKey(null, 'tt9', 0), 'imdb:tt9');
}

function testSubdivxMapping() {
  const item = mapSubdivxItem(
    {
      id: 687407,
      titulo: 'Sousou no Frieren S01',
      descripcion: 'Subtítulos para los 28 capítulos',
      descargas: 1095,
      nick: 'Nanao',
      pack: 0
    },
    'Sousou no Frieren',
    1,
    1
  );
  assert.equal(item.provider, 'subdivx');
  assert.equal(item.id, 'subdivx:687407');
  assert.equal(item.subdivxId, 687407);
  assert.equal(item.language, 'es');
  assert.equal(item.season, 1);
  assert.equal(item.episode, 1);
  assert.equal(item.downloads, 1095);
  assert.equal(item.author, 'Nanao');
  assert.equal(item.isPack, false);

  const pack = mapSubdivxItem(
    { id: 42, titulo: 'Frieren S01 [Pack]', pack: 1, season: 1 },
    'Frieren',
    1,
    3
  );
  assert.equal(pack.episode, null, 'a pack must not claim a single episode');
  assert.equal(pack.isPack, true);
  assert.equal(pack.requestedEpisode, 3, 'the requested episode survives for download');
  assert.equal(subdivxCacheKey(pack), 'subdivx:42:1:3');

  assert.equal(mapSubdivxItem(null), null);
  assert.equal(mapSubdivxItem({ titulo: 'no id' }), null);
}

function testSubdivxDownloadNormalization() {
  const srt = normalizeSubdivxDownload({
    ok: true,
    filename: 'Frieren - 01.srt',
    format: 'srt',
    text: '1\n00:00:01,000 --> 00:00:02,000\nHola\n',
    pickedBy: 'episode'
  });
  assert.equal(srt.format, 'vtt');
  assert.equal(srt.filename, 'Frieren - 01.srt');
  assert.equal(srt.pickedBy, 'episode');

  const ass = normalizeSubdivxDownload({ ok: true, filename: 'x.ass', format: 'ass', text: '[Script Info]\n' });
  assert.equal(ass.format, 'ass');

  assert.throws(() => normalizeSubdivxDownload({ ok: false, error: 'cloudflare_blocked' }), /cloudflare_blocked/);
  assert.throws(() => normalizeSubdivxDownload({ ok: true, text: '   ' }), /empty subtitle/);
}

function testBridgeSettingsHelpers() {
  assert.equal(isSubdivxConfigured({ subdivxBridgeUrl: 'http://127.0.0.1:8787' }), true);
  assert.equal(isSubdivxConfigured({ subdivxBridgeUrl: '   ' }), false);
  assert.equal(bridgeBaseUrl('https://subdivx.example.com///'), 'https://subdivx.example.com');
  assert.deepEqual(bridgeAuthHeaders('secret'), { Authorization: 'Bearer secret' });
  assert.deepEqual(bridgeAuthHeaders(''), {});
}

async function run() {
  testParseFixture();
  console.log('PASS: AnimeTosho fixture parser');

  testPickSeries();
  console.log('PASS: AnimeTosho series picker');

  await testFetchAndCache();
  console.log('PASS: AnimeTosho fetch + 1h cache');

  testNormalizeMetadataTitle();
  console.log('PASS: AnimeTosho title normalization');

  testSubdivxQueries();
  console.log('PASS: Subdivx query builder');

  testSubdivxTitles();
  console.log('PASS: Subdivx title candidates');

  testSubdivxSeriesKey();
  console.log('PASS: Subdivx series key');

  testSubdivxMapping();
  console.log('PASS: Subdivx item mapping');

  testSubdivxDownloadNormalization();
  console.log('PASS: Subdivx download normalization');

  testBridgeSettingsHelpers();
  console.log('PASS: Subdivx bridge settings helpers');

  console.log('All fansub-provider tests passed.');
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
