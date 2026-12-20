import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as core from '../src/core/index';
import { buildMp3, buildWav, PNG_1x1 } from './helpers/audio';

const ROOT = resolve(import.meta.dirname, '..');
const CLI_PATH = join(ROOT, 'src', 'cli', 'index.ts');

function collectTsFiles(entries: readonly string[]): string[] {
  const files: string[] = [];
  const walk = (p: string): void => {
    const abs = resolve(ROOT, p);
    const st = statSync(abs);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs)) {
        walk(join(p, name));
      }
    } else if (abs.endsWith('.ts')) {
      files.push(abs);
    }
  };
  for (const e of entries) walk(e);
  return files;
}

describe('zero-DOM portable core', () => {
  it('exports all expected portable functions from src/core/index.ts', () => {
    const expectedFns = [
      'ok',
      'fail',
      'normalizeTrackUrl',
      'isKnownShortenerHost',
      'isPrivatePathSegment',
      'isSecretQueryKey',
      'parseImportedSource',
      'codecFromMime',
      'classifyOptions',
      'transitionEligibility',
      'rankComparableFormats',
      'estimateSizeMB',
      'publicUrl',
      'exportMetadata',
      'resolveMetadata',
      'fetchAuthorizedMedia',
      'readResponseBytesBounded',
      'inspectAudio',
      'flacBlocks',
      'sha256Hex',
      'writeTags',
      'readId3v2',
      'readFlacTags',
      'readMp4Tags',
      'writeMp4Tags',
      'analyzePcmSamples',
      'analyzeWavBytes',
      'inspectImage',
      'suggestFilename',
      'buildTagMeta',
      'id3v2Length',
      'rangesEqual',
      'concat',
    ] as const;

    for (const fn of expectedFns) {
      expect(typeof (core as Record<string, unknown>)[fn], `Missing export: ${fn}`).toBe('function');
    }
  });

  it('tsconfig.core.json excludes DOM and WebWorker libs and includes zero browser globals', () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, 'tsconfig.core.json'), 'utf8')) as {
      compilerOptions?: { lib?: string[] };
      include?: string[];
    };
    const libs = cfg.compilerOptions?.lib ?? [];
    expect(libs).not.toContain('DOM');
    expect(libs).not.toContain('DOM.Iterable');
    expect(libs).not.toContain('WebWorker');

    const files = collectTsFiles(cfg.include ?? []);
    expect(files.length).toBeGreaterThan(15);

    const forbidden = /\b(?:document\.|window\.|HTMLElement|localStorage|sessionStorage|navigator\.|innerHTML)\b/;
    const hits: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (forbidden.test(text)) {
        hits.push(file.slice(ROOT.length + 1));
      }
    }
    expect(hits).toEqual([]);
  });
});

