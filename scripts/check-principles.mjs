#!/usr/bin/env node
// Fast mechanical principles gate:
// 1. EN/ES locale key parity and non-empty messages.
// 2. MV3 manifest.json validity and referenced file existence.
// 3. No hardcoded secrets/API keys or accidental D1 placeholder leaks.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const D1_PLACEHOLDER = 'REPLACE_WITH_YOUR_' + 'D1_DATABASE_ID';

const SECRET_PATTERNS = [
  { name: 'Private key block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'GitHub PAT', regex: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/ },
  { name: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Google API key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Slack token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'DeepL API key', regex: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:fx\b/i },
  { name: 'Bearer/API secret key', regex: /\bsk-(?:live|test|proj)?-?[A-Za-z0-9]{24,}\b/ }
];

const DEFAULT_SECRET_FIELDS = [
  'deeplApiKey',
  'subdlApiKey',
  'openSubtitlesApiKey',
  'subdivxBridgeToken'
];

const SCAN_DIRS = ['src', '_locales', 'community-worker/src', 'scripts', '.github'];
const SCAN_FILES = ['manifest.json'];
const TEXT_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.html',
  '.css',
  '.yml',
  '.yaml',
  '.toml',
  '.sql'
]);

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

export function checkLocaleParity(rootDir = ROOT_DIR) {
  const errors = [];
  const enPath = path.join(rootDir, '_locales', 'en', 'messages.json');
  const esPath = path.join(rootDir, '_locales', 'es', 'messages.json');

  let en;
  let es;
  try {
    en = readJson(enPath);
  } catch (err) {
    return [`Failed to parse _locales/en/messages.json: ${err.message}`];
  }
  try {
    es = readJson(esPath);
  } catch (err) {
    return [`Failed to parse _locales/es/messages.json: ${err.message}`];
  }

  const enKeys = Object.keys(en);
  const esKeys = Object.keys(es);
  const enSet = new Set(enKeys);
  const esSet = new Set(esKeys);

  const missingInEs = enKeys.filter((k) => !esSet.has(k));
  const extraInEs = esKeys.filter((k) => !enSet.has(k));

  if (missingInEs.length > 0) {
    errors.push(`_locales/es/messages.json missing keys: ${missingInEs.join(', ')}`);
  }
  if (extraInEs.length > 0) {
    errors.push(`_locales/es/messages.json has extra keys not in EN: ${extraInEs.join(', ')}`);
  }

  for (const [locale, data] of [
    ['en', en],
    ['es', es]
  ]) {
    for (const [key, entry] of Object.entries(data)) {
      if (!entry || typeof entry.message !== 'string' || entry.message.trim() === '') {
        errors.push(`_locales/${locale}/messages.json key "${key}" has an empty or invalid message`);
      }
    }
  }

  return errors;
}

export function collectManifestFiles(manifest) {
  const files = new Set();

  if (manifest.icons && typeof manifest.icons === 'object') {
    for (const p of Object.values(manifest.icons)) {
      if (typeof p === 'string') files.add(p);
    }
  }

  if (manifest.action && typeof manifest.action === 'object') {
    if (typeof manifest.action.default_popup === 'string') {
      files.add(manifest.action.default_popup);
    }
    if (typeof manifest.action.default_icon === 'string') {
      files.add(manifest.action.default_icon);
    } else if (manifest.action.default_icon && typeof manifest.action.default_icon === 'object') {
      for (const p of Object.values(manifest.action.default_icon)) {
        if (typeof p === 'string') files.add(p);
      }
    }
  }

  if (manifest.background && typeof manifest.background === 'object') {
    if (typeof manifest.background.service_worker === 'string') {
      files.add(manifest.background.service_worker);
    }
    if (typeof manifest.background.page === 'string') {
      files.add(manifest.background.page);
    }
    if (Array.isArray(manifest.background.scripts)) {
      for (const p of manifest.background.scripts) {
        if (typeof p === 'string') files.add(p);
      }
    }
  }

  if (Array.isArray(manifest.content_scripts)) {
    for (const cs of manifest.content_scripts) {
      if (!cs || typeof cs !== 'object') continue;
      for (const p of cs.js || []) {
        if (typeof p === 'string') files.add(p);
      }
      for (const p of cs.css || []) {
        if (typeof p === 'string') files.add(p);
      }
    }
  }

  if (Array.isArray(manifest.web_accessible_resources)) {
    for (const entry of manifest.web_accessible_resources) {
      if (typeof entry === 'string') {
        files.add(entry);
      } else if (entry && Array.isArray(entry.resources)) {
        for (const p of entry.resources) {
          if (typeof p === 'string') files.add(p);
        }
      }
    }
  }

  return [...files].sort();
}

