import type { Download, Field, Stream, TrackRecord } from '../model/track';
import { classifyOptions } from '../rights/classify';

/** Strip private share secrets (`/s-TOKEN` path, `secret_token` param) and fragments from a URL. */
export function publicUrl(url: string): string {
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length === 3 && /^s-[A-Za-z0-9]+$/.test(segs[2] ?? '')) segs.pop();
    const kept = u.search
      .replace(/^\?/, '')
      .split('&')
      .filter((p) => p !== '' && !/^secret_token(=|$)/i.test(p));
    return `${u.origin}/${segs.join('/')}${kept.length ? `?${kept.join('&')}` : ''}`;
  } catch {
    return '';
  }
}

const f = <T>(x: Field<T>): Field<T> => ({ value: x.value, source: x.source, status: x.status });
const stream = (s: Stream): Stream => ({
  kind: 'stream', protocol: s.protocol, mime: s.mime, preset: s.preset, codec: s.codec, bitrateKbps: s.bitrateKbps,
  bitrateBasis: s.bitrateBasis, quality: s.quality, adaptive: s.adaptive, snipped: s.snipped, downloadable: false,
});
const download = (d: Download): Download => ({
  kind: 'authorized-download', title: d.title, ...(d.format !== undefined ? { format: d.format } : {}), source: d.source,
  destinationUrl: publicUrl(d.destinationUrl) || d.destinationUrl, isLocallyFetchable: d.isLocallyFetchable,
});

/**
 * Export a public-fields-only metadata record. Built field by field (allowlist), so unknown properties on
 * the input can never leak. Deterministic unless the caller supplies a timestamp.
 */
export function exportMetadata(track: TrackRecord, opts: { inspectedAt?: string } = {}): string {
  const rights = classifyOptions(track);
  const out = {
    schemaVersion: 1,
    generator: 'SoundClouDownloadR',
    ...(opts.inspectedAt ? { inspectedAt: opts.inspectedAt } : {}),
    track: {
      canonicalUrl: publicUrl(track.canonicalUrl),
      trackId: track.trackId,
      title: f(track.title),
      description: f(track.description),
      uploader: f(track.uploader),
      uploaderUrl: f(track.uploaderUrl),
      originalArtist: f(track.originalArtist),
      artworkUrl: f(track.artworkUrl),
      durationMs: f(track.durationMs),
      genre: f(track.genre),
      createdAt: f(track.createdAt),
      license: f(track.license),
      downloadFlag: f(track.downloadFlag),
      streams: track.streams.map(stream),
      downloads: track.downloads.map(download),
    },
    rights: {
      state: rights.state,
      directDownloadAvailable: false,
      note: 'Streaming renditions are playback references advertised by the page. They are not download offers.',
    },
  };
  return JSON.stringify(out, null, 2);
}
