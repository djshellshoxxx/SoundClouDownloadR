import { describe, expect, it } from 'vitest';
import { analyzePcmSamples, analyzeWavBytes, DIAGNOSTICS_DISCLAIMER } from '../src/audio/diagnostics';
import { cat } from './helpers/audio';

const u16 = (n: number): number[] => [n & 255, (n >> 8) & 255];
const u32 = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const asciiBytes = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

function makeSine(freqHz: number, sampleRateHz: number, frames: number, amplitude = 1): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRateHz);
  }
  return out;
}

function makeWav(opts: {
  formatTag: 1 | 3;
  bitsPerSample: 8 | 16 | 24 | 32 | 64;
  sampleRateHz: number;
  channels: number;
  samples: number[][]; // [frame][channel]
  extensible?: boolean;
  extraChunks?: Uint8Array[];
}): Uint8Array {
  const bytesPerSample = opts.bitsPerSample / 8;
  const blockAlign = opts.channels * bytesPerSample;
  const data = new Uint8Array(opts.samples.length * blockAlign);
  const view = new DataView(data.buffer);

  for (let f = 0; f < opts.samples.length; f++) {
    for (let c = 0; c < opts.channels; c++) {
      const s = opts.samples[f]![c]!;
      const off = f * blockAlign + c * bytesPerSample;
      if (opts.formatTag === 1) {
        if (opts.bitsPerSample === 8) {
          view.setUint8(off, Math.max(0, Math.min(255, Math.round(s * 128 + 128))));
        } else if (opts.bitsPerSample === 16) {
          view.setInt16(off, Math.max(-32768, Math.min(32767, Math.round(s * 32768))), true);
        } else if (opts.bitsPerSample === 24) {
          const v = Math.max(-8388608, Math.min(8388607, Math.round(s * 8388608)));
          view.setUint8(off, v & 0xff);
          view.setUint8(off + 1, (v >>> 8) & 0xff);
          view.setUint8(off + 2, (v >>> 16) & 0xff);
        } else if (opts.bitsPerSample === 32) {
          view.setInt32(off, Math.max(-2147483648, Math.min(2147483647, Math.round(s * 2147483648))), true);
        }
      } else {
        if (opts.bitsPerSample === 32) {
          view.setFloat32(off, s, true);
        } else {
          view.setFloat64(off, s, true);
        }
      }
    }
  }

  let fmtBody: number[];
  if (opts.extensible) {
    fmtBody = [
      ...u16(0xfffe),
      ...u16(opts.channels),
      ...u32(opts.sampleRateHz),
      ...u32(opts.sampleRateHz * blockAlign),
      ...u16(blockAlign),
      ...u16(opts.bitsPerSample),
      ...u16(22), // cbSize
      ...u16(opts.bitsPerSample), // validBitsPerSample
      ...u32(3), // channelMask
      ...u16(opts.formatTag),
      0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
    ];
  } else {
    fmtBody = [
      ...u16(opts.formatTag),
      ...u16(opts.channels),
      ...u32(opts.sampleRateHz),
      ...u32(opts.sampleRateHz * blockAlign),
      ...u16(blockAlign),
      ...u16(opts.bitsPerSample),
    ];
  }

  const fmtChunk = cat(asciiBytes('fmt '), u32(fmtBody.length), fmtBody);
  const dataChunk = cat(asciiBytes('data'), u32(data.length), data);
  const extras = opts.extraChunks ?? [];
  const body = cat(asciiBytes('WAVE'), fmtChunk, ...extras, dataChunk);
  return cat(asciiBytes('RIFF'), u32(body.length), body);
}

