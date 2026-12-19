import { describe, expect, it } from 'vitest';
import { fetchOEmbed, mergeTracks, oembedToTrack, OEMBED_ENDPOINT } from '../src/adapters/oembed';
import { resolveMetadata } from '../src/adapters/metadata';

const URL_OK = 'https://soundcloud.com/artist/track';
const html = '<iframe src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F123456789&show_artwork=true"></iframe>';

function jsonFetch(body: unknown, init: ResponseInit = {}): typeof fetch {
  return (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), init)) as typeof fetch;
}

const good = {
  title: 'Song by Artist',
  author_name: 'Artist',
  author_url: 'https://soundcloud.com/artist',
  thumbnail_url: 'https://i1.sndcdn.com/artworks-abc-large.jpg',
  description: 'desc',
  html,
};

describe('fetchOEmbed', () => {
  it('parses success, strips author suffix, extracts id, upgrades thumbnail', async () => {
    let called = '';
    let init: RequestInit | undefined;
    const f = (async (u: string, i: RequestInit) => {
      called = u;
      init = i;
      return new Response(JSON.stringify(good));
    }) as unknown as typeof fetch;
    const r = await fetchOEmbed(URL_OK, { fetchImpl: f });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(called.startsWith(`${OEMBED_ENDPOINT}?format=json&url=`)).toBe(true);
    expect(init?.credentials).toBe('omit');
    expect(init?.redirect).toBe('error');
    expect(r.value.title).toBe('Song');
    expect(r.value.authorName).toBe('Artist');
    expect(r.value.authorUrl).toBe('https://soundcloud.com/artist');
    expect(r.value.thumbnailUrl).toBe('https://i1.sndcdn.com/artworks-abc-t500x500.jpg');
    expect(r.value.trackId).toBe('123456789');
    const t = oembedToTrack(r.value, URL_OK);
    expect(t.title).toEqual({ value: 'Song', source: 'soundcloud-public', status: 'advertised' });
    expect(t.genre.status).toBe('unknown');
    expect(t.streams).toEqual([]);
  });

  it('drops hostile thumbnail and author url', async () => {
    for (const thumb of ['http://i1.sndcdn.com/a-large.jpg', 'https://evil.com/a-large.jpg', 'https://evilsndcdn.com/a.jpg']) {
      const r = await fetchOEmbed(URL_OK, { fetchImpl: jsonFetch({ ...good, thumbnail_url: thumb, author_url: 'https://evil.com/x' }) });
      expect(r.ok && r.value.thumbnailUrl).toBeNull();
      expect(r.ok && r.value.authorUrl).toBeNull();
    }
  });

  it('rejects oversize body', async () => {
    const r = await fetchOEmbed(URL_OK, { fetchImpl: jsonFetch({ ...good, description: 'x'.repeat(300 * 1024) }) });
    expect(!r.ok && r.error).toBe('invalid-response');
  });

  it('rejects non-JSON and non-object', async () => {
    const a = await fetchOEmbed(URL_OK, { fetchImpl: jsonFetch('<html>') });
    expect(!a.ok && a.error).toBe('invalid-response');
    const b = await fetchOEmbed(URL_OK, { fetchImpl: jsonFetch('[1]') });
    expect(!b.ok && b.error).toBe('invalid-response');
  });

  it('maps fetch throw to blocked', async () => {
    const f = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const r = await fetchOEmbed(URL_OK, { fetchImpl: f });
    expect(!r.ok && r.error).toBe('blocked');
  });

  it('maps 404 to http-error', async () => {
    const r = await fetchOEmbed(URL_OK, { fetchImpl: jsonFetch('nope', { status: 404 }) });
    expect(!r.ok && r.error).toBe('http-error');
    expect(!r.ok && r.message).toMatch(/404/);
  });

  it('honours abort', async () => {
    const ctl = new AbortController();
    const f = ((_u: string, i: RequestInit) =>
      new Promise((_res, rej) => {
        i.signal?.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })));
      })) as unknown as typeof fetch;
    const p = fetchOEmbed(URL_OK, { fetchImpl: f, signal: ctl.signal });
    ctl.abort();
    const r = await p;
    expect(!r.ok && r.error).toBe('aborted');
    const pre = await fetchOEmbed(URL_OK, { fetchImpl: f, signal: ctl.signal });
    expect(!pre.ok && pre.error).toBe('aborted');
  });

  it('rejects non-soundcloud input', async () => {
    for (const u of ['https://example.com/a/b', 'http://soundcloud.com/a/b', 'nonsense']) {
      const r = await fetchOEmbed(u, { fetchImpl: jsonFetch(good) });
      expect(!r.ok && r.error).toBe('invalid-url');
    }
  });

  it('resolveMetadata returns a TrackRecord', async () => {
    const r = await resolveMetadata(URL_OK, { fetchImpl: jsonFetch(good) });
    expect(r.ok && r.value.uploader.value).toBe('Artist');
  });
});

describe('mergeTracks', () => {
  it('fills only null fields', async () => {
    const o = oembedToTrack({ title: 'OE title', authorName: 'OE', authorUrl: null, thumbnailUrl: 'https://i1.sndcdn.com/a.jpg', description: null, trackId: '9' }, URL_OK);
    const p = oembedToTrack({ title: 'Primary', authorName: null, authorUrl: null, thumbnailUrl: null, description: null, trackId: null }, URL_OK);
    const m = mergeTracks(p, o);
    expect(m.title.value).toBe('Primary');
    expect(m.uploader.value).toBe('OE');
    expect(m.artworkUrl.value).toBe('https://i1.sndcdn.com/a.jpg');
    expect(m.trackId).toBe('9');
    expect(m.streams).toBe(p.streams);
  });
});
