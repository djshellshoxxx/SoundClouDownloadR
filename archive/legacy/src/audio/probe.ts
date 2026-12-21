import { fail, ok, type Result } from '../model/result';
import { ascii, id3v2Length, u16be, u16le, u32be, u32le, u64be, u8 } from './bytes';
import { type Box, boxAt, child, children } from './mp4-box';

export { sha256Hex } from '../io/hash';

/** Hostile-input bound. The whole file is held in memory, so keep it modest. */
export const MAX_AUDIO_BYTES = 200 * 1024 * 1024;

export type ProbeError = 'too-large' | 'unsupported' | 'corrupt';

export interface AudioReport {
  container: 'mp3' | 'flac' | 'wav' | 'mp4';
  codec: string;
  lossless: boolean;
  sampleRateHz: number | null;
  channels: number | null;
  bitDepth: number | null;
  durationSec: number | null;
  bitrate: {
    /** Declared by the stream/container (e.g. CBR frame bitrate). null if not declared or variable. */
    nominalKbps: number | null;
    /** Measured: payload bytes * 8 / duration. Includes container overhead inside the payload range. */
    averageKbps: number | null;
    vbr: boolean | null;
  };
  sizeBytes: number;
  /** Byte range of the compressed audio data. Tag writers must leave these bytes untouched. */
  payload: { start: number; end: number };
  /** All non-empty mdat payload ranges when an MP4 contains multiple mdat boxes. */
  payloadRanges?: { start: number; end: number }[];
  notes: string[];
}

/** Inspect an audio file from its bytes only. Never throws; malformed input yields an error result. */
export function inspectAudio(bytes: Uint8Array): Result<AudioReport, ProbeError> {
  if (bytes.length > MAX_AUDIO_BYTES) return fail('too-large', 'File is larger than the 200 MiB limit.');
  if (bytes.length < 12) return fail('unsupported', 'File is too small to be audio.');
  try {
    const id3 = id3v2Length(bytes);
    if (ascii(bytes, id3, 4) === 'fLaC') return probeFlac(bytes, id3);
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return probeWav(bytes);
    if (ascii(bytes, 4, 4) === 'ftyp') return probeMp4(bytes);
    const mp3 = probeMp3(bytes, id3);
    if (mp3) return ok(mp3);
    return fail('unsupported', 'Unrecognized audio format. Supported: MP3, FLAC, WAV, M4A/MP4 (inspection).');
  } catch {
    return fail('corrupt', 'The file is truncated or damaged.');
  }
}

// ---- FLAC -------------------------------------------------------------------------------------

export interface FlacBlock {
  type: number;
  last: boolean;
  /** Offset of the 4-byte block header. */
  start: number;
  dataStart: number;
  length: number;
}

/** Walk FLAC metadata blocks. Throws RangeError on truncation. */
export function flacBlocks(bytes: Uint8Array, flacStart: number): { blocks: FlacBlock[]; audioStart: number } {
  const blocks: FlacBlock[] = [];
  let pos = flacStart + 4;
  for (let i = 0; i < 1024; i++) {
    const h = u8(bytes, pos);
    const length = (u8(bytes, pos + 1) << 16) | (u8(bytes, pos + 2) << 8) | u8(bytes, pos + 3);
    const b: FlacBlock = { type: h & 0x7f, last: (h & 0x80) !== 0, start: pos, dataStart: pos + 4, length };
    if (b.dataStart + length > bytes.length) throw new RangeError('truncated block');
    blocks.push(b);
    pos = b.dataStart + length;
    if (b.last) return { blocks, audioStart: pos };
  }
  throw new RangeError('too many blocks');
}

