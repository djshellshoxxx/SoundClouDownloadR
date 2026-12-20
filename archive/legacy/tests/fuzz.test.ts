import { describe, expect, it } from 'vitest';
import { analyzePcmSamples, analyzeWavBytes } from '../src/audio/diagnostics';
import { suggestFilename } from '../src/audio/filename';
import { inspectImage } from '../src/audio/image';
import { inspectAudio } from '../src/audio/probe';
import { readFlacTags, readId3v2, readMp4Tags, writeTags } from '../src/audio/tag';
import { exportMetadata, publicUrl } from '../src/export/json';
import type { Stream } from '../src/model/track';
import { rankComparableFormats } from '../src/quality/compare';
import { classifyOptions } from '../src/rights/classify';
import { transitionEligibility, type EligibilityEvent, type EligibilitySnapshot, type EligibilityState } from '../src/rights/state-machine';
import { parseImportedSource } from '../src/source/import';
import { normalizeTrackUrl } from '../src/url/normalize';
import { buildFlac, buildM4a, buildMp3, buildWav, JPEG_WH, PNG_1x1, MP3_FRAME_BYTES } from './helpers/audio';
import { checkProperty } from './helpers/fuzz';
import { baseSound, hydration, page } from './helpers/page';

const VALID_STATES = new Set<EligibilityState>([
  'not-advertised',
  'link-offered',
  'requires-official-site',
  'browser-accessible',
  'blocked',
  'local-file-ready',
  'ready-to-save',
  'saved',
]);

describe('Fuzz & property-based tests: URL normalization & publicUrl', () => {
  it('idempotence and tracking eradication across randomized valid URLs (300 cases)', () => {
    const hosts = ['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'];
    const schemes = ['https://', 'http://', ''];
    const tracking = ['si', 'utm_source', 'utm_medium', 'utm_campaign', 'fbclid', 'gclid', 'UTM_TERM'];
    const keepKeys = ['ref', 'in', 'from', 'timestamp'];
    checkProperty('url-idempotence', 0x1001, 300, (rng) => {
      const artist = rng.str('abcdefghijklmnopqrstuvwxyz0123456789_-', 2, 16);
      const slug = rng.str('abcdefghijklmnopqrstuvwxyz0123456789_-', 2, 24);
      const privSeg = rng.bool(0.35) ? `/s-${rng.str('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 6, 16)}` : '';
      const qPairs: string[] = [];
      for (let k = 0; k < rng.int(0, 4); k++) {
        if (rng.bool(0.5)) qPairs.push(`${rng.pick(tracking)}=${rng.str('abcdef012345', 3, 10)}`);
        else qPairs.push(`${rng.pick(keepKeys)}=${rng.str('abcdef012345', 2, 8)}`);
      }
      if (rng.bool(0.35)) {
        const tok = `secret_token=s-${rng.str('abcdefghijklmnopqrstuvwxyz0123456789', 6, 12)}`;
        qPairs.push(tok);
      }
      const query = qPairs.length ? `?${rng.shuffle(qPairs).join('&')}` : '';
      const raw = `${rng.bool(0.2) ? 'view-source:' : ''}${rng.pick(schemes)}${rng.pick(hosts)}/${artist}/${slug}${privSeg}${query}${rng.bool(0.3) ? '#frag' : ''}`;
      const r1 = normalizeTrackUrl(raw);
      expect(r1.ok).toBe(true);
      if (!r1.ok) return;
      const r2 = normalizeTrackUrl(r1.value.url);
      expect(r2.ok).toBe(true);
      if (r2.ok) expect(r2.value).toEqual({ ...r1.value, removedParams: [] });
      // publicUrl must never leak private path segments or secret_token
      const pub = publicUrl(r1.value.url);
      expect(pub).not.toMatch(/secret_token/i);
      if (privSeg) expect(pub).not.toContain(privSeg);
      // idempotent publicUrl
      expect(publicUrl(pub)).toBe(pub);
    });
  });

  it('publicUrl strips percent-encoded secret_token, /s-TOKEN, and double leading ? (200 cases)', () => {
    checkProperty('public-url-redaction', 0x1002, 200, (rng) => {
      const secret = `SECRET${rng.str('ABCDEF0123456789', 8, 16)}`;
      const qs = rng.pick(['?', '??', '???']);
      const key = rng.pick(['secret_token', '%73ecret_token', 'SECRET%5FTOKEN']);
      const seg = rng.pick([`/s-${secret}`, `/s%2D${secret}`, `/%73-${secret}`]);
      const url = `https://soundcloud.com/artist/track${seg}${qs}${key}=${secret}&keep=1`;
      const cleaned = publicUrl(url);
      expect(cleaned).not.toContain(secret);
      expect(cleaned).not.toMatch(/secret_token/i);
      expect(cleaned).not.toContain('s-');
      expect(cleaned).toContain('keep=1');
    });
  });

  it('hostile string / Unicode fuzzing never throws (500 cases)', () => {
    const alphabet = 'abcXYZ0123456789:/?&#%@.!-_~+\\[]{}()"\'<> \t\n\u0000\u202eé日本';
    checkProperty('url-no-crash', 0x1003, 500, (rng) => {
      const input = rng.str(alphabet, 0, rng.bool(0.1) ? 2500 : 120);
      const r = normalizeTrackUrl(input);
      expect(typeof r.ok).toBe('boolean');
      if (r.ok) expect(r.value.url.startsWith('https://soundcloud.com/')).toBe(true);
    });
  });
});

