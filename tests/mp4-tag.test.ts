import { describe, expect, it } from 'vitest';
import { flacBlocks, inspectAudio } from '../src/audio/probe';
import { readFlacTags, readId3v2, readMp4Tags, writeTags, type TagMeta } from '../src/audio/tag';
import { ascii as readAscii, u32be, u64be } from '../src/audio/bytes';
import { buildFlac, buildMp3, cat, GIF, JPEG_WH, noise, PNG_1x1 } from './helpers/audio';

const enc = new TextEncoder();

const b32 = (n: number): Uint8Array =>
  Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
const b64 = (n: number): Uint8Array => {
  const hi = Math.floor(n / 2 ** 32);
  const lo = n >>> 0;
  return cat(b32(hi), b32(lo));
};
const b16 = (n: number): Uint8Array => Uint8Array.of((n >>> 8) & 0xff, n & 0xff);
const latin = (s: string): Uint8Array => Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff));

function mp4Box(type: string, ...parts: (number[] | Uint8Array)[]): Uint8Array {
  const body = cat(...parts);
  return cat(b32(8 + body.length), latin(type), body);
}

function fullBox(type: string, version: number, flags: number, ...parts: (number[] | Uint8Array)[]): Uint8Array {
  return mp4Box(type, [version & 0xff, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff], ...parts);
}

function textAtom(type: string, value: string): Uint8Array {
  return mp4Box(type, mp4Box('data', b32(1), b32(0), enc.encode(value)));
}

function freeformAtom(mean: string, name: string, value: string): Uint8Array {
  return mp4Box(
    '----',
    fullBox('mean', 0, 0, enc.encode(mean)),
    fullBox('name', 0, 0, enc.encode(name)),
    mp4Box('data', b32(1), b32(0), enc.encode(value)),
  );
}

interface TopBox {
  type: string;
  start: number;
  header: number;
  end: number;
}

function listTopBoxes(bytes: Uint8Array): TopBox[] {
  const out: TopBox[] = [];
  let pos = 0;
  while (pos + 8 <= bytes.length) {
    let size = u32be(bytes, pos);
    const type = readAscii(bytes, pos + 4, 4);
    let header = 8;
    if (size === 1) {
      size = u64be(bytes, pos + 8);
      header = 16;
    } else if (size === 0) {
      size = bytes.length - pos;
    }
    const end = Math.min(bytes.length, pos + size);
    out.push({ type, start: pos, header, end });
    if (end <= pos) break;
    pos = end;
  }
  return out;
}

function findChunkOffsets(bytes: Uint8Array, tableType: 'stco' | 'co64'): number[] {
  const top = listTopBoxes(bytes);
  const moov = top.find((b) => b.type === 'moov')!;
  const walk = (start: number, end: number): number[] => {
    let pos = start;
    while (pos + 8 <= end) {
      const size = u32be(bytes, pos);
      const type = readAscii(bytes, pos + 4, 4);
      const bend = pos + size;
      if (type === tableType) {
        const count = u32be(bytes, pos + 12);
        const offsets: number[] = [];
        for (let i = 0; i < count; i++) {
          offsets.push(tableType === 'stco' ? u32be(bytes, pos + 16 + i * 4) : u64be(bytes, pos + 16 + i * 8));
        }
        return offsets;
      }
      if (['trak', 'mdia', 'minf', 'stbl'].includes(type)) {
        const found = walk(pos + 8, bend);
        if (found.length) return found;
      }
      pos = bend;
    }
    return [];
  };
  return walk(moov.start + moov.header, moov.end);
}

interface BuildRichM4aOpts {
  layout?: 'faststart' | 'normal';
  offsetTable?: 'stco' | 'co64';
  codec?: 'mp4a' | 'alac' | 'fLaC';
  sampleRate?: number;
  channels?: number;
  seconds?: number;
  sampleEntryVersion?: 0 | 2;
  extraIlst?: Uint8Array[];
  extraUdta?: Uint8Array[];
  extraMoov?: Uint8Array[];
  bareMeta?: boolean;
  extraMdat?: Uint8Array[];
  fragmented?: 'moof' | 'mvex' | false;
}

