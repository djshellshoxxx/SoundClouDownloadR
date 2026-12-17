import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseImportedSource, safeHttpsUrl, extractJsonAfterMarker } from '../src/source/import';

const html = readFileSync(new URL('./fixtures/sample.html', import.meta.url), 'utf8');

describe('parseImportedSource', () => {
  it('extracts public fields and streams from the fixture', () => {
    const r = parseImportedSource(html);
    if (!r.ok) throw new Error(r.error);
    const t = r.track;
    expect(t.title.value).toBe('Space Laces } "quoted" ]');
    expect(t.uploader.value).toBe('Wolfie');
    expect(t.durationMs.value).toBe(105973);
    expect(t.downloadAdvertised).toBe(false);
    expect(t.license.status).toBe('unknown');
    expect(t.streams.map(s => s.preset)).toEqual(['aac_160k', 'aac_96k', 'abr_sq']);
    expect(t.streams[0]).toMatchObject({ codec: 'AAC-LC', bitrateKbps: 160, adaptive: false, downloadable: false });
    expect(t.streams[2]).toMatchObject({ codec: null, adaptive: true, protocol: 'hls' });
  });
  it('never leaks viewer data, tokens or signed stream URLs', () => {
    const r = parseImportedSource(html);
    const json = JSON.stringify(r);
    for (const s of ['viewer@example.com', 'SECRET', 'secret=1', 'api-v2.soundcloud.com']) expect(json).not.toContain(s);
  });
  it('keeps hostile description as inert text', () => {
    const r = parseImportedSource(html);
    expect(r.ok && r.track.description.value).toBe('<img src=x onerror=alert(1)>');
  });
  it('reports failures without throwing', () => {
    expect(parseImportedSource('<html></html>')).toMatchObject({ ok: false, error: 'no-data' });
    expect(parseImportedSource('window.__sc_hydration = [{bad')).toMatchObject({ ok: false });
    expect(parseImportedSource('window.__sc_hydration = [{"hydratable":"x","data":{}}]')).toMatchObject({ error: 'no-track' });
    expect(parseImportedSource('a'.repeat(5_000_001))).toMatchObject({ error: 'too-large' });
  });
  it('rejects unsafe links', () => {
    expect(safeHttpsUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpsUrl('https://soundcloud.com.evil.com/x')).toBeNull();
    expect(safeHttpsUrl('http://soundcloud.com/x')).toBeNull();
    expect(safeHttpsUrl('https://soundcloud.com/x#frag')).toBe('https://soundcloud.com/x');
  });
  it('terminates on unbalanced input', () => {
    expect(extractJsonAfterMarker('__sc_hydration = [[[[', '__sc_hydration')).toBeNull();
  });
});