describe('Fuzz & property-based tests: source/import', () => {
  it('HTML wrapper noise + secret injection never leaks secrets or breaks parse (150 cases)', () => {
    checkProperty('source-secret-nonleak', 0x2001, 150, (rng) => {
      const secret = `TOPSEC_${rng.str('ABCDEF0123456789', 12, 20)}`;
      const privTok = `s-PRIV${rng.str('abcdef012345', 8, 12)}`;
      const jwt = `eyJhbGciOiJIUzI1NiJ9.${secret}.sig`;
      const s = baseSound({
        permalink_url: `https://soundcloud.com/fuzz_user/fuzz-track/${privTok}?secret_token=${secret}`,
        user: { username: 'fuzz_user', permalink_url: `https://soundcloud.com/fuzz_user?secret_token=${secret}` },
        title: `Track ${rng.str('abcdefé日本<>', 1, 20)}`,
        description: `<script>alert(1)</script> ${rng.str('abc \n', 0, 40)}`,
        track_authorization: jwt,
        meUser: { email: `${secret}@example.com` },
        media: {
          transcodings: [
            {
              url: `https://api-v2.soundcloud.com/media/${secret}`,
              preset: 'aac_160k',
              quality: 'sq',
              format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' },
            },
          ],
        },
      });
      const comment = rng.bool(0.5) ? `<!-- __sc_hydration ignored comment ${rng.str('abc[]', 0, 20)} -->` : '';
      const raw = page(hydration(s), { before: comment });
      const r = parseImportedSource(raw);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const dumped = JSON.stringify(r.value.record) + '\n' + exportMetadata(r.value.record);
      expect(dumped).not.toContain(secret);
      expect(dumped).not.toContain(privTok);
      expect(dumped).not.toContain('api-v2.soundcloud.com');
    });
  });

  it('malformed JSON and deep nesting never throw (300 cases)', () => {
    const alphabet = '[]{}":,0123456789\\ \n\t_abcdefghijklmnopqrstuvwxyz__sc_hydration=';
    checkProperty('source-no-crash', 0x2002, 300, (rng) => {
      const input = rng.bool(0.15)
        ? `window.__sc_hydration = ${'['.repeat(rng.int(40, 120))}${']'.repeat(rng.int(40, 120))}`
        : rng.str(alphabet, 0, 200);
      const r = parseImportedSource(input);
      expect(typeof r.ok).toBe('boolean');
    });
  });
});

