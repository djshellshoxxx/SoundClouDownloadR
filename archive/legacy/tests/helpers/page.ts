/** Synthetic SoundCloud-like page builder. All values are invented test data; no real tracks, tokens or sessions. */

export const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0LXZpZXdlciJ9.c2lnbmF0dXJl';

export function baseSound(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1234567890,
    kind: 'track',
    title: 'Synthetic Fixture Track',
    description: 'A synthetic description.\nSecond line with <b>markup</b> & "quotes".',
    duration: 105973,
    full_duration: 105973,
    genre: 'Electronic',
    created_at: '2024-05-06T07:08:09Z',
    license: 'all-rights-reserved',
    permalink_url: 'https://soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder',
    artwork_url: 'https://i1.sndcdn.com/artworks-synthetic-large.jpg',
    downloadable: false,
    has_downloads_left: true,
    streamable: true,
    purchase_url: null,
    purchase_title: null,
    track_authorization: 'SYNTHETIC-TRACK-AUTH-SECRET',
    user: {
      id: 42,
      username: 'wolfie_og',
      permalink_url: 'https://soundcloud.com/wolfie_og',
      avatar_url: 'https://i1.sndcdn.com/avatars-synthetic-large.jpg',
    },
    publisher_metadata: null,
    media: {
      transcodings: [
        { url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/AAA/stream/hls', preset: 'aac_160k', duration: 105973, snipped: false, format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' }, quality: 'sq' },
        { url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/BBB/stream/hls', preset: 'aac_96k', duration: 105973, snipped: false, format: { protocol: 'hls', mime_type: 'audio/mp4; codecs="mp4a.40.2"' }, quality: 'sq' },
        { url: 'https://api-v2.soundcloud.com/media/soundcloud:tracks:1/CCC/stream/hls', preset: 'abr_sq', duration: 105973, snipped: false, format: { protocol: 'hls', mime_type: 'audio/mpegurl' }, quality: 'sq' },
      ],
    },
    ...over,
  };
}

export function hydration(sound: Record<string, unknown> | null, extra: unknown[] = []): unknown[] {
  const items: unknown[] = [
    { hydratable: 'anonymousId', data: 'synthetic-anon-id' },
    { hydratable: 'meUser', data: { id: 7, email: 'viewer@example.invalid', jwt: FAKE_JWT, location: 'Nowhere', feature_flags: { x: true } } },
    { hydratable: 'geoIp', data: { country_code: 'ZZ', city: 'Nowhere' } },
  ];
  if (sound) items.push({ hydratable: 'sound', data: sound });
  items.push(...extra);
  return items;
}

export function page(items: unknown[], opts: { before?: string; after?: string } = {}): string {
  return `<!DOCTYPE html><html><head><title>t</title>${opts.before ?? ''}</head><body>
<script>window.__sc_hydration = ${JSON.stringify(items)};</script>${opts.after ?? ''}
<script>window.__sc_session = "${FAKE_JWT}";</script></body></html>`;
}
