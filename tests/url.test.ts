import { describe, expect, it } from 'vitest';
import { normalizeTrackUrl } from '../src/url/normalize';

const BASE = 'https://soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder';

function ok(input: string) {
  const r = normalizeTrackUrl(input);
  if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.message}`);
  return r.value;
}
function err(input: string) {
  const r = normalizeTrackUrl(input);
  if (r.ok) throw new Error(`expected error, got ${r.value.url}`);
  return r.error;
}

describe('T-URL-01 tracking params removed, path stable', () => {
  it('strips si and utm_* (README example)', () => {
    const v = ok(`${BASE}?si=4393d3c2d0264e0f913b76528231b152&utm_source=clipboard&utm_medium=text&utm_campaign=social_sharing`);
    expect(v.url).toBe(BASE);
    expect(v.removedParams).toEqual(['si', 'utm_source', 'utm_medium', 'utm_campaign']);
    expect(v.artist).toBe('wolfie_og');
  });
  it('strips fbclid and gclid, case-insensitively', () => {
    expect(ok(`${BASE}?FBCLID=1&gclid=2&UTM_Term=x`).url).toBe(BASE);
  });
  it('accepts whitespace and view-source: prefix without network', () => {
    expect(ok(`  view-source:${BASE}?si=1 \n`).url).toBe(BASE);
    expect(ok(`VIEW-SOURCE:${BASE}`).url).toBe(BASE);
  });
  it('strips fragment and trailing slash', () => {
    expect(ok(`${BASE}/#t=0:30`).url).toBe(BASE);
  });
  it('normalizes www and m hosts and upgrades http', () => {
    expect(ok(`http://www.soundcloud.com/a/b`).url).toBe('https://soundcloud.com/a/b');
    expect(ok(`https://M.SoundCloud.com/a/b`).url).toBe('https://soundcloud.com/a/b');
  });
});

describe('T-URL-02 private-access tokens preserved', () => {
  it('keeps secret_token, drops tracking, keeps raw encoding and order', () => {
    const v = ok(`${BASE}?utm_medium=x&secret_token=s-AbC123&foo=a%20b&si=9`);
    expect(v.url).toBe(`${BASE}?secret_token=s-AbC123&foo=a%20b`);
    expect(v.hasPrivateToken).toBe(true);
    expect(v.removedParams).toEqual(['utm_medium', 'si']);
  });
  it('keeps unknown params', () => {
    expect(ok(`${BASE}?x=1`).url).toBe(`${BASE}?x=1`);
  });
  it('recognises private share path /artist/slug/s-TOKEN', () => {
    const v = ok(`https://soundcloud.com/a/b/s-Zz9Yy8?si=1`);
    expect(v.url).toBe('https://soundcloud.com/a/b/s-Zz9Yy8');
    expect(v.hasPrivateToken).toBe(true);
  });
});

describe('T-URL-03 hostile and unsupported input rejected', () => {
  it.each([
    ['https://soundcloud.com.attacker.tld/a/b', 'unsupported-host'],
    ['https://attacker.tld/soundcloud.com/a/b', 'unsupported-host'],
    ['https://notsoundcloud.com/a/b', 'unsupported-host'],
    ['https://soundcloud.com.evil/a/b', 'unsupported-host'],
    ['https://soundcloud.com./a/b', 'unsupported-host'],
    ['javascript:alert(1)', 'unsupported-scheme'],
    ['data:text/html,<script>1</script>', 'unsupported-scheme'],
    ['ftp://soundcloud.com/a/b', 'unsupported-scheme'],
    ['https://user:pw@soundcloud.com/a/b', 'credentials'],
    ['https://soundcloud.com@attacker.tld/a/b', 'credentials'],
    ['https://soundcloud.com:8443/a/b', 'unsupported-port'],
    ['https://on.soundcloud.com/AbCdEf', 'unsupported-host'],
    ['https://soundcloud.com/a', 'unsupported-path'],
    ['https://soundcloud.com/', 'unsupported-path'],
    ['https://soundcloud.com/a/sets/b', 'unsupported-path'],
    ['https://soundcloud.com/a/sets', 'unsupported-path'],
    ['https://soundcloud.com/a/tracks', 'unsupported-path'],
    ['https://soundcloud.com/discover/trending', 'unsupported-path'],
    ['https://soundcloud.com/a/b/c/d', 'unsupported-path'],
    ['https://soundcloud.com/a/../b', 'unsupported-path'],
    ['https://soundcloud.com/a/%2e%2e', 'unsupported-path'],
    ['https://soundcloud.com/a%2Fb/c', 'unsupported-path'],
    ['https://soundcloud.com/a/b%5Cc', 'unsupported-path'],
    ['https://soundcloud.com/a/b%00', 'unsupported-path'],
    ['not a url', 'invalid-url'],
    ['', 'empty'],
    ['   ', 'empty'],
    ['https://soundcloud.com/a/b c', 'invalid-url'],
  ])('rejects %s', (input, code) => {
    expect(err(input)).toBe(code);
  });
  it('rejects oversize input', () => {
    expect(err(`${BASE}?x=${'a'.repeat(5000)}`)).toBe('too-long');
  });
});