function probeFlac(bytes: Uint8Array, flacStart: number): Result<AudioReport, ProbeError> {
  const { blocks, audioStart } = flacBlocks(bytes, flacStart);
  const si = blocks[0];
  if (!si || si.type !== 0 || si.length !== 34) return fail('corrupt', 'FLAC STREAMINFO is missing or malformed.');
  const d = si.dataStart + 10;
  const sampleRate = (u8(bytes, d) << 12) | (u8(bytes, d + 1) << 4) | (u8(bytes, d + 2) >> 4);
  const channels = ((u8(bytes, d + 2) >> 1) & 7) + 1;
  const bits = (((u8(bytes, d + 2) & 1) << 4) | (u8(bytes, d + 3) >> 4)) + 1;
  const total = (u8(bytes, d + 3) & 15) * 2 ** 32 + u32be(bytes, d + 4);
  if (sampleRate === 0) return fail('corrupt', 'FLAC sample rate is zero.');
  const durationSec = total > 0 ? total / sampleRate : null;
  const payload = { start: audioStart, end: bytes.length };
  return ok({
    container: 'flac', codec: 'FLAC', lossless: true, sampleRateHz: sampleRate, channels, bitDepth: bits, durationSec,
    bitrate: { nominalKbps: null, averageKbps: avgKbps(payload.end - payload.start, durationSec), vbr: true },
    sizeBytes: bytes.length, payload, notes: [],
  });
}

// ---- WAV --------------------------------------------------------------------------------------

const WAV_GUID_TAIL = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71] as const;

function extensibleSubFormatTag(bytes: Uint8Array, guidOffset: number): number {
  const tag = u16le(bytes, guidOffset);
  if (tag !== 1 && tag !== 3) return 0;
  if (u16le(bytes, guidOffset + 2) !== 0) return 0;
  for (let i = 0; i < WAV_GUID_TAIL.length; i++) {
    if (u8(bytes, guidOffset + 4 + i) !== WAV_GUID_TAIL[i]) return 0;
  }
  return tag;
}

function probeWav(bytes: Uint8Array): Result<AudioReport, ProbeError> {
  let pos = 12;
  let fmt: { tag: number; ch: number; sr: number; byteRate: number; blockAlign: number; bits: number } | null = null;
  let data: { start: number; end: number } | null = null;
  const notes: string[] = [];
  for (let i = 0; i < 4096 && pos + 8 <= bytes.length; i++) {
    const id = ascii(bytes, pos, 4);
    const size = u32le(bytes, pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      if (size < 16 || body + size > bytes.length) return fail('corrupt', 'WAV fmt chunk is truncated.');
      let tag = u16le(bytes, body);
      if (tag === 0xfffe) {
        if (size < 40) return fail('corrupt', 'WAVE_FORMAT_EXTENSIBLE fmt chunk is truncated.');
        tag = extensibleSubFormatTag(bytes, body + 24);
        if (tag === 0) return fail('unsupported', 'Unsupported WAVE_FORMAT_EXTENSIBLE SubFormat GUID.');
      }
      fmt = { tag, ch: u16le(bytes, body + 2), sr: u32le(bytes, body + 4), byteRate: u32le(bytes, body + 8), blockAlign: u16le(bytes, body + 12), bits: u16le(bytes, body + 14) };
      if (data) break;
    } else if (id === 'data') {
      const end = Math.min(body + size, bytes.length);
      if (size > bytes.length - body) notes.push('The data chunk is longer than the file: file may be truncated or streamed.');
      data = { start: body, end };
      if (fmt) break;
    }
    if (size > bytes.length - body) break;
    const next = body + size + (size & 1);
    if (next <= pos || next > bytes.length) break;
    pos = next;
  }
  if (!fmt) return fail('corrupt', 'WAV has no fmt chunk.');
  if (!data) return fail('corrupt', 'WAV has no data chunk.');
  if (fmt.sr === 0 || fmt.ch === 0 || fmt.blockAlign === 0) return fail('corrupt', 'WAV format fields are invalid.');
  const codec = fmt.tag === 1 ? 'PCM' : fmt.tag === 3 ? 'PCM float' : `WAV format 0x${fmt.tag.toString(16)}`;
  const lossless = fmt.tag === 1 || fmt.tag === 3;
  const durationSec = (data.end - data.start) / (fmt.byteRate || fmt.sr * fmt.blockAlign);
  const kbps = fmt.byteRate > 0 ? (fmt.byteRate * 8) / 1000 : null;
  return ok({
    container: 'wav', codec, lossless, sampleRateHz: fmt.sr, channels: fmt.ch, bitDepth: fmt.bits || null, durationSec,
    bitrate: { nominalKbps: kbps, averageKbps: kbps, vbr: false }, sizeBytes: bytes.length, payload: data,
    notes: [...notes, 'WAV tag and cover-art support is inconsistent across players and is not written by this app.'],
  });
}

