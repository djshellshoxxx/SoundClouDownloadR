import { describe, expect, it } from 'vitest';
import { sanitizeDownloadFilename, sanitizeFilenameStem, suggestFilename } from '../src/audio/filename';
import { safeHttpsHref, safeSoundCloudHref } from '../src/ui/dom';
import { normalizeTrackUrl } from '../src/url/normalize';

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

const encoder = new TextEncoder();
const FORBIDDEN_OUTPUT = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function assertSafeFilename(filename: string): void {
  expect(filename.length).toBeGreaterThan(0);
  expect(encoder.encode(filename).length).toBeLessThanOrEqual(255);
  expect(LONE_SURROGATE.test(filename)).toBe(false);
  expect(FORBIDDEN_OUTPUT.test(filename)).toBe(false);
  const dot = filename.lastIndexOf('.');
  expect(dot).toBeGreaterThan(0);
  const stem = filename.slice(0, dot);
  const ext = filename.slice(dot + 1);
  expect(stem.length).toBeGreaterThan(0);
  expect(/^[. ]|[. ]$/.test(stem)).toBe(false);
  expect(WINDOWS_RESERVED.test(stem)).toBe(false);
  expect(/^[a-z0-9]{1,5}$/.test(ext)).toBe(true);
}

describe('fuzz & stress: normalizeTrackUrl', () => {
  const tokens = [
    'https://', 'http://', 'javascript:', 'data:', 'ftp://', 'view-source:',
    'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com',
    'soundcloud.com.evil.test', 'api-v2.soundcloud.com', 'evil.example',
    ':443', ':8443', 'user:pass@', '@', '/', '//', '.', '..', '%2e%2e', '%2f', '%5c', '%00', '%zz',
    'artist', 'track-1', 'sets', 'tracks', 'discover', 's-Ab12_cd', 's-!',
    '?', '&', '=', '#', 'si=1', 'utm_source=x', 'UTM_CAMPAIGN=y', 'fbclid=2', 'gclid=3',
    'secret_token=s-Tok99', 'SECRET_TOKEN=s-Hi', 'foo=bar%20baz',
    ' ', '\t', '\n', '\u202e', '\u0000', '\ud800', '日本語', '🎵',
  ];

  it('maintains strict canonical, host, tracking, and idempotency invariants across 5000 inputs', () => {
    const rand = makeRng(20261228);
    const schemes = ['https://', 'http://', '', 'view-source:https://', 'javascript:', 'ftp://'];
    const hosts = ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'on.soundcloud.com', 'soundcloud.com.evil.test', 'evil.example'];
    const segs = ['artist', 'track-1', 'wolfie_og', '日本語', 'sets', 'tracks', 'discover', '..', '%2e%2e', '%2f', 's-Ab12_cd', 's-bad!', ''];
    const queryPairs = ['si=123', 'utm_source=x', 'UTM_MEDIUM=y', 'fbclid=abc', 'gclid=def', 'secret_token=s-Tok99', 'SECRET_TOKEN=s-Hi', 'foo=a%20b', 'bar=1', ''];

    let okCount = 0;
    let privateOkCount = 0;
    let errCount = 0;
    for (let i = 0; i < 5000; i++) {
      let input = '';
      if (i < 2500) {
        // Unstructured adversarial strings
        input = rand() < 0.45 ? 'https://soundcloud.com/' : '';
        const parts = 1 + Math.floor(rand() * 14);
        for (let j = 0; j < parts; j++) {
          input += tokens[Math.floor(rand() * tokens.length)];
        }
      } else {
        // Structured near-valid SoundCloud URLs with mutated schemes, hosts, segments, and queries
        const scheme = schemes[Math.floor(rand() * schemes.length)]!;
        const host = hosts[Math.floor(rand() * hosts.length)]!;
        const s1 = segs[Math.floor(rand() * segs.length)]!;
        const s2 = segs[Math.floor(rand() * segs.length)]!;
        const hasThird = rand() < 0.3;
        const s3 = hasThird ? `/${segs[Math.floor(rand() * segs.length)]!}` : '';
        const qCount = Math.floor(rand() * 5);
        const qs: string[] = [];
        for (let q = 0; q < qCount; q++) qs.push(queryPairs[Math.floor(rand() * queryPairs.length)]!);
        const query = qs.length > 0 ? `?${qs.join('&')}` : '';
        const hash = rand() < 0.3 ? '#t=0:30' : '';
        input = `${scheme}${host}/${s1}/${s2}${s3}${query}${hash}`;
      }

      const res = normalizeTrackUrl(input);
      if (!res.ok) {
        errCount++;
        continue;
      }
      okCount++;
      if (res.value.hasPrivateToken) privateOkCount++;

      const u = new URL(res.value.url);
      expect(u.protocol).toBe('https:');
      expect(u.hostname).toBe('soundcloud.com');
      expect(u.port).toBe('');
      expect(u.username).toBe('');
      expect(u.password).toBe('');
      expect(u.hash).toBe('');
      expect(safeSoundCloudHref(res.value.url)).toBe(res.value.url);

      // No tracking params survive normalization.
      for (const key of u.searchParams.keys()) {
        const k = key.toLowerCase();
        expect(k === 'si' || k === 'fbclid' || k === 'gclid' || k.startsWith('utm_')).toBe(false);
      }

      // Idempotent second pass.
      const again = normalizeTrackUrl(res.value.url);
      expect(again.ok).toBe(true);
      if (again.ok) {
        expect(again.value.url).toBe(res.value.url);
        expect(again.value.hasPrivateToken).toBe(res.value.hasPrivateToken);
        expect(again.value.removedParams).toEqual([]);
      }
    }
    expect(okCount).toBeGreaterThan(100);
    expect(privateOkCount).toBeGreaterThan(20);
    expect(errCount).toBeGreaterThan(2000);
  });

  it('bounds CPU on megabyte hostile URL and query floods', () => {
    const hostileInputs = [
      `https://soundcloud.com/a/b?${'&'.repeat(500_000)}`,
      `https://soundcloud.com/a/b?${'utm_a=1&'.repeat(200_000)}`,
      `view-source:${' '.repeat(1_000_000)}https://soundcloud.com/a/b`,
      `https://soundcloud.com/${'a/'.repeat(500_000)}`,
    ];
    const start = performance.now();
    for (const input of hostileInputs) {
      const res = normalizeTrackUrl(input);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe('too-long');
    }
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe('fuzz & stress: filename sanitization', () => {
  const atoms = [
    'a', 'Z', '0', ' ', '   ', '.', '..', '...', '-', '_',
    '/', '\\', ':', '*', '?', '"', '<', '>', '|',
    '\u0000', '\u0007', '\u001f', '\u007f', '\u0085', '\u200b', '\u202e', '\u2066', '\ufeff',
    '\ud800', '\udfff', 'CON', 'prn', 'Aux', 'NUL', 'COM1', 'com9', 'LPT1', 'lpt³', 'COM¹.txt',
    '日本語', 'Ελληνικά', '😀', '🎵', 'e\u0301', 'a\u0300\u0301\u0302',
  ];
  const exts = ['mp3', 'FLAC', 'wav', 'm4a', 'ogg', '', '../exe', 'a/b', 'toolongext', '.mp3', 'con', '🎵'];

  it('enforces filesystem, UTF-8 byte cap, Windows device, and surrogate invariants across 3000 inputs', () => {
    const rand = makeRng(9001);
    for (let i = 0; i < 3000; i++) {
      const build = () => {
        const len = Math.floor(rand() * 18);
        let out = '';
        for (let j = 0; j < len; j++) out += atoms[Math.floor(rand() * atoms.length)];
        return out;
      };
      const artist = rand() < 0.2 ? null : build();
      const uploader = rand() < 0.2 ? null : build();
      const title = rand() < 0.2 ? null : build();
      const ext = exts[Math.floor(rand() * exts.length)]!;

      const suggested = suggestFilename({ artist, uploader, title }, ext);
      assertSafeFilename(suggested.filename);

      const direct = sanitizeDownloadFilename(`${build()}.${ext}`);
      assertSafeFilename(direct);

      const stem = sanitizeFilenameStem(build());
      expect(LONE_SURROGATE.test(stem)).toBe(false);
      expect(FORBIDDEN_OUTPUT.test(stem)).toBe(false);
      expect(WINDOWS_RESERVED.test(stem)).toBe(false);
    }
  });

  it('handles huge multi-byte and combining-mark inputs quickly without invalid output', () => {
    const start = performance.now();
    const cases = [
      { artist: '😀'.repeat(20_000), title: '🎵'.repeat(20_000), ext: 'flac' },
      { artist: 'a\u0301'.repeat(50_000), title: '.'.repeat(50_000), ext: 'wav' },
      { artist: '\u202eCON'.repeat(10_000), title: '../\\:'.repeat(10_000), ext: 'mp3' },
    ];
    for (const c of cases) {
      assertSafeFilename(suggestFilename({ artist: c.artist, title: c.title }, c.ext).filename);
      assertSafeFilename(sanitizeDownloadFilename(`${c.artist}.${c.ext}`));
    }
    expect(performance.now() - start).toBeLessThan(250);
  });
});

describe('fuzz: safeHttpsHref & safeSoundCloudHref', () => {
  const hosts = [
    'soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com', 'api.soundcloud.com',
    'soundcloud.com.evil.example', 'evilsoundcloud.com', 'example.com', 'localhost', '127.0.0.1', '[::1]',
  ];
  const schemes = ['https://', 'http://', 'javascript:', 'data:', 'blob:', 'file://', ''];

  it('never accepts unsafe schemes, credentials, custom ports, or non-canonical SoundCloud hosts', () => {
    const rand = makeRng(1337);
    for (let i = 0; i < 1000; i++) {
      const scheme = schemes[Math.floor(rand() * schemes.length)]!;
      const creds = rand() < 0.25 ? 'user:pass@' : '';
      const host = hosts[Math.floor(rand() * hosts.length)]!;
      const port = rand() < 0.25 ? ':8443' : '';
      const url = `${scheme}${creds}${host}${port}/artist/track`;

      const httpsHref = safeHttpsHref(url);
      if (httpsHref !== null) {
        const parsed = new URL(httpsHref);
        expect(parsed.protocol).toBe('https:');
        expect(parsed.username).toBe('');
        expect(parsed.password).toBe('');
      }

      const scHref = safeSoundCloudHref(url);
      if (scHref !== null) {
        const parsed = new URL(scHref);
        expect(parsed.protocol).toBe('https:');
        expect(parsed.hostname).toBe('soundcloud.com');
        expect(parsed.port).toBe('');
        expect(parsed.username).toBe('');
        expect(parsed.password).toBe('');
      }
    }
  });
});
