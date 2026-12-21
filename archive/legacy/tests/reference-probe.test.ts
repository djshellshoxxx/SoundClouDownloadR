import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inspectAudio, type AudioReport } from '../src/audio/probe';
import { readId3v2, writeTags, type TagMeta } from '../src/audio/tag';
import { ascii, u32be } from '../src/audio/bytes';

interface FfprobeStream {
  codec_name?: string;
  codec_type?: string;
  sample_rate?: string;
  channels?: number;
  duration?: string;
  bits_per_raw_sample?: string;
  bits_per_sample?: number;
}

interface FfprobeJson {
  streams?: FfprobeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    tags?: Record<string, string>;
  };
}

interface MediaInfoTrack {
  '@type'?: string;
  Format?: string;
  SamplingRate?: string;
  Channels?: string;
  Duration?: string;
  Compression_Mode?: string;
  Title?: string;
  Track?: string;
  Performer?: string;
  Album?: string;
  Genre?: string;
  Recorded_Date?: string;
  Comment?: string;
  Description?: string;
  Copyright?: string;
  Cover?: string;
  extra?: Record<string, string>;
}

interface MediaInfoJson {
  media?: {
    track?: MediaInfoTrack[];
  };
}

function readBytes(path: string): Uint8Array {
  const b = readFileSync(path);
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

function runFfprobe(filePath: string): FfprobeJson {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath], {
    encoding: 'utf8',
  });
  return JSON.parse(out) as FfprobeJson;
}

function runMediaInfo(filePath: string): MediaInfoJson {
  const out = execFileSync('mediainfo', ['--Output=JSON', filePath], { encoding: 'utf8' });
  return JSON.parse(out) as MediaInfoJson;
}

function decodedPcmSha256(filePath: string): string {
  const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', filePath, '-map', '0:a:0', '-f', 's16le', '-'], {
    maxBuffer: 50 * 1024 * 1024,
  });
  return createHash('sha256').update(pcm).digest('hex');
}

function mp4BoxOrder(bytes: Uint8Array): string[] {
  const names: string[] = [];
  let pos = 0;
  while (pos + 8 <= bytes.length) {
    const size = u32be(bytes, pos);
    const type = ascii(bytes, pos + 4, 4);
    names.push(type);
    if (size < 8) break;
    pos += size;
  }
  return names;
}

function getTagCaseInsensitive(tags: Record<string, string> | undefined, ...keys: string[]): string | undefined {
  if (!tags) return undefined;
  const lower = new Map<string, string>();
  for (const [k, v] of Object.entries(tags)) lower.set(k.toLowerCase(), v);
  for (const k of keys) {
    const v = lower.get(k.toLowerCase());
    if (v !== undefined) return v;
  }
  return undefined;
}

function mapExpectedContainer(container: AudioReport['container'], ffFormat: string): boolean {
  const fmts = ffFormat.split(',');
  if (container === 'mp3') return fmts.includes('mp3');
  if (container === 'flac') return fmts.includes('flac');
  if (container === 'wav') return fmts.includes('wav');
  return fmts.includes('mov') || fmts.includes('mp4') || fmts.includes('m4a');
}

function mapExpectedCodec(codec: string, ffCodec: string): boolean {
  if (ffCodec === 'mp3') return codec === 'MP3';
  if (ffCodec === 'flac') return codec === 'FLAC';
  if (ffCodec.startsWith('pcm_f')) return codec === 'PCM float';
  if (ffCodec.startsWith('pcm_')) return codec === 'PCM';
  if (ffCodec === 'aac') return codec.startsWith('AAC');
  if (ffCodec === 'alac') return codec === 'ALAC';
  return false;
}

const UNICODE_META: TagMeta = {
  title: 'Étude — 日本語 ✓',
  artist: 'Claire Résumé',
  albumArtist: 'Studio Synth',
  album: 'Test Sessions',
  genre: 'Electronic',
  date: '2026-05-15',
  description: 'Line one\nLine two — lossless check',
  copyright: 'CC BY 4.0',
  soundcloudTrackId: '42424242',
  artistUrl: 'https://soundcloud.com/claire-test',
  trackUrl: 'https://soundcloud.com/claire-test/etude',
};