describe('analyzePcmSamples', () => {
  it('measures a full-scale 1 kHz sine accurately (0 dBFS peak, -3.0103 dBFS RMS, 3.0103 dB crest, midrange ~0 dBFS)', () => {
    const sr = 48000;
    const frames = 48000;
    const sine = makeSine(1000, sr, frames, 1.0);
    const res = analyzePcmSamples([sine], sr);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const d = res.value;
    expect(d.peakLinear).toBeCloseTo(1.0, 4);
    expect(d.peakDbfs).toBeCloseTo(0, 3);
    expect(d.rmsDbfs).toBeCloseTo(-3.0103, 2);
    expect(d.crestFactorDb).toBeCloseTo(3.0103, 2);
    expect(d.dcOffset).toBeCloseTo(0, 5);
    expect(d.bandEnergyDb.midrange).not.toBeNull();
    expect(d.bandEnergyDb.midrange!).toBeCloseTo(0, 0.5);
    expect(d.bandEnergyDb.subBass === null || d.bandEnergyDb.subBass < -60).toBe(true);
    expect(d.bandEnergyDb.brilliance === null || d.bandEnergyDb.brilliance < -60).toBe(true);
    expect(d.disclaimer).toBe(DIAGNOSTICS_DISCLAIMER);
  });

  it('reports null dBFS/crest/bands and zero offset/clipping for digital silence', () => {
    const res = analyzePcmSamples([new Float32Array(4096), new Float32Array(4096)], 44100);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({
      peakLinear: 0,
      peakDbfs: null,
      rmsDbfs: null,
      crestFactorDb: null,
      dcOffset: 0,
      clippedSamples: 0,
      bandEnergyDb: {
        subBass: null,
        bass: null,
        midrange: null,
        presence: null,
        brilliance: null,
      },
    });
  });

  it('detects DC offset accurately', () => {
    const ch = new Float32Array(4096);
    ch.fill(0.25);
    const res = analyzePcmSamples([ch], 48000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.dcOffset).toBeCloseTo(0.25, 6);
    expect(res.value.peakLinear).toBeCloseTo(0.25, 6);
    expect(res.value.clippedSamples).toBe(0);
  });

  it('detects clipping at |x| >= 0.9999 and ignores values strictly below threshold', () => {
    // Note: in IEEE 754 float32, Math.fround(0.9999) === 0.9998999834060669 < 0.9999,
    // so use 0.99991 to test a float32 value strictly >= 0.9999.
    const ch = Float32Array.from([0.9998, -0.9998, 0.9999, 0.99991, -0.99991, 1.0, -1.2]);
    const res = analyzePcmSamples([ch], 48000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.clippedSamples).toBe(4);
    expect(res.value.peakLinear).toBeCloseTo(1.2, 5);
  });

  it('separates multi-band frequencies (40, 120, 1000, 4000, 10000 Hz) and excludes bands at or above Nyquist', () => {
    const sr = 48000;
    const frames = 24000;
    const cases: [number, keyof ReturnType<typeof Object> & ('subBass' | 'bass' | 'midrange' | 'presence' | 'brilliance')][] = [
      [40, 'subBass'],
      [120, 'bass'],
      [1000, 'midrange'],
      [4000, 'presence'],
      [10000, 'brilliance'],
    ];

    for (const [freq, key] of cases) {
      const res = analyzePcmSamples([makeSine(freq, sr, frames, 0.5)], sr);
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      const bands = res.value.bandEnergyDb;
      expect(bands[key]).not.toBeNull();
      // -6.02 dBFS for amplitude 0.5
      expect(bands[key]!).toBeCloseTo(-6.02, 0.8);
      for (const [otherFreq, otherKey] of cases) {
        if (otherKey === key) continue;
        const val = bands[otherKey];
        if (val !== null) {
          expect(bands[key]! - val).toBeGreaterThan(20);
        }
        void otherFreq;
      }
    }

    // At 16 kHz sample rate, Nyquist is 8000 Hz so brilliance (10000 Hz) must be excluded (null).
    const lowSr = analyzePcmSamples([makeSine(4000, 16000, 8192, 0.5)], 16000);
    expect(lowSr.ok).toBe(true);
    if (!lowSr.ok) return;
    expect(lowSr.value.bandEnergyDb.presence).not.toBeNull();
    expect(lowSr.value.bandEnergyDb.brilliance).toBeNull();
  });

  it('rejects invalid planar signals', () => {
    expect(analyzePcmSamples([], 48000).ok).toBe(false);
    expect(analyzePcmSamples([new Float32Array(0)], 48000).ok).toBe(false);
    expect(analyzePcmSamples([new Float32Array(16)], 0).ok).toBe(false);
    expect(analyzePcmSamples([Float32Array.from([0, Number.NaN, 0])], 48000).ok).toBe(false);
  });
});