describe('Fuzz & property-based tests: rights & quality', () => {
  it('rankComparableFormats is permutation-invariant and lossless-first (200 cases)', () => {
    const codecs: (string | null)[] = ['FLAC', 'ALAC', 'WAV', 'AAC-LC', 'HE-AAC', 'Opus', 'MP3', 'Vorbis', null];
    const protocols = ['hls', 'progressive', 'unknown'];
    checkProperty('quality-permutation', 0x3001, 200, (rng) => {
      const n = rng.int(1, 20);
      const streams: Stream[] = Array.from({ length: n }, (_, i) => ({
        kind: 'stream',
        protocol: rng.pick(protocols),
        mime: null,
        preset: `preset_${rng.int(1, 99)}`,
        codec: rng.pick(codecs),
        bitrateKbps: rng.bool(0.75) ? rng.pick([64, 96, 128, 160, 256, 320]) : null,
        bitrateBasis: 'preset-name',
        quality: rng.pick(['sq', 'hq', null]),
        adaptive: rng.bool(0.2),
        snipped: i % 5 === 0,
        downloadable: false,
      }));
      const a = rankComparableFormats(streams);
      const b = rankComparableFormats(rng.shuffle(streams));
      expect(b).toEqual(a);
      // lossless groups precede lossy groups precede unknown (null)
      let phase = 0;
      for (const g of a) {
        const p = g.lossless === true ? 0 : g.lossless === false ? 1 : 2;
        expect(p).toBeGreaterThanOrEqual(phase);
        phase = p;
      }
    });
  });

  it('transitionEligibility and classifyOptions preserve invariants across random sequences (200 cases)', () => {
    const events: EligibilityEvent[] = [
      { type: 'reset' },
      { type: 'metadata-loaded', initial: 'not-advertised' },
      { type: 'metadata-loaded', initial: 'link-offered' },
      { type: 'metadata-loaded', initial: 'requires-official-site' },
      { type: 'open-official-site' },
      { type: 'cors-fetch-ok' },
      { type: 'cors-fetch-blocked', reason: 'blocked' },
      { type: 'local-file-selected' },
      { type: 'audio-inspected', ok: true },
      { type: 'audio-inspected', ok: false, reason: 'bad' },
      { type: 'file-saved' },
    ];
    checkProperty('state-machine-total', 0x3002, 200, (rng) => {
      let snap: EligibilitySnapshot = { state: 'not-advertised', reason: null };
      for (let i = 0; i < 15; i++) {
        snap = transitionEligibility(snap, rng.pick(events));
        expect(VALID_STATES.has(snap.state)).toBe(true);
      }
    });
    const parsed = parseImportedSource(page(hydration(baseSound({ downloadable: false }))));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(classifyOptions(parsed.value.record).directDownloadAvailable).toBe(false);
  });
});

