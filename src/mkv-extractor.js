// Zero-dependency client-side EBML/Matroska (.mkv) subtitle extractor.
// Parses EBML header, Segment, Info, Tracks, and Clusters to extract S_TEXT/ASS,
// S_TEXT/SSA, and S_TEXT/UTF8 tracks (including zlib/header-stripping encodings)
// without loading video/audio payloads into memory when given a Blob/File.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.CRPlusMkv = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this, function () {
  // EBML / Matroska Element IDs
  const ID_EBML = 0x1a45dfa3;
  const ID_DOCTYPE = 0x4282;
  const ID_SEGMENT = 0x18538067;
  const ID_SEEK_HEAD = 0x114d9b74;
  const ID_INFO = 0x1549a966;
  const ID_TIMECODE_SCALE = 0x2ad7b1;
  const ID_TRACKS = 0x1654ae6b;
  const ID_TRACK_ENTRY = 0xae;
  const ID_TRACK_NUMBER = 0xd7;
  const ID_TRACK_TYPE = 0x83;
  const ID_FLAG_DEFAULT = 0x88;
  const ID_FLAG_FORCED = 0x55aa;
  const ID_DEFAULT_DURATION = 0x23e383;
  const ID_NAME = 0x536e;
  const ID_LANGUAGE = 0x22b59c;
  const ID_LANGUAGE_BCP47 = 0x22b59d;
  const ID_CODEC_ID = 0x86;
  const ID_CODEC_PRIVATE = 0x63a2;
  const ID_CONTENT_ENCODINGS = 0x6d80;
  const ID_CONTENT_ENCODING = 0x6240;
  const ID_CONTENT_ENCODING_ORDER = 0x5031;
  const ID_CONTENT_ENCODING_SCOPE = 0x5032;
  const ID_CONTENT_ENCODING_TYPE = 0x5033;
  const ID_CONTENT_COMPRESSION = 0x5034;
  const ID_CONTENT_COMP_ALGO = 0x4254;
  const ID_CONTENT_COMP_SETTINGS = 0x4255;
  const ID_CLUSTER = 0x1f43b675;
  const ID_TIMECODE = 0xe7;
  const ID_SIMPLE_BLOCK = 0xa3;
  const ID_BLOCK_GROUP = 0xa0;
  const ID_BLOCK = 0xa1;
  const ID_BLOCK_DURATION = 0x9b;
  const ID_CUES = 0x1c53bb6b;
  const ID_ATTACHMENTS = 0x1941a469;
  const ID_CHAPTERS = 0x1043a770;
  const ID_TAGS = 0x1254c367;

  const SEGMENT_LEVEL_IDS = new Set([
    ID_SEEK_HEAD,
    ID_INFO,
    ID_TRACKS,
    ID_CLUSTER,
    ID_CUES,
    ID_ATTACHMENTS,
    ID_CHAPTERS,
    ID_TAGS
  ]);

  const TRACK_TYPE_SUBTITLE = 0x11;
  const DEFAULT_TIMECODE_SCALE = 1000000; // 1ms per tick
  const DEFAULT_BLOCK_DURATION_MS = 3000;
  const MAX_ELEMENT_ITERATIONS = 5_000_000;
  const CHUNK_SIZE = 256 * 1024;
  const MAX_SUBTITLE_BLOCK_BYTES = 4 * 1024 * 1024;

  const SUPPORTED_CODECS = {
    'S_TEXT/ASS': 'ass',
    'S_TEXT/SSA': 'ass',
    'S_ASS': 'ass',
    'S_SSA': 'ass',
    'S_TEXT/UTF8': 'srt'
  };

  // Map 2-letter BCP-47 language codes to ISO 639-2B/T equivalents and common names
  const LANG_ALIASES = {
    es: ['es', 'spa', 'spanish', 'español', 'espanol', 'castellano', 'latino'],
    en: ['en', 'eng', 'english', 'inglés', 'ingles'],
    ja: ['ja', 'jpn', 'japanese', 'japonés', 'japones'],
    pt: ['pt', 'por', 'portuguese', 'português', 'portugues'],
    fr: ['fr', 'fre', 'fra', 'french', 'français', 'francais'],
    de: ['de', 'ger', 'deu', 'german', 'deutsch'],
    it: ['it', 'ita', 'italian', 'italiano'],
    ar: ['ar', 'ara', 'arabic'],
    id: ['id', 'ind', 'indonesian'],
    vi: ['vi', 'vie', 'vietnamese']
  };

  const textDecoder = new TextDecoder('utf-8', { fatal: false });

  function isSupportedMkvFile(fileOrName) {
    const name = typeof fileOrName === 'string' ? fileOrName : fileOrName?.name || '';
    return /\.mkv$/i.test(name);
  }

  // --- Buffered Binary Reader (supports Uint8Array, ArrayBuffer, Blob/File) ---

  function createReader(input) {
    if (input instanceof ArrayBuffer) {
      return createMemoryReader(new Uint8Array(input));
    }
    if (ArrayBuffer.isView(input)) {
      return createMemoryReader(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    }
    if (input && typeof input.slice === 'function' && typeof input.size === 'number') {
      return createBlobReader(input);
    }
    throw new Error('Unsupported MKV input: expected File, Blob, ArrayBuffer, or Uint8Array');
  }

  function createMemoryReader(bytes) {
    const size = bytes.byteLength;
    return {
      size,
      async readBytes(pos, len) {
        if (pos < 0 || pos >= size || len <= 0) return new Uint8Array(0);
        const end = Math.min(size, pos + len);
        return bytes.subarray(pos, end);
      },
      async readByte(pos) {
        if (pos < 0 || pos >= size) return -1;
        return bytes[pos];
      }
    };
  }

  function createBlobReader(blob) {
    const size = blob.size;
    let buf = new Uint8Array(0);
    let bufStart = 0;
    let bufEnd = 0;

    async function ensure(pos, len) {
      if (pos < 0 || pos >= size) return false;
      const neededEnd = Math.min(size, pos + len);
      if (pos >= bufStart && neededEnd <= bufEnd) return true;
      const fetchLen = Math.max(neededEnd - pos, CHUNK_SIZE);
      const sliceEnd = Math.min(size, pos + fetchLen);
      const ab = await blob.slice(pos, sliceEnd).arrayBuffer();
      buf = new Uint8Array(ab);
      bufStart = pos;
      bufEnd = pos + buf.byteLength;
      return pos < bufEnd;
    }

    return {
      size,
      async readBytes(pos, len) {
        if (pos < 0 || pos >= size || len <= 0) return new Uint8Array(0);
        const clampedLen = Math.min(len, size - pos);
        if (clampedLen > CHUNK_SIZE) {
          const ab = await blob.slice(pos, pos + clampedLen).arrayBuffer();
          return new Uint8Array(ab);
        }
        const ok = await ensure(pos, clampedLen);
        if (!ok) return new Uint8Array(0);
        const relStart = pos - bufStart;
        const relEnd = Math.min(buf.byteLength, relStart + clampedLen);
        return buf.subarray(relStart, relEnd);
      },
      async readByte(pos) {
        if (pos < 0 || pos >= size) return -1;
        const ok = await ensure(pos, 1);
        if (!ok) return -1;
        return buf[pos - bufStart];
      }
    };
  }

  // --- EBML VINT & Primitive Readers ---

  function vintLengthFromFirstByte(firstByte) {
    if (firstByte === 0) return 0; // Invalid VINT
    for (let i = 0; i < 8; i++) {
      if ((firstByte & (0x80 >> i)) !== 0) return i + 1;
    }
    return 0;
  }

  async function readElementId(reader, pos, limit) {
    if (pos >= limit) return null;
    const first = await reader.readByte(pos);
    if (first <= 0) return null;
    const length = vintLengthFromFirstByte(first);
    if (length === 0 || length > 4 || pos + length > limit) return null;
    const bytes = await reader.readBytes(pos, length);
    if (bytes.byteLength < length) return null;
    let value = 0;
    for (let i = 0; i < length; i++) {
      value = value * 256 + bytes[i];
    }
    return { value, length };
  }

  async function readElementSize(reader, pos, limit) {
    if (pos >= limit) return null;
    const first = await reader.readByte(pos);
    if (first <= 0) return null;
    const length = vintLengthFromFirstByte(first);
    if (length === 0 || length > 8 || pos + length > limit) return null;
    const bytes = await reader.readBytes(pos, length);
    if (bytes.byteLength < length) return null;

    const mask = (0x80 >> (length - 1)) - 1;
    const firstVal = bytes[0] & mask;

    // Check if all data bits are 1 (EBML unknown size)
    let allOnes = firstVal === mask;
    let value = firstVal;
    for (let i = 1; i < length; i++) {
      if (bytes[i] !== 0xff) allOnes = false;
      value = value * 256 + bytes[i];
    }
    if (allOnes) {
      return { value: -1, length, unknown: true };
    }
    if (!Number.isSafeInteger(value) || value < 0) {
      return null;
    }
    return { value, length, unknown: false };
  }

  function readVintSync(bytes, offset) {
    if (offset >= bytes.byteLength) return null;
    const first = bytes[offset];
    if (first === 0) return null;
    const length = vintLengthFromFirstByte(first);
    if (length === 0 || length > 8 || offset + length > bytes.byteLength) return null;
    const mask = (0x80 >> (length - 1)) - 1;
    let value = bytes[offset] & mask;
    for (let i = 1; i < length; i++) {
      value = value * 256 + bytes[offset + i];
    }
    return { value, length };
  }

  function readUint(bytes) {
    let val = 0;
    for (let i = 0; i < bytes.byteLength; i++) {
      val = val * 256 + bytes[i];
    }
    return val;
  }

  function readUtf8(bytes) {
    return textDecoder.decode(bytes).replace(/\0+$/, '');
  }

  // --- ContentEncodings Decompression ---

  async function inflateZlib(bytes) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('zlib decompression is not supported in this environment');
    }
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    writer.write(bytes).catch(() => {});
    writer.close().catch(() => {});

    const reader = ds.readable.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
        if (total > MAX_SUBTITLE_BLOCK_BYTES) {
          throw new Error('Decompressed subtitle block exceeds safety limit');
        }
      }
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  async function decodeContent(bytes, encodings, requiredScopeBit) {
    if (!encodings || encodings.length === 0) return bytes;
    // Reverse order when decoding (highest ContentEncodingOrder first)
    const applicable = encodings
      .filter((e) => e.type === 0 && (e.scope & requiredScopeBit) !== 0)
      .sort((a, b) => b.order - a.order);

    let data = bytes;
    for (const enc of applicable) {
      if (enc.algo === 0) {
        data = await inflateZlib(data);
      } else if (enc.algo === 3 && enc.settings && enc.settings.byteLength > 0) {
        const merged = new Uint8Array(enc.settings.byteLength + data.byteLength);
        merged.set(enc.settings, 0);
        merged.set(data, enc.settings.byteLength);
        data = merged;
      }
    }
    return data;
  }

  // --- Track & Encoding Parsers ---

  async function parseContentEncodings(reader, start, end) {
    const encodings = [];
    let pos = start;
    while (pos < end) {
      const idObj = await readElementId(reader, pos, end);
      if (!idObj) break;
      const sizeObj = await readElementSize(reader, pos + idObj.length, end);
      if (!sizeObj) break;
      const dataStart = pos + idObj.length + sizeObj.length;
      const dataEnd = sizeObj.unknown ? end : Math.min(end, dataStart + sizeObj.value);
      if (dataEnd < dataStart) break;

      if (idObj.value === ID_CONTENT_ENCODING) {
        const enc = await parseContentEncoding(reader, dataStart, dataEnd);
        if (enc) encodings.push(enc);
      }
      if (dataEnd <= pos) break;
      pos = dataEnd;
    }
    return encodings;
  }

  async function parseContentEncoding(reader, start, end) {
    const enc = { order: 0, scope: 1, type: 0, algo: 0, settings: null };
    let pos = start;
    while (pos < end) {
      const idObj = await readElementId(reader, pos, end);
      if (!idObj) break;
      const sizeObj = await readElementSize(reader, pos + idObj.length, end);
      if (!sizeObj) break;
      const dataStart = pos + idObj.length + sizeObj.length;
      const dataEnd = sizeObj.unknown ? end : Math.min(end, dataStart + sizeObj.value);
      if (dataEnd < dataStart) break;

      if (idObj.value === ID_CONTENT_ENCODING_ORDER) {
        enc.order = readUint(await reader.readBytes(dataStart, dataEnd - dataStart));
      } else if (idObj.value === ID_CONTENT_ENCODING_SCOPE) {
        enc.scope = readUint(await reader.readBytes(dataStart, dataEnd - dataStart));
      } else if (idObj.value === ID_CONTENT_ENCODING_TYPE) {
        enc.type = readUint(await reader.readBytes(dataStart, dataEnd - dataStart));
      } else if (idObj.value === ID_CONTENT_COMPRESSION) {
        let cPos = dataStart;
        while (cPos < dataEnd) {
          const cId = await readElementId(reader, cPos, dataEnd);
          if (!cId) break;
          const cSize = await readElementSize(reader, cPos + cId.length, dataEnd);
          if (!cSize) break;
          const cStart = cPos + cId.length + cSize.length;
          const cEnd = cSize.unknown ? dataEnd : Math.min(dataEnd, cStart + cSize.value);
          if (cEnd < cStart) break;
          if (cId.value === ID_CONTENT_COMP_ALGO) {
            enc.algo = readUint(await reader.readBytes(cStart, cEnd - cStart));
          } else if (cId.value === ID_CONTENT_COMP_SETTINGS) {
            enc.settings = (await reader.readBytes(cStart, cEnd - cStart)).slice();
          }
          if (cEnd <= cPos) break;
          cPos = cEnd;
        }
      }
      if (dataEnd <= pos) break;
      pos = dataEnd;
    }
    return enc;
  }

  async function parseTracks(reader, start, end) {
    const tracks = [];
    let pos = start;
    while (pos < end) {
      const idObj = await readElementId(reader, pos, end);
      if (!idObj) break;
      const sizeObj = await readElementSize(reader, pos + idObj.length, end);
      if (!sizeObj) break;
      const dataStart = pos + idObj.length + sizeObj.length;
      const dataEnd = sizeObj.unknown ? end : Math.min(end, dataStart + sizeObj.value);
      if (dataEnd < dataStart) break;

      if (idObj.value === ID_TRACK_ENTRY) {
        const entry = await parseTrackEntry(reader, dataStart, dataEnd);
        if (entry && entry.trackType === TRACK_TYPE_SUBTITLE && entry.format) {
          tracks.push(entry);
        }
      }
      if (dataEnd <= pos) break;
      pos = dataEnd;
    }
    return tracks;
  }

  async function parseTrackEntry(reader, start, end) {
    const entry = {
      trackNumber: 0,
      trackType: 0,
      codecId: '',
      format: null,
      codecPrivateRaw: null,
      codecPrivate: '',
      language: 'eng',
      languageBcp47: '',
      name: '',
      isDefault: true,
      isForced: false,
      defaultDurationNs: 0,
      encodings: [],
      cues: []
    };

    let pos = start;
    while (pos < end) {
      const idObj = await readElementId(reader, pos, end);
      if (!idObj) break;
      const sizeObj = await readElementSize(reader, pos + idObj.length, end);
      if (!sizeObj) break;
      const dataStart = pos + idObj.length + sizeObj.length;
      const dataEnd = sizeObj.unknown ? end : Math.min(end, dataStart + sizeObj.value);
      if (dataEnd < dataStart) break;

      const len = dataEnd - dataStart;
      switch (idObj.value) {
        case ID_TRACK_NUMBER:
          entry.trackNumber = readUint(await reader.readBytes(dataStart, len));
          break;
        case ID_TRACK_TYPE:
          entry.trackType = readUint(await reader.readBytes(dataStart, len));
          break;
        case ID_CODEC_ID:
          entry.codecId = readUtf8(await reader.readBytes(dataStart, len)).trim();
          entry.format = SUPPORTED_CODECS[entry.codecId] || null;
          break;
        case ID_CODEC_PRIVATE:
          if (len <= MAX_SUBTITLE_BLOCK_BYTES) {
            entry.codecPrivateRaw = (await reader.readBytes(dataStart, len)).slice();
          }
          break;
        case ID_LANGUAGE:
          entry.language = readUtf8(await reader.readBytes(dataStart, len)).trim() || 'eng';
          break;
        case ID_LANGUAGE_BCP47:
          entry.languageBcp47 = readUtf8(await reader.readBytes(dataStart, len)).trim();
          break;
        case ID_NAME:
          entry.name = readUtf8(await reader.readBytes(dataStart, len)).trim();
          break;
        case ID_FLAG_DEFAULT:
          entry.isDefault = readUint(await reader.readBytes(dataStart, len)) !== 0;
          break;
        case ID_FLAG_FORCED:
          entry.isForced = readUint(await reader.readBytes(dataStart, len)) !== 0;
          break;
        case ID_DEFAULT_DURATION:
          entry.defaultDurationNs = readUint(await reader.readBytes(dataStart, len));
          break;
        case ID_CONTENT_ENCODINGS:
          entry.encodings = await parseContentEncodings(reader, dataStart, dataEnd);
          break;
        default:
          break;
      }

      if (dataEnd <= pos) break;
      pos = dataEnd;
    }

    if (entry.codecPrivateRaw) {
      const decodedPrivate = await decodeContent(entry.codecPrivateRaw, entry.encodings, 2);
      entry.codecPrivate = readUtf8(decodedPrivate);
    }

    return entry;
  }

  // --- Block Parsing & Subtitle Reconstruction ---

  function extractBlockFrames(blockBytes) {
    const trackVint = readVintSync(blockBytes, 0);
    if (!trackVint) return null;
    const headerEnd = trackVint.length + 3; // trackNumber + int16 timecode + flags
    if (headerEnd > blockBytes.byteLength) return null;

    const rawTc = (blockBytes[trackVint.length] << 8) | blockBytes[trackVint.length + 1];
    const relTimecode = rawTc >= 0x8000 ? rawTc - 0x10000 : rawTc;
    const flags = blockBytes[trackVint.length + 2];
    const lacing = (flags >> 1) & 0x03;

    const frames = [];
    if (lacing === 0) {
      frames.push(blockBytes.subarray(headerEnd));
    } else if (headerEnd < blockBytes.byteLength) {
      // Basic support for laced subtitle blocks (rare, but safe)
      const frameCount = blockBytes[headerEnd] + 1;
      let offset = headerEnd + 1;
      if (lacing === 2) {
        // Fixed-size lacing
        const remaining = blockBytes.byteLength - offset;
        const frameSize = Math.floor(remaining / frameCount);
        for (let i = 0; i < frameCount && offset + frameSize <= blockBytes.byteLength; i++) {
          frames.push(blockBytes.subarray(offset, offset + frameSize));
          offset += frameSize;
        }
      } else if (lacing === 1) {
        // Xiph lacing
        const sizes = [];
        for (let i = 0; i < frameCount - 1 && offset < blockBytes.byteLength; i++) {
          let sz = 0;
          while (offset < blockBytes.byteLength) {
            const b = blockBytes[offset++];
            sz += b;
            if (b !== 255) break;
          }
          sizes.push(sz);
        }
        for (const sz of sizes) {
          if (offset + sz > blockBytes.byteLength) break;
          frames.push(blockBytes.subarray(offset, offset + sz));
          offset += sz;
        }
        if (offset <= blockBytes.byteLength) {
          frames.push(blockBytes.subarray(offset));
        }
      } else {
        // Fallback: treat remainder as single frame
        frames.push(blockBytes.subarray(headerEnd));
      }
    }

    return {
      trackNumber: trackVint.value,
      relTimecode,
      frames
    };
  }

  function splitWithLimit(str, sep, limit) {
    const parts = [];
    let idx = 0;
    for (let i = 0; i < limit - 1; i++) {
      const next = str.indexOf(sep, idx);
      if (next === -1) break;
      parts.push(str.slice(idx, next));
      idx = next + sep.length;
    }
    parts.push(str.slice(idx));
    return parts;
  }

  function pad2(n) {
    return n < 10 ? `0${n}` : String(n);
  }

  function pad3(n) {
    if (n < 10) return `00${n}`;
    if (n < 100) return `0${n}`;
    return String(n);
  }

  function formatAssTime(ms) {
    const clamped = Math.max(0, Math.round(ms));
    const totalCs = Math.round(clamped / 10);
    const h = Math.floor(totalCs / 360000);
    const m = Math.floor((totalCs % 360000) / 6000);
    const s = Math.floor((totalCs % 6000) / 100);
    const cs = totalCs % 100;
    return `${h}:${pad2(m)}:${pad2(s)}.${pad2(cs)}`;
  }

  function formatSrtTime(ms) {
    const clamped = Math.max(0, Math.round(ms));
    const h = Math.floor(clamped / 3600000);
    const m = Math.floor((clamped % 3600000) / 60000);
    const s = Math.floor((clamped % 60000) / 1000);
    const millis = clamped % 1000;
    return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(millis)}`;
  }

  function buildAssContent(track) {
    let header = (track.codecPrivate || '').replace(/\r\n/g, '\n').trim();
    if (!header) {
      header = [
        '[Script Info]',
        'ScriptType: v4.00+',
        'PlayResX: 1280',
        'PlayResY: 720',
        '',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
        'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,20,20,24,1'
      ].join('\n');
    }

    const hasEventsSection = /^\[Events\]/im.test(header);
    const hasEventsFormat = hasEventsSection && /^\[Events\][\s\S]*?^Format:/im.test(header);

    const lines = [header];
    if (!hasEventsSection) {
      lines.push('');
      lines.push('[Events]');
      lines.push('Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');
    } else if (!hasEventsFormat) {
      lines.push('Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');
    }

    const sorted = [...track.cues].sort((a, b) => a.startMs - b.startMs || a.readOrder - b.readOrder);

    for (const cue of sorted) {
      // Matroska ASS block: ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
      const parts = splitWithLimit(cue.payload, ',', 9);
      let layer = '0';
      let style = 'Default';
      let name = '';
      let marginL = '0';
      let marginR = '0';
      let marginV = '0';
      let effect = '';
      let text = cue.payload;

      if (parts.length >= 9) {
        layer = parts[1].trim() || '0';
        style = parts[2].trim() || 'Default';
        name = parts[3].trim();
        marginL = parts[4].trim() || '0';
        marginR = parts[5].trim() || '0';
        marginV = parts[6].trim() || '0';
        effect = parts[7].trim();
        text = parts[8];
      }

      const startStr = formatAssTime(cue.startMs);
      const endStr = formatAssTime(Math.max(cue.startMs + 50, cue.endMs));
      lines.push(`Dialogue: ${layer},${startStr},${endStr},${style},${name},${marginL},${marginR},${marginV},${effect},${text}`);
    }

    return lines.join('\n') + '\n';
  }

  function buildSrtContent(track) {
    const sorted = [...track.cues].sort((a, b) => a.startMs - b.startMs);
    const blocks = [];
    let index = 1;
    for (const cue of sorted) {
      const text = cue.payload.replace(/\r\n/g, '\n').trim();
      if (!text) continue;
      const startStr = formatSrtTime(cue.startMs);
      const endStr = formatSrtTime(Math.max(cue.startMs + 50, cue.endMs));
      blocks.push(`${index}\n${startStr} --> ${endStr}\n${text}`);
      index++;
    }
    return blocks.join('\n\n') + (blocks.length > 0 ? '\n' : '');
  }

  // --- Track Selection ---

  function normalizeLang(lang) {
    return String(lang || '').trim().toLowerCase();
  }

  function trackMatchesLanguage(track, targetLang) {
    const target = normalizeLang(targetLang).split(/[-_]/)[0];
    if (!target) return 0;

    const aliases = LANG_ALIASES[target] || [target];
    const langCode = normalizeLang(track.language).split(/[-_]/)[0];
    const bcpCode = normalizeLang(track.languageBcp47).split(/[-_]/)[0];
    const nameLower = normalizeLang(track.name);

    if (bcpCode && (bcpCode === target || aliases.includes(bcpCode))) return 3;
    if (langCode && (langCode === target || aliases.includes(langCode))) return 3;
    if (nameLower) {
      for (const alias of aliases) {
        if (alias.length >= 3 && nameLower.includes(alias)) return 2;
      }
    }
    return 0;
  }

  function selectBestTrack(tracks, targetLanguage = 'es') {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;

    let best = tracks[0];
    let bestScore = -Infinity;

    for (let i = 0; i < tracks.length; i++) {
      const tr = tracks[i];
      const langScore = trackMatchesLanguage(tr, targetLanguage);
      const formatScore = tr.format === 'ass' ? 10 : 0;
      const forcedPenalty = tr.isForced ? -5 : 0;
      const signsPenalty = /\b(signs?|songs?|carteles)\b/i.test(tr.name || '') ? -3 : 0;
      const hasContentScore = tr.content && tr.content.trim().length > 0 ? 2 : -50;
      // Preserve first-track tiebreaker with tiny negative index offset
      const score = langScore * 100 + formatScore + forcedPenalty + signsPenalty + hasContentScore - i * 0.001;

      if (score > bestScore) {
        bestScore = score;
        best = tr;
      }
    }

    return best;
  }

  // --- Main MKV Extractor ---

  async function extractMkvSubtitles(input, options = {}) {
    const targetLanguage = options.targetLanguage || 'es';
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const reader = createReader(input);

    if (reader.size < 4) {
      throw new Error('Not a valid Matroska/EBML file (file too small)');
    }

    // Validate EBML header magic bytes (0x1A 0x45 0xDF 0xA3)
    const firstId = await readElementId(reader, 0, reader.size);
    if (!firstId || firstId.value !== ID_EBML) {
      throw new Error('Not a valid Matroska/EBML file (missing EBML header)');
    }
    const ebmlSize = await readElementSize(reader, firstId.length, reader.size);
    if (!ebmlSize || ebmlSize.unknown) {
      throw new Error('Invalid EBML header size');
    }

    const ebmlStart = firstId.length + ebmlSize.length;
    const ebmlEnd = Math.min(reader.size, ebmlStart + ebmlSize.value);

    // Check DocType inside EBML header
    let docType = '';
    let hdrPos = ebmlStart;
    while (hdrPos < ebmlEnd) {
      const idObj = await readElementId(reader, hdrPos, ebmlEnd);
      if (!idObj) break;
      const sizeObj = await readElementSize(reader, hdrPos + idObj.length, ebmlEnd);
      if (!sizeObj) break;
      const dStart = hdrPos + idObj.length + sizeObj.length;
      const dEnd = sizeObj.unknown ? ebmlEnd : Math.min(ebmlEnd, dStart + sizeObj.value);
      if (dEnd < dStart) break;
      if (idObj.value === ID_DOCTYPE) {
        docType = readUtf8(await reader.readBytes(dStart, dEnd - dStart)).trim().toLowerCase();
      }
      if (dEnd <= hdrPos) break;
      hdrPos = dEnd;
    }

    if (docType && docType !== 'matroska' && docType !== 'webm') {
      throw new Error(`Unsupported EBML DocType: ${docType}`);
    }

    // Locate Segment element
    let pos = ebmlEnd;
    let segStart = -1;
    let segEnd = reader.size;
    let topIters = 0;

    while (pos < reader.size && topIters++ < 1000) {
      const idObj = await readElementId(reader, pos, reader.size);
      if (!idObj) break;
      const sizeObj = await readElementSize(reader, pos + idObj.length, reader.size);
      if (!sizeObj) break;
      const dStart = pos + idObj.length + sizeObj.length;
      const dEnd = sizeObj.unknown ? reader.size : Math.min(reader.size, dStart + sizeObj.value);
      if (dEnd < dStart) break;

      if (idObj.value === ID_SEGMENT) {
        segStart = dStart;
        segEnd = dEnd;
        break;
      }
      if (dEnd <= pos) break;
      pos = dEnd;
    }

    if (segStart === -1) {
      throw new Error('No Matroska Segment found');
    }

    let timecodeScale = DEFAULT_TIMECODE_SCALE;
    const subtitleTracks = [];
    const subtitleTracksByNum = new Map();

    let lastProgress = -1;
    function reportProgress(currentPos) {
      if (!onProgress || reader.size <= 0) return;
      const ratio = Math.min(1, Math.max(0, currentPos / reader.size));
      if (ratio - lastProgress >= 0.02 || ratio === 1) {
        lastProgress = ratio;
        try {
          onProgress(ratio);
        } catch {
          // ignore callback errors
        }
      }
    }

    async function handleBlockPayload(blockBytes, clusterTimecode, blockDuration) {
      const parsed = extractBlockFrames(blockBytes);
      if (!parsed) return;
      const track = subtitleTracksByNum.get(parsed.trackNumber);
      if (!track) return;

      const startMs = ((clusterTimecode + parsed.relTimecode) * timecodeScale) / 1_000_000;
      let durationMs = DEFAULT_BLOCK_DURATION_MS;
      if (typeof blockDuration === 'number' && blockDuration > 0) {
        durationMs = (blockDuration * timecodeScale) / 1_000_000;
      } else if (track.defaultDurationNs > 0) {
        durationMs = track.defaultDurationNs / 1_000_000;
      }
      const endMs = startMs + durationMs;

      for (const frame of parsed.frames) {
        if (frame.byteLength === 0) continue;
        const decoded = await decodeContent(frame, track.encodings, 1);
        const payload = readUtf8(decoded);
        if (!payload) continue;

        let readOrder = track.cues.length;
        if (track.format === 'ass') {
          const firstComma = payload.indexOf(',');
          if (firstComma > 0) {
            const parsedOrder = Number.parseInt(payload.slice(0, firstComma), 10);
            if (Number.isFinite(parsedOrder)) readOrder = parsedOrder;
          }
        }
        track.cues.push({ startMs, endMs, payload, readOrder });
      }
    }

    // Parse Segment children
    pos = segStart;
    let iterations = 0;

    while (pos < segEnd && iterations++ < MAX_ELEMENT_ITERATIONS) {
      reportProgress(pos);

      const idObj = await readElementId(reader, pos, segEnd);
      if (!idObj) break;
      const sizeObj = await readElementSize(reader, pos + idObj.length, segEnd);
      if (!sizeObj) break;
      const dataStart = pos + idObj.length + sizeObj.length;
      const dataEnd = sizeObj.unknown ? segEnd : Math.min(segEnd, dataStart + sizeObj.value);
      if (dataEnd < dataStart) break;

      if (idObj.value === ID_INFO) {
        let iPos = dataStart;
        while (iPos < dataEnd) {
          const iId = await readElementId(reader, iPos, dataEnd);
          if (!iId) break;
          const iSize = await readElementSize(reader, iPos + iId.length, dataEnd);
          if (!iSize) break;
          const iStart = iPos + iId.length + iSize.length;
          const iEnd = iSize.unknown ? dataEnd : Math.min(dataEnd, iStart + iSize.value);
          if (iEnd < iStart) break;
          if (iId.value === ID_TIMECODE_SCALE) {
            const scale = readUint(await reader.readBytes(iStart, iEnd - iStart));
            if (scale > 0) timecodeScale = scale;
          }
          if (iEnd <= iPos) break;
          iPos = iEnd;
        }
      } else if (idObj.value === ID_TRACKS) {
        const parsedTracks = await parseTracks(reader, dataStart, dataEnd);
        for (const tr of parsedTracks) {
          if (!subtitleTracksByNum.has(tr.trackNumber)) {
            subtitleTracks.push(tr);
            subtitleTracksByNum.set(tr.trackNumber, tr);
          }
        }
      } else if (idObj.value === ID_CLUSTER) {
        if (subtitleTracksByNum.size === 0 && !sizeObj.unknown) {
          // No subtitle tracks found yet; skip cluster quickly
          if (dataEnd <= pos) break;
          pos = dataEnd;
          continue;
        }

        let cPos = dataStart;
        let clusterTimecode = 0;
        let clusterUnknownEndedAt = -1;

        while (cPos < dataEnd && iterations++ < MAX_ELEMENT_ITERATIONS) {
          const cId = await readElementId(reader, cPos, dataEnd);
          if (!cId) break;

          // If Cluster has unknown size and we encounter a Segment-level sibling, stop Cluster here
          if (sizeObj.unknown && SEGMENT_LEVEL_IDS.has(cId.value)) {
            clusterUnknownEndedAt = cPos;
            break;
          }

          const cSize = await readElementSize(reader, cPos + cId.length, dataEnd);
          if (!cSize) break;
          const cStart = cPos + cId.length + cSize.length;
          const cEnd = cSize.unknown ? dataEnd : Math.min(dataEnd, cStart + cSize.value);
          if (cEnd < cStart) break;

          if (cId.value === ID_TIMECODE) {
            clusterTimecode = readUint(await reader.readBytes(cStart, cEnd - cStart));
          } else if (cId.value === ID_SIMPLE_BLOCK) {
            const blockLen = cEnd - cStart;
            if (blockLen >= 4 && blockLen <= MAX_SUBTITLE_BLOCK_BYTES && subtitleTracksByNum.size > 0) {
              // Peek track number first to skip video/audio blocks without reading their payloads
              const peek = await reader.readBytes(cStart, Math.min(12, blockLen));
              const trackVint = readVintSync(peek, 0);
              if (trackVint && subtitleTracksByNum.has(trackVint.value)) {
                const fullBlock = await reader.readBytes(cStart, blockLen);
                await handleBlockPayload(fullBlock, clusterTimecode, null);
              }
            }
          } else if (cId.value === ID_BLOCK_GROUP && subtitleTracksByNum.size > 0) {
            let gPos = cStart;
            let blockBytes = null;
            let blockDuration = null;

            while (gPos < cEnd) {
              const gId = await readElementId(reader, gPos, cEnd);
              if (!gId) break;
              const gSize = await readElementSize(reader, gPos + gId.length, cEnd);
              if (!gSize) break;
              const gStart = gPos + gId.length + gSize.length;
              const gEnd = gSize.unknown ? cEnd : Math.min(cEnd, gStart + gSize.value);
              if (gEnd < gStart) break;

              if (gId.value === ID_BLOCK) {
                const bLen = gEnd - gStart;
                if (bLen >= 4 && bLen <= MAX_SUBTITLE_BLOCK_BYTES) {
                  const peek = await reader.readBytes(gStart, Math.min(12, bLen));
                  const trackVint = readVintSync(peek, 0);
                  if (trackVint && subtitleTracksByNum.has(trackVint.value)) {
                    blockBytes = (await reader.readBytes(gStart, bLen)).slice();
                  }
                }
              } else if (gId.value === ID_BLOCK_DURATION) {
                blockDuration = readUint(await reader.readBytes(gStart, gEnd - gStart));
              }

              if (gEnd <= gPos) break;
              gPos = gEnd;
            }

            if (blockBytes) {
              await handleBlockPayload(blockBytes, clusterTimecode, blockDuration);
            }
          }

          if (cEnd <= cPos) break;
          cPos = cEnd;
        }

        if (clusterUnknownEndedAt !== -1) {
          pos = clusterUnknownEndedAt;
          continue;
        }
      }

      if (dataEnd <= pos) break;
      pos = dataEnd;
    }

    reportProgress(reader.size);

    const tracks = subtitleTracks.map((tr) => {
      const content = tr.format === 'ass' ? buildAssContent(tr) : buildSrtContent(tr);
      return {
        trackNumber: tr.trackNumber,
        codecId: tr.codecId,
        format: tr.format,
        language: tr.languageBcp47 || tr.language || 'und',
        name: tr.name || '',
        content,
        cueCount: tr.cues.length,
        isDefault: tr.isDefault,
        isForced: tr.isForced
      };
    });

    const bestTrack = selectBestTrack(tracks, targetLanguage);
    return { tracks, bestTrack };
  }

  return {
    extractMkvSubtitles,
    selectBestTrack,
    isSupportedMkvFile,
    formatAssTime,
    formatSrtTime
  };
});