function buildRichM4a(o: BuildRichM4aOpts = {}): {
  bytes: Uint8Array;
  mdatPayloadOffsets: number[];
  mdatPayloads: Uint8Array[];
} {
  const layout = o.layout ?? 'faststart';
  const tableType = o.offsetTable ?? 'stco';
  const codec = o.codec ?? 'mp4a';
  const sr = o.sampleRate ?? 44100;
  const ch = o.channels ?? 2;
  const secs = o.seconds ?? 2;
  const entryVer = o.sampleEntryVersion ?? 0;

  const ftyp = mp4Box('ftyp', latin('M4A '), b32(0), latin('M4A '), latin('mp42'));
  const mdat1Payload = noise(1024, 17);
  const mdat1 = mp4Box('mdat', mdat1Payload);
  const extraMdats = (o.extraMdat ?? []).map((p) => mp4Box('mdat', p));
  const mdatPayloads = [mdat1Payload, ...(o.extraMdat ?? [])];

  const makeMoov = (offsets: number[]) => {
    const timescale = sr;
    const mdhd = fullBox('mdhd', 0, 0, b32(0), b32(0), b32(timescale), b32(timescale * secs), [0x55, 0xc4, 0, 0]);
    const hdlr = fullBox('hdlr', 0, 0, b32(0), latin('soun'), new Uint8Array(12), [0]);

    let entryHeader: Uint8Array;
    if (entryVer === 2) {
      const srFloat = new Uint8Array(8);
      new DataView(srFloat.buffer).setFloat64(0, sr, false);
      entryHeader = cat(
        new Uint8Array(6), // reserved
        b16(1), // data ref index
        b16(2), // version = 2
        b16(0), // revision
        b32(0), // vendor
        b16(ch), // channels (offset 16)
        b16(16), // sampleSize (offset 18)
        b16(0), // compressionId
        b16(0), // packetSize
        b16(0), // srHi (offset 24)
        b16(0), // srLo (offset 26)
        b32(72), // sizeOfStructOnly (offset 28)
        srFloat, // audioSampleRate float64 (offset 32)
        b32(ch), // numAudioChannels (offset 40)
        b32(0x7f000000), // always7F000000
        b32(24), // constBitsPerChannel
        b32(0), // formatSpecificFlags
        b32(0), // constBytesPerAudioPacket
        b32(0), // constLPCMFramesPerAudioPacket
      );
    } else {
      entryHeader = cat(
        new Uint8Array(6),
        b16(1),
        b16(0),
        b16(0),
        b32(0),
        b16(ch),
        b16(16),
        b16(0),
        b16(0),
        b32((sr & 0xffff) << 16 >>> 0),
      );
    }

    let codecChild: Uint8Array;
    if (codec === 'mp4a') {
      const dsi = [0x05, 0x02, 0x12, 0x10];
      const dcd = [0x04, 13 + dsi.length, 0x40, 0x15, 0, 0, 0, ...b32(0), ...b32(128000), ...dsi];
      const es = [0x03, 3 + dcd.length, 0, 1, 0, ...dcd];
      codecChild = fullBox('esds', 0, 0, es);
    } else if (codec === 'alac') {
      codecChild = fullBox('alac', 0, 0, b32(4096), [0, 24, 40, 10, 14, ch], b16(255), b32(0), b32(0), b32(sr));
    } else {
      const si = new Uint8Array(34);
      si.set([0x10, 0x00, 0x10, 0x00], 0);
      const hi = (BigInt(sr) << 44n) | (BigInt(ch - 1) << 41n) | (BigInt(24 - 1) << 36n) | BigInt(sr * secs);
      for (let i = 0; i < 8; i++) si[10 + i] = Number((hi >> BigInt(56 - 8 * i)) & 255n);
      codecChild = fullBox('dfLa', 0, 0, [0x80, 0, 0, 34], si);
    }

    const stsd = fullBox('stsd', 0, 0, b32(1), mp4Box(codec, entryHeader, codecChild));
    const offsetTable =
      tableType === 'stco'
        ? fullBox('stco', 0, 0, b32(offsets.length), ...offsets.map(b32))
        : fullBox('co64', 0, 0, b32(offsets.length), ...offsets.map(b64));
    const stbl = mp4Box('stbl', stsd, offsetTable);
    const trak = mp4Box('trak', mp4Box('mdia', mdhd, hdlr, mp4Box('minf', stbl)));

    const moovParts: Uint8Array[] = [trak, ...(o.extraMoov ?? [])];
    if (o.fragmented === 'mvex') {
      moovParts.push(mp4Box('mvex', fullBox('trex', 0, 0, b32(1), b32(1), b32(0), b32(0), b32(0))));
    }

    if (o.extraIlst || o.extraUdta || o.bareMeta) {
      const metaHdlr = fullBox('hdlr', 0, 0, b32(0), latin('mdir'), latin('appl'), new Uint8Array(8), [0]);
      const ilst = mp4Box('ilst', ...(o.extraIlst ?? []));
      const meta = o.bareMeta
        ? mp4Box('meta', metaHdlr, ilst)
        : fullBox('meta', 0, 0, metaHdlr, ilst);
      moovParts.push(mp4Box('udta', ...(o.extraUdta ?? []), meta));
    }

    return mp4Box('moov', ...moovParts);
  };

  // Compute exact placeholder offsets with same table entry count.
  const entryCount = 1 + extraMdats.length;
  const dummyMoov = makeMoov(new Array(entryCount).fill(0));
  const mdatPayloadOffsets: number[] = [];
  if (layout === 'faststart') {
    let cur = ftyp.length + dummyMoov.length;
    mdatPayloadOffsets.push(cur + 8);
    cur += mdat1.length;
    for (const em of extraMdats) {
      mdatPayloadOffsets.push(cur + 8);
      cur += em.length;
    }
  } else {
    let cur = ftyp.length;
    mdatPayloadOffsets.push(cur + 8);
    cur += mdat1.length;
    for (const em of extraMdats) {
      mdatPayloadOffsets.push(cur + 8);
      cur += em.length;
    }
  }

  const moov = makeMoov(mdatPayloadOffsets);
  const tail: Uint8Array[] = o.fragmented === 'moof' ? [mp4Box('moof', fullBox('mfhd', 0, 0, b32(1)))] : [];
  const bytes =
    layout === 'faststart'
      ? cat(ftyp, moov, mdat1, ...extraMdats, ...tail)
      : cat(ftyp, mdat1, ...extraMdats, moov, ...tail);

  return { bytes, mdatPayloadOffsets, mdatPayloads };
}