describe('Fuzz & property-based tests: binary audio probe, image, diagnostics, filename & tag writers', () => {
  it('probeAudio handles arbitrary bytes and bit-flipped headers without throwing (400 cases)', () => {
    const seeds = [buildWav(), buildFlac(), buildMp3({ frames: 8 }), buildM4a()];
    checkProperty('probe-no-crash', 0x4001, 400, (rng) => {
      let buf: Uint8Array;
      if (rng.bool(0.5)) {
        buf = rng.bytes(rng.int(0, 2048));
      } else {
        buf = rng.pick(seeds).slice();
        const flips = rng.int(1, 8);
        for (let f = 0; f < flips; f++) {
          const idx = rng.int(0, buf.length - 1);
          buf[idx] = (buf[idx] ?? 0) ^ (1 << rng.int(0, 7));
        }
      }
      const r = inspectAudio(buf);
      expect(typeof r.ok).toBe('boolean');
      if (r.ok) {
        expect(r.value.payload.start).toBeGreaterThanOrEqual(0);
        expect(r.value.payload.end).toBeLessThanOrEqual(buf.length);
        expect(r.value.payload.end).toBeGreaterThanOrEqual(r.value.payload.start);
      }
    });
  });

  it('analyzePcmSamples scaling invariant: halving amplitude drops peak/RMS by ~6.0206 dB and preserves crest (100 cases)', () => {
    checkProperty('diagnostics-scale-invariance', 0x4002, 100, (rng) => {
      const sr = rng.pick([44100, 48000]);
      const n = 2048;
      const freq = rng.int(100, 4000);
      const amp = 0.2 + rng.next() * 0.7;
      const full = new Float32Array(n);
      const half = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const s = amp * Math.sin((2 * Math.PI * freq * i) / sr);
        full[i] = s;
        half[i] = s * 0.5;
      }
      const r1 = analyzePcmSamples([full], sr);
      const r2 = analyzePcmSamples([half], sr);
      expect(r1.ok && r2.ok).toBe(true);
      if (!r1.ok || !r2.ok) return;
      expect(r1.value.peakDbfs! - r2.value.peakDbfs!).toBeCloseTo(6.0206, 2);
      expect(r1.value.rmsDbfs! - r2.value.rmsDbfs!).toBeCloseTo(6.0206, 2);
      expect(r1.value.crestFactorDb! - r2.value.crestFactorDb!).toBeCloseTo(0, 2);
    });
  });

  it('analyzeWavBytes never throws on corrupted WAV inputs (200 cases)', () => {
    const base = buildWav({ sampleRate: 44100, channels: 2, bits: 16, seconds: 0.1 });
    checkProperty('wav-diag-no-crash', 0x4003, 200, (rng) => {
      const b = base.slice();
      for (let k = 0; k < rng.int(1, 6); k++) b[rng.int(0, Math.min(64, b.length - 1))] = rng.int(0, 255);
      const r = analyzeWavBytes(b);
      expect(typeof r.ok).toBe('boolean');
      if (r.ok) {
        if (r.value.peakDbfs !== null) expect(Number.isFinite(r.value.peakDbfs)).toBe(true);
        if (r.value.rmsDbfs !== null) expect(Number.isFinite(r.value.rmsDbfs)).toBe(true);
        if (r.value.crestFactorDb !== null) expect(Number.isFinite(r.value.crestFactorDb)).toBe(true);
      }
    });
  });

  it('inspectImage never throws on random/corrupted PNG and JPEG headers (300 cases)', () => {
    const png = PNG_1x1(64, 64);
    const jpg = JPEG_WH(64, 64);
    checkProperty('image-no-crash', 0x4004, 300, (rng) => {
      const b = rng.bool(0.35) ? png.slice() : rng.bool(0.5) ? jpg.slice() : rng.bytes(rng.int(0, 128));
      for (let k = 0; k < rng.int(1, 5) && b.length > 0; k++) b[rng.int(0, b.length - 1)] = rng.int(0, 255);
      const r = inspectImage(b);
      expect(typeof r.ok).toBe('boolean');
    });
  });

  it('suggestFilename always produces safe single-segment filenames (300 cases)', () => {
    const alphabet = 'abcXYZ0123456789/\\:*?"<>|.\u0000\u0007\u202e\ufeffCONPRNAUXé日本 -_';
    checkProperty('filename-safety', 0x4005, 300, (rng) => {
      const res = suggestFilename(
        { artist: rng.str(alphabet, 0, 100), uploader: rng.str(alphabet, 0, 80), title: rng.str(alphabet, 0, 100) },
        rng.pick(['mp3', 'flac', 'm4a', '../exe', 'CON']),
      );
      expect(res.filename).not.toMatch(/[\\/]/);
      expect(res.filename).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
      expect([...res.filename].length).toBeLessThanOrEqual(126);
      expect(res.filename.endsWith('.')).toBe(false);
    });
  });

  it('writeTags round-trips randomized Unicode metadata + artwork losslessly across MP3, FLAC, and MP4 (60 cases)', () => {
    const mp3 = buildMp3({ frames: 12 });
    const flac = buildFlac({ audioBytes: 2048 });
    const m4a = buildM4a();
    const mp3ExpectedLen = 12 * MP3_FRAME_BYTES;
    const textChars = 'abcXYZ0123456789 _-—éàü日本語✓';
    checkProperty('tag-roundtrip-all-containers', 0x4006, 60, (rng) => {
      const meta = {
        title: rng.str(textChars, 1, 32).trim() || 'T',
        artist: rng.str(textChars, 1, 24).trim() || 'A',
        genre: rng.pick(['Electronic', 'Ambient', 'Drum & Bass', 'House']),
        date: `202${rng.int(0, 6)}-0${rng.int(1, 9)}-1${rng.int(0, 9)}`,
        description: `${rng.str(textChars, 2, 20)}\n${rng.str(textChars, 2, 20)}`,
        trackUrl: `https://soundcloud.com/fuzz/track-${rng.int(1, 999)}`,
        soundcloudTrackId: String(rng.int(10000, 999999)),
      };
      const art = rng.bool(0.5) ? { bytes: rng.bool(0.5) ? PNG_1x1(16, 16) : JPEG_WH(16, 16) } : undefined;
      const src = rng.pick([mp3, flac, m4a]);
      const r = writeTags(src, meta, art);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.report.payloadVerified).toBe(true);
      if (src === mp3) {
        const t = readId3v2(r.value.bytes);
        expect(t?.text['TIT2']).toBe(meta.title);
        expect(t?.txxx['SOUNDCLOUD_TRACK_ID']).toBe(meta.soundcloudTrackId);
        const p = inspectAudio(r.value.bytes);
        expect(p.ok && p.value.payload.end - p.value.payload.start).toBe(mp3ExpectedLen);
      } else if (src === flac) {
        const t = readFlacTags(r.value.bytes);
        expect(t?.comments['TITLE']).toBe(meta.title);
        expect(t?.comments['SOUNDCLOUD_TRACK_ID']).toBe(meta.soundcloudTrackId);
      } else {
        const t = readMp4Tags(r.value.bytes);
        expect(t?.atoms['\xa9nam']).toBe(meta.title);
        expect(t?.freeform['com.apple.iTunes:SOUNDCLOUD_TRACK_ID']).toBe(meta.soundcloudTrackId);
      }
    });
  });
});