// ---- MP3 --------------------------------------------------------------------------------------

const BR_V1 = [
  [], // index 0 unused
  [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], // L1
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], // L2
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], // L3
];
const BR_V2 = [
  [],
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], // L1
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], // L2/L3
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];
const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as const;

interface Mp3Header {
  version: 3 | 2 | 0; // MPEG1, MPEG2, MPEG2.5
  layer: 1 | 2 | 3;
  bitrateKbps: number;
  sampleRate: number;
  channels: number;
  frameLen: number;
  samples: number;
}

function mp3Header(b: Uint8Array, i: number): Mp3Header | null {
  if (i + 4 > b.length) return null;
  const b1 = u8(b, i + 1);
  if (u8(b, i) !== 0xff || (b1 & 0xe0) !== 0xe0) return null;
  const ver = (b1 >> 3) & 3;
  const layerBits = (b1 >> 1) & 3;
  if (ver === 1 || layerBits === 0) return null;
  const layer = (4 - layerBits) as 1 | 2 | 3;
  const b2 = u8(b, i + 2);
  const bi = b2 >> 4;
  const si = (b2 >> 2) & 3;
  if (bi === 0 || bi === 15 || si === 3) return null;
  const version = ver as 3 | 2 | 0;
  const table = version === 3 ? BR_V1 : BR_V2;
  const bitrateKbps = table[layer]?.[bi] ?? 0;
  const sampleRate = SR[version][si] ?? 0;
  if (!bitrateKbps || !sampleRate) return null;
  const pad = (b2 >> 1) & 1;
  const channels = (u8(b, i + 3) >> 6) === 3 ? 1 : 2;
  let frameLen: number;
  let samples: number;
  if (layer === 1) {
    frameLen = (Math.floor((12 * bitrateKbps * 1000) / sampleRate) + pad) * 4;
    samples = 384;
  } else if (layer === 2) {
    frameLen = Math.floor((144 * bitrateKbps * 1000) / sampleRate) + pad;
    samples = 1152;
  } else {
    samples = version === 3 ? 1152 : 576;
    frameLen = Math.floor(((version === 3 ? 144 : 72) * bitrateKbps * 1000) / sampleRate) + pad;
  }
  return frameLen >= 4 ? { version, layer, bitrateKbps, sampleRate, channels, frameLen, samples } : null;
}

/** Position of the first sync that begins a chain of up to 3 valid consecutive frames. */
function findMp3Start(b: Uint8Array, from: number, end: number): number {
  const limit = Math.min(end, from + 262144);
  for (let i = from; i + 4 <= limit; i++) {
    if (u8(b, i) !== 0xff) continue;
    const firstH = mp3Header(b, i);
    if (!firstH || i + firstH.frameLen > end) continue;
    let pos = i + firstH.frameLen;
    let n = 1;
    while (n < 3 && pos !== end) {
      const h = mp3Header(b, pos);
      if (!h || h.version !== firstH.version || h.layer !== firstH.layer || h.sampleRate !== firstH.sampleRate || pos + h.frameLen > end) break;
      pos += h.frameLen;
      n++;
    }
    if (n >= 3 || (pos === end && (n >= 2 || (n === 1 && from === 0 && b.length <= 2048)))) return i;
  }
  return -1;
}

