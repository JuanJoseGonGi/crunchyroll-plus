// Unit tests for the pure Subdivx protocol helpers (no network, no DOM).
import { strict as assert } from 'node:assert';
import {
  buildSearchBody,
  isChallengeHtml,
  mapSearchItems,
  parseVersionFromHtml,
  rankItems,
  scoreItem,
  extractSeasonEpisode
} from '../src/subdivx-protocol.js';

const HOME = '<script src="/inc/index-min.js?v=4.62"></script>';

function testVersion() {
  assert.equal(parseVersionFromHtml(HOME), '462');
  assert.equal(parseVersionFromHtml('<link href="/sdx-min.css?v=5.1">'), '51');
  assert.equal(parseVersionFromHtml('<html></html>'), '');
}

function testChallenge() {
  assert.equal(isChallengeHtml('<title>Just a moment...</title>'), true);
  assert.equal(isChallengeHtml('verificación de seguridad'), true);
  assert.equal(isChallengeHtml('Security Verification'), true);
  assert.equal(isChallengeHtml(HOME), false);
}

function testBody() {
  const body = buildSearchBody({ version: '462', query: 'Sousou no Frieren', token: 'abc' });
  const params = new URLSearchParams(body);
  assert.equal(params.get('tabla'), 'resultados');
  assert.equal(params.get('filtros'), '');
  assert.equal(params.get('buscar462'), 'Sousou no Frieren');
  assert.equal(params.get('token'), 'abc');
}

function testMapping() {
  const [item] = mapSearchItems([
    {
      id: 687407,
      titulo: '<b>Sousou no Frieren S01</b>',
      descripcion: 'Subtítulos para los 28 capítulos',
      descargas: '1111',
      nick: 'Nanao',
      formato: 'SubRip',
      pack: 0
    }
  ]);
  assert.equal(item.id, 687407);
  assert.equal(item.title, 'Sousou no Frieren S01');
  assert.equal(item.downloads, 1111);
  assert.equal(item.uploader, 'Nanao');
  assert.equal(item.season, 1);
  assert.equal(item.episode, null);
  assert.equal(item.isPack, true);
  assert.equal(mapSearchItems(null).length, 0);
}

function testSeasonEpisode() {
  assert.deepEqual(extractSeasonEpisode('Show S01E02'), { season: 1, episode: 2 });
  assert.deepEqual(extractSeasonEpisode('Show 1x02'), { season: 1, episode: 2 });
  assert.deepEqual(extractSeasonEpisode('Show Cap 5'), { season: null, episode: 5 });
  assert.deepEqual(extractSeasonEpisode('Show'), { season: null, episode: null });
}

function testScoreAndRank() {
  const exact = { title: 'Show S01E02', description: '', downloads: 10, comments: 0 };
  const pack = { title: 'Show S01', description: '28 capítulos', downloads: 500, comments: 0 };
  assert.ok(scoreItem(exact, 1, 2, 'Show') > scoreItem(pack, 1, 2, 'Show'));
  const ranked = rankItems([pack, exact], 1, 2, 'Show');
  assert.equal(ranked[0].title, 'Show S01E02');
}

function run() {
  testVersion();
  console.log('PASS: version suffix');
  testChallenge();
  console.log('PASS: challenge detection');
  testBody();
  console.log('PASS: search body');
  testMapping();
  console.log('PASS: aaData mapping');
  testSeasonEpisode();
  console.log('PASS: season/episode parsing');
  testScoreAndRank();
  console.log('PASS: scoring and ranking');
}

run();
