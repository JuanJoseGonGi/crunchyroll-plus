// Unit tests for the client-side Subdivx ZIP reader: no network, no chrome APIs.
import { strict as assert } from 'node:assert';
import { deflateRawSync } from 'node:zlib';
import {
  extractSubtitle,
  formatForName,
  isRar,
  isZip,
  listEntries,
  pickSubtitle
} from '../src/subdivx-zip.js';

const SRT = '1\n00:00:01,000 --> 00:00:02,500\nHola, mundo\n';

// Minimal ZIP writer so the fixtures are real archives, not mocks.
function makeZip(files, { deflate = true } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;

  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const stored = deflate ? deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;
    const nameBytes = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    nameBytes.copy(local, 30);
    locals.push(local, stored);

    const entry = Buffer.alloc(46 + nameBytes.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(0, 12);
    entry.writeUInt32LE(0, 16);
    entry.writeUInt32LE(stored.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    nameBytes.copy(entry, 46);
    central.push(entry);

    offset += local.length + stored.length;
  }

  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, centralBuffer, end]));
}

function testSignatures() {
  assert.equal(isZip(makeZip({ 'a.srt': SRT })), true);
  assert.equal(isZip(new Uint8Array([0x52, 0x61, 0x72])), false);
  assert.equal(isRar(new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00])), true);
  assert.equal(isRar(makeZip({ 'a.srt': SRT })), false);
}

function testListEntries() {
  const entries = listEntries(makeZip({ 'Show_-_01.srt': SRT, 'notes.txt': 'x' }));
  assert.deepEqual(
    entries.map((e) => e.name),
    ['Show_-_01.srt', 'notes.txt']
  );
  assert.equal(entries[0].uncompressedSize, SRT.length);
}

async function testExtractPicksEpisode() {
  const zip = makeZip({
    'Show_-_01.srt': SRT,
    'Show_-_02.srt': SRT + '\n02\n',
    'Show_-_03.srt': SRT + '\n03\n'
  });
  const result = await extractSubtitle(zip, { season: 1, episode: 2 });
  assert.equal(result.filename, 'Show_-_02.srt');
  assert.equal(result.pickedBy, 'episode');
  assert.equal(result.fileCount, 3);
  assert.match(result.text, /Hola/);
}

async function testExtractStoredEntries() {
  const zip = makeZip({ 'only.srt': SRT }, { deflate: false });
  const result = await extractSubtitle(zip, { season: 1, episode: 1 });
  assert.equal(result.filename, 'only.srt');
  assert.equal(result.pickedBy, 'single');
  assert.match(result.text, /Hola, mundo/);
}

async function testExplicitSxxExx() {
  const zip = makeZip({ 'Show.S01E02.srt': SRT, 'Show.S01E03.srt': SRT });
  const result = await extractSubtitle(zip, { season: 1, episode: 3 });
  assert.equal(result.filename, 'Show.S01E03.srt');
}

async function testAssAndBom() {
  const ass = '\ufeff[Script Info]\nTitle: Test\n\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,Hola\n';
  const zip = makeZip({ 'Show 01.ass': ass });
  const result = await extractSubtitle(zip, { season: 1, episode: 1 });
  assert.equal(result.format, 'ass');
  assert.ok(result.text.startsWith('[Script Info]'), 'BOM stripped');
}

async function testRejectsRarAndEmpty() {
  await assert.rejects(
    () => extractSubtitle(new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00, 1, 2, 3]), {}),
    /RAR/i
  );
  await assert.rejects(() => extractSubtitle(makeZip({ 'readme.txt': 'nope' }), { season: 1, episode: 1 }), /no .srt/i);
}

function testFormatForName() {
  assert.equal(formatForName('x.srt'), 'srt');
  assert.equal(formatForName('x.ass'), 'ass');
  assert.equal(formatForName('x.ssa'), 'ass');
  assert.equal(formatForName('x.vtt'), 'vtt');
  assert.equal(formatForName('x', 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n'), 'vtt');
  assert.equal(formatForName('x', '[Script Info]\nDialogue: 0,0:00:01.00'), 'ass');
}

async function run() {
  testSignatures();
  console.log('PASS: ZIP signatures');
  testListEntries();
  console.log('PASS: ZIP central directory');
  await testExtractPicksEpisode();
  console.log('PASS: ZIP picks the requested episode');
  await testExtractStoredEntries();
  console.log('PASS: ZIP stored entries');
  await testExplicitSxxExx();
  console.log('PASS: ZIP explicit SxxExx');
  await testAssAndBom();
  console.log('PASS: ZIP ASS with BOM');
  await testRejectsRarAndEmpty();
  console.log('PASS: ZIP rejects RAR and empty archives');
  testFormatForName();
  console.log('PASS: format detection');
}

run().catch((err) => {
  console.error('FAIL:', err.message);
  process.exit(1);
});

void pickSubtitle;
