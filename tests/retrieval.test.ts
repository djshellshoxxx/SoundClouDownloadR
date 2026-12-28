import { describe, expect, it, vi } from 'vitest';
import { retrieveAuthorizedTrack, TrackRetrievalError } from '../src/adapters/trackRetrieval';

describe('static SoundCloud retrieval', () => {
  it('reports unavailability with canonical track info without making a request or claiming transfer progress', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const onProgress = vi.fn();
    try {
      const request = retrieveAuthorizedTrack('soundcloud.com/artist/track?utm_source=example', { onProgress });
      await expect(request).rejects.toBeInstanceOf(TrackRetrievalError);
      await expect(request).rejects.toMatchObject({
        code: 'CAPABILITY_UNAVAILABLE',
        track: {
          url: 'https://soundcloud.com/artist/track',
          artist: 'artist',
          slug: 'track',
          hasPrivateToken: false,
        },
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(onProgress).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it('flags private tokens on CAPABILITY_UNAVAILABLE without transmitting them', async () => {
    await expect(
      retrieveAuthorizedTrack('https://soundcloud.com/artist/track/s-Secr3t?si=abc'),
    ).rejects.toMatchObject({
      code: 'CAPABILITY_UNAVAILABLE',
      track: {
        url: 'https://soundcloud.com/artist/track/s-Secr3t',
        hasPrivateToken: true,
      },
    });
  });

  it.each([
    'https://soundcloud.com/artist/sets/playlist',
    'https://example.com/artist/track.mp3',
  ])('rejects URLs outside the track URL contract (%s)', async (url) => {
    await expect(retrieveAuthorizedTrack(url)).rejects.toMatchObject({
      code: 'INVALID_TRACK_URL',
      track: undefined,
    });
  });

  it('honors a pre-aborted request', async () => {
    const signal = AbortSignal.abort();
    await expect(retrieveAuthorizedTrack('https://soundcloud.com/artist/track', { signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
  });
});
