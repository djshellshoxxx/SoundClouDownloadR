import { describe, expect, it, vi } from 'vitest';
import { retrieveAuthorizedTrack, TrackRetrievalError } from '../src/adapters/trackRetrieval';

describe('static SoundCloud retrieval', () => {
  it('reports unavailability without making a request or claiming transfer progress', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const onProgress = vi.fn();
    try {
      const request = retrieveAuthorizedTrack('soundcloud.com/artist/track?utm_source=example', { onProgress });
      await expect(request).rejects.toBeInstanceOf(TrackRetrievalError);
      await expect(request).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' });
      expect(fetch).not.toHaveBeenCalled();
      expect(onProgress).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });

  it.each([
    'https://soundcloud.com/artist/sets/playlist',
    'https://example.com/artist/track.mp3',
  ])('rejects URLs outside the track URL contract (%s)', async (url) => {
    await expect(retrieveAuthorizedTrack(url)).rejects.toMatchObject({ code: 'INVALID_TRACK_URL' });
  });

  it('honors a pre-aborted request', async () => {
    const signal = AbortSignal.abort();
    await expect(retrieveAuthorizedTrack('https://soundcloud.com/artist/track', { signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
  });
});
