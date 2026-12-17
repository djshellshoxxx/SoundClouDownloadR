import { describe, expect, it } from 'vitest';
import { parseImportedSource } from '../src/source/import';
import { classifyOptions } from '../src/rights/classify';
import { estimateSizeMB, rankComparableFormats } from '../src/quality/compare';
import { resolveMetadata, METADATA_ADAPTER } from '../src/adapters/metadata';
import type { Stream } from '../src/model/track';
import { baseSound, hydration, page } from './helpers/page';

function rec(over: Record<string, unknown> = {}) {
  const r = parseImportedSource(page(hydration(baseSound(over))));
  if (!r.ok) throw new Error(r.message);
  return r.value.record;
}
const s = (p: Partial<Stream>): Stream => ({ kind: 'stream', protocol: 'hls', mime: null, preset: null, codec: null, bitrateKbps: null, bitrateBasis: null, quality: null, adaptive: false, snipped: false, downloadable: false, ...p });

describe('T-DL-01 no native download: no direct-download CTA', () => {
  it('not-advertised and never offers a direct download', () => {
    const r = classifyOptions(rec());
    expect(r.state).toBe('not-advertised');
    expect(r.downloads).toEqual([]);
    expect(r.directDownloadAvailable).toBe(false);
    expect(r.messages.join(' ')).toMatch(/not offered|no download/i);
  });
  it('streamable never implies downloadable', () => {
    const r = classifyOptions(rec({ streamable: true, downloadable: false }));
    expect(r.state).toBe('not-advertised');
    expect(r.streams.length).toBe(3);
    expect(r.streams.every((x) => x.downloadable === false)).toBe(true);
  });
});

describe('T-DL-02 artist-provided link is not mislabeled verified', () => {
  it('shows host and unverified label, never auto-direct', () => {
    const r = classifyOptions(rec({ purchase_url: 'https://artist.example/free?x=1', purchase_title: 'Free' }));
    expect(r.state).toBe('link-offered');
    expect(r.downloads).toHaveLength(1);
    expect(r.downloads[0]).toMatchObject({ source: 'artist-provided', host: 'artist.example', verified: false, opensExternalSite: true });
    expect(r.downloads[0]?.warning).toMatch(/not verified/i);
    expect(r.directDownloadAvailable).toBe(false);
  });
  it('official download requires the official site', () => {
    const r = classifyOptions(rec({ downloadable: true }));
    expect(r.state).toBe('requires-official-site');
    expect(r.downloads[0]).toMatchObject({ source: 'official', host: 'soundcloud.com', verified: false });
    expect(r.directDownloadAvailable).toBe(false);
  });
});

describe('quality comparison', () => {
  it('orders within a codec group by advertised bitrate, adaptive/unknown last', () => {
    const groups = rankComparableFormats(rec().streams);
    expect(groups.map((g) => g.codec)).toEqual(['AAC-LC', null]);
    expect(groups[0]?.items.map((i) => i.bitrateKbps)).toEqual([160, 96]);
    expect(groups[0]?.lossless).toBe(false);
    expect(groups[1]?.lossless).toBeNull();
    expect(groups[1]?.note).toMatch(/adaptive|playlist/i);
  });
  it('is deterministic regardless of input order', () => {
    const input = [s({ codec: 'Opus', bitrateKbps: 64, preset: 'opus_64k' }), s({ codec: 'MP3', bitrateKbps: 128, preset: 'mp3_128k' }), s({ codec: 'AAC-LC', bitrateKbps: 96, preset: 'aac_96k' }), s({ codec: 'AAC-LC', bitrateKbps: 160, preset: 'aac_160k' }), s({ preset: 'abr_sq', adaptive: true })];
    const a = JSON.stringify(rankComparableFormats(input));
    const b = JSON.stringify(rankComparableFormats([...input].reverse()));
    expect(a).toBe(b);
    expect(rankComparableFormats(input).map((g) => g.codec)).toEqual(['AAC-LC', 'Opus', 'MP3', null]);
  });
  it('puts lossless first and never claims cross-codec equivalence', () => {
    const g = rankComparableFormats([s({ codec: 'AAC-LC', bitrateKbps: 256 }), s({ codec: 'FLAC' })]);
    expect(g[0]).toMatchObject({ codec: 'FLAC', lossless: true });
    expect(g[1]?.note).toMatch(/only within|not comparable|same codec/i);
  });
  it('estimates size as decimal MB, null when unknown', () => {
    expect(estimateSizeMB(105973, 160)).toBeCloseTo(2.119, 3);
    expect(estimateSizeMB(null, 160)).toBeNull();
    expect(estimateSizeMB(1000, null)).toBeNull();
    expect(estimateSizeMB(0, 160)).toBeNull();
  });
});

describe('metadata adapter (phase 3)', () => {
  it('is explicitly disabled, not simulated', async () => {
    expect(METADATA_ADAPTER.available).toBe(false);
    expect(METADATA_ADAPTER.reason).toMatch(/not verified|no compliant/i);
    const r = await resolveMetadata('https://soundcloud.com/a/b');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('adapter-disabled');
  });
});
