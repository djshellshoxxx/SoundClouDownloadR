import { describe, expect, it } from 'vitest';
import { inspectAudio } from '../src/audio/probe';
import { inspectImage, MAX_ARTWORK_BYTES } from '../src/audio/image';
import { readFlacTags, readId3v2, writeTags, type TagMeta } from '../src/audio/tag';
import { buildFlac, buildM4a, buildMp3, buildWav, cat, GIF, JPEG_WH, noise, PNG_1x1 } from './helpers/audio';

const meta: TagMeta = {
  title: 'Tïtle — 日本語 ✓',
  artist: 'Original Artist',
  genre: 'Electronic',
  date: '2024-05-06',
  description: 'Line one\nLine two',
  artistUrl: 'https://soundcloud.com/wolfie_og',
  trackUrl: 'https://soundcloud.com/wolfie_og/track',
  copyright: 'all-rights-reserved',
  soundcloudTrackId: '1234567890',
};
const range = (b: Uint8Array, r: { start: number; end: number }) => b.slice(r.start, r.end);

function write(bytes: Uint8Array, m: TagMeta, art?: Uint8Array) {
  const r = writeTags(bytes, m, art ? { bytes: art } : undefined);
  if (!r.ok) throw new Error(`${r.error}: ${r.message}`);
  return r.value;
}

describe('image validation', () => {
  it('reads PNG and JPEG dimensions', () => {
    expect(inspectImage(PNG_1x1(640, 480))).toMatchObject({ ok: true, value: { mime: 'image/png', width: 640, height: 480 } });
    expect(inspectImage(JPEG_WH(500, 300))).toMatchObject({ ok: true, value: { mime: 'image/jpeg', width: 500, height: 300 } });
  });
  it('rejects other types, oversize bytes and oversize dimensions', () => {
    expect(inspectImage(GIF()).ok).toBe(false);
    expect(inspectImage(new TextEncoder().encode('<svg onload=alert(1)>')).ok).toBe(false);
    expect(inspectImage(PNG_1x1(5000, 10)).ok).toBe(false);
    expect(inspectImage(PNG_1x1(0, 10)).ok).toBe(false);
    expect(inspectImage({ length: MAX_ARTWORK_BYTES + 1 } as unknown as Uint8Array).ok).toBe(false);
  });
});

describe('T-TAG-01/02 MP3 (ID3v2.4): tags round-trip, audio bytes untouched', () => {
  const src = buildMp3({ frames: 60 });
  const out = write(src, meta, PNG_1x1(300, 300));
  it('reads back every field including cover art', () => {
    const t = readId3v2(out.bytes);
    expect(t?.version).toBe(4);
    expect(t?.text).toMatchObject({ TIT2: meta.title, TPE1: meta.artist, TCON: meta.genre, TDRC: meta.date, TCOP: meta.copyright });
    expect(t?.comment).toBe(meta.description);
    expect(t?.urls).toMatchObject({ WOAR: meta.artistUrl, WOAS: meta.trackUrl });
    expect(t?.txxx['SOUNDCLOUD_TRACK_ID']).toBe('1234567890');
    expect(t?.pictures).toEqual([{ mime: 'image/png', type: 3, length: PNG_1x1(300, 300).length }]);
  });
  it('keeps the compressed audio payload byte-identical (no re-encode)', () => {
    const a = inspectAudio(src);
    const b = inspectAudio(out.bytes);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(range(out.bytes, b.value.payload)).toEqual(range(src, a.value.payload));
      expect(b.value).toMatchObject({ codec: a.value.codec, sampleRateHz: a.value.sampleRateHz, channels: a.value.channels });
      expect(b.value.durationSec).toBe(a.value.durationSec);
    }
    expect(out.report.payloadVerified).toBe(true);
  });
  it('does not mutate the input', () => {
    const copy = buildMp3({ frames: 60 });
    expect(src).toEqual(copy);
  });
  it('replaces an existing ID3v2.4 tag but carries over unmanaged frames', () => {
    const first = write(buildMp3({ frames: 30 }), { title: 'Old', artist: 'Old Artist' });
    const second = write(first.bytes, { title: 'New' });
    const t = readId3v2(second.bytes);
    expect(t?.text['TIT2']).toBe('New');
    expect(t?.text['TPE1']).toBe('Old Artist');
  });
  it('replaces managed ID3v2.3 frames and carries over unmanaged plain frames', () => {
    const bpmBody = new Uint8Array([0, ...new TextEncoder().encode('140')]);
    const tit2Body = new Uint8Array([0, ...new TextEncoder().encode('Old v23')]);
    const tbpm = cat([...new TextEncoder().encode('TBPM'), 0, 0, 0, bpmBody.length, 0, 0], bpmBody);
    const tit2 = cat([...new TextEncoder().encode('TIT2'), 0, 0, 0, tit2Body.length, 0, 0], tit2Body);
    const total = tbpm.length + tit2.length;
    const v23 = cat([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, total], tit2, tbpm);
    const src3 = buildMp3({ frames: 10, id3: v23 });
    const o = write(src3, { title: 'New' });
    const parsed = readId3v2(o.bytes);
    expect(parsed?.version).toBe(4);
    expect(parsed?.text['TIT2']).toBe('New');
    expect(parsed?.text['TBPM']).toBe('140');
    expect(o.report.warnings).toEqual([]);
  });
  it('writes no tags the caller did not supply', () => {
    const t = readId3v2(write(buildMp3({ frames: 10 }), { title: 'Only' }).bytes);
    expect(Object.keys(t?.text ?? {})).toEqual(['TIT2']);
    expect(t?.pictures).toEqual([]);
  });
});