describe('T-URL-04 fuzz: bounded, never throws', () => {
  function rng(seed: number) {
    let s = seed >>> 0;
    return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  }
  const alphabet = ['%', '%zz', '%e0%a4', '%ff', '/', '//', '?', '&', '=', '#', '@', ':', '.', '..', 'é', '\u202e', '\u0000', '\ud800', 'soundcloud.com', 'a', 'Z', '-', '_', 'secret_token', 'utm_', ' ', '\\', '[', ']', 'https://', 'http://'];
  it('2000 random strings', () => {
    const r = rng(42);
    for (let i = 0; i < 2000; i++) {
      let s = r() < 0.5 ? 'https://soundcloud.com/' : '';
      const n = 1 + Math.floor(r() * 25);
      for (let j = 0; j < n; j++) s += alphabet[Math.floor(r() * alphabet.length)];
      expect(() => normalizeTrackUrl(s)).not.toThrow();
    }
  });
  it('huge input handled quickly', () => {
    const t = Date.now();
    expect(err('%'.repeat(1_000_000))).toBe('too-long');
    expect(Date.now() - t).toBeLessThan(200);
  });
  it('every ok result is a canonical soundcloud https URL', () => {
    const r = rng(7);
    for (let i = 0; i < 2000; i++) {
      let s = 'https://soundcloud.com/a/b?';
      const n = Math.floor(r() * 8);
      for (let j = 0; j < n; j++) s += alphabet[Math.floor(r() * alphabet.length)];
      const res = normalizeTrackUrl(s);
      if (res.ok) {
        const u = new URL(res.value.url);
        expect(u.protocol).toBe('https:');
        expect(u.hostname).toBe('soundcloud.com');
        expect(u.hash).toBe('');
      }
    }
  });
  it('is idempotent', () => {
    const v = ok(`${BASE}?si=1&secret_token=s-x&k=%20`);
    expect(ok(v.url).url).toBe(v.url);
  });
});

describe('input without a scheme (ported from the earlier phase-1 implementation on main)', () => {
  it('accepts a bare soundcloud host and normalizes it', () => {
    expect(ok('WWW.SoundCloud.com/a/b').url).toBe('https://soundcloud.com/a/b');
    expect(ok('  soundcloud.com/a/b?si=1').url).toBe('https://soundcloud.com/a/b');
    expect(ok('view-source:m.soundcloud.com/a/b/s-Tok123').url).toBe('https://soundcloud.com/a/b/s-Tok123');
  });
  it('still rejects lookalikes and non-http schemes without a slash', () => {
    expect(err('soundcloud.com.evil.com/a/b')).toBe('unsupported-host');
    expect(err('evilsoundcloud.com/a/b')).toBe('unsupported-host');
    expect(err('javascript:alert(1)')).toBe('unsupported-scheme');
    expect(err('soundcloud.com:8443/a/b')).toBe('unsupported-scheme');
  });
  it('keeps rejecting garbage', () => {
    expect(err('not a url')).toBe('invalid-url');
    expect(err('https://soundcloud.com/a/%zz')).toBe('unsupported-path');
  });
});
