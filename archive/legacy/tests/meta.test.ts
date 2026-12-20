import { describe, expect, it } from 'vitest';
import { buildTagMeta, ALL_TAGS_OFF } from '../src/audio/meta';
import { parseImportedSource } from '../src/source/import';
import { baseSound, hydration, page } from './helpers/page';

function rec(over: Record<string, unknown> = {}) {
  const r = parseImportedSource(page(hydration(baseSound(over))));
  if (!r.ok) throw new Error(r.message);
  return r.value.record;
}
const on = { ...ALL_TAGS_OFF, title: true, artist: true, urls: true, description: true, genre: true, date: true, copyright: true, trackId: true };

describe('TAG-02 artist vs uploader attribution', () => {
  it('uses the original artist when advertised and does not write the uploader URL as artist URL', () => {
    const { meta, artistFallback, notes } = buildTagMeta(rec({ publisher_metadata: { artist: 'Real Artist' } }), on);
    expect(meta.artist).toBe('Real Artist');
    expect(artistFallback).toBe(false);
    expect(meta.artistUrl).toBeUndefined();
    expect(meta.trackUrl).toBe('https://soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder');
    expect(notes.join(' ')).toMatch(/uploader/i);
  });
  it('falls back to the uploader, flags it, and then the profile URL is the artist URL', () => {
    const { meta, artistFallback } = buildTagMeta(rec(), on);
    expect(meta.artist).toBe('wolfie_og');
    expect(artistFallback).toBe(true);
    expect(meta.artistUrl).toBe('https://soundcloud.com/wolfie_og');
  });
  it('writes the uploader URL when original artist equals uploader', () => {
    expect(buildTagMeta(rec({ publisher_metadata: { artist: 'WOLFIE_OG' } }), on).meta.artistUrl).toBe('https://soundcloud.com/wolfie_og');
  });
});

describe('selection and provenance', () => {
  it('writes nothing that is not selected', () => {
    expect(buildTagMeta(rec(), ALL_TAGS_OFF).meta).toEqual({});
  });
  it('maps title, genre, date (publication, date part only), license, id and description', () => {
    const { meta } = buildTagMeta(rec(), on);
    expect(meta).toMatchObject({ title: 'Synthetic Fixture Track', genre: 'Electronic', date: '2024-05-06', copyright: 'all-rights-reserved', soundcloudTrackId: '1234567890' });
    expect(meta.description).toContain('Second line');
  });
  it('omits unknown values instead of inventing them', () => {
    const { meta } = buildTagMeta(rec({ genre: undefined, license: undefined, created_at: undefined, description: null }), on);
    expect(meta.genre).toBeUndefined();
    expect(meta.copyright).toBeUndefined();
    expect(meta.date).toBeUndefined();
    expect(meta.description).toBeUndefined();
  });
});