interface FixtureDef {
  name: string;
  file: string;
  container: AudioReport['container'];
  lossless: boolean;
  sampleRateHz: number;
  channels: number;
  durationTolSec: number;
}

function toolAvailable(bin: string, arg = '-version'): boolean {
  try {
    execFileSync(bin, [arg], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const hasMediaTools = toolAvailable('ffmpeg') && toolAvailable('ffprobe') && toolAvailable('mediainfo', '--Version');

describe.skipIf(!hasMediaTools)('reference probe & tag verification against ffmpeg, ffprobe, and mediainfo', () => {
  let dir = '';
  let pngBytes: Uint8Array;
  let jpgBytes: Uint8Array;
  const fixtures: FixtureDef[] = [];

  const ff = (args: string[]) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'scdr-ref-'));

    const pngPath = join(dir, 'cover.png');
    const jpgPath = join(dir, 'cover.jpg');
    ff(['-f', 'lavfi', '-i', 'color=c=0x2266aa:s=16x16:d=1', '-frames:v', '1', pngPath]);
    ff(['-f', 'lavfi', '-i', 'color=c=0xcc4422:s=16x16:d=1', '-frames:v', '1', jpgPath]);
    pngBytes = readBytes(pngPath);
    jpgBytes = readBytes(jpgPath);

    const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.6'];
    const tone441 = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=0.6'];
    const tone96 = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=96000:duration=0.6'];

    const mp3Cbr = join(dir, 'cbr.mp3');
    ff([...tone441, '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '192k', mp3Cbr]);
    fixtures.push({ name: 'MP3 CBR 192k', file: mp3Cbr, container: 'mp3', lossless: false, sampleRateHz: 44100, channels: 2, durationTolSec: 0.12 });

    const mp3Vbr = join(dir, 'vbr.mp3');
    ff([...tone441, '-ac', '2', '-c:a', 'libmp3lame', '-q:a', '2', mp3Vbr]);
    fixtures.push({ name: 'MP3 VBR q2', file: mp3Vbr, container: 'mp3', lossless: false, sampleRateHz: 44100, channels: 2, durationTolSec: 0.12 });

    const mp3V23 = join(dir, 'v23.mp3');
    ff([...tone441, '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3', '-metadata', 'TBPM=128', '-metadata', 'title=Old V23 Title', mp3V23]);
    fixtures.push({ name: 'MP3 ID3v2.3', file: mp3V23, container: 'mp3', lossless: false, sampleRateHz: 44100, channels: 2, durationTolSec: 0.12 });

    const flac96 = join(dir, 'hi.flac');
    ff([...tone96, '-ac', '2', '-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', flac96]);
    fixtures.push({ name: 'FLAC 24-bit / 96 kHz', file: flac96, container: 'flac', lossless: true, sampleRateHz: 96000, channels: 2, durationTolSec: 0.05 });

    const wav16 = join(dir, 'pcm16.wav');
    ff([...tone441, '-ac', '2', '-c:a', 'pcm_s16le', wav16]);
    fixtures.push({ name: 'WAV PCM 16-bit / 44.1 kHz', file: wav16, container: 'wav', lossless: true, sampleRateHz: 44100, channels: 2, durationTolSec: 0.02 });

    const wav24 = join(dir, 'pcm24.wav');
    ff([...tone, '-ac', '2', '-c:a', 'pcm_s24le', wav24]);
    fixtures.push({ name: 'WAV PCM 24-bit / 48 kHz', file: wav24, container: 'wav', lossless: true, sampleRateHz: 48000, channels: 2, durationTolSec: 0.02 });

    const wavF32 = join(dir, 'f32.wav');
    ff([...tone, '-ac', '2', '-c:a', 'pcm_f32le', wavF32]);
    fixtures.push({ name: 'WAV IEEE float 32-bit / 48 kHz', file: wavF32, container: 'wav', lossless: true, sampleRateHz: 48000, channels: 2, durationTolSec: 0.02 });

    const m4aFast = join(dir, 'faststart.m4a');
    ff([...tone, '-ac', '2', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', m4aFast]);
    fixtures.push({ name: 'M4A AAC-LC faststart', file: m4aFast, container: 'mp4', lossless: false, sampleRateHz: 48000, channels: 2, durationTolSec: 0.08 });

    const m4aNormal = join(dir, 'normal.m4a');
    ff([...tone, '-ac', '2', '-c:a', 'aac', '-b:a', '128k', m4aNormal]);
    fixtures.push({ name: 'M4A AAC-LC normal', file: m4aNormal, container: 'mp4', lossless: false, sampleRateHz: 48000, channels: 2, durationTolSec: 0.08 });

    const m4aAlac = join(dir, 'alac96.m4a');
    ff([...tone96, '-ac', '2', '-c:a', 'alac', '-movflags', '+faststart', m4aAlac]);
    fixtures.push({ name: 'M4A ALAC 96 kHz', file: m4aAlac, container: 'mp4', lossless: true, sampleRateHz: 96000, channels: 2, durationTolSec: 0.05 });
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('matches ffprobe and mediainfo across all 10 real ffmpeg-generated fixtures', () => {
    expect(fixtures).toHaveLength(10);
    for (const fx of fixtures) {
      const bytes = readBytes(fx.file);
      const probed = inspectAudio(bytes);
      expect(probed.ok, `${fx.name} inspectAudio failed`).toBe(true);
      if (!probed.ok) continue;

      const r = probed.value;
      const fp = runFfprobe(fx.file);
      const fpAudio = fp.streams?.find((s) => s.codec_type === 'audio');
      expect(fpAudio, `${fx.name} missing ffprobe audio stream`).toBeDefined();

      expect(r.container, fx.name).toBe(fx.container);
      expect(mapExpectedContainer(r.container, fp.format?.format_name ?? ''), `${fx.name} container vs ffprobe`).toBe(true);
      expect(mapExpectedCodec(r.codec, fpAudio?.codec_name ?? ''), `${fx.name} codec ${r.codec} vs ffprobe ${fpAudio?.codec_name}`).toBe(true);
      expect(r.lossless, fx.name).toBe(fx.lossless);
      expect(r.sampleRateHz, fx.name).toBe(Number(fpAudio?.sample_rate));
      expect(r.channels, fx.name).toBe(fpAudio?.channels);
      const fpDur = Number(fp.format?.duration ?? fpAudio?.duration);
      expect(Math.abs((r.durationSec ?? 0) - fpDur), `${fx.name} duration vs ffprobe`).toBeLessThanOrEqual(fx.durationTolSec);

      const mi = runMediaInfo(fx.file);
      const miAudio = mi.media?.track?.find((t) => t['@type'] === 'Audio');
      expect(miAudio, `${fx.name} missing mediainfo audio track`).toBeDefined();
      expect(r.sampleRateHz, `${fx.name} sampleRate vs mediainfo`).toBe(Number(miAudio?.SamplingRate));
      expect(r.channels, `${fx.name} channels vs mediainfo`).toBe(Number(miAudio?.Channels));
      const miDur = Number(miAudio?.Duration);
      expect(Math.abs((r.durationSec ?? 0) - miDur), `${fx.name} duration vs mediainfo`).toBeLessThanOrEqual(fx.durationTolSec);
      if (miAudio?.Compression_Mode) {
        expect(r.lossless, `${fx.name} lossless vs mediainfo`).toBe(miAudio.Compression_Mode === 'Lossless');
      }
    }
  });

  it('verifies M4A fixture layouts (faststart vs normal)', () => {
    const fastBoxes = mp4BoxOrder(readBytes(join(dir, 'faststart.m4a')));
    expect(fastBoxes.indexOf('moov')).toBeLessThan(fastBoxes.indexOf('mdat'));

    const normalBoxes = mp4BoxOrder(readBytes(join(dir, 'normal.m4a')));
    expect(normalBoxes.indexOf('mdat')).toBeLessThan(normalBoxes.indexOf('moov'));
  });

  it('carries over TBPM from real ffmpeg ID3v2.3 MP3', () => {
    const src = readBytes(join(dir, 'v23.mp3'));
    const out = writeTags(src, { title: 'New Title' });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const tags = readId3v2(out.value.bytes);
    expect(tags?.version).toBe(4);
    expect(tags?.text['TIT2']).toBe('New Title');
    expect(tags?.text['TBPM']).toBe('128');
  });

  it.each([
    { label: 'MP3 CBR', srcName: 'cbr.mp3', ext: 'mp3', useJpg: false },
    { label: 'FLAC 24/96', srcName: 'hi.flac', ext: 'flac', useJpg: true },
    { label: 'M4A AAC-LC faststart', srcName: 'faststart.m4a', ext: 'm4a', useJpg: false },
    { label: 'M4A AAC-LC normal', srcName: 'normal.m4a', ext: 'm4a', useJpg: true },
  ])('tags $label losslessly and verifies metadata + identical decoded PCM SHA-256 via ffmpeg/ffprobe/mediainfo', ({ label, srcName, ext, useJpg }) => {
    const srcPath = join(dir, srcName);
    const outPath = join(dir, `tagged-${srcName.replace('.', '_')}.${ext}`);
    const srcBytes = readBytes(srcPath);
    const beforePcmHash = decodedPcmSha256(srcPath);

    const art = useJpg ? jpgBytes : pngBytes;
    const tagged = writeTags(srcBytes, UNICODE_META, { bytes: art });
    expect(tagged.ok, `${label} writeTags failed`).toBe(true);
    if (!tagged.ok) return;
    expect(tagged.value.report.payloadVerified).toBe(true);
    expect(tagged.value.report.pictureWritten).toBe(true);
    writeFileSync(outPath, tagged.value.bytes);

    // Identical decoded PCM SHA-256 before and after tagging (zero re-encoding, clean decode).
    const afterPcmHash = decodedPcmSha256(outPath);
    expect(afterPcmHash, `${label} decoded PCM changed after tagging`).toBe(beforePcmHash);

    // ffprobe reads back tags cleanly.
    const fp = runFfprobe(outPath);
    const fpTags = ext === 'flac' ? fp.streams?.[0] && (fp.format?.tags ?? {}) : fp.format?.tags;
    expect(getTagCaseInsensitive(fpTags, 'title'), `${label} ffprobe title`).toBe(UNICODE_META.title);
    expect(getTagCaseInsensitive(fpTags, 'artist'), `${label} ffprobe artist`).toBe(UNICODE_META.artist);
    expect(getTagCaseInsensitive(fpTags, 'album'), `${label} ffprobe album`).toBe(UNICODE_META.album);
    expect(getTagCaseInsensitive(fpTags, 'genre'), `${label} ffprobe genre`).toBe(UNICODE_META.genre);
    expect(getTagCaseInsensitive(fpTags, 'date'), `${label} ffprobe date`).toBe(UNICODE_META.date);
    expect(getTagCaseInsensitive(fpTags, 'copyright'), `${label} ffprobe copyright`).toBe(UNICODE_META.copyright);
    expect(getTagCaseInsensitive(fpTags, 'comment', 'description'), `${label} ffprobe description`).toBe(UNICODE_META.description);

    // mediainfo reads back tags and cover presence cleanly.
    const mi = runMediaInfo(outPath);
    const gen = mi.media?.track?.find((t) => t['@type'] === 'General');
    expect(gen, `${label} missing mediainfo General track`).toBeDefined();
    expect(gen?.Title ?? gen?.Track, `${label} mediainfo title`).toBe(UNICODE_META.title);
    expect(gen?.Performer, `${label} mediainfo artist`).toBe(UNICODE_META.artist);
    expect(gen?.Album, `${label} mediainfo album`).toBe(UNICODE_META.album);
    expect(gen?.Genre, `${label} mediainfo genre`).toBe(UNICODE_META.genre);
    expect(gen?.Copyright, `${label} mediainfo copyright`).toBe(UNICODE_META.copyright);
    const miComment = ext === 'flac' ? gen?.Description : gen?.Comment;
    expect(miComment, `${label} mediainfo comment/description`).toBe(UNICODE_META.description!.replace(/\n/g, ' / '));
    expect(gen?.Cover, `${label} mediainfo cover`).toBe('Yes');
  });
});
