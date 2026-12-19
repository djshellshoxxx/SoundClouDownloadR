import { ascii, concat, u32be, u64be } from './bytes';
import type { ImageInfo } from './image';

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

const ITUNES_MEAN = 'com.apple.iTunes';
const DATA_TYPE_UTF8 = 1;
const DATA_TYPE_JPEG = 13;
const DATA_TYPE_PNG = 14;

/** Single-byte Latin-1 FourCC encoding (iTunes `©` is 0xa9, not 2-byte UTF-8). */
function fourccBytes(s: string): Uint8Array {
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

const be32 = (n: number): Uint8Array => Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);

function writeU32be(b: Uint8Array, i: number, n: number): void {
  b[i] = (n >>> 24) & 0xff;
  b[i + 1] = (n >>> 16) & 0xff;
  b[i + 2] = (n >>> 8) & 0xff;
  b[i + 3] = n & 0xff;
}

function makeBox(type: string, body: Uint8Array): Uint8Array {
  const typeBytes = fourccBytes(type);
  const size32 = 8 + body.length;
  if (size32 <= 0xffffffff) {
    return concat([be32(size32), typeBytes, body]);
  }
  const size64 = 16 + body.length;
  if (!Number.isSafeInteger(size64)) throw new RangeError('MP4 box exceeds safe integer size.');
  const hi = Math.floor(size64 / 2 ** 32);
  const lo = size64 >>> 0;
  return concat([be32(1), typeBytes, be32(hi), be32(lo), body]);
}

interface Box {
  type: string;
  start: number;
  header: number;
  end: number;
  truncated: boolean;
}

function boxAt(b: Uint8Array, pos: number, limit: number): Box | null {
  if (pos < 0 || pos + 8 > limit) return null;
  let size = u32be(b, pos);
  const type = ascii(b, pos + 4, 4);
  let header = 8;
  if (size === 1) {
    if (pos + 16 > limit) return null;
    size = u64be(b, pos + 8);
    if (!Number.isSafeInteger(size)) return null;
    header = 16;
  } else if (size === 0) {
    size = limit - pos;
  }
  if (size < header) return null;
  const declared = pos + size;
  return { type, start: pos, header, end: Math.min(declared, limit), truncated: declared > limit };
}

function children(b: Uint8Array, parent: Box, from = parent.start + parent.header): Box[] {
  const out: Box[] = [];
  let pos = from;
  for (let i = 0; i < 100_000; i++) {
    const c = boxAt(b, pos, parent.end);
    if (!c) break;
    out.push(c);
    if (c.end <= pos) break;
    pos = c.end;
  }
  return out;
}

function metaChildrenStart(b: Uint8Array, meta: Box): number {
  const p = meta.start + meta.header;
  if (p + 8 <= meta.end) {
    const maybeSize = u32be(b, p);
    const maybeType = ascii(b, p + 4, 4);
    if ((maybeType === 'hdlr' || maybeType === 'ilst') && maybeSize >= 8 && p + maybeSize <= meta.end) {
      return p;
    }
  }
  return p + 4;
}

function readFullBoxUtf8(b: Uint8Array, box: Box): string | null {
  const p = box.start + box.header + 4;
  if (p > box.end) return null;
  return dec.decode(b.subarray(p, box.end));
}

function readDataBox(b: Uint8Array, box: Box): { dataType: number; payload: Uint8Array } | null {
  const p = box.start + box.header;
  if (p + 8 > box.end) return null;
  return { dataType: u32be(b, p), payload: b.subarray(p + 8, box.end) };
}

function parseFreeformKey(b: Uint8Array, item: Box): { key: string; data: Box | undefined } | null {
  const kids = children(b, item);
  const meanBox = kids.find((c) => c.type === 'mean');
  const nameBox = kids.find((c) => c.type === 'name');
  const data = kids.find((c) => c.type === 'data');
  if (!meanBox || !nameBox) return null;
  const mean = readFullBoxUtf8(b, meanBox);
  const name = readFullBoxUtf8(b, nameBox);
  if (mean === null || name === null) return null;
  return { key: `${mean}:${name}`, data };
}