describe('portable CLI end-to-end (node src/cli/index.ts)', () => {
  let dir = '';
  let mp3Path = '';
  let wavPath = '';
  let htmlPath = '';
  let coverPath = '';

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'scdr-cli-'));
    mp3Path = join(dir, 'sample.mp3');
    wavPath = join(dir, 'sample.wav');
    htmlPath = join(dir, 'page.html');
    coverPath = join(dir, 'cover.png');

    writeFileSync(mp3Path, buildMp3({ frames: 20 }));
    writeFileSync(wavPath, buildWav({ sampleRate: 44100, channels: 1, bits: 16, seconds: 0.2 }));
    writeFileSync(coverPath, PNG_1x1(16, 16));

    const hydration = [
      {
        hydratable: 'sound',
        data: {
          kind: 'track',
          id: 555666,
          title: 'CLI Track',
          description: 'From HTML',
          genre: 'Techno',
          created_at: '2026-01-02T00:00:00Z',
          permalink_url: 'https://soundcloud.com/cli-artist/cli-track',
          downloadable: false,
          user: { username: 'CLI Artist', permalink_url: 'https://soundcloud.com/cli-artist' },
          media: { transcodings: [] },
        },
      },
    ];
    writeFileSync(htmlPath, `<script>window.__sc_hydration = ${JSON.stringify(hydration)};</script>`);
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('prints help text on --help with exit code 0', () => {
    const out = execFileSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
    expect(out).toContain('normalize');
    expect(out).toContain('parse');
    expect(out).toContain('inspect');
    expect(out).toContain('tag');
  });

  it('normalizes valid URLs and rejects invalid URLs with non-zero exit code', () => {
    const okOut = execFileSync(process.execPath, [CLI_PATH, 'normalize', 'https://m.soundcloud.com/a/b?si=123'], {
      encoding: 'utf8',
    });
    const parsed = JSON.parse(okOut) as { url: string; removedParams: string[] };
    expect(parsed.url).toBe('https://soundcloud.com/a/b');
    expect(parsed.removedParams).toEqual(['si']);

    const bad = spawnSync(process.execPath, [CLI_PATH, 'normalize', 'https://example.com/nope'], { encoding: 'utf8' });
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/unsupported-host/i);
  });

  it('parses an imported HTML source file and outputs valid metadata JSON', () => {
    const out = execFileSync(process.execPath, [CLI_PATH, 'parse', htmlPath, '--url', 'https://soundcloud.com/cli-artist/cli-track'], {
      encoding: 'utf8',
    });
    const json = JSON.parse(out) as { track: { title: { value: string }; trackId: string }; rights: { state: string } };
    expect(json.track.title.value).toBe('CLI Track');
    expect(json.track.trackId).toBe('555666');
    expect(json.rights.state).toBe('not-advertised');
  });

  it('inspects MP3 (with tags & sha256) and WAV (with signal diagnostics)', () => {
    const mp3Json = JSON.parse(execFileSync(process.execPath, [CLI_PATH, 'inspect', mp3Path], { encoding: 'utf8' })) as {
      container: string;
      codec: string;
      sha256: string;
    };
    expect(mp3Json.container).toBe('mp3');
    expect(mp3Json.codec).toBe('MP3');
    expect(mp3Json.sha256).toMatch(/^[0-9a-f]{64}$/);

    const wavJson = JSON.parse(execFileSync(process.execPath, [CLI_PATH, 'inspect', wavPath], { encoding: 'utf8' })) as {
      container: string;
      diagnostics: { sampleRateHz: number; channels: number };
    };
    expect(wavJson.container).toBe('wav');
    expect(wavJson.diagnostics.sampleRateHz).toBe(44100);
    expect(wavJson.diagnostics.channels).toBe(1);
  });

  it('tags an audio file cleanly to --out and refuses overwriting the input path', () => {
    const overwrite = spawnSync(process.execPath, [CLI_PATH, 'tag', mp3Path, '--out', mp3Path, '--title', 'Nope'], {
      encoding: 'utf8',
    });
    expect(overwrite.status).not.toBe(0);
    expect(overwrite.stderr).toMatch(/overwrite/i);

    const outFile = join(dir, 'tagged.mp3');
    const tagOut = execFileSync(
      process.execPath,
      [CLI_PATH, 'tag', mp3Path, '--out', outFile, '--html', htmlPath, '--title', 'Override Title', '--cover', coverPath],
      { encoding: 'utf8' },
    );
    const report = JSON.parse(tagOut) as { container: string; payloadVerified: boolean; pictureWritten: boolean };
    expect(report).toMatchObject({ container: 'mp3', payloadVerified: true, pictureWritten: true });

    const taggedBytes = readFileSync(outFile);
    const tags = core.readId3v2(new Uint8Array(taggedBytes.buffer, taggedBytes.byteOffset, taggedBytes.byteLength));
    expect(tags?.text['TIT2']).toBe('Override Title');
    expect(tags?.text['TPE1']).toBe('CLI Artist');
    expect(tags?.text['TCON']).toBe('Techno');
    expect(tags?.txxx['SOUNDCLOUD_TRACK_ID']).toBe('555666');
    expect(tags?.pictures).toHaveLength(1);
  });
});