const FULL_META: TagMeta = {
  title: 'Nuit — 日本語 🎵',
  artist: 'Élodie Test',
  albumArtist: 'Label Collective',
  album: 'Synth Anthology',
  genre: 'Ambient',
  date: '2026-05-15',
  description: 'Line 1\nLine 2 — unicode ✓',
  copyright: 'CC BY 4.0',
  soundcloudTrackId: '987654321',
  artistUrl: 'https://soundcloud.com/elodie-test',
  trackUrl: 'https://soundcloud.com/elodie-test/nuit',
};

function mustWrite(bytes: Uint8Array, meta: TagMeta, art?: Uint8Array) {
  const res = writeTags(bytes, meta, art ? { bytes: art } : undefined);
  if (!res.ok) throw new Error(`${res.error}: ${res.message}`);
  return res.value;
}

describe('MP4 lossless tagging and chunk offset shifting', () => {
  it('shifts stco offsets accurately when moov precedes mdat (faststart) and keeps mdat bytes identical', () => {
    const src = buildRichM4a({ layout: 'faststart', offsetTable: 'stco' });
    const oldMoov = listTopBoxes(src.bytes).find((b) => b.type === 'moov')!;
    const oldOffsets = findChunkOffsets(src.bytes, 'stco');
    expect(oldOffsets).toEqual(src.mdatPayloadOffsets);

    const out = mustWrite(src.bytes, FULL_META, PNG_1x1(64, 64));
    const newMoov = listTopBoxes(out.bytes).find((b) => b.type === 'moov')!;
    const delta = newMoov.end - newMoov.start - (oldMoov.end - oldMoov.start);
    expect(delta).toBeGreaterThan(0);

    const newOffsets = findChunkOffsets(out.bytes, 'stco');
    expect(newOffsets).toEqual(oldOffsets.map((x) => x + delta));
    expect(out.bytes.slice(newOffsets[0]!, newOffsets[0]! + src.mdatPayloads[0]!.length)).toEqual(src.mdatPayloads[0]);
    expect(out.report.payloadVerified).toBe(true);
  });

  it('shifts co64 64-bit chunk offsets accurately when moov grows', () => {
    const src = buildRichM4a({ layout: 'faststart', offsetTable: 'co64' });
    const oldMoov = listTopBoxes(src.bytes).find((b) => b.type === 'moov')!;
    const oldOffsets = findChunkOffsets(src.bytes, 'co64');

    const out = mustWrite(src.bytes, { title: 'Co64 Track', description: 'Extended metadata block' });
    const newMoov = listTopBoxes(out.bytes).find((b) => b.type === 'moov')!;
    const delta = newMoov.end - newMoov.start - (oldMoov.end - oldMoov.start);
    expect(delta).toBeGreaterThan(0);

    const newOffsets = findChunkOffsets(out.bytes, 'co64');
    expect(newOffsets).toEqual(oldOffsets.map((x) => x + delta));
    expect(out.bytes.slice(newOffsets[0]!, newOffsets[0]! + src.mdatPayloads[0]!.length)).toEqual(src.mdatPayloads[0]);
  });

  it('leaves chunk offsets unchanged when mdat precedes moov (normal layout)', () => {
    const src = buildRichM4a({ layout: 'normal', offsetTable: 'stco' });
    const oldOffsets = findChunkOffsets(src.bytes, 'stco');

    const out = mustWrite(src.bytes, FULL_META, JPEG_WH(100, 100));
    const newOffsets = findChunkOffsets(out.bytes, 'stco');
    expect(newOffsets).toEqual(oldOffsets);
    expect(out.bytes.slice(newOffsets[0]!, newOffsets[0]! + src.mdatPayloads[0]!.length)).toEqual(src.mdatPayloads[0]);
  });

  it('verifies multiple non-empty mdat boxes via payloadRanges', () => {
    const extra = noise(777, 99);
    const src = buildRichM4a({ layout: 'faststart', extraMdat: [extra] });
    const probed = inspectAudio(src.bytes);
    expect(probed.ok).toBe(true);
    if (!probed.ok) return;
    expect(probed.value.payloadRanges).toHaveLength(2);

    const out = mustWrite(src.bytes, { title: 'Multi-MDAT' });
    const after = inspectAudio(out.bytes);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.value.payloadRanges).toHaveLength(2);
    for (let i = 0; i < 2; i++) {
      const ar = probed.value.payloadRanges![i]!;
      const br = after.value.payloadRanges![i]!;
      expect(out.bytes.slice(br.start, br.end)).toEqual(src.bytes.slice(ar.start, ar.end));
    }
    const newOffsets = findChunkOffsets(out.bytes, 'stco');
    expect(newOffsets).toEqual(after.value.payloadRanges!.map((r) => r.start));
  });

  it('preserves unmanaged ilst atoms, unmanaged freeform items, unmanaged udta children, and unmanaged moov children', () => {
    const keepAtom = textAtom('\xa9too', 'CustomEncoder/1.0');
    const keepFreeform = freeformAtom('com.example.custom', 'KEEP_KEY', 'keep-value');
    const keepUdta = mp4Box('name', enc.encode('KeepUdtaChild'));
    const keepMoov = mp4Box('free', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    const src = buildRichM4a({
      extraIlst: [keepAtom, keepFreeform, textAtom('\xa9nam', 'Old Title')],
      extraUdta: [keepUdta],
      extraMoov: [keepMoov],
    });

    const out = mustWrite(src.bytes, { title: 'New Title' });
    const tags = readMp4Tags(out.bytes)!;
    expect(tags.atoms['\xa9nam']).toBe('New Title');
    expect(tags.atoms['\xa9too']).toBe('CustomEncoder/1.0');
    expect(tags.freeform['com.example.custom:KEEP_KEY']).toBe('keep-value');

    // Verify raw moov contains unmanaged `free` and `udta > name` bytes.
    const outText = new TextDecoder('latin1').decode(out.bytes);
    expect(outText).toContain('KeepUdtaChild');
    const moovBox = listTopBoxes(out.bytes).find((b) => b.type === 'moov')!;
    const moovSlice = out.bytes.subarray(moovBox.start + moovBox.header, moovBox.end);
    const hasFree = (() => {
      let p = 0;
      while (p + 8 <= moovSlice.length) {
        const s = u32be(moovSlice, p);
        const t = readAscii(moovSlice, p + 4, 4);
        if (t === 'free' && s === 16) return true;
        p += s;
      }
      return false;
    })();
    expect(hasFree).toBe(true);
  });

  it('round-trips Unicode atoms, com.apple.iTunes provenance freeform atoms, and JPEG/PNG covr artwork', () => {
    const src = buildRichM4a();
    const png = PNG_1x1(32, 24);
    const outPng = mustWrite(src.bytes, FULL_META, png);
    const tp = readMp4Tags(outPng.bytes)!;
    expect(tp.atoms['\xa9nam']).toBe(FULL_META.title);
    expect(tp.atoms['\xa9ART']).toBe(FULL_META.artist);
    expect(tp.atoms['aART']).toBe(FULL_META.albumArtist);
    expect(tp.atoms['\xa9alb']).toBe(FULL_META.album);
    expect(tp.atoms['\xa9gen']).toBe(FULL_META.genre);
    expect(tp.atoms['\xa9day']).toBe(FULL_META.date);
    expect(tp.atoms['\xa9cmt']).toBe(FULL_META.description);
    expect(tp.atoms['cprt']).toBe(FULL_META.copyright);
    expect(tp.freeform['com.apple.iTunes:DESCRIPTION']).toBe(FULL_META.description);
    expect(tp.freeform['com.apple.iTunes:SOUNDCLOUD_TRACK_ID']).toBe(FULL_META.soundcloudTrackId);
    expect(tp.freeform['com.apple.iTunes:SOUNDCLOUD_ARTIST_URL']).toBe(FULL_META.artistUrl);
    expect(tp.freeform['com.apple.iTunes:SOUNDCLOUD_TRACK_URL']).toBe(FULL_META.trackUrl);
    expect(tp.pictures).toEqual([{ mime: 'image/png', length: png.length }]);

    const jpg = JPEG_WH(120, 80);
    const outJpg = mustWrite(src.bytes, { title: 'JPEG Art' }, jpg);
    expect(readMp4Tags(outJpg.bytes)?.pictures).toEqual([{ mime: 'image/jpeg', length: jpg.length }]);

    const bad = writeTags(src.bytes, { title: 'Bad Art' }, { bytes: GIF() });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toBe('bad-artwork');
  });

  it('reads non-standard bare meta box and normalizes to FullBox meta on write with warning', () => {
    const src = buildRichM4a({
      bareMeta: true,
      extraIlst: [textAtom('\xa9nam', 'Bare Meta Title'), textAtom('\xa9too', 'KeptTool')],
    });
    expect(readMp4Tags(src.bytes)?.atoms['\xa9nam']).toBe('Bare Meta Title');

    const out = mustWrite(src.bytes, { title: 'Normalized Title' });
    expect(out.report.warnings.some((w) => /meta/i.test(w))).toBe(true);
    const tags = readMp4Tags(out.bytes)!;
    expect(tags.atoms['\xa9nam']).toBe('Normalized Title');
    expect(tags.atoms['\xa9too']).toBe('KeptTool');

    // Confirm written meta box starts with 4 zero bytes (FullBox header) before `hdlr`.
    const moov = listTopBoxes(out.bytes).find((b) => b.type === 'moov')!;
    const outStr = new TextDecoder('latin1').decode(out.bytes.subarray(moov.start, moov.end));
    const metaIdx = outStr.indexOf('meta');
    expect(metaIdx).toBeGreaterThan(0);
    const absMeta = moov.start + metaIdx + 4;
    expect(Array.from(out.bytes.subarray(absMeta, absMeta + 4))).toEqual([0, 0, 0, 0]);
    expect(readAscii(out.bytes, absMeta + 8, 4)).toBe('hdlr');
  });

  it('rejects fragmented MP4 files containing moof or mvex with unsupported-container', () => {
    for (const kind of ['moof', 'mvex'] as const) {
      const src = buildRichM4a({ fragmented: kind });
      const probe = inspectAudio(src.bytes);
      expect(probe.ok).toBe(true);
      if (probe.ok) {
        expect(probe.value.notes.some((n) => /fragmented/i.test(n))).toBe(true);
      }
      const res = writeTags(src.bytes, { title: 'Nope' });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe('unsupported-container');
    }
  });

  it('probes 96 kHz sample rate for ALAC, dfLa (MP4 FLAC), and version 2 float64 sample entries', () => {
    const alac = inspectAudio(buildRichM4a({ codec: 'alac', sampleRate: 96000, channels: 2 }).bytes);
    expect(alac.ok && alac.value).toMatchObject({ codec: 'ALAC', lossless: true, sampleRateHz: 96000, bitDepth: 24 });

    const dfla = inspectAudio(buildRichM4a({ codec: 'fLaC', sampleRate: 96000, channels: 2 }).bytes);
    expect(dfla.ok && dfla.value).toMatchObject({ codec: 'FLAC', lossless: true, sampleRateHz: 96000 });

    const v2 = inspectAudio(buildRichM4a({ codec: 'mp4a', sampleRate: 96000, sampleEntryVersion: 2 }).bytes);
    expect(v2.ok && v2.value).toMatchObject({ container: 'mp4', sampleRateHz: 96000 });
  });
});

