/** Versioned track model (docs/SPECIFICATION.md section 4). */
export type ValueSource = 'soundcloud-public' | 'imported-source' | 'local-file' | 'user-supplied';
export type FieldStatus = 'verified' | 'advertised' | 'estimated' | 'unknown';
export type Field<T> = { value: T | null; source: ValueSource; status: FieldStatus };

export type Stream = {
  kind: 'stream'; protocol: string; mime: string | null; preset: string | null;
  codec: string | null; bitrateKbps: number | null; quality: string | null;
  adaptive: boolean; downloadable: false;
};

export type Download = {
  kind: 'authorized-download'; title: string; format?: string;
  source: 'official' | 'artist-provided'; destinationUrl: string;
  isLocallyFetchable: boolean | null;
};

export type TrackRecord = {
  schemaVersion: 1;
  canonicalUrl: string | null;
  trackId?: string;
  title: Field<string>; description: Field<string>;
  uploader: Field<string>; uploaderUrl: Field<string>;
  artworkUrl: Field<string>; durationMs: Field<number>;
  genre: Field<string>; createdAt: Field<string>; license: Field<string>;
  streams: Stream[]; downloads: Download[];
  /** True only if the imported source says the owner enabled downloads. Not proof of bytes or rights. */
  downloadAdvertised: boolean | null;
};
