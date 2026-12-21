import { publicUrl } from '../export/json';
import { fail, ok, type Result } from '../model/result';
import { ascii, concat, id3v2Length, rangesEqual, syncsafe, u32be, u32le, u8 } from './bytes';
import { inspectImage, type ImageInfo } from './image';
import { be32, le32 } from './mp4-box';
import { ITUNES_MEAN, MP4_ATOM_MAP, MP4_FREEFORM_MAP, readMp4Tags, writeMp4Tags, type Mp4Tags } from './mp4-tag';
import { flacBlocks, inspectAudio, type AudioReport } from './probe';

export { readMp4Tags, type Mp4Tags };

export interface TagMeta {
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  genre?: string;
  /** Free text date, e.g. 2024-05-06. Publication date is not necessarily the recording date. */
  date?: string;
  description?: string;
  artistUrl?: string;
  trackUrl?: string;
  copyright?: string;
  soundcloudTrackId?: string;
}
export interface Artwork { bytes: Uint8Array }

export type TagError = 'too-large' | 'unsupported' | 'corrupt' | 'unsupported-container' | 'bad-artwork' | 'validation-failed';

export interface TagReport {
  container: 'mp3' | 'flac' | 'mp4';
  tagsWritten: string[];
  pictureWritten: boolean;
  /** Always true on success: the compressed audio bytes were compared before and after. */
  payloadVerified: true;
  warnings: string[];
  sizeBytes: number;
}

const enc = new TextEncoder();
const utf8 = new TextDecoder('utf-8');
const MAX_TEXT = 2000;
const MAX_DESC = 20000;
const CTRL_KEEP_NL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const CTRL_ALL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

const ALLOWED_META_KEYS: readonly (keyof TagMeta)[] = [
  'title',
  'artist',
  'albumArtist',
  'album',
  'genre',
  'date',
  'description',
  'artistUrl',
  'trackUrl',
  'copyright',
  'soundcloudTrackId',
];

type Clean = Partial<Record<keyof TagMeta, string>>;

function cleanMeta(m: TagMeta, warnings: string[]): Clean {
  const out: Record<string, string> = Object.create(null);
  for (const k of ALLOWED_META_KEYS) {
    const v = m[k];
    if (typeof v !== 'string') continue;
    const keepNl = k === 'description';
    let t = v.replace(/\r\n?/g, '\n').replace(keepNl ? CTRL_KEEP_NL : CTRL_ALL, ' ').trim();
    if (t.length > (keepNl ? MAX_DESC : MAX_TEXT)) t = t.slice(0, keepNl ? MAX_DESC : MAX_TEXT);
    if (typeof t.toWellFormed === 'function') t = t.toWellFormed();
    if (t === '') continue;
    if (k === 'artistUrl' || k === 'trackUrl') {
      try {
        const u = new URL(t);
        if (u.protocol !== 'https:' || u.username !== '' || u.password !== '') throw new Error('url');
        const cleaned = publicUrl(u.href);
        if (!cleaned) throw new Error('url');
        t = cleaned;
      } catch {
        warnings.push(`Skipped ${k}: not a valid public https URL.`);
        continue;
      }
    }
    out[k] = t;
  }
  return out as Clean;
}

/**
 * Write tags and optional cover art into a NEW copy of an MP3 (ID3v2.4), FLAC (Vorbis comments + PICTURE), or non-fragmented MP4/M4A.
 * Compressed audio bytes are copied unchanged (no re-encoding) and verified by comparison afterwards.
 * Anything else (WAV, fragmented MP4) is refused so the caller can offer a JSON sidecar instead.
 */