describe('FLAC truncated block boundary safety', () => {
  it('returns null safely when Vorbis comment length overruns its metadata block boundary', () => {
    // Declare vendor length = 200 inside a 12-byte Vorbis comment block, followed by another block + audio.
    const badVorbis = cat(b32(200), enc.encode('tinydata'));
    const f = buildFlac({ blocks: [{ type: 4, data: badVorbis }, { type: 1, data: new Uint8Array(64) }] });
    expect(flacBlocks(f, 0).blocks.length).toBe(3);
    expect(readFlacTags(f)).toBeNull();
  });

  it('returns null safely when PICTURE block data length overruns its metadata block boundary', () => {
    // Type 3, mimeLen=9 ("image/png"), descLen=0, width=1, height=1, depth=24, colors=0, picLen=999 (overruns block!)
    const mime = latin('image/png');
    const badPic = cat(b32(3), b32(mime.length), mime, b32(0), b32(1), b32(1), b32(24), b32(0), b32(999), new Uint8Array(4));
    const f = buildFlac({ blocks: [{ type: 6, data: badPic }, { type: 1, data: new Uint8Array(1200) }] });
    expect(readFlacTags(f)).toBeNull();
  });
});

describe('ID3v2.3 carry-over and ID3v2.4 DLI / opaque-flag handling', () => {
  const ss = (n: number): number[] => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
  const v23Frame = (id: string, body: Uint8Array, flag1 = 0, flag2 = 0) =>
    cat(latin(id), b32(body.length), [flag1, flag2], body);
  const v24Frame = (id: string, body: Uint8Array, flag1 = 0, flag2 = 0) =>
    cat(latin(id), ss(body.length), [flag1, flag2], body);
  const v23Tag = (frames: Uint8Array[]) => {
    const body = cat(...frames);
    return cat([0x49, 0x44, 0x33, 3, 0, 0, ...ss(body.length)], body);
  };
  const v24Tag = (frames: Uint8Array[]) => {
    const body = cat(...frames);
    return cat([0x49, 0x44, 0x33, 4, 0, 0, ...ss(body.length)], body);
  };

  it('carries over plain ID3v2.3 frames (TBPM, TKEY, TRCK) and warns/skips flagged ID3v2.3 frames', () => {
    const textBody = (s: string) => cat([0], enc.encode(s));
    const tag = v23Tag([
      v23Frame('TIT2', textBody('Old v23 Title')),
      v23Frame('TBPM', textBody('128')),
      v23Frame('TKEY', textBody('Am')),
      v23Frame('TRCK', textBody('3/10')),
      v23Frame('TENC', textBody('Flagged'), 0x00, 0x80), // compression flag set
    ]);
    const mp3 = buildMp3({ frames: 12, id3: tag });
    const out = mustWrite(mp3, { title: 'New v24 Title' });
    const parsed = readId3v2(out.bytes)!;
    expect(parsed.version).toBe(4);
    expect(parsed.text['TIT2']).toBe('New v24 Title');
    expect(parsed.text['TBPM']).toBe('128');
    expect(parsed.text['TKEY']).toBe('Am');
    expect(parsed.text['TRCK']).toBe('3/10');
    expect(parsed.text['TENC']).toBeUndefined();
    expect(out.report.warnings.some((w) => w.includes('TENC'))).toBe(true);
  });

  it('strips ID3v2.4 DLI (flag2 & 0x01) prefix and skips opaque-flagged frames', () => {
    const dliBody = cat(b32(12), [3], enc.encode('KeepDLI'));
    const opaqueBody = cat([3], enc.encode('CompressedOpaque'));
    const tag = v24Tag([
      v24Frame('TENC', dliBody, 0, 0x01), // DLI only: readable after stripping 4 bytes
      v24Frame('TPUB', opaqueBody, 0, 0x08), // Compression flag: opaque, skip decoding
    ]);
    const mp3 = buildMp3({ frames: 12, id3: tag });
    const before = readId3v2(mp3)!;
    expect(before.text['TENC']).toBe('KeepDLI');
    expect(before.text['TPUB']).toBeUndefined();

    const out = mustWrite(mp3, { title: 'Updated' });
    const after = readId3v2(out.bytes)!;
    expect(after.text['TIT2']).toBe('Updated');
    expect(after.text['TENC']).toBe('KeepDLI');
    expect(after.text['TPUB']).toBeUndefined();
  });
});