export function checkManifest(rootDir = ROOT_DIR) {
  const errors = [];
  const manifestPath = path.join(rootDir, 'manifest.json');

  let manifest;
  try {
    manifest = readJson(manifestPath);
  } catch (err) {
    return [`Failed to parse manifest.json: ${err.message}`];
  }

  if (manifest.manifest_version !== 3) {
    errors.push(`manifest.json must have manifest_version 3 (got ${manifest.manifest_version})`);
  }
  for (const field of ['name', 'version', 'description']) {
    if (typeof manifest[field] !== 'string' || manifest[field].trim() === '') {
      errors.push(`manifest.json missing required string field "${field}"`);
    }
  }

  for (const relPath of collectManifestFiles(manifest)) {
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      errors.push(`manifest.json references missing file: ${relPath}`);
    }
  }

  return errors;
}

function walkTextFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      walkTextFiles(full, out);
    } else if (TEXT_EXTENSIONS.has(path.extname(name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

export function checkSecretsAndPlaceholders(rootDir = ROOT_DIR, { strictDeploy = false } = {}) {
  const errors = [];
  const warnings = [];
  const files = [];

  for (const rel of SCAN_FILES) {
    const full = path.join(rootDir, rel);
    if (fs.existsSync(full)) files.push(full);
  }
  for (const dir of SCAN_DIRS) {
    walkTextFiles(path.join(rootDir, dir), files);
  }

  for (const filePath of files) {
    const rel = path.relative(rootDir, filePath).split(path.sep).join('/');
    const content = fs.readFileSync(filePath, 'utf8');

    for (const { name, regex } of SECRET_PATTERNS) {
      if (regex.test(content)) {
        errors.push(`Potential hardcoded secret (${name}) found in ${rel}`);
      }
    }

    if (content.includes(D1_PLACEHOLDER)) {
      errors.push(`Unreplaced ${D1_PLACEHOLDER} found in ${rel}`);
    }
  }

  // Ensure DEFAULT_SETTINGS in src/background.js never ships with non-empty API keys/tokens
  const bgPath = path.join(rootDir, 'src', 'background.js');
  if (fs.existsSync(bgPath)) {
    const bgContent = fs.readFileSync(bgPath, 'utf8');
    for (const field of DEFAULT_SECRET_FIELDS) {
      const match = bgContent.match(new RegExp(`\\b${field}\\s*:\\s*(['"\`])([^'"\`]+)\\1`));
      if (match && match[2].trim() !== '') {
        errors.push(`src/background.js has a non-empty default value for "${field}"`);
      }
    }
  }

  // Check community-worker/wrangler.toml placeholder
  const wranglerPath = path.join(rootDir, 'community-worker', 'wrangler.toml');
  if (fs.existsSync(wranglerPath)) {
    const wranglerContent = fs.readFileSync(wranglerPath, 'utf8');
    if (wranglerContent.includes(D1_PLACEHOLDER)) {
      const msg = `community-worker/wrangler.toml still contains ${D1_PLACEHOLDER}`;
      if (strictDeploy) {
        errors.push(msg);
      } else {
        warnings.push(`${msg} (expected until D1 is provisioned; pass --strict-deploy to fail)`);
      }
    }
  }

  return { errors, warnings };
}

export function runPrinciplesCheck(rootDir = ROOT_DIR, options = {}) {
  const localeErrors = checkLocaleParity(rootDir);
  const manifestErrors = checkManifest(rootDir);
  const { errors: secretErrors, warnings } = checkSecretsAndPlaceholders(rootDir, options);
  const errors = [...localeErrors, ...manifestErrors, ...secretErrors];
  return {
    ok: errors.length === 0,
    errors,
    warnings
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const strictDeploy = process.argv.includes('--strict-deploy');
  const result = runPrinciplesCheck(ROOT_DIR, { strictDeploy });

  for (const warn of result.warnings) {
    console.warn(`WARN: ${warn}`);
  }
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`FAIL: ${err}`);
    }
    process.exit(1);
  }
  console.log('PASS: EN/ES locale parity, MV3 manifest integrity, and secret/placeholder hygiene.');
}