describe('analyzeWavBytes', () => {
  const sr = 48000;
  const frames = 4096;
  const monoFrames = Array.from({ length: frames }, (_, i) => [0.5 * Math.sin((2 * Math.PI * 1000 * i) / sr)]);

  it.each([
    { name: 'PCM 8-bit', formatTag: 1 as const, bitsPerSample: 8 as const },
    { name: 'PCM 16-bit', formatTag: 1 as const, bitsPerSample: 16 as const },
    { name: 'PCM 24-bit', formatTag: 1 as const, bitsPerSample: 24 as const },
    { name: 'PCM 32-bit', formatTag: 1 as const, bitsPerSample: 32 as const },
    { name: 'IEEE float 32-bit', formatTag: 3 as const, bitsPerSample: 32 as const },
    { name: 'IEEE float 64-bit', formatTag: 3 as const, bitsPerSample: 64 as const },
  ])('analyzes $name accurately', ({ formatTag, bitsPerSample }) => {
    const wav = makeWav({ formatTag, bitsPerSample, sampleRateHz: sr, channels: 1, samples: monoFrames });
    const res = analyzeWavBytes(wav);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.sampleRateHz).toBe(sr);
    expect(res.value.channels).toBe(1);
    expect(res.value.sampleFrames).toBe(frames);
    expect(res.value.peakLinear).toBeCloseTo(0.5, bitsPerSample === 8 ? 1 : 3);
    expect(res.value.peakDbfs!).toBeCloseTo(-6.02, bitsPerSample === 8 ? 0.5 : 0.05);
    expect(res.value.bandEnergyDb.midrange!).toBeCloseTo(-6.02, 0.8);
  });

  it('supports WAVE_FORMAT_EXTENSIBLE (tag 0xfffe) for PCM 24-bit and float 32-bit', () => {
    const stereo = Array.from({ length: 2048 }, (_, i) => {
      const s = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / sr);
      return [s, s];
    });
    const pcmExt = makeWav({ formatTag: 1, bitsPerSample: 24, sampleRateHz: sr, channels: 2, samples: stereo, extensible: true });
    const r1 = analyzeWavBytes(pcmExt);
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.value.channels).toBe(2);
      expect(r1.value.peakDbfs!).toBeCloseTo(-6.02, 0.1);
    }

    const f32Ext = makeWav({ formatTag: 3, bitsPerSample: 32, sampleRateHz: sr, channels: 2, samples: stereo, extensible: true });
    const r2 = analyzeWavBytes(f32Ext);
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.value.peakDbfs!).toBeCloseTo(-6.02, 0.05);
  });

  it('handles non-zero byteOffset subarray views correctly', () => {
    const wav = makeWav({ formatTag: 1, bitsPerSample: 16, sampleRateHz: sr, channels: 1, samples: monoFrames });
    const padded = new Uint8Array(wav.length + 13);
    padded.set(wav, 7);
    const sub = padded.subarray(7, 7 + wav.length);
    expect(sub.byteOffset).toBe(7);

    const res = analyzeWavBytes(sub);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.peakDbfs!).toBeCloseTo(-6.02, 0.05);
  });

  it('rejects unsupported formats and corrupt/truncated WAV inputs', () => {
    // Non-WAV / too small
    expect(analyzeWavBytes(new Uint8Array(4))).toMatchObject({ ok: false, error: 'unsupported' });
    expect(analyzeWavBytes(new TextEncoder().encode('fLaC000000000000'))).toMatchObject({ ok: false, error: 'unsupported' });

    // Unsupported format tag (e.g. A-law = 6)
    const fmtAlaw = cat(asciiBytes('fmt '), u32(16), u16(6), u16(1), u32(8000), u32(8000), u16(1), u16(8));
    const dataAlaw = cat(asciiBytes('data'), u32(8), new Uint8Array(8));
    const bodyAlaw = cat(asciiBytes('WAVE'), fmtAlaw, dataAlaw);
    expect(analyzeWavBytes(cat(asciiBytes('RIFF'), u32(bodyAlaw.length), bodyAlaw))).toMatchObject({ ok: false, error: 'unsupported' });

    // Truncated data chunk
    const valid = makeWav({ formatTag: 1, bitsPerSample: 16, sampleRateHz: sr, channels: 1, samples: monoFrames });
    expect(analyzeWavBytes(valid.subarray(0, valid.length - 100))).toMatchObject({ ok: false, error: 'corrupt' });

    // Missing data chunk
    const onlyFmt = cat(asciiBytes('WAVE'), cat(asciiBytes('fmt '), u32(16), u16(1), u16(1), u32(sr), u32(sr * 2), u16(2), u16(16)));
    expect(analyzeWavBytes(cat(asciiBytes('RIFF'), u32(onlyFmt.length), onlyFmt))).toMatchObject({ ok: false, error: 'corrupt' });

    // Non-finite float sample
    const nanWav = makeWav({ formatTag: 3, bitsPerSample: 32, sampleRateHz: sr, channels: 1, samples: [[0], [Number.NaN], [0]] });
    expect(analyzeWavBytes(nanWav)).toMatchObject({ ok: false, error: 'corrupt' });

    // Empty data chunk
    const emptyWav = makeWav({ formatTag: 1, bitsPerSample: 16, sampleRateHz: sr, channels: 1, samples: [] });
    expect(analyzeWavBytes(emptyWav)).toMatchObject({ ok: false, error: 'corrupt' });
  });
});