describe('Security & binary parser audit regression tests', () => {
  it('parseImportedSource strips /s-TOKEN from canonicalUrl and official download URL', () => {
    const html = page(hydration(baseSound({
      permalink_url: 'https://soundcloud.com/dj/track/s-SecretPath99?secret_token=s-SecretQuery',
      downloadable: true,
      has_downloads_left: true,
    })));
    const r = parseImportedSource(html);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.record.canonicalUrl).toBe('https://soundcloud.com/dj/track');
    expect(r.value.record.downloads[0]?.destinationUrl).toBe('https://soundcloud.com/dj/track');
  });

  it('normalizeTrackUrl and publicUrl handle double ?? and trailing-dot/subdomain shorteners', () => {
    const n = normalizeTrackUrl('https://soundcloud.com/artist/track??si=trk&secret_token=priv');
    expect(n.ok).toBe(true);
    if (n.ok) {
      expect(n.value.hasPrivateToken).toBe(true);
      expect(n.value.removedParams).toContain('si');
      expect(n.value.url).not.toContain('si=trk');
    }
    expect(publicUrl('https://soundcloud.com/artist/track??secret_token=priv&keep=1')).toBe('https://soundcloud.com/artist/track?keep=1');

    const cls = classifyOptions({
      schemaVersion: 1,
      canonicalUrl: 'https://soundcloud.com/artist/track',
      trackId: '1',
      title: { value: 'T', source: 'imported-source', status: 'advertised' },
      description: { value: null, source: 'imported-source', status: 'unknown' },
      uploader: { value: 'artist', source: 'imported-source', status: 'advertised' },
      uploaderUrl: { value: 'https://soundcloud.com/artist', source: 'imported-source', status: 'advertised' },
      originalArtist: { value: null, source: 'imported-source', status: 'unknown' },
      artworkUrl: { value: null, source: 'imported-source', status: 'unknown' },
      durationMs: { value: 1000, source: 'imported-source', status: 'advertised' },
      genre: { value: null, source: 'imported-source', status: 'unknown' },
      createdAt: { value: null, source: 'imported-source', status: 'unknown' },
      license: { value: null, source: 'imported-source', status: 'unknown' },
      downloadFlag: { value: false, source: 'imported-source', status: 'advertised' },
      streams: [],
      downloads: [
        { kind: 'authorized-download', title: 'Sub shortener', source: 'artist-provided', destinationUrl: 'https://www.bit.ly/abc', isLocallyFetchable: null },
        { kind: 'authorized-download', title: 'Trailing dot SC', source: 'artist-provided', destinationUrl: 'https://soundcloud.com./artist/track', isLocallyFetchable: null },
      ],
    });
    expect(cls.downloads[0]?.isShortener).toBe(true);
    expect(cls.downloads[0]?.canAttemptLocalFetch).toBe(false);
    expect(cls.downloads[1]?.canAttemptLocalFetch).toBe(false);
  });

  it('inspectImage rejects truncated JPEG SOF segments and invalid PNG bitDepth/colorType', () => {
    const badJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x04, 0x08, 0x01, 0xff, 0xd9]);
    expect(inspectImage(badJpg).ok).toBe(false);
    const badPng = PNG_1x1(16, 16).slice();
    badPng[24] = 1; // bitDepth 1 is invalid for colorType 2 (RGB)
    expect(inspectImage(badPng).ok).toBe(false);
  });

  it('analyzePcmSamples never returns Infinity or NaN on extreme float samples', () => {
    const extreme = new Float32Array([1e30, -1e30, 1e30, -1e30]);
    const r = analyzePcmSamples([extreme], 48000);
    if (r.ok) {
      if (r.value.peakDbfs !== null) expect(Number.isFinite(r.value.peakDbfs)).toBe(true);
      if (r.value.rmsDbfs !== null) expect(Number.isFinite(r.value.rmsDbfs)).toBe(true);
      if (r.value.crestFactorDb !== null) expect(Number.isFinite(r.value.crestFactorDb)).toBe(true);
    }
  });

  it('writeTags rejects credentialed URLs and strips private tokens from trackUrl/artistUrl', () => {
    const r = writeTags(buildMp3({ frames: 8 }), {
      title: 'Clean',
      artistUrl: 'https://user:pass@example.com/artist',
      trackUrl: 'https://soundcloud.com/a/b/s-PRIV99?secret_token=s-QRY',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = readId3v2(r.value.bytes);
    expect(t?.urls['WOAR']).toBeUndefined();
    expect(t?.urls['WOAS']).toBe('https://soundcloud.com/a/b');
    expect(r.value.report.warnings.join(' ')).toMatch(/artistUrl/i);
  });
});

