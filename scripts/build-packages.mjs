#!/usr/bin/env node
// Cross-browser packaging script: builds Chrome (MV3) and Firefox (MV2)
// unpacked directories and reproducible .zip archives under dist/.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_ENTRIES = ['_locales', 'icons', 'src', 'vendor', 'LICENSE'];
const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db']);
const DETERMINISTIC_MTIME = new Date('2025-01-01T00:00:00.000Z');
const GECKO_ID = 'crunchyroll-plus@juanjosegongi.github.io';
const GECKO_MIN_VERSION = '109.0';
const MV2_BACKGROUND_PAGE = 'src/background-mv2.html';
const MV2_MAIN_WORLD_LOADER = 'src/mv2-main-world-loader.js';

function dedupe(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function transformManifestToFirefoxMv2(mv3Manifest) {
  const mv2 = structuredClone(mv3Manifest);
  mv2.manifest_version = 2;

  // action -> browser_action
  if (mv2.action) {
    mv2.browser_action = mv2.action;
    delete mv2.action;
  }

  // background.service_worker (ESM) -> background.page with <script type="module">
  const backgroundScript = mv2.background?.service_worker || null;
  if (backgroundScript) {
    mv2.background = {
      page: MV2_BACKGROUND_PAGE
    };
  }

  // permissions + host_permissions -> permissions
  const mergedPermissions = dedupe([
    ...(Array.isArray(mv2.permissions) ? mv2.permissions : []),
    ...(Array.isArray(mv2.host_permissions) ? mv2.host_permissions : [])
  ]);
  if (mergedPermissions.length > 0) {
    mv2.permissions = mergedPermissions;
  }
  delete mv2.host_permissions;

  // optional_host_permissions -> optional_permissions
  const mergedOptional = dedupe([
    ...(Array.isArray(mv2.optional_permissions) ? mv2.optional_permissions : []),
    ...(Array.isArray(mv2.optional_host_permissions) ? mv2.optional_host_permissions : [])
  ]);
  if (mergedOptional.length > 0) {
    mv2.optional_permissions = mergedOptional;
  }
  delete mv2.optional_host_permissions;

  // web_accessible_resources: flatten MV3 objects into a string[]
  const flatWar = [];
  if (Array.isArray(mv2.web_accessible_resources)) {
    for (const entry of mv2.web_accessible_resources) {
      if (typeof entry === 'string') {
        flatWar.push(entry);
      } else if (entry && Array.isArray(entry.resources)) {
        flatWar.push(...entry.resources);
      }
    }
  }

  // content_scripts: strip MV3-only `world` and shim MAIN-world scripts via loader
  const mainWorldScripts = [];
  if (Array.isArray(mv2.content_scripts)) {
    mv2.content_scripts = mv2.content_scripts.map((cs) => {
      const next = { ...cs };
      const isMainWorld = next.world === 'MAIN';
      delete next.world;
      if (isMainWorld && Array.isArray(next.js) && next.js.length > 0) {
        mainWorldScripts.push(...next.js);
        flatWar.push(...next.js);
        next.js = [MV2_MAIN_WORLD_LOADER];
      }
      return next;
    });
  }

  const dedupedWar = dedupe(flatWar);
  if (dedupedWar.length > 0) {
    mv2.web_accessible_resources = dedupedWar;
  } else {
    delete mv2.web_accessible_resources;
  }

  mv2.browser_specific_settings = {
    ...(mv2.browser_specific_settings || {}),
    gecko: {
      id: GECKO_ID,
      strict_min_version: GECKO_MIN_VERSION,
      ...(mv2.browser_specific_settings?.gecko || {})
    }
  };

  return {
    manifest: mv2,
    backgroundScript,
    mainWorldScripts: dedupe(mainWorldScripts)
  };
}

function buildMv2BackgroundHtml(backgroundScript) {
  const relPath = path.posix.relative(path.posix.dirname(MV2_BACKGROUND_PAGE), backgroundScript);
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="utf-8" />',
    `    <script type="module" src="${relPath}"></script>`,
    '  </head>',
    '  <body></body>',
    '</html>',
    ''
  ].join('\n');
}

