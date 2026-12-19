import { describe, expect, it } from 'vitest';
import { hostMatchesAllowlist, resolveDirectLink } from '../src/adapters/link-resolve';
import { classifyOptions } from '../src/rights/classify';

describe('resolveDirectLink', () => {
  it('dropbox /s/', () => {
    const r = resolveDirectLink('https://www.dropbox.com/s/abc123/track.mp3?dl=0');
    expect(r).toMatchObject({ url: 'https://dl.dropboxusercontent.com/s/abc123/track.mp3', direct: true, provider: 'dropbox' });
    expect(r.allowRedirectHosts).toEqual(['dl.dropboxusercontent.com']);
  });
  it('dropbox /scl/fi/', () => {
    const r = resolveDirectLink('https://www.dropbox.com/scl/fi/id1/t.wav?rlkey=K&st=S&dl=0');
    expect(r.direct).toBe(true);
    const u = new URL(r.url);
    expect(u.host).toBe('dl.dropboxusercontent.com');
    expect(u.pathname).toBe('/scl/fi/id1/t.wav');
    expect(u.searchParams.get('rlkey')).toBe('K');
    expect(u.searchParams.get('st')).toBe('S');
    expect(u.searchParams.get('dl')).toBe('1');
  });
  it('google drive forms', () => {
    const id = 'AbC_123-xyzABC';
    for (const l of [`https://drive.google.com/file/d/${id}/view`, `https://drive.google.com/open?id=${id}`, `https://drive.google.com/uc?id=${id}&export=download`]) {
      const r = resolveDirectLink(l);
      expect(r).toMatchObject({ direct: true, provider: 'google-drive', url: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t` });
    }
    expect(resolveDirectLink('https://drive.google.com/file/d/short/view').direct).toBe(false);
    expect(resolveDirectLink('https://drive.google.com/open?id=a/../b&x=1234567890').direct).toBe(false);
  });
  it('archive.org', () => {
    expect(resolveDirectLink('https://archive.org/details/item1/song.flac')).toMatchObject({ url: 'https://archive.org/download/item1/song.flac', direct: true });
    expect(resolveDirectLink('https://archive.org/download/item1/dir/song.mp3').direct).toBe(true);
    expect(resolveDirectLink('https://archive.org/details/item1/readme.txt').direct).toBe(false);
  });
  it('github blob', () => {
    expect(resolveDirectLink('https://github.com/o/r/blob/main/a/b.ogg')).toMatchObject({ url: 'https://raw.githubusercontent.com/o/r/main/a/b.ogg', direct: true });
    expect(resolveDirectLink('https://github.com/o/r/blob/main/a.txt').direct).toBe(false);
  });
  it('landing hosts', () => {
    for (const l of ['https://artist.bandcamp.com/track/x', 'https://hypeddit.com/x', 'https://www.amazon.co.uk/x', 'https://linktr.ee/a', 'https://open.spotify.com/t']) {
      const r = resolveDirectLink(l);
      expect(r.direct).toBe(false);
      expect(r.provider).not.toBeNull();
      expect(r.note).toBe('Landing page: open it and download there.');
    }
  });
  it('soundcloud, sndcdn, shorteners not direct', () => {
    for (const l of ['https://soundcloud.com/a/b.mp3', 'https://cf-media.sndcdn.com/x.mp3', 'https://bit.ly/abc']) {
      const r = resolveDirectLink(l);
      expect(r.direct).toBe(false);
      expect(r.url).toBe(new URL(l).href);
    }
  });
  it('generic', () => {
    expect(resolveDirectLink('https://cdn.example.com/a/b.MP3')).toMatchObject({ direct: true, allowRedirectHosts: [] });
    expect(resolveDirectLink('https://example.com/page').direct).toBe(false);
  });
  it('hostile', () => {
    expect(resolveDirectLink('http://cdn.example.com/a.mp3').direct).toBe(false);
    expect(resolveDirectLink('https://u:p@cdn.example.com/a.mp3').direct).toBe(false);
    expect(resolveDirectLink('https://cdn.example.com:8443/a.mp3').direct).toBe(false);
    expect(resolveDirectLink('javascript:alert(1)').direct).toBe(false);
    expect(resolveDirectLink('').direct).toBe(false);
    const r = resolveDirectLink('https://archive.org/details/item/../../evil/x.mp3');
    expect(new URL(r.url).host).toBe('archive.org');
    const d = resolveDirectLink('https://www.dropbox.com/s/a/..%2f..%2fx.mp3');
    expect(new URL(d.url).host).toBe('dl.dropboxusercontent.com');
  });
  it('allowlist suffix', () => {
    expect(hostMatchesAllowlist('ia800.us.archive.org', ['archive.org'])).toBe(true);
    expect(hostMatchesAllowlist('evilarchive.org', ['archive.org'])).toBe(false);
  });
  it('classify wires fetchUrl', () => {
    const rep = classifyOptions({
      downloads: [
        { title: 'x', source: 'artist-provided', destinationUrl: 'https://www.dropbox.com/s/a/b.mp3?dl=0' },
        { title: 'y', source: 'official', destinationUrl: 'https://soundcloud.com/a/b' },
      ],
      streams: [],
    } as never);
    expect(rep.downloads[0]).toMatchObject({ canAttemptLocalFetch: true, fetchUrl: 'https://dl.dropboxusercontent.com/s/a/b.mp3' });
    expect(rep.downloads[1]).toMatchObject({ canAttemptLocalFetch: false, fetchUrl: null, resolved: null });
  });
});
