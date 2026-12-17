import { describe, expect, it } from 'vitest';
import { parseImportedSource, MAX_SOURCE_CHARS } from '../src/source/import';
import { baseSound, FAKE_JWT, hydration, page } from './helpers/page';

function parse(html: string, userUrl?: string) {
  const r = parseImportedSource(html, userUrl ? { userUrl } : {});
  if (!r.ok) throw new Error(`expected ok, got ${r.error}: ${r.message}`);
  return r.value;
}
function parseErr(html: string) {
  const r = parseImportedSource(html);
  if (r.ok) throw new Error('expected error');
  return r.error;
}

describe('T-META-01 advertised streams, no false download', () => {
  const { record } = parse(page(hydration(baseSound())));
  it('lists three advertised entries in source order', () => {
    expect(record.streams.map((s) => s.preset)).toEqual(['aac_160k', 'aac_96k', 'abr_sq']);
  });
  it('classifies codec only from MIME, bitrate only from preset name', () => {
    const [a, b, c] = record.streams;
    expect(a).toMatchObject({ protocol: 'hls', codec: 'AAC-LC', bitrateKbps: 160, bitrateBasis: 'preset-name', adaptive: false, downloadable: false });
    expect(b).toMatchObject({ codec: 'AAC-LC', bitrateKbps: 96 });
    expect(c).toMatchObject({ mime: 'audio/mpegurl', codec: null, bitrateKbps: null, bitrateBasis: null, adaptive: true });
  });
  it('offers no download for downloadable:false', () => {
    expect(record.downloads).toEqual([]);
    expect(record.downloadFlag).toMatchObject({ value: false, status: 'advertised' });
  });
  it('maps public fields with provenance', () => {
    expect(record.schemaVersion).toBe(1);
    expect(record.trackId).toBe('1234567890');
    expect(record.canonicalUrl).toBe('https://soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder');
    expect(record.title).toEqual({ value: 'Synthetic Fixture Track', source: 'imported-source', status: 'advertised' });
    expect(record.durationMs.value).toBe(105973);
    expect(record.genre.value).toBe('Electronic');
    expect(record.createdAt.value).toBe('2024-05-06T07:08:09Z');
  });
  it('keeps description as plain text, not HTML-decoded or stripped', () => {
    expect(record.description.value).toContain('<b>markup</b> & "quotes"');
  });
});

describe('T-META-02 hostile source never executes or leaks', () => {
  const evil = page(hydration(baseSound()), {
    before: '<script>globalThis.__pwned = true;</script>',
    after: '<img src=x onerror="globalThis.__pwned=true"><iframe src="javascript:globalThis.__pwned=true"></iframe>',
  });
  it('does not execute embedded script', () => {
    parse(evil);
    expect((globalThis as Record<string, unknown>).__pwned).toBeUndefined();
  });
  it('drops viewer, auth, geo, signed-URL fields from output', () => {
    const json = JSON.stringify(parse(evil));
    for (const bad of [FAKE_JWT, 'eyJ', 'meUser', 'viewer@example.invalid', 'track_authorization', 'SYNTHETIC-TRACK-AUTH-SECRET', 'api-v2.soundcloud.com/media', 'geoIp', 'Nowhere', 'feature_flags', 'anonymousId']) {
      expect(json).not.toContain(bad);
    }
  });
});

describe('T-META-03 unrecognized or changed shape', () => {
  it('errors on a page without hydration', () => {
    expect(parseErr('<html><body>hello</body></html>')).toBe('unrecognized-format');
  });
  it('errors when the sound entry is missing or renamed', () => {
    expect(parseErr(page(hydration(null)))).toBe('unrecognized-format');
    expect(parseErr(page([{ hydratable: 'sound_v2', data: baseSound() }]))).toBe('unrecognized-format');
  });
  it('errors on a playlist page', () => {
    expect(parseErr(page([{ hydratable: 'playlist', data: { kind: 'playlist', title: 'x' } }]))).toBe('unsupported-kind');
  });
  it('errors when the sound has no usable permalink (nothing invented)', () => {
    expect(parseErr(page(hydration(baseSound({ permalink_url: null }))))).toBe('unrecognized-format');
    expect(parseErr(page(hydration(baseSound({ permalink_url: 'https://evil.example/a/b' }))))).toBe('unrecognized-format');
  });
  it('errors on malformed JSON and non-array hydration', () => {
    expect(parseErr('<script>window.__sc_hydration = [{"a":</script>')).toBe('invalid-source');
    expect(parseErr('<script>window.__sc_hydration = {"hydratable":"sound"};</script>')).toBe('unrecognized-format');
  });
  it('marks missing fields unknown instead of fabricating', () => {
    const { record } = parse(page(hydration(baseSound({ genre: undefined, description: null, license: undefined, artwork_url: null, media: undefined }))));
    expect(record.genre).toEqual({ value: null, source: 'imported-source', status: 'unknown' });
    expect(record.description.status).toBe('unknown');
    expect(record.artworkUrl.value).toBeNull();
    expect(record.streams).toEqual([]);
  });
  it('rejects oversize input', () => {
    expect(parseErr('x'.repeat(MAX_SOURCE_CHARS + 1))).toBe('too-large');
  });
  it('accepts a bare hydration JSON array', () => {
    const { record } = parse(JSON.stringify(hydration(baseSound())));
    expect(record.title.value).toBe('Synthetic Fixture Track');
  });
  it('survives prototype-pollution keys and deep nesting', () => {
    const polluted = page(hydration(baseSound())).replace('"kind":"track"', '"kind":"track","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}');
    parse(polluted);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(parseErr(`<script>window.__sc_hydration = ${'['.repeat(100000)}${']'.repeat(100000)};</script>`)).toMatch(/invalid-source|unrecognized-format/);
  });
  it('ignores brackets inside strings when locating the array end', () => {
    const { record } = parse(page(hydration(baseSound({ title: 'Weird ]] "[" \\" title' }))));
    expect(record.title.value).toBe('Weird ]] "[" \\" title');
  });
});

