# System architecture and component boundaries

**Architecture decision:** static GitHub Pages UI, no backend, DB or telemetry. All imported audio bytes remain on the user's device. Browser origin and provider API policies are hard boundaries.

## Component diagram

```mermaid
flowchart LR
  subgraph Browser["Browser / GitHub Pages"]
    UI[Accessible UI]
    URL[URL normalizer]
    SRC[Inert HTML/source parser]
    NET[Approved metadata adapter]
    MODEL[Versioned track model]
    RIGHTS[Rights & source classifier]
    QUALITY[Quality comparison]
    FILE[Local file loader]
    PROBE[Audio inspector worker]
    TAG[Metadata/tag writer]
    SAVE[Browser file save]
    UI --> URL
    URL --> NET
    UI --> SRC
    SRC --> MODEL
    NET --> MODEL
    MODEL --> RIGHTS
    MODEL --> QUALITY
    UI --> FILE
    FILE --> PROBE
    PROBE --> TAG
    MODEL --> TAG
    TAG --> SAVE
  end
  subgraph External["Third-party services (no application backend)"]
    SC[SoundCloud public site and permitted API]
    ART[Artist-authorized download hosts]
  end
  NET -. "Only if API/CORS permits" .-> SC
  RIGHTS -. "Explicit user open" .-> SC
  RIGHTS -. "Explicit user open" .-> ART
```

## Trust boundaries

```mermaid
flowchart TD
  A[Untrusted URL / pasted HTML / local file] --> B[Size + syntax + origin validation]
  B --> C[Strict schema & fields allowlist]
  C --> D[Display escaped text and safe links]
  D --> E{User explicitly authorizes save?}
  E -->|Yes| F[Local tag/format worker]
  E -->|No| G[No file mutation]
  F --> H[Download to user's device]
```

**Boundary 1 — remote sites:** never assume a SoundCloud page is fetchable due to its visibility to a human browser tab. CORS governs cross-origin scripts. Avoid proxies and private credentials.

**Boundary 2 — HTML/JSON:** user-imported pages can contain scripts, sensitive session material and malicious strings. Parse only permitted public fields, never execute or echo embedded tokens, and set Content Security Policy.

**Boundary 3 — media:** treat files as hostile binary inputs; use limited workers and validated tag writers. Metadata URLs are displayed as hyperlinks after origin/protocol validation.

**Boundary 4 — browser storage:** session-local state only unless user explicitly exports; no IndexedDB persistence by default. Blob URLs must be revoked after save.

## Implemented modules

