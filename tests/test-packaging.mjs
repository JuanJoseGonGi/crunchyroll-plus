// Tests for cross-browser packaging (Chrome MV3 + Firefox MV2) and
// the mechanical principles gate (scripts/check-principles.mjs).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildPackages } from '../scripts/build-packages.mjs';
import { collectManifestFiles, runPrinciplesCheck } from '../scripts/check-principles.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const FORBIDDEN_ZIP_PREFIXES = [
  'tests/',
  'docs/',
  'community-worker/',
  'tools/',
  'scripts/',
  '.git/',
  '.github/',
  'node_modules/',
  'package.json'
];

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function listZipEntries(zipPath) {
  const out = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function assertAllReferencedFilesExist(baseDir, manifest) {
  for (const rel of collectManifestFiles(manifest)) {
    const abs = path.join(baseDir, rel);
    assert.ok(fs.existsSync(abs) && fs.statSync(abs).isFile(), `Missing packaged file: ${rel}`);
  }
}

function testBuildScriptAndManifests() {
  execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'build-packages.mjs')], {
    cwd: ROOT_DIR,
    stdio: 'pipe'
  });

  const sourceMv3 = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));

  // --- Chrome MV3 ---
  const chromeDir = path.join(DIST_DIR, 'chrome-mv3');
  const chromeManifest = JSON.parse(fs.readFileSync(path.join(chromeDir, 'manifest.json'), 'utf8'));
  assert.equal(chromeManifest.manifest_version, 3);
  assert.equal(chromeManifest.action?.default_popup, 'src/popup.html');
  assert.equal(chromeManifest.background?.service_worker, 'src/background.js');
  assert.equal(chromeManifest.background?.type, 'module');
  assert.ok(Array.isArray(chromeManifest.host_permissions) && chromeManifest.host_permissions.length > 0);
  assert.ok(chromeManifest.content_scripts.some((cs) => cs.world === 'MAIN'));
  assertAllReferencedFilesExist(chromeDir, chromeManifest);

  // --- Firefox MV2 ---
  const firefoxDir = path.join(DIST_DIR, 'firefox-mv2');
  const firefoxManifest = JSON.parse(fs.readFileSync(path.join(firefoxDir, 'manifest.json'), 'utf8'));

  assert.equal(firefoxManifest.manifest_version, 2);
  assert.equal(firefoxManifest.action, undefined, 'MV2 must not have action');
  assert.equal(firefoxManifest.browser_action?.default_popup, 'src/popup.html');
  assert.equal(firefoxManifest.host_permissions, undefined, 'MV2 must not have host_permissions');
  assert.equal(firefoxManifest.optional_host_permissions, undefined, 'MV2 must not have optional_host_permissions');

  // Background page for ESM support
  assert.equal(firefoxManifest.background?.page, 'src/background-mv2.html');
  assert.equal(firefoxManifest.background?.service_worker, undefined);
  assert.equal(firefoxManifest.background?.type, undefined);
  const bgHtml = fs.readFileSync(path.join(firefoxDir, 'src', 'background-mv2.html'), 'utf8');
  assert.match(bgHtml, /<script\s+type="module"\s+src="background\.js"><\/script>/);

  // Merged permissions + optional_permissions
  for (const perm of [...sourceMv3.permissions, ...sourceMv3.host_permissions]) {
    assert.ok(firefoxManifest.permissions.includes(perm), `MV2 permissions missing ${perm}`);
  }
  for (const opt of sourceMv3.optional_host_permissions || []) {
    assert.ok(firefoxManifest.optional_permissions.includes(opt), `MV2 optional_permissions missing ${opt}`);
  }

  // Flattened web_accessible_resources
  assert.ok(Array.isArray(firefoxManifest.web_accessible_resources));
  for (const entry of firefoxManifest.web_accessible_resources) {
    assert.equal(typeof entry, 'string', 'MV2 web_accessible_resources entries must be strings');
  }
  assert.ok(firefoxManifest.web_accessible_resources.includes('src/injected-hook.js'));
  assert.ok(firefoxManifest.web_accessible_resources.includes('vendor/libass/subtitles-octopus-worker.wasm'));

  // Content scripts: no MV3-only `world`, MAIN-world loader present
  for (const cs of firefoxManifest.content_scripts) {
    assert.equal('world' in cs, false, 'MV2 content_scripts must not contain "world"');
  }
  const loaderEntry = firefoxManifest.content_scripts.find(
    (cs) => Array.isArray(cs.js) && cs.js.includes('src/mv2-main-world-loader.js')
  );
  assert.ok(loaderEntry, 'MV2 should wire src/mv2-main-world-loader.js');
  assert.equal(loaderEntry.run_at, 'document_start');
  const loaderSource = fs.readFileSync(path.join(firefoxDir, 'src', 'mv2-main-world-loader.js'), 'utf8');
  assert.ok(loaderSource.includes('src/injected-hook.js'));

  // Gecko settings
  assert.equal(
    firefoxManifest.browser_specific_settings?.gecko?.id,
    'crunchyroll-plus@juanjosegongi.github.io'
  );
  assert.ok(
    typeof firefoxManifest.browser_specific_settings?.gecko?.strict_min_version === 'string' &&
      firefoxManifest.browser_specific_settings.gecko.strict_min_version.length > 0
  );

  assertAllReferencedFilesExist(firefoxDir, firefoxManifest);
  console.log('PASS: Chrome MV3 and Firefox MV2 manifest transformations');
}