function probeMp3(b: Uint8Array, from: number): AudioReport | null {
  const hasV1 = b.length >= from + 128 && ascii(b, b.length - 128, 3) === 'TAG';
  const end = hasV1 ? b.length - 128 : b.length;
  const start = findMp3Start(b, from, end);
  if (start < 0) return null;

  const first = mp3Header(b, start);
  if (!first) return null;
  const matchesFirst = (h: Mp3Header): boolean => h.version === first.version && h.layer === first.layer && h.sampleRate === first.sampleRate;
  // A Xing/Info/VBRI header lives inside the first frame and is not audio.
  const side = first.version === 3 ? (first.channels === 1 ? 17 : 32) : first.channels === 1 ? 9 : 17;
  const tagAt = start + 4 + side;
  let xingKind: string | null = null;
  if (tagAt + 4 <= end) {
    const t = ascii(b, tagAt, 4);
    if (t === 'Xing' || t === 'Info') xingKind = t;
  }
  if (!xingKind && start + 36 + 4 <= end && ascii(b, start + 36, 4) === 'VBRI') xingKind = 'VBRI';

  let pos = start;
  let frames = 0;
  let samples = 0;
  const rates = new Set<number>();
  let lastEnd = start;
  for (let guard = 0; guard < 10_000_000 && pos + 4 <= end; guard++) {
    let h = mp3Header(b, pos);
    if (!h || !matchesFirst(h)) {
      let found = -1;
      for (let j = pos + 1; j < Math.min(end - 3, pos + 4096); j++) {
        const cand = mp3Header(b, j);
        if (cand && matchesFirst(cand)) { found = j; break; }
      }
      if (found < 0) break;
      pos = found;
      h = mp3Header(b, pos);
      if (!h || !matchesFirst(h)) break;
    }
    if (pos + h.frameLen > end) break;
    const isInfo = xingKind !== null && pos === start;
    if (!isInfo) {
      frames++;
      samples += h.samples;
      rates.add(h.bitrateKbps);
    }
    pos += h.frameLen;
    lastEnd = pos;
  }
  if (frames === 0) return null;
  const durationSec = samples / first.sampleRate;
  const payload = { start, end: lastEnd };
  const vbr = rates.size > 1 || xingKind === 'Xing' || xingKind === 'VBRI';
  const notes: string[] = [];
  if (hasV1) notes.push('An ID3v1 tag follows the audio.');
  return {
    container: 'mp3',
    codec: first.layer === 3 ? 'MP3' : first.layer === 2 ? 'MP2' : 'MP1',
    lossless: false,
    sampleRateHz: first.sampleRate,
    channels: first.channels,
    bitDepth: null,
    durationSec,
    bitrate: { nominalKbps: vbr ? null : first.bitrateKbps, averageKbps: avgKbps(payload.end - payload.start, durationSec), vbr },
    sizeBytes: b.length,
    payload,
    notes,
  };
}

// ---- MP4 / M4A --------------------------------------------------------------------------------

function hasTfhdInTrak(b: Uint8Array, trak: Box): boolean {
  for (const kid of children(b, trak)) {
    if (kid.type === 'tfhd') return true;
    if (kid.type === 'traf' && children(b, kid).some((c) => c.type === 'tfhd')) return true;
  }
  return false;
}

