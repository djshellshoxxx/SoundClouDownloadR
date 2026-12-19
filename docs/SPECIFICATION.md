# Product and technical specification

**Status:** Implemented (v0.1). Core functionality, reference probe/tag verification (`ffmpeg`/`ffprobe`/`mediainfo`), Chromium desktop/mobile smoke checks, Node.js CLI, and GitHub Pages deployment are verified. Non-Chromium browsers (Safari, Firefox, Edge), physical mobile hardware, live external CORS host checks, a manual screen-reader audit, and an independent external security audit remain unverified (see [Testing](TESTING.md)).

## 1. Product definition

A static, browser-local utility to inspect SoundCloud track metadata, expose *authorized* download routes and analyze/tag already accessible audio. Inputs: track URL, optionally imported page HTML, optionally user-provided audio. Outputs: normalized canonical URL, sourced metadata JSON, quality tables, links to official destinations, and optional tagged local audio.

### Acceptance vocabulary

- **Verified:** observed in live browser and recorded with evidence.
- **Advertised:** a field in page metadata, not proof that bytes or rights exist.
- **Estimated:** derived mathematically; never present as a verified file property.
- **Unknown:** not exposed or measurable.
- **Blocked:** browser/API/rights prevents the operation.

## 2. Functional requirements

| ID | Priority | Requirement | Acceptance |
| --- | --- | --- | --- |
| URL-01 | P0 | Accept HTTPS SoundCloud track URLs, leading/trailing whitespace and `view-source:` prefix | Normalize deterministically without network |
| URL-02 | P0 | Remove known tracking params (`si`, `utm_*`, `fbclid`, `gclid`) | Exact tests; preserve all unrecognized/functional params |
| URL-03 | P0 | Block credentials, lookalike hosts, javascript/data URLs, embedded secrets in logs | Security cases pass |
| META-01 | P0 | Parse available track fields from imported source, never execute HTML | Synthetic hostile fixtures pass |
| META-02 | P0 | Mark missing/uncertain values explicitly; preserve source provenance | No fabricated values |
| META-03 | P1 | Fetch remotely only through documented, permitted browser-capable routes | Verified cross-origin browser evidence |
| META-04 | P0 | Display artist profile link, uploader distinction, description and artwork | Link validation and missing-field tests |
| AUD-01 | P0 | Enumerate advertised transcodings: preset, protocol, MIME, quality, codec, bitrate when available | Example fixtures and unknown cases pass |
| AUD-02 | P0 | Separate streaming renditions from downloadable originals/artist-provided links | No streaming rendition shown as download without independent authorization |
| AUD-03 | P1 | Sort comparable quality entries lossless first, then measured/advertised codec characteristics | Never infer universal codec equivalence from bitrates alone |
| AUD-04 | P0 | Explicitly distinguish inferred bitrate from verified average | Clear labels and deterministic sorting |
| DL-01 | P0 | Display official artist/SoundCloud download links only when supported by metadata | Appropriate external destination, no bypass |
| DL-02 | P1 | Process authorized CORS-accessible media entirely locally | Save file and verify hash; handle CORS gracefully |
| FILE-01 | P1 | Inspect imported audio's codec, container, duration, sample rate, channels, bit rate | Compare against reference probes |
| FILE-02 | P1 | Preserve input audio without lossy re-encoding by default | Decoded-frame/stream equivalence or codec-copy verification |
| TAG-01 | P1 | Write supported tags/links and embedded artwork into selected containers | Round-trip readback and cover art tests |
| TAG-02 | P1 | Distinguish original artist from uploader in output | No incorrect author attribution |
| UX-01 | P0 | Responsive accessible interface, keyboard control, meaningful errors | WCAG 2.2 AA-target audit; mobile checks |
| PRIV-01 | P0 | No analytics, server processing, remote logging or sensitive storage | Network inspections and privacy tests |
| EXP-01 | P0 | Export machine-readable metadata JSON with provenance | Stable, versioned JSON schema |

## 3. URL normalization contract

