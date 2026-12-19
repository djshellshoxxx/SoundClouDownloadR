import type { Download, Stream, TrackRecord } from '../model/track';
import { resolveDirectLink, type ResolvedLink } from '../adapters/link-resolve';
import { isKnownShortenerHost, isSoundCloudHost } from '../url/normalize';

/** Metadata-time eligibility states (docs/SPECIFICATION.md §6). Runtime states are tracked by the UI. */
export type DownloadState = 'not-advertised' | 'link-offered' | 'requires-official-site';

export interface DownloadOption {
  title: string;
  source: Download['source'];
  destinationUrl: string;
  host: string;
  /** Always false: nothing here has been checked. */
  verified: false;
  opensExternalSite: true;
  warning: string;
  isShortener: boolean;
  canAttemptLocalFetch: boolean;
  /** Rewritten direct-file URL to fetch, or null. */
  fetchUrl: string | null;
  resolved: ResolvedLink | null;
}

export interface RightsReport {
  state: DownloadState;
  /** Streaming renditions: playback references only. */
  streams: Stream[];
  /** Official or artist-provided destinations the user opens themselves. */
  downloads: DownloadOption[];
  /**
   * Whether the app may offer a one-click "download audio" action. Metadata alone can never grant this:
   * streamable !== downloadable, and the app never reads stream endpoints.
   */
  directDownloadAvailable: false;
  messages: string[];
}

export function classifyOptions(track: TrackRecord): RightsReport {
  const downloads: DownloadOption[] = track.downloads.map((d) => {
    const host = hostOf(d.destinationUrl);
    const isShortener = host !== '' && isKnownShortenerHost(host);
    const eligible =
      d.source === 'artist-provided' && !isShortener && host !== '' && !isSoundCloudHost(host);
    const resolved = eligible ? resolveDirectLink(d.destinationUrl) : null;
    const canAttemptLocalFetch = resolved?.direct === true;
    const fetchUrl = resolved?.direct ? resolved.url : null;
    const warning = isShortener
      ? 'Shortened redirect link supplied by the uploader. Shorteners are never followed automatically. Verify the destination before opening or entering any details.'
      : d.source === 'official'
        ? 'Opens SoundCloud. Sign-in or other conditions may apply there. Availability is not verified here.'
        : 'Link supplied by the uploader. The destination is not verified. Check the address before entering any details.';
    return {
      title: d.title,
      source: d.source,
      destinationUrl: d.destinationUrl,
      host,
      verified: false,
      opensExternalSite: true,
      warning,
      isShortener,
      canAttemptLocalFetch,
      fetchUrl,
      resolved,
    };
  });

  let state: DownloadState = 'not-advertised';
  if (downloads.some((d) => d.source === 'official')) state = 'requires-official-site';
  else if (downloads.length > 0) state = 'link-offered';

  const messages: string[] = [];
  if (state === 'not-advertised') {
    messages.push('No download is offered for this track. The uploader has not enabled downloads, and no download link was found in the page.');
  }
  if (track.streams.length > 0) {
    messages.push('Streaming renditions are playback references. A stream is not a download, and streamable does not mean downloadable.');
  }
  return { state, streams: track.streams, downloads, directDownloadAvailable: false, messages };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}
