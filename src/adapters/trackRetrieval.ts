import { normalizeTrackUrl, type NormalizedTrackUrl } from '../url/normalize';

type TrackRetrievalErrorCode = 'INVALID_TRACK_URL' | 'CAPABILITY_UNAVAILABLE';

export class TrackRetrievalError extends Error {
  readonly code: TrackRetrievalErrorCode;
  readonly track: NormalizedTrackUrl | undefined;

  constructor(code: TrackRetrievalErrorCode, message: string, track?: NormalizedTrackUrl) {
    super(message);
    this.name = 'TrackRetrievalError';
    this.code = code;
    this.track = track;
  }
}

interface TrackRetrievalOptions {
  signal?: AbortSignal;
  onProgress?: (progress: { loaded: number; total?: number }) => void;
}

/** The static deployment has no verified, permitted original-file retrieval route. */
export async function retrieveAuthorizedTrack(
  url: string,
  { signal }: TrackRetrievalOptions = {},
): Promise<{ file: File }> {
  if (signal?.aborted) {
    throw new DOMException('Download canceled.', 'AbortError');
  }

  const track = normalizeTrackUrl(url);
  if (!track.ok) {
    throw new TrackRetrievalError('INVALID_TRACK_URL', track.message);
  }

  throw new TrackRetrievalError(
    'CAPABILITY_UNAVAILABLE',
    'Automatic downloads are unavailable. Open the track on SoundCloud to check whether the uploader offers a download.',
    track.value,
  );
}