Use WHATWG `URL` parser; require `https:` (optionally upgrade `http:` when host is verified); lowercase/normalize supported hostnames `soundcloud.com`, `www.soundcloud.com`, `m.soundcloud.com`; reject spoofed suffixes. Allow recognized track URL path `/artist/slug` (and preserve further segments only when a recognized supported route). Reject unrelated artist home, playlists, and short-link redirect domains until explicit support is implemented. Strip URL fragment; strip **only** known tracking parameters. Preserve `secret_token`, private share tokens, and unknown parameters. Do not send normalized URLs to third parties. Prevent path traversal or malformed Unicode attacks; bound input length.

**Critical edge case:** stripping *all* query parameters can invalidate private track links. A parameter may be necessary for authorized access; privacy/tracking policy cannot override function blindly.

## 4. Metadata extraction

Parse the documented shape available in a user-imported snapshot (`window.__sc_hydration`) as **untrusted text** using a bounded parser, not `eval`, `Function`, runtime script insertion, or execution of external code. Never render raw HTML. Prefer inert DOMParser only where suitable plus carefully bounded extraction of JSON data. Require strict schema and size limits, include failure states for version changes, and drop sensitive viewer `meUser`, authentication/authorization, location, email, JWT and feature flags. Output only track/artist public fields the user requested.

Implemented model (`src/model/track.ts`) and wrapped export JSON schema (`src/export/json.ts`):
```ts
type ValueSource = 'soundcloud-public' | 'imported-source' | 'local-file' | 'user-supplied';
type FieldStatus = 'verified' | 'advertised' | 'estimated' | 'unknown';
type Field<T> = { value: T | null; source: ValueSource; status: FieldStatus };
type Stream = {
  kind: 'stream'; protocol: string; mime: string | null;
  preset: string | null; codec: string | null; bitrateKbps: number | null;
  bitrateBasis: 'preset-name' | null; quality: string | null;
  adaptive: boolean; snipped: boolean; downloadable: false;
};
type Download = {
  kind: 'authorized-download'; title: string; format?: string;
  source: 'official'|'artist-provided'; destinationUrl: string;
  isLocallyFetchable: boolean | null;
};
type TrackRecord = {
  schemaVersion: 1;
  canonicalUrl: string;
  trackId: string | null;
  title: Field<string>; description: Field<string>;
  uploader: Field<string>; uploaderUrl: Field<string>;
  originalArtist: Field<string>; artworkUrl: Field<string>;
  durationMs: Field<number>; genre: Field<string>;
  createdAt: Field<string>; license: Field<string>;
  downloadFlag: Field<boolean>;
  streams: Stream[]; downloads: Download[];
};
type ExportEnvelope = {
  schemaVersion: 1;
  generator: 'SoundClouDownloadR';
  inspectedAt?: string;
  inspection?: {
    sha256?: string; container?: string; codec?: string;
    lossless?: boolean; sampleRateHz?: number | null;
    channels?: number | null; durationSec?: number | null;
  };
  track: Omit<TrackRecord, 'schemaVersion'>;
  rights: {
    state: 'not-advertised' | 'link-offered' | 'requires-official-site';
    directDownloadAvailable: false;
    note: string;
  };
};
```

Do not store transient signed stream URLs, `/s-TOKEN` private path segments, `secret_token` query parameters, URL fragments, or authorization tokens in exported JSON.

## 5. Audio claims

Recognize `mp4a.40.2` as AAC-LC. Treat HLS MIME `audio/mpegurl` as a playlist indicator, **not a codec**. `aac_160k` and `aac_96k` are advertised preset nominal bitrates, not measurements of exact instantaneous or average bitrate. `abr_sq` is an adaptive entry; its actual selected segment representation cannot be proven from the page alone. MP4 audio may use `.m4a` or fragmented MP4 segments; file extension is only known after inspection. Lossiness is a property of codec/source, not a reliable single 'percentage of loss'. Quality comparison within formats is contextual.

File-size estimate: `durationSeconds * bitrateKbps / 8 / 1000` MB (decimal); exclude overhead, artwork and tags, note VBR variance.

**Captured example:** `soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder` was observed in a user-supplied page snapshot to advertise `aac_160k`, `aac_96k` (both HLS `audio/mp4; codecs="mp4a.40.2"`) and `abr_sq` (HLS `audio/mpegurl`); `downloadable: false`; approximately 105.973 s. This is a *historical snapshot*, not guaranteed current live availability.

