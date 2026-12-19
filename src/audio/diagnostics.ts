import { fail, ok, type Result } from '../model/result';
import { ascii, u16le, u32le } from './bytes';

export const DIAGNOSTICS_DISCLAIMER =
  'Waveform diagnostics measure signal levels only; they do not prove encoding history or subjective audio quality.';

export interface BandEnergyDb {
  /** ~40 Hz */
  subBass: number | null;
  /** ~120 Hz */
  bass: number | null;
  /** ~1000 Hz */
  midrange: number | null;
  /** ~4000 Hz */
  presence: number | null;
  /** ~10000 Hz */
  brilliance: number | null;
}

export interface SignalDiagnostics {
  sampleRateHz: number;
  channels: number;
  sampleFrames: number;
  /** Maximum absolute sample amplitude (linear, 0..1+). */
  peakLinear: number;
  /** Peak level in dBFS (null for digital silence). */
  peakDbfs: number | null;
  /** RMS level in dBFS across all channels and frames (null for digital silence). */
  rmsDbfs: number | null;
  /** peakDbfs - rmsDbfs in dB (null for digital silence). */
  crestFactorDb: number | null;
  /** Mean sample value across all channels and frames. */
  dcOffset: number;
  /** Count of samples with |sample| >= 0.9999. */
  clippedSamples: number;
  /** Narrow-band Goertzel energy estimates (dBFS relative to full-scale sine) sampled across up to 64 windows of 2048 frames. */
  bandEnergyDb: BandEnergyDb;
  disclaimer: string;
}

const CLIP_THRESHOLD = 0.9999;
const MAX_WINDOWS = 64;
const WINDOW_FRAMES = 2048;
const SILENCE_POWER_FLOOR = 1e-12;
const SILENCE_DB_FLOOR = 10 * Math.log10(SILENCE_POWER_FLOOR);
const MAX_WAV_CHUNKS = 4096;
const WAV_GUID_TAIL = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71] as const;

function extensibleSubFormatTag(bytes: Uint8Array, guidOffset: number): number {
  const tag = u16le(bytes, guidOffset);
  if (tag !== 1 && tag !== 3) return 0;
  if (u16le(bytes, guidOffset + 2) !== 0) return 0;
  for (let i = 0; i < WAV_GUID_TAIL.length; i++) {
    if (bytes[guidOffset + 4 + i] !== WAV_GUID_TAIL[i]) return 0;
  }
  return tag;
}

const BAND_DEFS = [
  { key: 'subBass', freqHz: 40 },
  { key: 'bass', freqHz: 120 },
  { key: 'midrange', freqHz: 1000 },
  { key: 'presence', freqHz: 4000 },
  { key: 'brilliance', freqHz: 10000 },
] as const;

type BandKey = (typeof BAND_DEFS)[number]['key'];

interface GoertzelBandSpec {
  key: BandKey;
  coeff: number;
}

interface SampleStats {
  peakLinear: number;
  rmsLinear: number;
  dcOffset: number;
  clippedSamples: number;
}

type WavSampleEncoding = 'pcm8' | 'pcm16' | 'pcm24' | 'pcm32' | 'f32' | 'f64';

interface WavFormat {
  encoding: WavSampleEncoding;
  channels: number;
  sampleRateHz: number;
  blockAlign: number;
  bytesPerSample: number;
}

function toDbfs(linear: number): number | null {
  if (!(linear > 0) || !Number.isFinite(linear)) return null;
  const db = 20 * Math.log10(linear);
  return Number.isFinite(db) ? db : null;
}

function buildDiagnostics(
  sampleRateHz: number,
  channels: number,
  sampleFrames: number,
  stats: SampleStats,
  bandEnergyDb: BandEnergyDb,
): SignalDiagnostics {
  const peakDbfs = toDbfs(stats.peakLinear);
  const rmsDbfs = toDbfs(stats.rmsLinear);
  const rawCrest = peakDbfs !== null && rmsDbfs !== null ? peakDbfs - rmsDbfs : null;
  const crestFactorDb = rawCrest !== null && Number.isFinite(rawCrest) ? rawCrest : null;

  return {
    sampleRateHz,
    channels,
    sampleFrames,
    peakLinear: stats.peakLinear,
    peakDbfs,
    rmsDbfs,
    crestFactorDb,
    dcOffset: stats.dcOffset,
    clippedSamples: stats.clippedSamples,
    bandEnergyDb,
    disclaimer: DIAGNOSTICS_DISCLAIMER,
  };
}