function testZipArchivesAndReproducibility() {
  const chromeZip = path.join(DIST_DIR, 'crunchyroll-plus-chrome-mv3.zip');
  const firefoxZip = path.join(DIST_DIR, 'crunchyroll-plus-firefox-mv2.zip');

  for (const [label, zipPath, extraExpected] of [
    ['chrome-mv3', chromeZip, []],
    ['firefox-mv2', firefoxZip, ['src/background-mv2.html', 'src/mv2-main-world-loader.js']]
  ]) {
    assert.ok(fs.existsSync(zipPath), `${label} zip missing`);
    assert.ok(fs.statSync(zipPath).size > 0, `${label} zip is empty`);

    const entries = listZipEntries(zipPath);
    for (const required of [
      'manifest.json',
      'src/background.js',
      'src/content-player.js',
      'src/injected-hook.js',
      '_locales/en/messages.json',
      '_locales/es/messages.json',
      'icons/icon128.png',
      'vendor/libass/subtitles-octopus.js',
      ...extraExpected
    ]) {
      assert.ok(entries.includes(required), `${label} zip missing ${required}`);
    }

    for (const entry of entries) {
      for (const forbidden of FORBIDDEN_ZIP_PREFIXES) {
        assert.equal(
          entry === forbidden || entry.startsWith(forbidden),
          false,
          `${label} zip must not contain ${entry}`
        );
      }
      assert.equal(entry.endsWith('.DS_Store'), false, `${label} zip must not contain .DS_Store`);
    }
  }

  // Reproducibility check: second build produces identical zip digests
  const chromeHash1 = sha256File(chromeZip);
  const firefoxHash1 = sha256File(firefoxZip);
  buildPackages({ rootDir: ROOT_DIR, distDir: DIST_DIR });
  assert.equal(sha256File(chromeZip), chromeHash1, 'Chrome MV3 zip should be reproducible');
  assert.equal(sha256File(firefoxZip), firefoxHash1, 'Firefox MV2 zip should be reproducible');

  console.log('PASS: Zip contents, exclusions, and reproducibility');
}

function testPrinciplesGate() {
  // 1. CLI passes on the actual repository
  execFileSync(process.execPath, [path.join(ROOT_DIR, 'scripts', 'check-principles.mjs')], {
    cwd: ROOT_DIR,
    stdio: 'pipe'
  });

  // 2. Negative tests on synthetic fixture directory
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crplus-principles-'));
  try {
    fs.mkdirSync(path.join(tmpDir, '_locales', 'en'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '_locales', 'es'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });

    fs.writeFileSync(
      path.join(tmpDir, '_locales', 'en', 'messages.json'),
      JSON.stringify({ a: { message: 'Hello' }, b: { message: 'World' } })
    );
    fs.writeFileSync(
      path.join(tmpDir, '_locales', 'es', 'messages.json'),
      JSON.stringify({ a: { message: 'Hola' }, extraKey: { message: 'Extra' } })
    );
    fs.writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'Test',
        version: '1.0.0',
        description: 'Test',
        background: { service_worker: 'src/missing-bg.js' }
      })
    );
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'leak.js'),
      'const db = "' + 'REPLACE_WITH_YOUR_' + 'D1_DATABASE_ID";\n'
    );

    const res = runPrinciplesCheck(tmpDir);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('missing keys: b')));
    assert.ok(res.errors.some((e) => e.includes('extra keys not in EN: extraKey')));
    assert.ok(res.errors.some((e) => e.includes('missing file: src/missing-bg.js')));
    assert.ok(res.errors.some((e) => e.includes('src/leak.js')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('PASS: Principles gate (repo pass + failure detection)');
}

testBuildScriptAndManifests();
testZipArchivesAndReproducibility();
testPrinciplesGate();
console.log('All packaging tests passed.');