## 6. Authorized download eligibility

State machine (`src/rights/state-machine.ts`):
- `not-advertised`: no authorized download found;
- `link-offered`: official or explicitly artist-offered destination;
- `requires-official-site`: access/payment/login must happen on provider site;
- `browser-accessible`: source permits fetch from static app origin;
- `blocked`: CORS/rights/network/format/inspection failure;
- `local-file-ready`: user imported authorized media;
- `ready-to-save`: audio inspection succeeded and the file is ready to save;
- `saved`: output file saved.

The app must never infer authorization from `streamable: true`, decode authorization tokens from pasted sources or manufacture downloadable endpoints. External artist links are unverified until checked; display destination and possible risk prominently. Do not follow shorteners automatically.

## 7. Local processing

Use a Worker for metadata and audio processing. Limit file sizes, memory, artwork dimensions and duration; supply progress and AbortController cancellation. Prefer lossless container/tag edits or stream copy over audio re-encoding, and make conversion an explicit opt-in with an irreversible-loss warning. Metadata must not change the source file unless user chooses a new saved file. Avoid downloading a codec runtime until needed.

## 8. Performance and accessibility

Targets (to validate on representative devices): interaction under 100 ms for short inputs; metadata parsing of a 5 MB fixture under 2 seconds on desktop; no UI thread blocking > 50 ms for large media; keyboard and screen-reader operability; respectful reduced-motion; high contrast; mobile touch targets. These are proposed thresholds, not benchmark results.

## 9. Required research gates before coding an automatic downloader

1. Verify published SoundCloud API access and terms for intended end-user product.
2. Verify real Chrome/Firefox/Safari/Edge CORS behavior with public and private links, without secret exposure.
3. Verify whether an authorized download endpoint explicitly supports direct browser saves.
4. If not, preserve metadata-only and official-site handoff: **do not invent a workaround that breaches the security boundary**.
5. Revisit functionality after any SoundCloud API change; version and timestamp evidence.

## 10. Change log

### 2026-12-17: use the HTML page instead of the API

**Request:** if the API does not allow downloading the track in the URL, do not use the API; download the track from the HTML page.

**What was built**

- No SoundCloud API is used at all (no key, no client credential). Metadata comes from the imported HTML page.
- From that page the app reads public metadata and download offers the page itself advertises: `downloadable: true` links to the official SoundCloud download, and `purchase_url` is shown as an unverified artist-provided link.

**What was not built, and why:** saving audio from the page's stream entries (`media.transcodings`) for a track the page marks `downloadable: false`. Those entries are playback renditions. Saving them would bypass the uploader's download setting, which section 6, the README non-goals and SECURITY.md rule out. The parser never reads stream endpoint URLs or `track_authorization`, and `tests/source.test.ts` asserts it. Moving this boundary would be a deliberate product and legal decision, not a code change to slip in.

### 2026-12-19: v0.1 implementation additions

Subsequent additions completing v0.1:

- Lossless non-fragmented `MP4/M4A` tagging (`src/audio/mp4-tag.ts`: iTunes atoms, `----` provenance, `covr` artwork, `stco`/`co64` offset shifting) alongside `MP3` (ID3v2.4 + safe ID3v2.3 carry-over) and `FLAC` (Vorbis + `PICTURE`).
- Waveform signal diagnostics (`src/audio/diagnostics.ts`: WAV PCM streaming in O(1) extra memory + opt-in Web Audio decode for non-WAV ≤ 50 MiB).
- User-triggered, artist-authorized CORS fetch (`DL-02`, `src/adapters/media-fetch.ts`) restricted to non-SoundCloud, non-shortener HTTPS hosts with `redirect: 'error'`, bounded streaming reads, and SHA-256 verification.
- Modular UI (`src/ui/*`), zero-DOM portable core barrel (`src/core/index.ts`), Node.js 22.15+ CLI (`src/cli/index.ts`), and the 8-gate `npm run qa` verification pipeline.

See [Architecture](ARCHITECTURE.md), [Flows](FLOWCHARTS.md), [Security](SECURITY.md), [Testing](TESTING.md).
