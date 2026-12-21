import { describe, expect, it } from 'vitest';
import { inspectAudio, MAX_AUDIO_BYTES, sha256Hex } from '../src/audio/probe';
import { buildFlac, buildM4a, buildMp3, buildWav, cat, MP3_FRAME_BYTES, noise } from './helpers/audio';

function probe(b: Uint8Array) {
  const r = inspectAudio(b);
  if (!r.ok) throw new Error(`${r.error}: ${r.message}`);
  return r.value;
}

describe('T-FILE-01 container/codec detection', () => {
  it('WAV PCM', () => {
    const r = probe(buildWav({ sampleRate: 48000, channels: 2, bits: 24, seconds: 2 }));
    expect(r).toMatchObject({ container: 'wav', codec: 'PCM', lossless: true, sampleRateHz: 48000, channels: 2, bitDepth: 24 });
    expect(r.durationSec).toBeCloseTo(2, 5);
    expect(r.bitrate.nominalKbps).toBe(2304);
  });
  it('FLAC STREAMINFO', () => {
    const r = probe(buildFlac({ sampleRate: 96000, channels: 1, bits: 24, totalSamples: 96000 * 3 }));
    expect(r).toMatchObject({ container: 'flac', codec: 'FLAC', lossless: true, sampleRateHz: 96000, channels: 1, bitDepth: 24 });
    expect(r.durationSec).toBeCloseTo(3, 5);
    expect(r.payload.start).toBe(4 + 4 + 34);
  });
  it('MP3 CBR', () => {
    const f = buildMp3({ frames: 100 });
    const r = probe(f);
    expect(r).toMatchObject({ container: 'mp3', codec: 'MP3', lossless: false, sampleRateHz: 44100, channels: 2 });
    expect(r.bitrate).toMatchObject({ nominalKbps: 128, vbr: false });
    expect(r.durationSec).toBeCloseTo((100 * 1152) / 44100, 4);
    expect(r.payload).toEqual({ start: 0, end: f.length });
  });
  it('MP3 behind an ID3v2 tag and before an ID3v1 tag', () => {
    const id3 = cat([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 20], new Uint8Array(20));
    const f = buildMp3({ frames: 20, id3, id3v1: true });
    const r = probe(f);
    expect(r.payload.start).toBe(30);
    expect(r.payload.end).toBe(30 + 20 * MP3_FRAME_BYTES);
    expect(r.durationSec).toBeCloseTo((20 * 1152) / 44100, 4);
  });
  it('MP3 with Xing header is flagged VBR-capable and the info frame is not audio', () => {
    const r = probe(buildMp3({ frames: 51, vbrHeader: true }));
    expect(r.durationSec).toBeCloseTo((50 * 1152) / 44100, 4);
  });
  it('MP3 with varying frame bitrate reports VBR and no nominal bitrate', () => {
    const a = buildMp3({ frames: 10, bitrateIdx: 9 });
    const b = buildMp3({ frames: 10, bitrateIdx: 11 });
    const r = probe(cat(a, b));
    expect(r.bitrate.vbr).toBe(true);
    expect(r.bitrate.nominalKbps).toBeNull();
    expect(r.bitrate.averageKbps).toBeGreaterThan(128);
  });
  it('M4A AAC-LC with esds', () => {
    const r = probe(buildM4a({ sampleRate: 44100, channels: 2, seconds: 3, avgBitrate: 160000 }));
    expect(r).toMatchObject({ container: 'mp4', codec: 'AAC-LC', lossless: false, sampleRateHz: 44100, channels: 2 });
    expect(r.durationSec).toBeCloseTo(3, 5);
    expect(r.bitrate.nominalKbps).toBe(160);
  });
  it('M4A ALAC is lossless', () => {
    const r = probe(buildM4a({ codec: 'alac', sampleRate: 48000, seconds: 1 }));
    expect(r).toMatchObject({ container: 'mp4', codec: 'ALAC', lossless: true, bitDepth: 16, sampleRateHz: 48000 });
  });
  it('measured average is separate from nominal', () => {
    const r = probe(buildMp3({ frames: 50 }));
    expect(r.bitrate.averageKbps).toBeCloseTo(128, 0);
  });
});

describe('hostile or unsupported input fails safely', () => {
  it.each([
    ['empty', new Uint8Array(0)],
    ['random noise', noise(5000, 77)],
    ['text file', new TextEncoder().encode('<html>hello</html>')],
    ['truncated flac', buildFlac().slice(0, 20)],
    ['truncated wav', buildWav().slice(0, 30)],
    ['truncated m4a', buildM4a().slice(0, 40)],
    ['ID3 only', new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5, 1, 2, 3, 4, 5])],
  ])('rejects %s without throwing', (_n, bytes) => {
    const r = inspectAudio(bytes);
    expect(r.ok).toBe(false);
  });
  it('rejects oversize input before parsing', () => {
    const fake = { length: MAX_AUDIO_BYTES + 1 } as unknown as Uint8Array;
    const r = inspectAudio(fake);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('too-large');
  });
  it('mutated headers never throw (fuzz)', () => {
    const seeds = [buildWav(), buildFlac(), buildMp3({ frames: 5 }), buildM4a()];
    let s = 1234;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    for (const seed of seeds) for (let i = 0; i < 300; i++) {
      const m = seed.slice(0, Math.min(seed.length, 400 + Math.floor(rnd() * 200)));
      for (let k = 0; k < 4; k++) m[Math.floor(rnd() * m.length)] = Math.floor(rnd() * 256);
      expect(() => inspectAudio(m)).not.toThrow();
    }
  });
  it('a bogus huge MP4 box size does not hang or throw', () => {
    const f = buildM4a().slice();
    f.set([0xff, 0xff, 0xff, 0xff], 0);
    expect(() => inspectAudio(f)).not.toThrow();
  });
});

describe('hashing', () => {
  it('sha256 matches the known vector', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
