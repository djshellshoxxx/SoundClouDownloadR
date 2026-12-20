import { describe, expect, it } from 'vitest';
import { parseImportedSource } from '../src/source/import';
import { exportMetadata } from '../src/export/json';
import type { TrackRecord } from '../src/model/track';
import { baseSound, FAKE_JWT, hydration, page } from './helpers/page';

function rec(over: Record<string, unknown> = {}): TrackRecord {
  const r = parseImportedSource(page(hydration(baseSound(over))));
  if (!r.ok) throw new Error(r.message);
  return r.value.record;
}

describe('EXP-01 metadata JSON export', () => {
  it('is versioned, parseable and carries provenance', () => {
    const out = JSON.parse(exportMetadata(rec()));
    expect(out.schemaVersion).toBe(1);
    expect(out.generator).toBe('SoundClouDownloadR');
    expect(out.track.title).toEqual({ value: 'Synthetic Fixture Track', source: 'imported-source', status: 'advertised' });
    expect(out.track.streams).toHaveLength(3);
    expect(out.track.streams.every((x: { downloadable: boolean }) => x.downloadable === false)).toBe(true);
    expect(out.rights.state).toBe('not-advertised');
    expect(out.rights.note).toMatch(/stream/i);
  });
  it('is deterministic (stable key order, no timestamps unless supplied)', () => {
    expect(exportMetadata(rec())).toBe(exportMetadata(rec()));
    expect(exportMetadata(rec())).not.toMatch(/exportedAt|inspectedAt/);
    expect(JSON.parse(exportMetadata(rec(), { inspectedAt: '2026-01-02T03:04:05Z' })).inspectedAt).toBe('2026-01-02T03:04:05Z');
  });
  it('contains no secrets, viewer data or signed endpoints', () => {
    const out = exportMetadata(rec());
    for (const bad of [FAKE_JWT, 'eyJ', 'viewer@example.invalid', 'track_authorization', 'api-v2', 'meUser', 'secret_token']) expect(out).not.toContain(bad);
  });
  it('strips private share secrets even from a hand-built record', () => {
    const r = rec();
    r.canonicalUrl = 'https://soundcloud.com/a/b/s-PrivateShareTok?secret_token=s-Another&x=1';
    const out = JSON.parse(exportMetadata(r));
    expect(out.track.canonicalUrl).toBe('https://soundcloud.com/a/b?x=1');
    expect(JSON.stringify(out)).not.toMatch(/PrivateShareTok|s-Another/);
  });
  it('drops unknown extra properties on the record (allowlist)', () => {
    const r = { ...rec(), cookie: 'sessionid=1', jwt: FAKE_JWT } as unknown as TrackRecord;
    const out = exportMetadata(r);
    expect(out).not.toMatch(/sessionid|cookie|jwt/);
  });
});
