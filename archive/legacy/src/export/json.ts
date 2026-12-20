import type { Download, Field, Stream, TrackRecord } from '../model/track';
import { classifyOptions } from '../rights/classify';
import { isPrivatePathSegment, isSecretQueryKey } from '../url/normalize';

export interface ExportInspection {
  sha256?: string;
  container?: string;
  codec?: string;
  lossless?: boolean;
  sampleRateHz?: number | null;
  channels?: number | null;
  durationSec?: number | null;
}

/** Strip private share secrets (`/s-TOKEN` path, `secret_token` param) and fragments from a URL. */
export function publicUrl(url: string): string {
  try {
    const u = new URL(url);
    let segs = u.pathname.split('/').filter(Boolean);
    if (segs.length >= 3) {
      const rawSeg2 = segs[2] ?? '';
      let decodedSeg2 = rawSeg2;
      try {
        decodedSeg2 = decodeURIComponent(rawSeg2);
      } catch {
        /* keep raw segment */
      }
      if (isPrivatePathSegment(decodedSeg2)) segs = segs.slice(0, 2);
    }
    const kept = u.search
      .replace(/^\?+/, '')
      .split('&')
      .filter((p) => {
        if (p === '') return false;
        const rawKey = p.split('=', 1)[0] ?? '';
        let decodedKey = rawKey;
        try {
          decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
        } catch {
          /* keep raw key */
        }
        return !isSecretQueryKey(decodedKey);
      });
    return `${u.origin}/${segs.join('/')}${kept.length ? `?${kept.join('&')}` : ''}`;
  } catch {
    return '';
  }
}

const f = <T>(x: Field<T>): Field<T> => ({ value: x.value, source: x.source, status: x.status });
function publicUrlField(x: Field<string>): Field<string> {
  if (x.value === null) return f(x);
  const cleaned = publicUrl(x.value);
  if (cleaned === '') return { value: null, source: x.source, status: 'unknown' };
  return { value: cleaned, source: x.source, status: x.status };
}
const stream = (s: Stream): Stream => ({
  kind: 'stream', protocol: s.protocol, mime: s.mime, preset: s.preset, codec: s.codec, bitrateKbps: s.bitrateKbps,
  bitrateBasis: s.bitrateBasis, quality: s.quality, adaptive: s.adaptive, snipped: s.snipped, downloadable: false,
});
const download = (d: Download): Download => ({
  kind: 'authorized-download', title: d.title, ...(d.format !== undefined ? { format: d.format } : {}), source: d.source,
  destinationUrl: publicUrl(d.destinationUrl), isLocallyFetchable: d.isLocallyFetchable,
});
function allowlistInspection(raw: ExportInspection): ExportInspection {
  const out: ExportInspection = {};
  if (raw.sha256 !== undefined) out.sha256 = raw.sha256;
  if (raw.container !== undefined) out.container = raw.container;
  if (raw.codec !== undefined) out.codec = raw.codec;
  if (raw.lossless !== undefined) out.lossless = raw.lossless;
  if (raw.sampleRateHz !== undefined) out.sampleRateHz = raw.sampleRateHz;
  if (raw.channels !== undefined) out.channels = raw.channels;
  if (raw.durationSec !== undefined) out.durationSec = raw.durationSec;
  return out;
}

/**
 * Export a public-fields-only metadata record. Built field by field (allowlist), so unknown properties on
 * the input can never leak. Deterministic unless the caller supplies a timestamp.
 */
export function exportMetadata(
  track: TrackRecord,
  opts: { inspectedAt?: string; inspection?: ExportInspection } = {},
): string {
  const rights = classifyOptions(track);
  const out = {
    schemaVersion: 1,
    generator: 'SoundClouDownloadR',
    ...(opts.inspectedAt ? { inspectedAt: opts.inspectedAt } : {}),
    ...(opts.inspection ? { inspection: allowlistInspection(opts.inspection) } : {}),
    track: {
      canonicalUrl: publicUrl(track.canonicalUrl),
      trackId: track.trackId,
      title: f(track.title),
      description: f(track.description),
      uploader: f(track.uploader),
      uploaderUrl: publicUrlField(track.uploaderUrl),
      originalArtist: f(track.originalArtist),
      artworkUrl: publicUrlField(track.artworkUrl),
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