describe('T-TAG-01/02 FLAC (Vorbis comments + PICTURE): round-trip, audio untouched', () => {
  const vendor = new TextEncoder().encode('oldvendor');
  const oldComment = (k: string) => new TextEncoder().encode(k);
  function vorbis(pairs: string[]): Uint8Array {
    const enc = pairs.map(oldComment);
    return cat([vendor.length, 0, 0, 0], vendor, [enc.length, 0, 0, 0], ...enc.flatMap((e) => [new Uint8Array([e.length, 0, 0, 0]), e]));
  }
  const src = buildFlac({ blocks: [{ type: 4, data: vorbis(['TITLE=Old', 'ARTIST=Old Artist', 'COMPOSER=Keep Me']) }, { type: 1, data: new Uint8Array(100) }], audioBytes: 5000 });
  const out = write(src, meta, JPEG_WH(400, 400));
  it('writes managed comments, keeps unmanaged ones, adds cover', () => {
    const t = readFlacTags(out.bytes);
    expect(t?.comments['TITLE']).toBe(meta.title);
    expect(t?.comments['ARTIST']).toBe('Original Artist');
    expect(t?.comments['COMPOSER']).toBe('Keep Me');
    expect(t?.comments['DESCRIPTION']).toBe(meta.description);
    expect(t?.comments['SOUNDCLOUD_TRACK_ID']).toBe('1234567890');
    expect(t?.pictures).toEqual([{ mime: 'image/jpeg', type: 3, width: 400, height: 400, length: JPEG_WH(400, 400).length }]);
  });
  it('keeps audio frames and stream properties identical', () => {
    const a = inspectAudio(src);
    const b = inspectAudio(out.bytes);
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(range(out.bytes, b.value.payload)).toEqual(range(src, a.value.payload));
      expect(b.value).toMatchObject({ codec: 'FLAC', sampleRateHz: a.value.sampleRateHz, channels: a.value.channels, bitDepth: a.value.bitDepth, durationSec: a.value.durationSec });
    }
  });
  it('without new artwork, existing pictures are preserved', () => {
    const withPic = write(buildFlac(), { title: 'x' }, PNG_1x1(10, 10));
    const again = write(withPic.bytes, { title: 'y' });
    expect(readFlacTags(again.bytes)?.pictures).toHaveLength(1);
    expect(readFlacTags(again.bytes)?.comments['TITLE']).toBe('y');
  });
});

describe('unsupported containers, M4A tagging, and bad artwork', () => {
  it('WAV is not tagged (sidecar JSON only)', () => {
    const r = writeTags(buildWav(), meta);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe('unsupported-container');
      expect(r.message).toMatch(/sidecar|JSON/i);
    }
  });
  it('M4A supports lossless tagging with verified audio payload', () => {
    const src = buildM4a();
    const o = write(src, meta, PNG_1x1(16, 16));
    expect(o.report.container).toBe('mp4');
    expect(o.report.payloadVerified).toBe(true);
    expect(o.report.pictureWritten).toBe(true);
  });
  it('rejects artwork that fails validation', () => {
    const r = writeTags(buildMp3({ frames: 5 }), meta, { bytes: GIF() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('bad-artwork');
  });
  it('rejects non-audio input', () => {
    expect(writeTags(noise(2000), meta).ok).toBe(false);
  });
});