function buildMv2MainWorldLoader(scripts) {
  return [
    '// Auto-generated Firefox MV2 shim: injects MAIN-world hooks at document_start.',
    '(function () {',
    '  const api = typeof browser !== "undefined" ? browser : chrome;',
    `  const scripts = ${JSON.stringify(scripts)};`,
    '  const parent = document.head || document.documentElement;',
    '  if (!parent) return;',
    '  for (const relPath of scripts) {',
    '    const el = document.createElement("script");',
    '    el.src = api.runtime.getURL(relPath);',
    '    el.async = false;',
    '    el.onload = () => el.remove();',
    '    el.onerror = () => el.remove();',
    '    parent.appendChild(el);',
    '  }',
    '})();',
    ''
  ].join('\n');
}

function copyFiltered(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    const entries = fs.readdirSync(src).sort();
    for (const name of entries) {
      if (IGNORED_NAMES.has(name) || name.startsWith('.')) continue;
      copyFiltered(path.join(src, name), path.join(dest, name));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function collectFilesSorted(dir, baseDir = dir) {
  const out = [];
  const entries = fs.readdirSync(dir).sort();
  for (const name of entries) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      out.push(...collectFilesSorted(full, baseDir));
    } else {
      out.push(path.relative(baseDir, full).split(path.sep).join('/'));
    }
  }
  return out;
}

function normalizeTimestamps(dir) {
  const entries = fs.readdirSync(dir);
  for (const name of entries) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      normalizeTimestamps(full);
    }
    fs.utimesSync(full, DETERMINISTIC_MTIME, DETERMINISTIC_MTIME);
  }
}

function createDeterministicZip(sourceDir, zipPath) {
  if (fs.existsSync(zipPath)) {
    fs.rmSync(zipPath, { force: true });
  }
  normalizeTimestamps(sourceDir);
  const files = collectFilesSorted(sourceDir);
  execFileSync('zip', ['-X', '-q', zipPath, '-@'], {
    cwd: sourceDir,
    input: `${files.join('\n')}\n`,
    stdio: ['pipe', 'inherit', 'inherit']
  });
}

function copyRuntimeFiles(rootDir, targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of RUNTIME_ENTRIES) {
    const src = path.join(rootDir, entry);
    if (!fs.existsSync(src)) continue;
    copyFiltered(src, path.join(targetDir, entry));
  }
}

export function buildPackages({ rootDir = ROOT_DIR, distDir = path.join(rootDir, 'dist') } = {}) {
  const manifestPath = path.join(rootDir, 'manifest.json');
  const mv3Manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  fs.mkdirSync(distDir, { recursive: true });

  // 1. Chrome MV3
  const chromeDir = path.join(distDir, 'chrome-mv3');
  const chromeZip = path.join(distDir, 'crunchyroll-plus-chrome-mv3.zip');
  copyRuntimeFiles(rootDir, chromeDir);
  fs.writeFileSync(
    path.join(chromeDir, 'manifest.json'),
    `${JSON.stringify(mv3Manifest, null, 2)}\n`,
    'utf8'
  );
  createDeterministicZip(chromeDir, chromeZip);

  // 2. Firefox MV2
  const firefoxDir = path.join(distDir, 'firefox-mv2');
  const firefoxZip = path.join(distDir, 'crunchyroll-plus-firefox-mv2.zip');
  copyRuntimeFiles(rootDir, firefoxDir);

  const { manifest: mv2Manifest, backgroundScript, mainWorldScripts } =
    transformManifestToFirefoxMv2(mv3Manifest);

  if (backgroundScript) {
    fs.writeFileSync(
      path.join(firefoxDir, MV2_BACKGROUND_PAGE),
      buildMv2BackgroundHtml(backgroundScript),
      'utf8'
    );
  }
  if (mainWorldScripts.length > 0) {
    fs.writeFileSync(
      path.join(firefoxDir, MV2_MAIN_WORLD_LOADER),
      buildMv2MainWorldLoader(mainWorldScripts),
      'utf8'
    );
  }
  fs.writeFileSync(
    path.join(firefoxDir, 'manifest.json'),
    `${JSON.stringify(mv2Manifest, null, 2)}\n`,
    'utf8'
  );
  createDeterministicZip(firefoxDir, firefoxZip);

  return {
    chromeDir,
    chromeZip,
    firefoxDir,
    firefoxZip,
    mv3Manifest,
    mv2Manifest
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = buildPackages();
  console.log(`Built Chrome MV3:  ${path.relative(ROOT_DIR, result.chromeZip)}`);
  console.log(`Built Firefox MV2: ${path.relative(ROOT_DIR, result.firefoxZip)}`);
}
