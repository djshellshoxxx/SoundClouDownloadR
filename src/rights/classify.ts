import type { Download, Stream, TrackRecord } from '../model/track';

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
  const downloads: DownloadOption[] = track.downloads.map((d) => ({
    title: d.title,
    source: d.source,
    destinationUrl: d.destinationUrl,
    host: hostOf(d.destinationUrl),
    verified: false,
    opensExternalSite: true,
    warning:
      d.source === 'official'
        ? 'Opens SoundCloud. Sign-in or other conditions may apply there. Availability is not verified here.'
        : 'Link supplied by the uploader. The destination is not verified. Check the address before entering any details.',
  }));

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
    return new URL(url).hostname;
  } catch {
    return '';
  }
}
