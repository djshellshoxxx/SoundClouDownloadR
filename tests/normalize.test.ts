import { describe, expect, it } from 'vitest';
import { normalizeTrackUrl } from '../src/url/normalize';

const ok = (s: string) => { const r = normalizeTrackUrl(s); if (!r.ok) throw new Error(r.error); return r; };

describe('normalizeTrackUrl', () => {
  it('strips tracking params from the README example', () => {
    const r = ok('https://soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder?si=4393d3c2d0264e0f913b76528231b152&utm_source=clipboard&utm_medium=text&utm_campaign=social_sharing');
    expect(r.url).toBe('https://soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder');
    expect(r.removedParams).toEqual(['si', 'utm_source', 'utm_medium', 'utm_campaign']);
  });
  it('handles whitespace, view-source, www/m hosts, http, fragments', () => {
    expect(ok('  view-source:http://m.soundcloud.com/a/b#t=1  ').url).toBe('https://soundcloud.com/a/b');
    expect(ok('WWW.SoundCloud.com/a/b').url).toBe('https://soundcloud.com/a/b');
  });
  it('preserves secret_token and unknown params', () => {
    expect(ok('https://soundcloud.com/a/b/s-AbC123?x=1&fbclid=z').url).toBe('https://soundcloud.com/a/b/s-AbC123?x=1');
    expect(ok('https://soundcloud.com/a/b?secret_token=s-Zz9&si=q').url).toBe('https://soundcloud.com/a/b?secret_token=s-Zz9');
  });
  it('rejects lookalike hosts, credentials, bad schemes', () => {
    for (const s of ['https://soundcloud.com.evil.com/a/b', 'https://evilsoundcloud.com/a/b',
      'https://user:pw@soundcloud.com/a/b', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://soundcloud.com/a/b', 'https://on.soundcloud.com/abc']) {
      expect(normalizeTrackUrl(s).ok, s).toBe(false);
    }
  });
  it('rejects non-track paths and traversal', () => {
    for (const s of ['https://soundcloud.com/artist', 'https://soundcloud.com/artist/sets/mix', 'https://soundcloud.com/artist/likes',
      'https://soundcloud.com/discover/foo', 'https://soundcloud.com/a/%2e%2e', 'https://soundcloud.com/a/%zz']) {
      expect(normalizeTrackUrl(s).ok, s).toBe(false);
    }
  });
  it('rejects empty and oversized input', () => {
    expect(normalizeTrackUrl('   ').ok).toBe(false);
    expect(normalizeTrackUrl('https://soundcloud.com/a/' + 'x'.repeat(3000)).ok).toBe(false);
  });
});