function emptyBands(): BandEnergyDb {
  return {
    subBass: null,
    bass: null,
    midrange: null,
    presence: null,
    brilliance: null,
  };
}

function buildWindowStarts(sampleFrames: number, windowLen: number): number[] {
  if (sampleFrames <= windowLen) return [0];
  const count = Math.min(MAX_WINDOWS, Math.max(2, Math.ceil(sampleFrames / windowLen)));
  const maxStart = sampleFrames - windowLen;
  const starts: number[] = [];
  for (let i = 0; i < count; i++) {
    starts.push(Math.floor((i * maxStart) / (count - 1)));
  }
  return starts;
}

function buildHannWindow(windowLen: number): { weights: Float64Array; coherentSum: number } {
  const weights = new Float64Array(windowLen);
  if (windowLen === 1) {
    weights[0] = 1;
    return { weights, coherentSum: 1 };
  }
  const denom = windowLen - 1;
  let coherentSum = 0;
  for (let n = 0; n < windowLen; n++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / denom));
    weights[n] = w;
    coherentSum += w;
  }
  return { weights, coherentSum };
}

function activeGoertzelBands(sampleRateHz: number): GoertzelBandSpec[] {
  const nyquist = sampleRateHz / 2;
  const specs: GoertzelBandSpec[] = [];
  for (const band of BAND_DEFS) {
    if (band.freqHz >= nyquist) continue;
    const omega = (2 * Math.PI * band.freqHz) / sampleRateHz;
    specs.push({ key: band.key, coeff: 2 * Math.cos(omega) });
  }
  return specs;
}

function goertzelPower(
  samples: ArrayLike<number>,
  offset: number,
  windowLen: number,
  hann: Float64Array,
  coeff: number,
  scale: number,
): number {
  let s1 = 0;
  let s2 = 0;
  for (let n = 0; n < windowLen; n++) {
    const x = (samples[offset + n] ?? 0) / scale;
    const w = hann[n] ?? 0;
    const s0 = x * w + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return power > 0 && Number.isFinite(power) ? power : 0;
}

function finalizeBandEnergy(
  specs: readonly GoertzelBandSpec[],
  powerSums: Float64Array,
  evaluationCount: number,
  coherentSum: number,
  scale: number,
): BandEnergyDb {
  const out = emptyBands();
  if (evaluationCount <= 0 || coherentSum <= 0 || !(scale > 0) || !Number.isFinite(scale)) return out;
  const norm = 2 / coherentSum;
  const normSq = norm * norm;
  const scaleDb = scale === 1 ? 0 : 20 * Math.log10(scale);
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    if (!spec) continue;
    const avgMagSq = ((powerSums[i] ?? 0) / evaluationCount) * normSq;
    if (!(avgMagSq > 0) || !Number.isFinite(avgMagSq)) {
      out[spec.key] = null;
      continue;
    }
    const db = 10 * Math.log10(avgMagSq) + scaleDb;
    out[spec.key] = db > SILENCE_DB_FLOOR && Number.isFinite(db) ? db : null;
  }
  return out;
}

/**
 * Analyze decoded planar PCM samples (one Float32Array per channel).
 * Returns level diagnostics and multi-window Hann-weighted Goertzel band energy estimates.
 */
