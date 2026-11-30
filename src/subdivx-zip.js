// Client-side Subdivx ZIP reader.
//
// Subdivx returns a ZIP holding one subtitle per episode. This reads it in the
// page/worker without any filesystem: no downloads API, no temp files, and no
// dependency beyond DecompressionStream, so the same module runs in Chrome and
// in the Node tests.

export const MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const SUBTITLE_EXTENSIONS = ['.srt', '.ass', '.ssa', '.vtt'];
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

const EPISODE_RE = /\bS(\d{1,2})E(\d{1,3})\b/i;
const EPISODE_X_RE = /\b(\d{1,2})x(\d{1,3})\b/i;
const CAP_RE = /\b(?:cap|cap[ií]tulo|episodio|ep)\s*[._-]?(\d{1,3})\b/i;

export function isZip(bytes) {
  return bytes?.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

export function isRar(bytes) {
  return (
    bytes?.length > 6 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x72 &&
    bytes[3] === 0x21
  );
}

function findEndOfCentralDirectory(view, length) {
  const floor = Math.max(0, length - 66_000);
  for (let offset = length - 22; offset >= floor; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

export function listEntries(bytes) {
  if (!isZip(bytes)) throw new Error('not a ZIP archive');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEndOfCentralDirectory(view, bytes.length);
  if (eocd < 0) throw new Error('ZIP end of central directory not found');

  const count = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = [];
  let offset = centralOffset;

  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readEntry(bytes, entry) {
  if (entry.uncompressedSize > MAX_UNCOMPRESSED_BYTES) throw new Error('subtitle file is too large');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(entry.localOffset, true) !== LOCAL_SIGNATURE) throw new Error('broken ZIP entry');
  // The local header's own name/extra lengths decide where the data starts; the
  // central directory's copy can differ.
  const nameLength = view.getUint16(entry.localOffset + 26, true);
  const extraLength = view.getUint16(entry.localOffset + 28, true);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const raw = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRaw(raw);
  throw new Error(`unsupported ZIP compression method ${entry.method}`);
}

function hasEpisode(name) {
  return EPISODE_RE.test(name) || EPISODE_X_RE.test(name);
}

function episodeScore(name, season, episode) {
  if (!episode) return 0;
  const explicit = name.match(EPISODE_RE) || name.match(EPISODE_X_RE);
  if (explicit) {
    const foundSeason = Number(explicit[1]);
    const foundEpisode = Number(explicit[2]);
    if (foundEpisode !== episode) return 0;
    if (season && foundSeason !== season) return 0;
    return 120;
  }
  const cap = name.match(CAP_RE);
  if (cap && Number(cap[1]) === episode) return 100;
  // A bare number between separators: "... Frieren_-_01_(Dual Audio).srt".
  if (new RegExp(`(?<!\\d)0?${episode}(?!\\d)`).test(name)) return 70;
  return 0;
}

export function pickSubtitle(entries, { season = null, episode = null } = {}) {
  const candidates = entries
    .map((entry) => entry.name)
    .filter(
      (name) =>
        name &&
        !name.endsWith('/') &&
        !name.includes('__MACOSX') &&
        SUBTITLE_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(extension))
    );
  if (!candidates.length) throw new Error('archive contains no .srt/.ass/.ssa/.vtt file');
  if (candidates.length === 1) return { name: candidates[0], pickedBy: 'single', fileCount: 1 };

  const scored = candidates
    .map((name) => ({ name, score: episodeScore(name, season, episode) }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  if (scored[0].score > 0) return { name: scored[0].name, pickedBy: 'episode', fileCount: candidates.length };

  const first = [...candidates].sort((a, b) => a.localeCompare(b))[0];
  return { name: first, pickedBy: 'first', fileCount: candidates.length };
}

export function formatForName(name, text = '') {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.ass') || lower.endsWith('.ssa')) return 'ass';
  if (lower.endsWith('.vtt')) return 'vtt';
  if (lower.endsWith('.srt')) return 'srt';
  const trimmed = String(text || '').replace(/^\ufeff[\s\r\n]*/, '');
  if (trimmed.startsWith('[Script Info]') || /^Dialogue:/m.test(trimmed)) return 'ass';
  if (trimmed.toUpperCase().startsWith('WEBVTT')) return 'vtt';
  return 'srt';
}

export async function extractSubtitle(bytes, { season = null, episode = null, filename = '' } = {}) {
  if (isRar(bytes)) throw new Error('RAR archives are not supported');

  if (isZip(bytes)) {
    const entries = listEntries(bytes);
    const picked = pickSubtitle(entries, { season, episode });
    const entry = entries.find((candidate) => candidate.name === picked.name);
    const raw = await readEntry(bytes, entry);
    const text = new TextDecoder('utf-8').decode(raw).replace(/^\ufeff/, '');
    return {
      filename: picked.name.split('/').pop(),
      format: formatForName(picked.name, text),
      text,
      pickedBy: picked.pickedBy,
      fileCount: picked.fileCount
    };
  }

  const text = new TextDecoder('utf-8').decode(bytes).replace(/^\ufeff/, '');
  const name = filename || 'subdivx.srt';
  return { filename: name.split('/').pop(), format: formatForName(name, text), text, pickedBy: 'raw', fileCount: 1 };
}

export { hasEpisode };
