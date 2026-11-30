// Unit tests for client-side EBML/Matroska (.mkv) subtitle extractor.
// Uses programmatic synthetic Matroska binary fixtures (zero external fixture binaries).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';

const mkvSource = fs.readFileSync(new URL('../src/mkv-extractor.js', import.meta.url), 'utf8');
const mkvModule = { exports: {} };
const mkvSandbox = {
  module: mkvModule,
  exports: mkvModule.exports,
  TextDecoder,
  TextEncoder,
  Uint8Array,
  Int32Array,
  DataView,
  ArrayBuffer,
  Blob,
  Response,
  DecompressionStream,
  console,
  Math,
  Number,
  String,
  Array,
  Object,
  Map,
  Set,
  Error,
  Promise
};
mkvSandbox.globalThis = mkvSandbox;
vm.runInNewContext(mkvSource, mkvSandbox, { filename: 'src/mkv-extractor.js' });
const mkvExtractor = mkvModule.exports;

const { extractMkvSubtitles, selectBestTrack, isSupportedMkvFile, formatAssTime, formatSrtTime } = mkvExtractor;

// --- Synthetic Matroska Binary Builder ---

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

function encodeId(id) {
  if (id <= 0xff) return new Uint8Array([id]);
  if (id <= 0xffff) return new Uint8Array([(id >> 8) & 0xff, id & 0xff]);
  if (id <= 0xffffff) return new Uint8Array([(id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff]);
  return new Uint8Array([(id >>> 24) & 0xff, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff]);
}

function encodeVintSize(value) {
  if (value === -1) {
    // Unknown 1-byte size (0xFF)
    return new Uint8Array([0xff]);
  }
  if (value < 0x7f) {
    return new Uint8Array([0x80 | value]);
  }
  if (value < 0x3fff) {
    return new Uint8Array([0x40 | ((value >> 8) & 0x3f), value & 0xff]);
  }
  if (value < 0x1fffff) {
    return new Uint8Array([0x20 | ((value >> 16) & 0x1f), (value >> 8) & 0xff, value & 0xff]);
  }
  return new Uint8Array([
    0x10 | ((value >>> 24) & 0x0f),
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff
  ]);
}

function encodeUint(val) {
  if (val === 0) return new Uint8Array([0]);
  const bytes = [];
  let v = val;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return new Uint8Array(bytes);
}

function encodeUtf8(str) {
  return new TextEncoder().encode(str);
}

function el(id, payload, unknownSize = false) {
  const data = payload instanceof Uint8Array ? payload : concatBytes(...payload);
  return concatBytes(encodeId(id), encodeVintSize(unknownSize ? -1 : data.byteLength), data);
}

function makeBlock(trackNumber, relTimecode, payloadBytes, flags = 0x00) {
  const trackVint = encodeVintSize(trackNumber);
  const tcVal = relTimecode < 0 ? 0x10000 + relTimecode : relTimecode;
  const header = new Uint8Array([
    ...trackVint,
    (tcVal >> 8) & 0xff,
    tcVal & 0xff,
    flags
  ]);
  return concatBytes(header, payloadBytes);
}

function buildSyntheticMkv({
  docType = 'matroska',
  timecodeScale = 1000000,
  tracks = [],
  clusters = [],
  unknownSegmentSize = false,
  unknownClusterSize = false
} = {}) {
  const ebmlHeader = el(0x1a45dfa3, [
    el(0x4286, encodeUint(1)), // EBMLVersion
    el(0x4282, encodeUtf8(docType)) // DocType
  ]);

  const infoEl = el(0x1549a966, [
    el(0x2ad7b1, encodeUint(timecodeScale)) // TimecodeScale
  ]);

  const trackEntries = tracks.map((tr) => {
    const children = [
      el(0xd7, encodeUint(tr.trackNumber)),
      el(0x83, encodeUint(tr.trackType ?? 0x11)),
      el(0x86, encodeUtf8(tr.codecId))
    ];
    if (tr.language) children.push(el(0x22b59c, encodeUtf8(tr.language)));
    if (tr.languageBcp47) children.push(el(0x22b59d, encodeUtf8(tr.languageBcp47)));
    if (tr.name) children.push(el(0x536e, encodeUtf8(tr.name)));
    if (tr.codecPrivate) {
      const privBytes = tr.codecPrivate instanceof Uint8Array ? tr.codecPrivate : encodeUtf8(tr.codecPrivate);
      children.push(el(0x63a2, privBytes));
    }
    if (typeof tr.isDefault === 'boolean') {
      children.push(el(0x88, encodeUint(tr.isDefault ? 1 : 0)));
    }
    if (typeof tr.isForced === 'boolean') {
      children.push(el(0x55aa, encodeUint(tr.isForced ? 1 : 0)));
    }
    if (tr.defaultDurationNs) {
      children.push(el(0x23e383, encodeUint(tr.defaultDurationNs)));
    }
    if (tr.zlibCompressed) {
      const scope = tr.zlibScope ?? 1;
      children.push(
        el(0x6d80, [
          el(0x6240, [
            el(0x5031, encodeUint(0)), // Order
            el(0x5032, encodeUint(scope)), // Scope
            el(0x5033, encodeUint(0)), // Type = compression
            el(0x5034, [
              el(0x4254, encodeUint(0)) // Algo = zlib
            ])
          ])
        ])
      );
    }
    return el(0xae, children);
  });

  const tracksEl = el(0x1654ae6b, trackEntries);

  const clusterEls = clusters.map((cl) => {
    const children = [el(0xe7, encodeUint(cl.timecode ?? 0))];
    for (const blk of cl.blocks || []) {
      const payloadBytes = blk.payload instanceof Uint8Array ? blk.payload : encodeUtf8(blk.payload);
      const rawBlock = makeBlock(blk.trackNumber, blk.relTimecode ?? 0, payloadBytes);
      if (blk.simple) {
        children.push(el(0xa3, rawBlock));
      } else {
        const bgChildren = [el(0xa1, rawBlock)];
        if (typeof blk.duration === 'number') {
          bgChildren.push(el(0x9b, encodeUint(blk.duration)));
        }
        children.push(el(0xa0, bgChildren));
      }
    }
    return el(0x1f43b675, children, unknownClusterSize);
  });

  const segmentPayload = concatBytes(infoEl, tracksEl, ...clusterEls);
  const segmentEl = el(0x18538067, segmentPayload, unknownSegmentSize);
  return concatBytes(ebmlHeader, segmentEl);
}

const SAMPLE_ASS_HEADER = [
  '[Script Info]',
  'Title: Test Episode',
  'ScriptType: v4.00+',
  'PlayResX: 1280',
  'PlayResY: 720',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,DejaVu Sans,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,20,20,24,1'
].join('\n');

// --- Tests ---

describe('mkv-extractor', () => {
  it('extracts single-track S_TEXT/ASS with accurate timestamps and Dialogue reconstruction', async () => {
    const mkv = buildSyntheticMkv({
      timecodeScale: 1000000, // 1ms
      tracks: [
        // Video track (should be ignored)
        { trackNumber: 1, trackType: 0x01, codecId: 'V_MPEG4/ISO/AVC', language: 'und' },
        // Subtitle track
        {
          trackNumber: 3,
          trackType: 0x11,
          codecId: 'S_TEXT/ASS',
          language: 'spa',
          name: 'Español Latino',
          codecPrivate: SAMPLE_ASS_HEADER
        }
      ],
      clusters: [
        {
          timecode: 1000, // 1.000s
          blocks: [
            // Video SimpleBlock (skipped)
            { trackNumber: 1, relTimecode: 0, payload: new Uint8Array([1, 2, 3, 4, 5, 6]), simple: true },
            // Subtitle BlockGroup: starts at 1.25s, duration 2.50s -> ends at 3.75s
            {
              trackNumber: 3,
              relTimecode: 250,
              duration: 2500,
              payload: '1,0,Default,Hero,0,0,0,,¡Hola, mundo!'
            },
            // Subtitle SimpleBlock with no duration -> defaults to 3.00s (starts at 5.00s -> ends at 8.00s)
            {
              trackNumber: 3,
              relTimecode: 4000,
              simple: true,
              payload: '2,1,Default,Villain,10,10,20,,{\\i1}Segunda línea{\\i0}'
            }
          ]
        }
      ]
    });

    const { tracks, bestTrack } = await extractMkvSubtitles(mkv, { targetLanguage: 'es' });
    assert.equal(tracks.length, 1);
    assert.equal(bestTrack, tracks[0]);
    assert.equal(bestTrack.trackNumber, 3);
    assert.equal(bestTrack.codecId, 'S_TEXT/ASS');
    assert.equal(bestTrack.format, 'ass');
    assert.equal(bestTrack.language, 'spa');
    assert.equal(bestTrack.name, 'Español Latino');

    assert.match(bestTrack.content, /\[Script Info\]/);
    assert.match(bestTrack.content, /\[Events\]/);
    assert.match(
      bestTrack.content,
      /Dialogue: 0,0:00:01\.25,0:00:03\.75,Default,Hero,0,0,0,,¡Hola, mundo!/
    );
    assert.match(
      bestTrack.content,
      /Dialogue: 1,0:00:05\.00,0:00:08\.00,Default,Villain,10,10,20,,\{\\i1\}Segunda línea\{\\i0\}/
    );
  });

  it('respects custom TimecodeScale and negative relative block timecodes', async () => {
    // TimecodeScale = 500,000 ns (0.5 ms per tick)
    const mkv = buildSyntheticMkv({
      timecodeScale: 500000,
      tracks: [
        {
          trackNumber: 2,
          trackType: 0x11,
          codecId: 'S_TEXT/ASS',
          language: 'eng',
          codecPrivate: SAMPLE_ASS_HEADER
        }
      ],
      clusters: [
        {
          timecode: 4000, // 4000 * 0.5ms = 2000ms = 2.00s
          blocks: [
            {
              trackNumber: 2,
              relTimecode: -1000, // (4000 - 1000) * 0.5ms = 1500ms = 1.50s
              duration: 3000, // 3000 * 0.5ms = 1500ms -> ends at 3.00s
              payload: '0,0,Default,,0,0,0,,Negative relative timecode'
            }
          ]
        }
      ]
    });

    const { bestTrack } = await extractMkvSubtitles(mkv, { targetLanguage: 'en' });
    assert.ok(bestTrack);
    assert.match(
      bestTrack.content,
      /Dialogue: 0,0:00:01\.50,0:00:03\.00,Default,,0,0,0,,Negative relative timecode/
    );
  });

  it('extracts S_TEXT/UTF8 into valid SRT output', async () => {
    const mkv = buildSyntheticMkv({
      tracks: [
        {
          trackNumber: 2,
          trackType: 0x11,
          codecId: 'S_TEXT/UTF8',
          language: 'eng',
          name: 'English SRT'
        }
      ],
      clusters: [
        {
          timecode: 0,
          blocks: [
            { trackNumber: 2, relTimecode: 1250, duration: 2300, payload: 'First line' },
            { trackNumber: 2, relTimecode: 5000, duration: 1500, payload: 'Second line\nTwo rows' }
          ]
        }
      ]
    });

    const { tracks, bestTrack } = await extractMkvSubtitles(mkv, { targetLanguage: 'en' });
    assert.equal(tracks.length, 1);
    assert.equal(bestTrack.format, 'srt');
    assert.equal(bestTrack.codecId, 'S_TEXT/UTF8');

    const expected = [
      '1',
      '00:00:01,250 --> 00:00:03,550',
      'First line',
      '',
      '2',
      '00:00:05,000 --> 00:00:06,500',
      'Second line',
      'Two rows',
      ''
    ].join('\n');
    assert.equal(bestTrack.content, expected);
  });

  it('decompresses zlib-encoded ContentEncodings blocks transparently', async () => {
    const rawLine = '0,0,Default,,0,0,0,,Zlib compressed line';
    const compressedPayload = new Uint8Array(zlib.deflateSync(Buffer.from(rawLine, 'utf-8')));

    const mkv = buildSyntheticMkv({
      tracks: [
        {
          trackNumber: 4,
          trackType: 0x11,
          codecId: 'S_TEXT/ASS',
          language: 'spa',
          codecPrivate: SAMPLE_ASS_HEADER,
          zlibCompressed: true
        }
      ],
      clusters: [
        {
          timecode: 2000,
          blocks: [
            { trackNumber: 4, relTimecode: 0, duration: 2000, payload: compressedPayload }
          ]
        }
      ]
    });

    const { bestTrack } = await extractMkvSubtitles(mkv, { targetLanguage: 'es' });
    assert.ok(bestTrack);
    assert.match(bestTrack.content, /Dialogue: 0,0:00:02\.00,0:00:04\.00,Default,,0,0,0,,Zlib compressed line/);
  });

  it('selects best track across multi-track MKV (Spanish vs English vs Japanese, ASS over SRT)', async () => {
    const mkv = buildSyntheticMkv({
      tracks: [
        { trackNumber: 2, trackType: 0x11, codecId: 'S_TEXT/UTF8', language: 'jpn', name: 'Japanese' },
        { trackNumber: 3, trackType: 0x11, codecId: 'S_TEXT/ASS', language: 'eng', name: 'English', codecPrivate: SAMPLE_ASS_HEADER },
        { trackNumber: 4, trackType: 0x11, codecId: 'S_TEXT/UTF8', language: 'spa', name: 'Spanish SRT' },
        { trackNumber: 5, trackType: 0x11, codecId: 'S_TEXT/ASS', language: 'spa', name: 'Spanish ASS', codecPrivate: SAMPLE_ASS_HEADER }
      ],
      clusters: [
        {
          timecode: 1000,
          blocks: [
            { trackNumber: 2, relTimecode: 0, duration: 1500, payload: 'こんにちは' },
            { trackNumber: 3, relTimecode: 0, duration: 1500, payload: '0,0,Default,,0,0,0,,Hello' },
            { trackNumber: 4, relTimecode: 0, duration: 1500, payload: 'Hola SRT' },
            { trackNumber: 5, relTimecode: 0, duration: 1500, payload: '0,0,Default,,0,0,0,,Hola ASS' }
          ]
        }
      ]
    });

    const esRes = await extractMkvSubtitles(mkv, { targetLanguage: 'es' });
    assert.equal(esRes.tracks.length, 4);
    assert.equal(esRes.bestTrack.trackNumber, 5); // Spanish ASS beats Spanish SRT
    assert.equal(esRes.bestTrack.format, 'ass');

    const enPick = selectBestTrack(esRes.tracks, 'en');
    assert.equal(enPick.trackNumber, 3);

    const jaPick = selectBestTrack(esRes.tracks, 'ja');
    assert.equal(jaPick.trackNumber, 2);

    // Fallback when target language is not present: prefers ASS over SRT, then first
    const frPick = selectBestTrack(esRes.tracks, 'fr');
    assert.equal(frPick.trackNumber, 3); // First ASS track
  });

  it('supports unknown-size Segment/Cluster and Blob input with progress callbacks', async () => {
    const mkv = buildSyntheticMkv({
      unknownSegmentSize: true,
      unknownClusterSize: true,
      tracks: [
        { trackNumber: 2, trackType: 0x11, codecId: 'S_TEXT/UTF8', language: 'spa' }
      ],
      clusters: [
        {
          timecode: 0,
          blocks: [{ trackNumber: 2, relTimecode: 500, duration: 1000, payload: 'Cluster 1' }]
        },
        {
          timecode: 5000,
          blocks: [{ trackNumber: 2, relTimecode: 0, duration: 1000, payload: 'Cluster 2' }]
        }
      ]
    });

    const blob = new Blob([mkv]);
    const progressValues = [];
    const { bestTrack } = await extractMkvSubtitles(blob, {
      targetLanguage: 'es',
      onProgress: (p) => progressValues.push(p)
    });

    assert.ok(bestTrack);
    assert.match(bestTrack.content, /Cluster 1/);
    assert.match(bestTrack.content, /Cluster 2/);
    assert.ok(progressValues.length >= 1);
    assert.equal(progressValues[progressValues.length - 1], 1);
  });

  it('rejects invalid/non-EBML buffers cleanly and never hangs on corrupt VINTs', async () => {
    // Empty buffer
    await assert.rejects(() => extractMkvSubtitles(new Uint8Array(0)), /Not a valid Matroska\/EBML/);

    // Non-EBML text
    await assert.rejects(
      () => extractMkvSubtitles(new TextEncoder().encode('This is not an MKV file')),
      /Not a valid Matroska\/EBML/
    );

    // Unsupported DocType
    const badDocType = buildSyntheticMkv({ docType: 'somethingelse' });
    await assert.rejects(() => extractMkvSubtitles(badDocType), /Unsupported EBML DocType/);

    // Corrupt VINTs (all 0x00 bytes inside Cluster) should terminate cleanly without hanging
    const validPrefix = buildSyntheticMkv({
      tracks: [{ trackNumber: 2, trackType: 0x11, codecId: 'S_TEXT/UTF8', language: 'eng' }],
      clusters: []
    });
    const corruptTail = new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 0x88, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const corruptBuf = concatBytes(validPrefix, corruptTail);
    const res = await extractMkvSubtitles(corruptBuf, { targetLanguage: 'en' });
    assert.equal(res.tracks.length, 1);
  });

  it('helper utilities format timestamps and detect .mkv filenames', () => {
    assert.equal(isSupportedMkvFile('Episode.01.MKV'), true);
    assert.equal(isSupportedMkvFile({ name: 'test.mkv' }), true);
    assert.equal(isSupportedMkvFile('test.mp4'), false);
    assert.equal(formatAssTime(3661250), '1:01:01.25');
    assert.equal(formatSrtTime(3661250), '01:01:01,250');
  });
});