export function analyzePcmSamples(
  channels: readonly Float32Array[],
  sampleRateHz: number,
): Result<SignalDiagnostics, 'invalid-signal'> {
  if (!Number.isFinite(sampleRateHz) || sampleRateHz <= 0) {
    return fail('invalid-signal', 'Sample rate must be a finite positive number.');
  }
  if (channels.length === 0) {
    return fail('invalid-signal', 'At least one audio channel is required.');
  }

  let sampleFrames = Number.POSITIVE_INFINITY;
  for (const ch of channels) {
    if (ch.length < sampleFrames) sampleFrames = ch.length;
  }
  if (!Number.isFinite(sampleFrames) || sampleFrames <= 0) {
    return fail('invalid-signal', 'Audio channels must contain at least one sample frame.');
  }

  let peakLinear = 0;
  let sumSq = 0;
  let sum = 0;
  let clippedSamples = 0;
  let overflowed = false;

  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    if (!ch) continue;
    for (let f = 0; f < sampleFrames; f++) {
      const sample = ch[f] ?? 0;
      if (!Number.isFinite(sample)) {
        return fail('invalid-signal', 'Audio signal contains non-finite samples.');
      }
      const abs = sample < 0 ? -sample : sample;
      if (abs > peakLinear) peakLinear = abs;
      if (abs >= CLIP_THRESHOLD) clippedSamples++;
      if (!overflowed) {
        const nextSumSq = sumSq + sample * sample;
        const nextSum = sum + sample;
        if (!Number.isFinite(nextSumSq) || !Number.isFinite(nextSum)) {
          overflowed = true;
        } else {
          sumSq = nextSumSq;
          sum = nextSum;
        }
      }
    }
  }

  const totalSamples = channels.length * sampleFrames;
  let rmsLinear: number;
  let dcOffset: number;
  if (overflowed) {
    if (!(peakLinear > 0) || !Number.isFinite(peakLinear)) {
      return fail('invalid-signal', 'Audio signal energy overflowed finite bounds.');
    }
    let scaledSumSq = 0;
    let scaledSum = 0;
    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c];
      if (!ch) continue;
      for (let f = 0; f < sampleFrames; f++) {
        const scaled = (ch[f] ?? 0) / peakLinear;
        scaledSumSq += scaled * scaled;
        scaledSum += scaled;
      }
    }
    rmsLinear = peakLinear * Math.sqrt(scaledSumSq / totalSamples);
    dcOffset = peakLinear * (scaledSum / totalSamples);
    if (!Number.isFinite(rmsLinear) || !Number.isFinite(dcOffset)) {
      return fail('invalid-signal', 'Audio signal energy overflowed finite bounds.');
    }
  } else {
    rmsLinear = Math.sqrt(sumSq / totalSamples);
    dcOffset = sum / totalSamples;
  }

  const stats: SampleStats = { peakLinear, rmsLinear, dcOffset, clippedSamples };
  const scale = peakLinear > 1 ? peakLinear : 1;
  const bandEnergyDb = computePlanarBands(channels, sampleFrames, sampleRateHz, scale);
  return ok(buildDiagnostics(sampleRateHz, channels.length, sampleFrames, stats, bandEnergyDb));
}

function computePlanarBands(
  channels: readonly Float32Array[],
  sampleFrames: number,
  sampleRateHz: number,
  scale: number,
): BandEnergyDb {
  const windowLen = Math.min(WINDOW_FRAMES, sampleFrames);
  if (windowLen < 2) return emptyBands();
  const specs = activeGoertzelBands(sampleRateHz);
  if (specs.length === 0) return emptyBands();

  const starts = buildWindowStarts(sampleFrames, windowLen);
  const { weights: hann, coherentSum } = buildHannWindow(windowLen);
  const powerSums = new Float64Array(specs.length);

  for (let w = 0; w < starts.length; w++) {
    const start = starts[w] ?? 0;
    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c];
      if (!ch) continue;
      for (let b = 0; b < specs.length; b++) {
        const spec = specs[b];
        if (!spec) continue;
        powerSums[b] = (powerSums[b] ?? 0) + goertzelPower(ch, start, windowLen, hann, spec.coeff, scale);
      }
    }
  }

  return finalizeBandEnergy(specs, powerSums, starts.length * channels.length, coherentSum, scale);
}

function resolveWavEncoding(tag: number, bitsPerSample: number): WavSampleEncoding | null {
  if (tag === 1) {
    if (bitsPerSample === 8) return 'pcm8';
    if (bitsPerSample === 16) return 'pcm16';
    if (bitsPerSample === 24) return 'pcm24';
    if (bitsPerSample === 32) return 'pcm32';
    return null;
  }
  if (tag === 3) {
    if (bitsPerSample === 32) return 'f32';
    if (bitsPerSample === 64) return 'f64';
    return null;
  }
  return null;
}