| Module | Key exports | Responsibility |
| --- | --- | --- |
| `src/url/normalize.ts` | `normalizeTrackUrl`, `normalizeHostname`, `isSoundCloudHost`, `isSndcdnHost`, `isKnownShortenerHost`, `isPrivatePathSegment`, `isSecretQueryKey` | Validate host/path, upgrade `http:` for verified hosts, handle bare hosts, reject shorteners, strip known tracking fields while preserving private links |
| `src/source/import.ts` | `parseImportedSource`, `codecFromMime` | Safe, bounded, string-aware `__sc_hydration` extraction skipping non-assignment mentions/comments; strict allowlist; drops viewer/auth/stream URLs |
| `src/adapters/metadata.ts` | `resolveMetadata`, `METADATA_ADAPTER` | Explicit disabled state for automatic SoundCloud API/page metadata retrieval (spec §9) |
| `src/adapters/media-fetch.ts` | `fetchAuthorizedMedia`, `DEFAULT_MAX_MEDIA_BYTES`, `DEFAULT_MEDIA_TIMEOUT_MS` | User-triggered, credential-free, `redirect: 'error'` CORS fetch for artist-authorized non-SoundCloud, non-shortener HTTPS URLs with bounded reads and SHA-256 verification |
| `src/io/hash.ts` | `sha256Hex`, `toOwnedArrayBuffer` | Web Crypto SHA-256 hashing and exact owned `ArrayBuffer` slicing |
| `src/io/stream.ts` | `readResponseBytesBounded`, `cancelBodyQuietly` | Pre-checked and streaming byte-capped response body reader with abort support |
| `src/model/result.ts` | `Result`, `ok`, `fail` | Typed discriminated result helper |
| `src/model/track.ts` | `TrackRecord`, `Field`, `Stream`, `Download`, `ValueSource`, `FieldStatus` | Versioned track model with per-field provenance |
| `src/rights/classify.ts` | `classifyOptions`, `RightsReport`, `DownloadOption`, `DownloadState` | Separate streaming references, official SoundCloud downloads, and artist-provided external links |
| `src/rights/state-machine.ts` | `transitionEligibility`, `EligibilityState`, `EligibilityEvent`, `EligibilitySnapshot` | Pure 8-state download eligibility state machine |
| `src/quality/compare.ts` | `rankComparableFormats`, `estimateSizeMB`, `FormatGroup` | Explain comparisons; lossless/lossy grouping and decimal size estimate |
| `src/export/json.ts` | `exportMetadata`, `publicUrl`, `ExportInspection` | Allowlisted wrapped JSON export stripping `/s-TOKEN`, `secret_token`, and fragments |
| `src/audio/bytes.ts` | `u8`, `u16be`, `u16le`, `u32be`, `u32le`, `u64be`, `ascii`, `syncsafe`, `id3v2Length`, `rangesEqual`, `concat` | Bounds-checked binary helpers |
| `src/audio/mp4-box.ts` | `boxAt`, `children`, `child`, `be32`, `le32`, `Box` | ISO BMFF box walker for MP4/M4A inspection and tagging |
| `src/audio/probe.ts` | `inspectAudio`, `flacBlocks`, `MAX_AUDIO_BYTES`, `AudioReport`, `FlacBlock` | Browser-local container/codec inspection (`MP3`, `FLAC`, `WAV`, `MP4/M4A`) |
| `src/audio/tag.ts` | `writeTags`, `readId3v2`, `readFlacTags`, `readMp4Tags`, `TagMeta`, `TagReport`, `Artwork` | Lossless tag and JPEG/PNG cover-art writing for `MP3` (ID3v2.4 + plain ID3v2.3 carry-over), `FLAC` (Vorbis + `PICTURE`), and dispatch to `MP4/M4A` with payload verification |
| `src/audio/mp4-tag.ts` | `writeMp4Tags`, `readMp4Tags`, `MP4_ATOM_MAP`, `MP4_FREEFORM_MAP`, `ITUNES_MEAN` | Non-fragmented `MP4/M4A` iTunes atoms, `----` provenance atoms, `covr` artwork, and `stco`/`co64` offset shifting |
| `src/audio/diagnostics.ts` | `analyzeWavBytes`, `analyzePcmSamples`, `SignalDiagnostics`, `BandEnergyDb`, `DIAGNOSTICS_DISCLAIMER` | WAV PCM streaming diagnostics in O(1) extra memory and PCM sample analysis (peak/RMS dBFS, crest factor, DC offset, clipping, 5-band Goertzel energies) |
| `src/audio/image.ts` | `inspectImage`, `MAX_ARTWORK_BYTES`, `MAX_ARTWORK_DIMENSION`, `ImageInfo` | Header-only JPEG/PNG validation (MIME and dimension bounds; no pixel decode) |
| `src/audio/filename.ts` | `suggestFilename`, `sanitizeFilenameStem` | Safe `Artist - Title.ext` filename generation |
| `src/audio/meta.ts` | `buildTagMeta`, `ALL_TAGS_OFF`, `TagSelection` | Maps selected `TrackRecord` fields into `TagMeta` with uploader fallback notes |
| `src/audio/protocol.ts` | `WorkerRequest`, `WorkerResponse` | Typed message protocol between UI and audio worker |
| `src/audio/client.ts` | `AudioWorkerClient` | Promise-based worker wrapper with cancellation/termination |
| `src/audio/worker.ts` | (module worker entry) | Runs `inspectAudio`, `analyzeWavBytes`, and `writeTags` off the main thread |
| `src/ui/dom.ts` | `$`, `h`, `safeHttpsHref`, `externalLink`, `clear`, `saveBlob`, `formatBytes`, `formatDuration` | Safe text-only DOM helpers, HTTPS link guard, Blob save + URL revocation |
| `src/ui/status.ts` | `setStatus`, `StatusKind` | Accessible live-region status updates |
| `src/ui/url-panel.ts` | `initUrlPanel` | Track URL normalization input, copy, and private-token notice |
| `src/ui/source-panel.ts` | `initSourcePanel` | Page-source paste/file import and clearing |
| `src/ui/track-panel.ts` | `initTrackPanel` | Track overview rendering, opt-in artwork load, and JSON export |
| `src/ui/options-panel.ts` | `initOptionsPanel` | Streaming reference table, official/artist download links, and user-triggered CORS fetch |
| `src/ui/audio-panel.ts` | `initAudioPanel` | Drag-and-drop local audio UI, opt-in Web Audio decode (≤ 50 MiB), tag form, and sidecar export |
| `src/core/index.ts` | (barrel export) | Zero-DOM portable core safe for browsers, workers, Node.js, and CLIs (`npm run typecheck:core`) |
| `src/cli/index.ts` | (`npm run cli -- ...`) | Node.js 22.15+ CLI exposing `normalize`, `parse`, `inspect`, and `tag` over `src/core/index.ts` |

## Processing and export sequence

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Browser UI
  participant P as Parser/Adapter
  participant W as Audio Worker
  participant FS as Local File Save
  U->>UI: Paste track URL
  UI->>UI: Normalize & validate
  UI->>P: Resolve permitted metadata / imported HTML
  P-->>UI: TrackRecord + stream/download distinctions
  UI-->>U: Track info, links, format comparison
  alt Authorized media available locally or via CORS fetch
    U->>UI: Select authorized file (or trigger CORS fetch)
    UI->>W: Inspect audio, diagnostics, and proposed tags
    W-->>UI: Format report and preview
    U->>UI: Confirm save
    UI->>W: Write tags without re-encode if supported
    W-->>FS: Output Blob
    FS-->>U: Download file
  else Retrieval blocked or not authorized
    UI-->>U: Metadata export / official handoff
  end
```

## Build and deployment design

Vite + TypeScript (`es2022`), zero runtime dependencies, static assets served at `/SoundClouDownloadR/` on GitHub Pages (override with `VITE_BASE`). Reproducible lockfile, `npm run qa` 8-gate release check (`typecheck`, `typecheck:core`, `test`, `build`, `check:dist`, CLI smoke, `npm audit`, and lockfile license SBOM), and GitHub Actions workflows for CI and Pages deployment. The build is secret-free with a meta Content Security Policy injected at build time. The portable core (`src/core/index.ts`) has zero DOM globals and powers both the browser worker and the Node.js 22.15+ CLI. No service worker is installed in v0.1.