export function writeTags(bytes: Uint8Array, meta: TagMeta, artwork?: Artwork): Result<{ bytes: Uint8Array; report: TagReport }, TagError> {
  const before = inspectAudio(bytes);
  if (!before.ok) return fail(before.error, before.message);
  const src = before.value;
  if (src.container === 'wav') {
    return fail('unsupported-container', 'Tag writing is not supported for WAV in this version. Your file is unchanged. Export the metadata as a JSON sidecar instead.');
  }
  let image: ImageInfo | null = null;
  if (artwork) {
    const im = inspectImage(artwork.bytes);
    if (!im.ok) return fail('bad-artwork', im.message);
    image = im.value;
  }
  const warnings: string[] = [];
  const clean = cleanMeta(meta, warnings);
  const artArg = artwork && image ? { bytes: artwork.bytes, info: image } : null;
  try {
    const built =
      src.container === 'mp3'
        ? writeMp3(bytes, src, clean, artArg, warnings)
        : src.container === 'flac'
          ? writeFlac(bytes, clean, artArg, warnings)
          : writeMp4Tags(bytes, clean, artArg, warnings);
    const bad = verify(bytes, src, built, clean, image);
    if (bad) return fail('validation-failed', `Output failed verification: ${bad}. Nothing was saved.`);
    return ok({
      bytes: built,
      report: { container: src.container, tagsWritten: Object.keys(clean), pictureWritten: !!artwork, payloadVerified: true, warnings, sizeBytes: built.length },
    });
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Fragmented MP4')) return fail('unsupported-container', e.message);
    return fail('corrupt', e instanceof RangeError ? 'The file is truncated or damaged.' : 'Could not write tags.');
  }
}

function verify(orig: Uint8Array, a: AudioReport, out: Uint8Array, clean: Clean, image: ImageInfo | null): string | null {
  const r = inspectAudio(out);
  if (!r.ok) return 'output cannot be read back';
  const b = r.value;
  if (b.container !== a.container || b.codec !== a.codec || b.sampleRateHz !== a.sampleRateHz || b.channels !== a.channels || b.bitDepth !== a.bitDepth) return 'stream properties changed';
  if ((a.durationSec === null) !== (b.durationSec === null) || (a.durationSec !== null && b.durationSec !== null && Math.abs(a.durationSec - b.durationSec) > 1e-6)) return 'duration changed';
  if (a.payloadRanges) {
    if (!b.payloadRanges || b.payloadRanges.length !== a.payloadRanges.length) return 'audio data ranges changed';
    for (let i = 0; i < a.payloadRanges.length; i++) {
      const ar = a.payloadRanges[i]!;
      const br = b.payloadRanges[i]!;
      if (!rangesEqual(orig, ar, out, br)) return 'audio data differs';
    }
  } else if (b.payloadRanges || !rangesEqual(orig, a.payload, out, b.payload)) {
    return 'audio data differs';
  }
  if (a.container === 'mp3') {
    const t = readId3v2(out);
    if (!t) return 'ID3 tag missing';
    for (const [k, id] of Object.entries(ID3_TEXT) as [keyof Clean, string][]) if (clean[k] !== undefined && t.text[id] !== clean[k]) return `${k} did not round-trip`;
    if (clean.description !== undefined && t.comment !== clean.description) return 'description did not round-trip';
    if (clean.artistUrl !== undefined && t.urls['WOAR'] !== clean.artistUrl) return 'artistUrl did not round-trip';
    if (clean.trackUrl !== undefined && t.urls['WOAS'] !== clean.trackUrl) return 'trackUrl did not round-trip';
    if (clean.soundcloudTrackId !== undefined && t.txxx['SOUNDCLOUD_TRACK_ID'] !== clean.soundcloudTrackId) return 'track id did not round-trip';
    if (image && !t.pictures.some((p) => p.type === 3 && p.mime === image.mime)) return 'cover art missing';
  } else if (a.container === 'flac') {
    const t = readFlacTags(out);
    if (!t) return 'Vorbis comments missing';
    for (const [k, key] of Object.entries(VORBIS_KEYS) as [keyof Clean, string][]) if (clean[k] !== undefined && t.comments[key] !== clean[k]) return `${k} did not round-trip`;
    if (image && !t.pictures.some((p) => p.type === 3 && p.mime === image.mime && p.width === image.width && p.height === image.height)) return 'cover art missing';
  } else {
    const t = readMp4Tags(out);
    if (!t) return 'MP4 metadata missing';
    for (const [k, atom] of MP4_ATOM_MAP) if (clean[k] !== undefined && t.atoms[atom] !== clean[k]) return `${k} did not round-trip`;
    for (const [k, name] of MP4_FREEFORM_MAP) {
      const key = `${ITUNES_MEAN}:${name}`;
      if (clean[k] !== undefined && t.freeform[key] !== clean[k]) return `${k} did not round-trip`;
    }
    if (image && !t.pictures.some((p) => p.mime === image.mime)) return 'cover art missing';
  }
  return null;
}