describe('T-META-04 artist differs from uploader', () => {
  it('keeps both and never merges them', () => {
    const { record } = parse(page(hydration(baseSound({ publisher_metadata: { artist: 'Original Artist', album_title: 'Alb' } }))));
    expect(record.uploader.value).toBe('wolfie_og');
    expect(record.originalArtist.value).toBe('Original Artist');
    expect(record.uploaderUrl.value).toBe('https://soundcloud.com/wolfie_og');
  });
  it('leaves originalArtist unknown when not advertised', () => {
    const { record } = parse(page(hydration(baseSound())));
    expect(record.originalArtist).toEqual({ value: null, source: 'imported-source', status: 'unknown' });
  });
});

describe('links are allowlisted and validated', () => {
  it('only keeps https sndcdn artwork', () => {
    expect(parse(page(hydration(baseSound()))).record.artworkUrl.value).toBe('https://i1.sndcdn.com/artworks-synthetic-large.jpg');
    for (const bad of ['http://i1.sndcdn.com/a.jpg', 'https://evil.example/a.jpg', 'https://sndcdn.com.evil.example/a.jpg', 'javascript:alert(1)', 'https://u:p@i1.sndcdn.com/a.jpg']) {
      expect(parse(page(hydration(baseSound({ artwork_url: bad })))).record.artworkUrl.value).toBeNull();
    }
  });
  it('drops uploader link that is not a soundcloud.com URL', () => {
    const { record } = parse(page(hydration(baseSound({ user: { username: 'x', permalink_url: 'https://evil.example/x' } }))));
    expect(record.uploaderUrl.value).toBeNull();
    expect(record.uploader.value).toBe('x');
  });
  it('caps text lengths and strips control characters', () => {
    const { record } = parse(page(hydration(baseSound({ title: `A\u0000B\u202eC${'x'.repeat(5000)}`, description: 'd'.repeat(100000) }))));
    expect(record.title.value).not.toMatch(/[\u0000\u202e]/);
    expect((record.title.value ?? '').length).toBeLessThanOrEqual(1000);
    expect((record.description.value ?? '').length).toBeLessThanOrEqual(20000);
  });
  it('warns when the page does not match the URL the user typed', () => {
    const v = parse(page(hydration(baseSound())), 'https://soundcloud.com/other/track?si=1');
    expect(v.warnings.join(' ')).toMatch(/does not match/i);
    const same = parse(page(hydration(baseSound())), 'https://soundcloud.com/WOLFIE_OG/space-laces-cyber-step-x-paper-skies-new-and-louder?si=1');
    expect(same.warnings).toEqual([]);
  });
});

describe('download offers come only from page metadata', () => {
  it('official download when downloadable:true, pointing at the SoundCloud page (no API call)', () => {
    const { record } = parse(page(hydration(baseSound({ downloadable: true }))));
    expect(record.downloads).toEqual([
      { kind: 'authorized-download', title: 'Download on SoundCloud', source: 'official', destinationUrl: record.canonicalUrl, isLocallyFetchable: null },
    ]);
  });
  it('no official download when download limit reached', () => {
    const { record } = parse(page(hydration(baseSound({ downloadable: true, has_downloads_left: false }))));
    expect(record.downloads).toEqual([]);
  });
  it('artist-provided purchase/free-download link, https only, kept as unverified', () => {
    const { record } = parse(page(hydration(baseSound({ purchase_url: 'https://artist.example/free', purchase_title: 'Free DL' }))));
    expect(record.downloads).toEqual([
      { kind: 'authorized-download', title: 'Free DL', source: 'artist-provided', destinationUrl: 'https://artist.example/free', isLocallyFetchable: null },
    ]);
    for (const bad of ['http://artist.example/free', 'javascript:alert(1)', 'https://u:p@artist.example/']) {
      expect(parse(page(hydration(baseSound({ purchase_url: bad })))).record.downloads).toEqual([]);
    }
  });
  it('never reads transcoding URLs: output has no stream endpoint field', () => {
    const { record } = parse(page(hydration(baseSound())));
    for (const s of record.streams) expect(Object.keys(s)).not.toContain('url');
  });
});