export interface Mp4Tags {
  atoms: Record<string, string>;
  freeform: Record<string, string>;
  pictures: { mime: string; length: number }[];
}

/** Read iTunes-style metadata atoms, freeform `----` atoms, and `covr` artwork from an MP4/M4A buffer. Never throws. */
export function readMp4Tags(bytes: Uint8Array): Mp4Tags | null {
  try {
    const top = children(bytes, { type: '', start: 0, header: 0, end: bytes.length, truncated: false });
    const moov = top.find((b) => b.type === 'moov');
    if (!moov || moov.truncated) return null;
    const udta = children(bytes, moov).find((b) => b.type === 'udta');
    if (!udta) return null;
    const meta = children(bytes, udta).find((b) => b.type === 'meta');
    if (!meta) return null;
    const ilst = children(bytes, meta, metaChildrenStart(bytes, meta)).find((b) => b.type === 'ilst');
    if (!ilst) return null;

    const atoms = Object.create(null) as Record<string, string>;
    const freeform = Object.create(null) as Record<string, string>;
    const pictures: { mime: string; length: number }[] = [];

    for (const item of children(bytes, ilst)) {
      if (item.type === '----') {
        const ff = parseFreeformKey(bytes, item);
        if (!ff?.data) continue;
        const d = readDataBox(bytes, ff.data);
        if (d && d.dataType === DATA_TYPE_UTF8) freeform[ff.key] = dec.decode(d.payload);
      } else if (item.type === 'covr') {
        for (const kid of children(bytes, item)) {
          if (kid.type !== 'data') continue;
          const d = readDataBox(bytes, kid);
          if (!d) continue;
          const mime = d.dataType === DATA_TYPE_JPEG ? 'image/jpeg' : d.dataType === DATA_TYPE_PNG ? 'image/png' : 'application/octet-stream';
          pictures.push({ mime, length: d.payload.length });
        }
      } else {
        const dataBox = children(bytes, item).find((c) => c.type === 'data');
        if (!dataBox) continue;
        const d = readDataBox(bytes, dataBox);
        if (d && d.dataType === DATA_TYPE_UTF8) atoms[item.type] = dec.decode(d.payload);
      }
    }
    return { atoms, freeform, pictures };
  } catch {
    return null;
  }
}

const MP4_ATOM_MAP = [
  ['title', '\xa9nam'],
  ['artist', '\xa9ART'],
  ['albumArtist', 'aART'],
  ['album', '\xa9alb'],
  ['genre', '\xa9gen'],
  ['date', '\xa9day'],
  ['description', '\xa9cmt'],
  ['copyright', 'cprt'],
] as const;

const MP4_FREEFORM_MAP = [
  ['description', 'DESCRIPTION'],
  ['soundcloudTrackId', 'SOUNDCLOUD_TRACK_ID'],
  ['artistUrl', 'SOUNDCLOUD_ARTIST_URL'],
  ['trackUrl', 'SOUNDCLOUD_TRACK_URL'],
] as const;

function makeTextAtom(type: string, value: string): Uint8Array {
  const data = makeBox('data', concat([be32(DATA_TYPE_UTF8), be32(0), enc.encode(value)]));
  return makeBox(type, data);
}

function makeFreeformAtom(mean: string, name: string, value: string): Uint8Array {
  const meanBox = makeBox('mean', concat([be32(0), enc.encode(mean)]));
  const nameBox = makeBox('name', concat([be32(0), enc.encode(name)]));
  const dataBox = makeBox('data', concat([be32(DATA_TYPE_UTF8), be32(0), enc.encode(value)]));
  return makeBox('----', concat([meanBox, nameBox, dataBox]));
}

