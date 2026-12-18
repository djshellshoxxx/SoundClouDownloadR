// Ported from the earlier phase-2 tests on main (tests/import.test.ts), adapted to this implementation's API.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rankComparableFormats } from '../src/quality/compare';
import { MAX_SOURCE_CHARS, parseImportedSource } from '../src/source/import';

const html = readFileSync(new URL('./fixtures/sample.html', import.meta.url), 'utf8');
function parse(text: string) {
  const r = parseImportedSource(text);
  if (!r.ok) throw new Error(`${r.error}: ${r.message}`);
  return r.value.record;
}

describe('sample.html fixture (hostile-ish page with viewer data and signed stream URLs)', () => {
  it('extracts public fields and streams', () => {
    const t = parse(html);
    expect(t.title.value).toBe('Space Laces } "quoted" ]');
    expect(t.uploader.value).toBe('Wolfie');
    expect(t.durationMs.value).toBe(105973);
    expect(t.downloadFlag).toMatchObject({ value: false, status: 'advertised' });
    expect(t.license.status).toBe('unknown');
    expect(t.createdAt.value).toBe('2024-01-02T03:04:05Z');
    expect(t.streams.map((s) => s.preset)).toEqual(['aac_96k', 'abr_sq', 'aac_160k']); // source order is kept
    const ranked = rankComparableFormats(t.streams);
    expect(ranked.flatMap((g) => g.items.map((s) => s.preset))).toEqual(['aac_160k', 'aac_96k', 'abr_sq']);
    expect(t.streams.find((s) => s.preset === 'aac_160k')).toMatchObject({ codec: 'AAC-LC', bitrateKbps: 160, adaptive: false, downloadable: false });
    expect(t.streams.find((s) => s.preset === 'abr_sq')).toMatchObject({ codec: null, adaptive: true, protocol: 'hls' });
  });
  it('never leaks viewer data, tokens or signed stream URLs', () => {
    const json = JSON.stringify(parse(html));
    for (const s of ['viewer@example.com', 'SECRET', 'secret=1', 'api-v2.soundcloud.com']) expect(json).not.toContain(s);
  });
  it('keeps a hostile description as inert text', () => {
    expect(parse(html).description.value).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('failure handling without throwing', () => {
  const err = (t: string) => {
    const r = parseImportedSource(t);
    return r.ok ? 'ok' : r.error;
  };
  it('reports clear errors', () => {
    expect(err('<html></html>')).toBe('unrecognized-format');
    expect(err('window.__sc_hydration = [{bad')).toBe('invalid-source');
    expect(err('window.__sc_hydration = [{"hydratable":"x","data":{}}]')).toBe('unrecognized-format');
    expect(err('a'.repeat(MAX_SOURCE_CHARS + 1))).toBe('too-large');
  });
  it('terminates on unbalanced input', () => {
    expect(err('__sc_hydration = [[[[')).toBe('invalid-source');
  });
  it('drops unsafe or lookalike links', () => {
    const bad = html.replace('https://i1.sndcdn.com/artworks-abc-large.jpg', 'https://sndcdn.com.evil.com/x.jpg').replace('"https://soundcloud.com/wolfie_og"', '"http://soundcloud.com/wolfie_og"');
    const t = parse(bad);
    expect(t.artworkUrl.value).toBeNull();
    expect(t.uploaderUrl.value).toBeNull();
  });
});
