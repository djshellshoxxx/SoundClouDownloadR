/** Versioned track data model with per-field provenance (docs/SPECIFICATION.md §4). */

export type ValueSource = 'soundcloud-public' | 'imported-source' | 'local-file' | 'user-supplied';
/** verified: observed in a live browser. advertised: stated by page metadata. estimated: derived. unknown: not exposed. */
export type FieldStatus = 'verified' | 'advertised' | 'estimated' | 'unknown';

export interface Field<T> {
  value: T | null;
  source: ValueSource;
  status: FieldStatus;
}

export interface Stream {
  kind: 'stream';
  protocol: string;
  mime: string | null;
  preset: string | null;
  /** Derived from the MIME `codecs=` parameter only. HLS playlist MIME types are not codecs. */
  codec: string | null;
  /** Nominal bitrate parsed from the preset name. NOT a measurement. */
  bitrateKbps: number | null;
  bitrateBasis: 'preset-name' | null;
  quality: string | null;
  adaptive: boolean;
  /** SoundCloud marks 30-second previews as snipped. */
  snipped: boolean;
  /** Streams are never downloads. Always false. */
  downloadable: false;
}

export interface Download {
  kind: 'authorized-download';
  title: string;
  format?: string;
  source: 'official' | 'artist-provided';
  /** Where the USER goes to obtain the file. Never a media endpoint. Unverified until the user checks it. */
  destinationUrl: string;
  isLocallyFetchable: boolean | null;
}

export interface TrackRecord {
  schemaVersion: 1;
  canonicalUrl: string;
  trackId: string | null;
  title: Field<string>;
  description: Field<string>;
  /** The account that uploaded the track. Not necessarily the original artist. */
  uploader: Field<string>;
  uploaderUrl: Field<string>;
  originalArtist: Field<string>;
  artworkUrl: Field<string>;
  durationMs: Field<number>;
  genre: Field<string>;
  createdAt: Field<string>;
  license: Field<string>;
  /** The `downloadable` flag as advertised by the page. */
  downloadFlag: Field<boolean>;
  streams: Stream[];
  downloads: Download[];
}
