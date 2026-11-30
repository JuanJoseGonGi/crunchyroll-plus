// Unit tests for the pure parts of the local Subdivx cache.
import { strict as assert } from 'node:assert';
import { isFresh, normalizeKeyPart, searchCacheKey } from '../src/subdivx-cache.js';

function testNormalize() {
  assert.equal(normalizeKeyPart('  Sousou   no FRIEREN '), 'sousou no frieren');
  assert.equal(normalizeKeyPart(null), '');
  assert.equal(normalizeKeyPart(42), '42');
}

function testKeys() {
  assert.equal(
    searchCacheKey({ query: 'Sousou no Frieren', season: 1, episode: 2 }),
    'subdivx:cache:search:sousou no frieren:1:2'
  );
  assert.equal(searchCacheKey({ query: 'X', season: null, episode: null }), 'subdivx:cache:search:x::');
  assert.notEqual(
    searchCacheKey({ query: 'x', season: 1, episode: 2 }),
    searchCacheKey({ query: 'x', season: 1, episode: 3 })
  );
  assert.ok(searchCacheKey({ query: 'x', season: 1, episode: 1 }).startsWith('subdivx:cache:'));
}

function testFreshness() {
  const now = 1_000_000;
  assert.equal(isFresh({ expiresAt: now + 1 }, now), true);
  assert.equal(isFresh({ expiresAt: now }, now), false);
  assert.equal(isFresh({ expiresAt: now - 1 }, now), false);
  assert.equal(isFresh(null, now), false);
  assert.equal(isFresh({}, now), false);
}

function run() {
  testNormalize();
  console.log('PASS: cache key normalization');
  testKeys();
  console.log('PASS: cache keys');
  testFreshness();
  console.log('PASS: cache freshness');
}

run();