function makeCoverAtom(art: { bytes: Uint8Array; info: ImageInfo }): Uint8Array {
  const dataType = art.info.mime === 'image/jpeg' ? DATA_TYPE_JPEG : DATA_TYPE_PNG;
  const dataBox = makeBox('data', concat([be32(dataType), be32(0), art.bytes]));
  return makeBox('covr', dataBox);
}

function hasTfhdInTrak(b: Uint8Array, trak: Box): boolean {
  for (const kid of children(b, trak)) {
    if (kid.type === 'tfhd') return true;
    if (kid.type === 'traf' && children(b, kid).some((c) => c.type === 'tfhd')) return true;
  }
  return false;
}

function adjustChunkOffsets(buf: Uint8Array, oldMoovStart: number, oldMoovEnd: number, delta: number): void {
  const moovBox = boxAt(buf, 0, buf.length);
  if (!moovBox || moovBox.type !== 'moov') throw new RangeError('Rebuilt MP4 moov box is invalid.');
  for (const trak of children(buf, moovBox)) {
    if (trak.type !== 'trak') continue;
    for (const mdia of children(buf, trak)) {
      if (mdia.type !== 'mdia') continue;
      for (const minf of children(buf, mdia)) {
        if (minf.type !== 'minf') continue;
        for (const stbl of children(buf, minf)) {
          if (stbl.type !== 'stbl') continue;
          for (const entry of children(buf, stbl)) {
            if (entry.type === 'stco') {
              const p = entry.start + entry.header;
              if (entry.end - p < 8) throw new RangeError('Corrupt MP4 stco box.');
              const count = u32be(buf, p + 4);
              if (count > Math.floor((entry.end - (p + 8)) / 4)) throw new RangeError('Corrupt MP4 stco entry count.');
              for (let i = 0; i < count; i++) {
                const off = p + 8 + i * 4;
                const oldOff = u32be(buf, off);
                if (oldOff >= oldMoovStart && oldOff < oldMoovEnd) throw new RangeError('Corrupt MP4 chunk offset inside moov.');
                if (oldOff >= oldMoovEnd) {
                  const newOff = oldOff + delta;
                  if (!Number.isSafeInteger(newOff) || newOff < 0 || newOff > 0xffffffff) {
                    throw new RangeError('MP4 32-bit stco offset overflow.');
                  }
                  writeU32be(buf, off, newOff);
                }
              }
            } else if (entry.type === 'co64') {
              const p = entry.start + entry.header;
              if (entry.end - p < 8) throw new RangeError('Corrupt MP4 co64 box.');
              const count = u32be(buf, p + 4);
              if (count > Math.floor((entry.end - (p + 8)) / 8)) throw new RangeError('Corrupt MP4 co64 entry count.');
              for (let i = 0; i < count; i++) {
                const off = p + 8 + i * 8;
                const oldOff = u64be(buf, off);
                if (oldOff >= oldMoovStart && oldOff < oldMoovEnd) throw new RangeError('Corrupt MP4 chunk offset inside moov.');
                if (oldOff >= oldMoovEnd) {
                  const newOff = oldOff + delta;
                  if (!Number.isSafeInteger(newOff) || newOff < 0) {
                    throw new RangeError('MP4 64-bit co64 offset overflow.');
                  }
                  writeU32be(buf, off, Math.floor(newOff / 2 ** 32));
                  writeU32be(buf, off + 4, newOff >>> 0);
                }
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Losslessly write iTunes-style metadata and optional cover art into a NEW copy of a non-fragmented MP4/M4A file.
 * Preserves unmanaged atoms/boxes verbatim and shifts `stco`/`co64` chunk offsets when `moov` size changes.
 */
export function writeMp4Tags(
  bytes: Uint8Array,
  clean: Partial<Record<string, string>>,
  art: { bytes: Uint8Array; info: ImageInfo } | null,
  warnings: string[],
): Uint8Array {
  const top = children(bytes, { type: '', start: 0, header: 0, end: bytes.length, truncated: false });
  const moov = top.find((b) => b.type === 'moov');
  if (!moov || moov.truncated) throw new RangeError('MP4 moov box is missing or truncated.');

  const moovKids = children(bytes, moov);
  const fragmented =
    top.some((b) => b.type === 'moof') ||
    moovKids.some((b) => b.type === 'mvex') ||
    moovKids.some((b) => b.type === 'trak' && hasTfhdInTrak(bytes, b));
  if (fragmented) throw new Error('Fragmented MP4 files cannot be tagged without remuxing.');

  const managedAtoms = new Set<string>();
  const managedFreeform = new Set<string>();
  const ilstParts: Uint8Array[] = [];

  for (const [field, atomType] of MP4_ATOM_MAP) {
    const val = clean[field];
    if (val !== undefined) {
      ilstParts.push(makeTextAtom(atomType, val));
      managedAtoms.add(atomType);
    }
  }
  for (const [field, name] of MP4_FREEFORM_MAP) {
    const val = clean[field];
    if (val !== undefined) {
      ilstParts.push(makeFreeformAtom(ITUNES_MEAN, name, val));
      managedFreeform.add(`${ITUNES_MEAN}:${name}`);
    }
  }
  if (art) {
    ilstParts.push(makeCoverAtom(art));
    managedAtoms.add('covr');
  }

  const existingUdta = moovKids.find((b) => b.type === 'udta');
  if (existingUdta?.truncated) throw new RangeError('MP4 udta box is truncated.');
  const existingUdtaKids = existingUdta ? children(bytes, existingUdta) : [];
  const existingMeta = existingUdtaKids.find((b) => b.type === 'meta');
  if (existingMeta?.truncated) throw new RangeError('MP4 meta box is truncated.');
  const existingMetaKids = existingMeta ? children(bytes, existingMeta, metaChildrenStart(bytes, existingMeta)) : [];
  const existingIlst = existingMetaKids.find((b) => b.type === 'ilst');
  if (existingIlst?.truncated) throw new RangeError('MP4 ilst box is truncated.');

  if (existingMeta && metaChildrenStart(bytes, existingMeta) === existingMeta.start + existingMeta.header) {
    warnings.push('Normalized non-standard MP4 meta box header to standard FullBox format.');
  }

  if (existingIlst) {
    for (const item of children(bytes, existingIlst)) {
      if (item.truncated) throw new RangeError('MP4 ilst item is truncated.');
      if (item.type === '----') {
        const ff = parseFreeformKey(bytes, item);
        if (ff && managedFreeform.has(ff.key)) continue;
        ilstParts.push(bytes.subarray(item.start, item.end));
      } else if (managedAtoms.has(item.type)) {
        continue;
      } else {
        ilstParts.push(bytes.subarray(item.start, item.end));
      }
    }
  }

  const hdlrBox = makeBox('hdlr', concat([be32(0), be32(0), fourccBytes('mdir'), fourccBytes('appl'), new Uint8Array(8), Uint8Array.of(0)]));
  const ilstBox = makeBox('ilst', concat(ilstParts));
  const otherMetaKids = existingMetaKids.filter((b) => b.type !== 'hdlr' && b.type !== 'ilst').map((b) => bytes.subarray(b.start, b.end));
  const metaBox = makeBox('meta', concat([be32(0), hdlrBox, ilstBox, ...otherMetaKids]));

  const otherUdtaKids = existingUdtaKids.filter((b) => b.type !== 'meta').map((b) => bytes.subarray(b.start, b.end));
  const udtaBox = makeBox('udta', concat([...otherUdtaKids, metaBox]));

  const otherMoovKids = moovKids.filter((b) => b.type !== 'udta').map((b) => bytes.subarray(b.start, b.end));
  const newMoov = makeBox('moov', concat([...otherMoovKids, udtaBox]));

  const delta = newMoov.length - (moov.end - moov.start);
  if (delta !== 0) {
    adjustChunkOffsets(newMoov, moov.start, moov.end, delta);
  }

  return concat([bytes.subarray(0, moov.start), newMoov, bytes.subarray(moov.end)]);
}