describe('prototype-pollution key safety', () => {
  const DANGEROUS_KEYS = ['constructor', 'toString', '__proto__'];

  it('stores dangerous keys safely on null-prototype ID3 TXXX map', () => {
    const ss = (n: number): number[] => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
    const frames = DANGEROUS_KEYS.map((k) => {
      const body = cat([3], enc.encode(k), [0], enc.encode(`val-${k}`));
      return cat(latin('TXXX'), ss(body.length), [0, 0], body);
    });
    const body = cat(...frames);
    const id3 = cat([0x49, 0x44, 0x33, 4, 0, 0, ...ss(body.length)], body);
    const mp3 = buildMp3({ frames: 8, id3 });

    const tags = readId3v2(mp3)!;
    expect(Object.getPrototypeOf(tags.txxx)).toBeNull();
    expect(Object.getPrototypeOf(tags.text)).toBeNull();
    expect(Object.getPrototypeOf(tags.urls)).toBeNull();
    for (const k of DANGEROUS_KEYS) {
      expect(tags.txxx[k]).toBe(`val-${k}`);
    }
    expect(({} as Record<string, unknown>)['__proto__']).toBe(Object.prototype);
  });

  it('stores dangerous keys safely on null-prototype FLAC Vorbis comments map', () => {
    const vendor = enc.encode('test');
    const pairs = DANGEROUS_KEYS.map((k) => enc.encode(`${k}=val-${k}`));
    const le32 = (n: number) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
    const vorbis = cat(le32(vendor.length), vendor, le32(pairs.length), ...pairs.flatMap((p) => [le32(p.length), p]));
    const flac = buildFlac({ blocks: [{ type: 4, data: vorbis }] });

    const tags = readFlacTags(flac)!;
    expect(Object.getPrototypeOf(tags.comments)).toBeNull();
    for (const k of DANGEROUS_KEYS) {
      expect(tags.comments[k.toUpperCase()]).toBe(`val-${k}`);
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('stores dangerous keys safely on null-prototype MP4 freeform map', () => {
    const src = buildRichM4a({
      extraIlst: DANGEROUS_KEYS.map((k) => freeformAtom('com.example', k, `val-${k}`)),
    });
    const tags = readMp4Tags(src.bytes)!;
    expect(Object.getPrototypeOf(tags.atoms)).toBeNull();
    expect(Object.getPrototypeOf(tags.freeform)).toBeNull();
    for (const k of DANGEROUS_KEYS) {
      expect(tags.freeform[`com.example:${k}`]).toBe(`val-${k}`);
    }
  });
});