// ---- ID3v2.4 (MP3) ----------------------------------------------------------------------------

const ID3_TEXT = { title: 'TIT2', artist: 'TPE1', albumArtist: 'TPE2', album: 'TALB', genre: 'TCON', date: 'TDRC', copyright: 'TCOP' } as const;
const TXXX_TRACK_ID = 'SOUNDCLOUD_TRACK_ID';

const ss = (n: number): number[] => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
const latin = (s: string): Uint8Array => Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff));
function id3Frame(id: string, body: Uint8Array): Uint8Array {
  return concat([latin(id), Uint8Array.from(ss(body.length)), Uint8Array.of(0, 0), body]);
}
const textFrame = (id: string, text: string) => id3Frame(id, concat([Uint8Array.of(3), enc.encode(text)]));

interface Id3Frame { id: string; raw: Uint8Array; body: Uint8Array; flag1: number; flag2: number; opaqueFlags: boolean }
interface Id3Parsed { version: number; total: number; frames: Id3Frame[]; unparsed: boolean }

function isSyncsafe4(b: Uint8Array, i: number): boolean {
  return ((u8(b, i) | u8(b, i + 1) | u8(b, i + 2) | u8(b, i + 3)) & 0x80) === 0;
}

function parseId3(b: Uint8Array): Id3Parsed | null {
  const total = id3v2Length(b);
  if (total === 0) return null;
  const version = u8(b, 3);
  const flags = u8(b, 5);
  const out: Id3Parsed = { version, total, frames: [], unparsed: false };
  if ((version !== 3 && version !== 4) || flags & 0x80) {
    out.unparsed = true;
    return out;
  }
  let pos = 10;
  const end = total - (flags & 0x10 ? 10 : 0);
  if (flags & 0x40) {
    if (10 + 4 > end) {
      out.unparsed = true;
      return out;
    }
    if (version === 4) {
      if (!isSyncsafe4(b, 10)) {
        out.unparsed = true;
        return out;
      }
      pos += syncsafe(b, 10);
    } else {
      pos += u32be(b, 10) + 4;
    }
  }
  for (let guard = 0; guard < 100_000 && pos + 10 <= end; guard++) {
    const id = ascii(b, pos, 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    if (version === 4 && !isSyncsafe4(b, pos + 4)) break;
    const size = version === 4 ? syncsafe(b, pos + 4) : u32be(b, pos + 4);
    const fend = pos + 10 + size;
    if (fend > end) break;
    const flag1 = u8(b, pos + 8);
    const flag2 = u8(b, pos + 9);
    const opaqueFlags = (version === 4 && (flag2 & 0x4e) !== 0) || (version === 3 && (flag2 & 0xe0) !== 0);
    out.frames.push({ id, raw: b.subarray(pos, fend), body: b.subarray(pos + 10, fend), flag1, flag2, opaqueFlags });
    pos = fend;
  }
  return out;
}

function decodeText(encoding: number, data: Uint8Array): string {
  let label: string | null = null;
  let d = data;
  if (encoding === 0) label = 'windows-1252';
  else if (encoding === 1 || encoding === 2) {
    label = encoding === 2 ? 'utf-16be' : 'utf-16le';
    if (d.length >= 2 && d[0] === 0xff && d[1] === 0xfe) { label = 'utf-16le'; d = d.subarray(2); }
    else if (d.length >= 2 && d[0] === 0xfe && d[1] === 0xff) { label = 'utf-16be'; d = d.subarray(2); }
  }
  const text = label ? new TextDecoder(label).decode(d) : utf8.decode(d);
  return text.replace(/\0+$/, '').split('\0').join('/');
}
/** Split off a terminated string; returns [stringBytes, nextOffset]. */
function terminated(d: Uint8Array, from: number, encoding: number): [Uint8Array, number] {
  const wide = encoding === 1 || encoding === 2;
  for (let i = from; i < d.length; i += wide ? 2 : 1) {
    if (d[i] === 0 && (!wide || d[i + 1] === 0)) return [d.subarray(from, i), i + (wide ? 2 : 1)];
  }
  return [d.subarray(from), d.length];
}

export interface Id3Tags {
  version: number;
  text: Record<string, string>;
  txxx: Record<string, string>;
  comment: string | null;
  urls: Record<string, string>;
  pictures: { mime: string; type: number; length: number }[];
  frameIds: string[];
}

export function readId3v2(bytes: Uint8Array): Id3Tags | null {
  try {
    const p = parseId3(bytes);
    if (!p) return null;
    const t: Id3Tags = {
      version: p.version,
      text: Object.create(null) as Record<string, string>,
      txxx: Object.create(null) as Record<string, string>,
      comment: null,
      urls: Object.create(null) as Record<string, string>,
      pictures: [],
      frameIds: p.frames.map((f) => f.id),
    };
    for (const f of p.frames) {
      if (f.opaqueFlags) continue;
      let body = f.body;
      if (p.version === 4 && (f.flag2 & 0x01) !== 0) {
        if (body.length < 4) continue;
        body = body.subarray(4);
      }
      const e = body[0] ?? 0;
      if (f.id === 'TXXX') {
        const [d, n] = terminated(body, 1, e);
        t.txxx[decodeText(e, d)] = decodeText(e, body.subarray(n));
      } else if (f.id === 'COMM') {
        const [, n] = terminated(body, 4, e);
        t.comment = decodeText(e, body.subarray(n));
      } else if (f.id === 'APIC') {
        const [m, n] = terminated(body, 1, 0);
        const type = body[n] ?? 0;
        const [, n2] = terminated(body, n + 1, e);
        t.pictures.push({ mime: ascii(m, 0, m.length), type, length: body.length - n2 });
      } else if (f.id === 'WXXX') {
        if (body.length < 1) continue;
        const [, n] = terminated(body, 1, e);
        t.urls[f.id] = n <= body.length ? ascii(body, n, body.length - n).replace(/\0+$/, '') : '';
      } else if (f.id.startsWith('T')) t.text[f.id] = decodeText(e, body.subarray(1));
      else if (f.id.startsWith('W')) t.urls[f.id] = ascii(body, 0, body.length).replace(/\0+$/, '');
    }
    return t;
  } catch {
    return null;
  }
}

function writeMp3(bytes: Uint8Array, src: AudioReport, clean: Clean, art: { bytes: Uint8Array; info: ImageInfo } | null, warnings: string[]): Uint8Array {
  const frames: Uint8Array[] = [];
  const managed = new Set<string>();
  for (const [k, id] of Object.entries(ID3_TEXT) as [keyof typeof ID3_TEXT, string][]) {
    const v = clean[k];
    if (v !== undefined) { frames.push(textFrame(id, v)); managed.add(id); }
  }
  if (clean.description !== undefined) {
    frames.push(id3Frame('COMM', concat([Uint8Array.of(3), latin('eng'), Uint8Array.of(0), enc.encode(clean.description)])));
    managed.add('COMM');
  }
  if (clean.artistUrl !== undefined) { frames.push(id3Frame('WOAR', latin(clean.artistUrl))); managed.add('WOAR'); }
  if (clean.trackUrl !== undefined) { frames.push(id3Frame('WOAS', latin(clean.trackUrl))); managed.add('WOAS'); }
  if (clean.soundcloudTrackId !== undefined) {
    frames.push(id3Frame('TXXX', concat([Uint8Array.of(3), enc.encode(TXXX_TRACK_ID), Uint8Array.of(0), enc.encode(clean.soundcloudTrackId)])));
  }
  if (art) {
    frames.push(id3Frame('APIC', concat([Uint8Array.of(3), latin(art.info.mime), Uint8Array.of(0, 3, 0), art.bytes])));
  }

  // Carry over unmanaged frames from ID3v2.4, and safe flag-free frames from ID3v2.3 (re-wrapped with syncsafe sizes).
  const old = parseId3(bytes);
  if (old) {
    if (old.version === 4 && !old.unparsed) {
      for (const f of old.frames) {
        if (managed.has(f.id)) continue;
        const body = (f.flag2 & 0x01) !== 0 && !f.opaqueFlags && f.body.length >= 4 ? f.body.subarray(4) : f.body;
        if (f.id === 'APIC' && art && !f.opaqueFlags && (body[terminated(body, 1, 0)[1]] ?? 0) === 3) continue;
        if (f.id === 'TXXX' && clean.soundcloudTrackId !== undefined && !f.opaqueFlags) {
          const e = body[0] ?? 0;
          if (decodeText(e, terminated(body, 1, e)[0]) === TXXX_TRACK_ID) continue;
        }
        frames.push(f.raw);
      }
    } else if (old.version === 3 && !old.unparsed) {
      const dropped = new Set<string>();
      for (const f of old.frames) {
        if (managed.has(f.id)) continue;
        if (clean.date !== undefined && (f.id === 'TYER' || f.id === 'TDAT' || f.id === 'TIME')) {
          dropped.add(f.id);
          continue;
        }
        if (f.flag1 !== 0 || f.flag2 !== 0 || !/^[A-Z0-9]{4}$/.test(f.id)) {
          dropped.add(f.id);
          continue;
        }
        if (f.id === 'APIC' && art && (f.body[terminated(f.body, 1, 0)[1]] ?? 0) === 3) continue;
        if (f.id === 'TXXX' && clean.soundcloudTrackId !== undefined) {
          const e = f.body[0] ?? 0;
          if (decodeText(e, terminated(f.body, 1, e)[0]) === TXXX_TRACK_ID) continue;
        }
        frames.push(id3Frame(f.id, f.body));
      }
      if (dropped.size > 0) {
        warnings.push(`Some existing ID3v2.3 frames (${[...dropped].join(', ')}) were not carried over.`);
      }
    } else {
      const ids = old.unparsed ? '' : ` (${[...new Set(old.frames.map((f) => f.id))].join(', ')})`;
      warnings.push(`The existing ID3v2.${old.version} tag was replaced; its frames${ids} were not carried over.`);
    }
  }
  const body = concat(frames);
  const header = Uint8Array.of(0x49, 0x44, 0x33, 4, 0, 0, ...ss(body.length));
  return concat([header, body, bytes.subarray(src.payload.start)]);
}

// ---- FLAC -------------------------------------------------------------------------------------

const VORBIS_KEYS = {
  title: 'TITLE', artist: 'ARTIST', albumArtist: 'ALBUMARTIST', album: 'ALBUM', genre: 'GENRE', date: 'DATE', description: 'DESCRIPTION',
  copyright: 'COPYRIGHT', soundcloudTrackId: 'SOUNDCLOUD_TRACK_ID', artistUrl: 'SOUNDCLOUD_ARTIST_URL', trackUrl: 'SOUNDCLOUD_TRACK_URL',
} as const;
const VENDOR = 'SoundClouDownloadR';

function parseVorbis(b: Uint8Array, start: number, end: number): { vendor: string; entries: string[] } {
  if (start + 4 > end) throw new RangeError('bad vorbis block');
  const vl = u32le(b, start);
  let p = start + 4;
  if (vl > end - p) throw new RangeError('bad vorbis block');
  const vendor = utf8.decode(b.subarray(p, p + vl));
  p += vl;
  if (p + 4 > end) throw new RangeError('bad vorbis count');
  const n = u32le(b, p);
  p += 4;
  const entries: string[] = [];
  for (let i = 0; i < n && i < 100_000; i++) {
    if (p + 4 > end) throw new RangeError('bad vorbis entry');
    const l = u32le(b, p);
    p += 4;
    if (l > end - p) throw new RangeError('bad vorbis entry');
    entries.push(utf8.decode(b.subarray(p, p + l)));
    p += l;
  }
  return { vendor, entries };
}

export interface FlacTags {
  vendor: string;
  comments: Record<string, string>;
  pictures: { mime: string; type: number; width: number; height: number; length: number }[];
  blockTypes: number[];
}

function parsePicture(b: Uint8Array, p: number, end: number): { mime: string; type: number; width: number; height: number; length: number } {
  if (p + 8 > end) throw new RangeError('bad picture block');
  const type = u32be(b, p);
  const ml = u32be(b, p + 4);
  if (ml > end - (p + 8)) throw new RangeError('bad picture mime');
  const mime = ascii(b, p + 8, ml);
  let q = p + 8 + ml;
  if (q + 4 > end) throw new RangeError('bad picture description');
  const dl = u32be(b, q);
  if (dl > end - (q + 4)) throw new RangeError('bad picture description');
  q += 4 + dl;
  if (q + 20 > end) throw new RangeError('bad picture header');
  const width = u32be(b, q);
  const height = u32be(b, q + 4);
  const picLen = u32be(b, q + 16);
  if (picLen > end - (q + 20)) throw new RangeError('bad picture data');
  return { mime, type, width, height, length: picLen };
}

export function readFlacTags(bytes: Uint8Array): FlacTags | null {
  try {
    const { blocks } = flacBlocks(bytes, id3v2Length(bytes));
    const out: FlacTags = {
      vendor: '',
      comments: Object.create(null) as Record<string, string>,
      pictures: [],
      blockTypes: blocks.map((x) => x.type),
    };
    for (const blk of blocks) {
      if (blk.type === 4) {
        const v = parseVorbis(bytes, blk.dataStart, blk.dataStart + blk.length);
        out.vendor = v.vendor;
        for (const e of v.entries) {
          const i = e.indexOf('=');
          if (i > 0) { const k = e.slice(0, i).toUpperCase(); if (!(k in out.comments)) out.comments[k] = e.slice(i + 1); }
        }
      } else if (blk.type === 6) out.pictures.push(parsePicture(bytes, blk.dataStart, blk.dataStart + blk.length));
    }
    return out;
  } catch {
    return null;
  }
}

function writeFlac(bytes: Uint8Array, clean: Clean, art: { bytes: Uint8Array; info: ImageInfo } | null, warnings: string[]): Uint8Array {
  const flacStart = id3v2Length(bytes);
  if (flacStart > 0) warnings.push('A leading ID3v2 tag before the FLAC stream was removed.');
  const { blocks, audioStart } = flacBlocks(bytes, flacStart);

  const managedKeys = new Set<string>();
  const entries: string[] = [];
  for (const [k, key] of Object.entries(VORBIS_KEYS) as [keyof typeof VORBIS_KEYS, string][]) {
    const v = clean[k];
    if (v !== undefined) { entries.push(`${key}=${v}`); managedKeys.add(key); }
  }
  const kept: { type: number; data: Uint8Array }[] = [];
  for (const blk of blocks) {
    const data = bytes.subarray(blk.dataStart, blk.dataStart + blk.length);
    if (blk.type === 4) {
      for (const e of parseVorbis(bytes, blk.dataStart, blk.dataStart + blk.length).entries) {
        const i = e.indexOf('=');
        if (i > 0 && managedKeys.has(e.slice(0, i).toUpperCase())) continue;
        entries.push(e);
      }
    } else if (blk.type === 6) {
      if (art && blk.length >= 4 && u32be(bytes, blk.dataStart) === 3) continue;
      kept.push({ type: 6, data });
    } else kept.push({ type: blk.type, data });
  }
  const encEntries = entries.map((e) => enc.encode(e));
  const vendor = enc.encode(VENDOR);
  const vorbis = concat([le32(vendor.length), vendor, le32(encEntries.length), ...encEntries.flatMap((e) => [le32(e.length), e])]);

  const out: { type: number; data: Uint8Array }[] = [];
  const si = kept.find((k) => k.type === 0);
  if (!si) throw new RangeError('no STREAMINFO');
  out.push(si);
  for (const k of kept) if (k !== si && k.type !== 6) out.push(k);
  out.push({ type: 4, data: vorbis });
  for (const k of kept) if (k.type === 6) out.push(k);
  if (art) {
    const mime = latin(art.info.mime);
    out.push({
      type: 6,
      data: concat([be32(3), be32(mime.length), mime, be32(0), be32(art.info.width), be32(art.info.height), be32(art.info.depth), be32(0), be32(art.bytes.length), art.bytes]),
    });
  }
  const parts: Uint8Array[] = [latin('fLaC')];
  out.forEach((b, i) => {
    if (b.data.length > 0xffffff) throw new RangeError('metadata block too large');
    parts.push(Uint8Array.of((i === out.length - 1 ? 0x80 : 0) | b.type, (b.data.length >> 16) & 255, (b.data.length >> 8) & 255, b.data.length & 255), b.data);
  });
  parts.push(bytes.subarray(audioStart));
  return concat(parts);
}