function probeMp4(bytes: Uint8Array): Result<AudioReport, ProbeError> {
  const top = children(bytes, { type: '', start: 0, header: 0, end: bytes.length, truncated: false });
  const moov = top.find((x) => x.type === 'moov');
  const mdats = top.filter((x) => x.type === 'mdat');
  const nonEmptyMdats = mdats.filter((x) => x.end > x.start + x.header);
  const primaryMdat = nonEmptyMdats[0];
  if (!moov) return fail('corrupt', 'MP4 has no moov box: file is incomplete or not a normal audio file.');
  if (moov.truncated) return fail('corrupt', 'MP4 moov box is truncated.');

  const moovChildren = children(bytes, moov);
  const fragmented =
    top.some((x) => x.type === 'moof') ||
    moovChildren.some((x) => x.type === 'mvex') ||
    moovChildren.some((x) => x.type === 'trak' && hasTfhdInTrak(bytes, x));

  for (const trak of moovChildren.filter((x) => x.type === 'trak')) {
    const mdia = child(bytes, trak, 'mdia');
    const hdlr = mdia && child(bytes, mdia, 'hdlr');
    if (!mdia || !hdlr || hdlr.start + hdlr.header + 12 > hdlr.end || ascii(bytes, hdlr.start + hdlr.header + 8, 4) !== 'soun') continue;
    const mdhd = child(bytes, mdia, 'mdhd');
    const stbl = (() => { const minf = child(bytes, mdia, 'minf'); return minf && child(bytes, minf, 'stbl'); })();
    const stsd = stbl && child(bytes, stbl, 'stsd');
    if (!mdhd || !stsd) return fail('corrupt', 'MP4 audio track is incomplete.');

    const md = mdhd.start + mdhd.header;
    if (md + 1 > mdhd.end) return fail('corrupt', 'MP4 mdhd box is truncated.');
    const v1 = u8(bytes, md) === 1;
    if (md + (v1 ? 32 : 20) > mdhd.end) return fail('corrupt', 'MP4 mdhd box is truncated.');
    const timescale = u32be(bytes, md + (v1 ? 20 : 12));
    const dur = v1 ? u64be(bytes, md + 24) : u32be(bytes, md + 16);
    const durationSec = timescale > 0 ? dur / timescale : null;

    const entry = boxAt(bytes, stsd.start + stsd.header + 8, stsd.end);
    if (!entry) return fail('corrupt', 'MP4 sample description is missing.');
    const e = entry.start + 8;
    if (entry.header !== 8 || e + 28 > entry.end) return fail('corrupt', 'MP4 sample description is truncated.');
    const ver = u16be(bytes, e + 8);
    const channels = u16be(bytes, e + 16);
    const sampleBits = u16be(bytes, e + 18);
    const srHi = u16be(bytes, e + 24);
    const kidsAt = e + 28 + (ver === 1 ? 16 : ver === 2 ? 36 : 0);
    const kids = { type: entry.type, start: entry.start, header: 0, end: entry.end, truncated: false } satisfies Box;

    let v2FloatSr: number | null = null;
    if (ver === 2 && entry.end >= e + 40) {
      const f = new DataView(bytes.buffer, bytes.byteOffset + e + 32, 8).getFloat64(0, false);
      if (Number.isFinite(f) && Number.isInteger(f) && f > 0 && f <= 1_000_000) v2FloatSr = f;
    }

    let alacSr: number | null = null;
    let dflaSr: number | null = null;
    let codec = entry.type;
    let lossless = false;
    let bitDepth: number | null = sampleBits || null;
    let nominal: number | null = null;
    const notes: string[] = [];
    if (entry.type === 'mp4a') {
      const esds = child(bytes, kids, 'esds', kidsAt);
      const d = esds && esds.start + esds.header + 4 <= esds.end ? parseEsds(bytes, esds.start + esds.header + 4, esds.end) : null;
      if (d?.objectType === 0x40) codec = d.aot === 2 ? 'AAC-LC' : d.aot === 5 ? 'HE-AAC' : d.aot === 29 ? 'HE-AACv2' : 'AAC';
      else if (d && (d.objectType === 0x6b || d.objectType === 0x69)) codec = 'MP3';
      else codec = 'MP4 audio (mp4a)';
      if (d && d.avgBitrate > 0) nominal = Math.round(d.avgBitrate / 1000);
      bitDepth = null;
    } else if (entry.type === 'alac') {
      codec = 'ALAC';
      lossless = true;
      const al = child(bytes, kids, 'alac', kidsAt);
      if (al) {
        const p = al.start + al.header + 4;
        if (al.end >= p + 24) {
          bitDepth = u8(bytes, p + 5);
          const avg = u32be(bytes, p + 16);
          if (avg > 0) nominal = Math.round(avg / 1000);
          const sr = u32be(bytes, p + 20);
          if (sr > 0) alacSr = sr;
        }
      }
    } else if (entry.type === 'fLaC') {
      codec = 'FLAC';
      lossless = true;
      const dfla = child(bytes, kids, 'dfLa', kidsAt);
      if (dfla && dfla.end >= dfla.start + dfla.header + 8) {
        const mh = dfla.start + dfla.header + 4;
        const blockType = u8(bytes, mh) & 0x7f;
        const blockLen = (u8(bytes, mh + 1) << 16) | (u8(bytes, mh + 2) << 8) | u8(bytes, mh + 3);
        const siStart = mh + 4;
        if (blockType === 0 && blockLen === 34 && siStart + 34 <= dfla.end) {
          const d = siStart + 10;
          const sr = (u8(bytes, d) << 12) | (u8(bytes, d + 1) << 4) | (u8(bytes, d + 2) >> 4);
          if (sr > 0) dflaSr = sr;
        }
      }
    } else if (entry.type === 'Opus') codec = 'Opus';
    else notes.push(`Codec ${entry.type} is not specifically recognized.`);

    const sampleRate = alacSr || dflaSr || v2FloatSr || (timescale > 65535 && (srHi === 0 || srHi === (timescale & 0xffff)) ? timescale : srHi || timescale || null);
    const payload = primaryMdat ? { start: primaryMdat.start + primaryMdat.header, end: primaryMdat.end } : { start: 0, end: bytes.length };
    const payloadRanges = nonEmptyMdats.length > 1 ? nonEmptyMdats.map((x) => ({ start: x.start + x.header, end: x.end })) : undefined;
    const totalPayloadBytes = nonEmptyMdats.length > 0 ? nonEmptyMdats.reduce((sum, x) => sum + (x.end - (x.start + x.header)), 0) : payload.end - payload.start;
    if (mdats.some((x) => x.truncated)) notes.push('Media data is shorter than declared: file may be truncated.');
    if (fragmented) notes.push('Fragmented MP4 stream detected: tag writing requires a non-fragmented MP4/M4A file.');
    return ok({
      container: 'mp4', codec, lossless, sampleRateHz: sampleRate, channels: channels || null, bitDepth, durationSec,
      bitrate: { nominalKbps: nominal, averageKbps: avgKbps(totalPayloadBytes, durationSec), vbr: null },
      sizeBytes: bytes.length, payload, ...(payloadRanges ? { payloadRanges } : {}),
      notes,
    });
  }
  return fail('unsupported', 'MP4 file has no audio track.');
}