function readWavSample(view: DataView, byteOffset: number, encoding: WavSampleEncoding): number {
  switch (encoding) {
    case 'pcm8':
      return (view.getUint8(byteOffset) - 128) / 128;
    case 'pcm16':
      return view.getInt16(byteOffset, true) / 32768;
    case 'pcm24': {
      const lo = view.getUint8(byteOffset);
      const mid = view.getUint8(byteOffset + 1);
      const hi = view.getUint8(byteOffset + 2);
      let v = lo | (mid << 8) | (hi << 16);
      if (v & 0x800000) v -= 0x1000000;
      return v / 8388608;
    }
    case 'pcm32':
      return view.getInt32(byteOffset, true) / 2147483648;
    case 'f32':
      return view.getFloat32(byteOffset, true);
    case 'f64':
      return view.getFloat64(byteOffset, true);
  }
}

/**
 * Analyze raw RIFF/WAVE bytes in O(1) extra memory (no full-file Float32Array allocation).
 * Supports PCM (8/16/24/32-bit LE) and IEEE float (32/64-bit LE), including WAVE_FORMAT_EXTENSIBLE.
 */
export function analyzeWavBytes(bytes: Uint8Array): Result<SignalDiagnostics, 'unsupported' | 'corrupt'> {
  if (bytes.length < 12) {
    return fail('unsupported', 'Input is too small to be a WAV file.');
  }

  let fmt: WavFormat | null = null;
  let dataStart = -1;
  let dataEnd = -1;

  try {
    if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
      return fail('unsupported', 'Only RIFF/WAVE files are supported.');
    }

    let pos = 12;
    for (let i = 0; i < MAX_WAV_CHUNKS && pos + 8 <= bytes.length; i++) {
      const id = ascii(bytes, pos, 4);
      const size = u32le(bytes, pos + 4);
      const body = pos + 8;

      if (body + size > bytes.length) {
        return fail('corrupt', `WAV ${id} chunk is truncated.`);
      }

      if (id === 'fmt ') {
        if (size < 16) {
          return fail('corrupt', 'WAV fmt chunk is smaller than 16 bytes.');
        }
        let tag = u16le(bytes, body);
        if (tag === 0xfffe) {
          if (size < 40) {
            return fail('corrupt', 'WAVE_FORMAT_EXTENSIBLE fmt chunk is truncated.');
          }
          tag = extensibleSubFormatTag(bytes, body + 24);
        }
        const channels = u16le(bytes, body + 2);
        const sampleRateHz = u32le(bytes, body + 4);
        const blockAlign = u16le(bytes, body + 12);
        const bitsPerSample = u16le(bytes, body + 14);
        const encoding = resolveWavEncoding(tag, bitsPerSample);
        if (!encoding) {
          return fail('unsupported', `Unsupported WAV encoding (format tag ${tag}, ${bitsPerSample}-bit).`);
        }
        const bytesPerSample = bitsPerSample / 8;
        if (channels === 0 || sampleRateHz === 0 || blockAlign < channels * bytesPerSample) {
          return fail('corrupt', 'WAV fmt chunk has invalid channel, rate, or block alignment values.');
        }
        fmt = { encoding, channels, sampleRateHz, blockAlign, bytesPerSample };
      } else if (id === 'data') {
        dataStart = body;
        dataEnd = body + size;
        if (fmt) break;
      }

      pos = body + size + (size & 1);
    }
  } catch {
    return fail('corrupt', 'WAV header is truncated or malformed.');
  }

  if (!fmt || dataStart < 0 || dataEnd < dataStart) {
    return fail('corrupt', 'WAV file is missing a valid fmt or data chunk.');
  }

  const dataLen = dataEnd - dataStart;
  const sampleFrames = Math.floor(dataLen / fmt.blockAlign);
  if (sampleFrames <= 0) {
    return fail('corrupt', 'WAV data chunk contains no complete sample frames.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset + dataStart, dataLen);
  const { encoding, channels, sampleRateHz, blockAlign, bytesPerSample } = fmt;
  const isFloat = encoding === 'f32' || encoding === 'f64';

  let peakLinear = 0;
  let sumSq = 0;
  let sum = 0;
  let clippedSamples = 0;
  let overflowed = false;

  for (let f = 0; f < sampleFrames; f++) {
    const frameOffset = f * blockAlign;
    for (let c = 0; c < channels; c++) {
      const sample = readWavSample(view, frameOffset + c * bytesPerSample, encoding);
      if (isFloat && !Number.isFinite(sample)) {
        return fail('corrupt', 'WAV data chunk contains non-finite float samples.');
      }
      const abs = sample < 0 ? -sample : sample;
      if (abs > peakLinear) peakLinear = abs;
      if (abs >= CLIP_THRESHOLD) clippedSamples++;
      if (!overflowed) {
        const nextSumSq = sumSq + sample * sample;
        const nextSum = sum + sample;
        if (!Number.isFinite(nextSumSq) || !Number.isFinite(nextSum)) {
          overflowed = true;
        } else {
          sumSq = nextSumSq;
          sum = nextSum;
        }
      }
    }
  }

  const totalSamples = channels * sampleFrames;
  let rmsLinear: number;
  let dcOffset: number;
  if (overflowed) {
    if (!(peakLinear > 0) || !Number.isFinite(peakLinear)) {
      return fail('corrupt', 'WAV signal energy overflowed finite bounds.');
    }
    let scaledSumSq = 0;
    let scaledSum = 0;
    for (let f = 0; f < sampleFrames; f++) {
      const frameOffset = f * blockAlign;
      for (let c = 0; c < channels; c++) {
        const scaled = readWavSample(view, frameOffset + c * bytesPerSample, encoding) / peakLinear;
        scaledSumSq += scaled * scaled;
        scaledSum += scaled;
      }
    }
    rmsLinear = peakLinear * Math.sqrt(scaledSumSq / totalSamples);
    dcOffset = peakLinear * (scaledSum / totalSamples);
    if (!Number.isFinite(rmsLinear) || !Number.isFinite(dcOffset)) {
      return fail('corrupt', 'WAV signal energy overflowed finite bounds.');
    }
  } else {
    rmsLinear = Math.sqrt(sumSq / totalSamples);
    dcOffset = sum / totalSamples;
  }

  const stats: SampleStats = { peakLinear, rmsLinear, dcOffset, clippedSamples };
  const scale = peakLinear > 1 ? peakLinear : 1;
  const bandEnergyDb = computeWavBands(view, sampleFrames, fmt, scale);
  return ok(buildDiagnostics(sampleRateHz, channels, sampleFrames, stats, bandEnergyDb));
}

function computeWavBands(view: DataView, sampleFrames: number, fmt: WavFormat, scale: number): BandEnergyDb {
  const windowLen = Math.min(WINDOW_FRAMES, sampleFrames);
  if (windowLen < 2) return emptyBands();
  const specs = activeGoertzelBands(fmt.sampleRateHz);
  if (specs.length === 0) return emptyBands();

  const starts = buildWindowStarts(sampleFrames, windowLen);
  const { weights: hann, coherentSum } = buildHannWindow(windowLen);
  const powerSums = new Float64Array(specs.length);
  const scratch = new Float64Array(windowLen);
  const { encoding, channels, blockAlign, bytesPerSample } = fmt;

  for (let w = 0; w < starts.length; w++) {
    const startFrame = starts[w] ?? 0;
    for (let c = 0; c < channels; c++) {
      const chOffset = c * bytesPerSample;
      for (let n = 0; n < windowLen; n++) {
        scratch[n] = readWavSample(view, (startFrame + n) * blockAlign + chOffset, encoding) / scale;
      }
      for (let b = 0; b < specs.length; b++) {
        const spec = specs[b];
        if (!spec) continue;
        powerSums[b] = (powerSums[b] ?? 0) + goertzelPower(scratch, 0, windowLen, hann, spec.coeff, 1);
      }
    }
  }

  return finalizeBandEnergy(specs, powerSums, starts.length * channels, coherentSum, scale);
}