function parseEsds(b: Uint8Array, start: number, end: number): { objectType: number; avgBitrate: number; aot: number | null } | null {
  let objectType = 0;
  let avgBitrate = 0;
  let aot: number | null = null;
  const walk = (from: number, to: number, depth: number): void => {
    let p = from;
    while (p + 2 <= to && depth < 6) {
      const tag = u8(b, p++);
      let len = 0;
      for (let i = 0; i < 4; i++) {
        if (p >= to) return;
        const c = u8(b, p++);
        len = (len << 7) | (c & 0x7f);
        if (!(c & 0x80)) break;
      }
      const bodyEnd = Math.min(p + len, to);
      if (tag === 0x03) {
        if (p + 3 > bodyEnd) return;
        const flags = u8(b, p + 2);
        let q = p + 3;
        if (flags & 0x80) q += 2;
        if (flags & 0x40) {
          if (q + 1 > bodyEnd) return;
          q += 1 + u8(b, q);
        }
        if (flags & 0x20) q += 2;
        if (q > bodyEnd) return;
        walk(q, bodyEnd, depth + 1);
      } else if (tag === 0x04) {
        if (p + 13 > bodyEnd) return;
        objectType = u8(b, p);
        avgBitrate = u32be(b, p + 9);
        walk(p + 13, bodyEnd, depth + 1);
      } else if (tag === 0x05) {
        if (p + 1 > bodyEnd) return;
        aot = u8(b, p) >> 3;
      }
      p = bodyEnd;
    }
  };
  try {
    walk(start, end, 0);
  } catch {
    return null;
  }
  return objectType ? { objectType, avgBitrate, aot } : null;
}

function avgKbps(bytes: number, durationSec: number | null): number | null {
  return durationSec && durationSec > 0 ? (bytes * 8) / durationSec / 1000 : null;
}
