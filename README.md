# SoundClouDownloadR

**SoundClouDownloadR** is a privacy-first, static-web application for discovering artist-authorized SoundCloud downloads, inspecting track and artist information, comparing advertised audio formats, and preserving metadata and artwork in audio files processed locally.

> **Project status: v0.1 IMPLEMENTED (Phases 1–7).** Track metadata uses SoundCloud's public oEmbed endpoint (browser and CLI), not yet verified against live SoundCloud from a browser. Verified for Chromium, the Node.js CLI, and GitHub Pages ([live site](https://djshellshoxxx.github.io/SoundClouDownloadR/)). Physical macOS/iOS/Android devices, non-Chromium browsers (Safari, Firefox, Edge), a live external CORS host check, a manual screen-reader audit, and an independent external security audit remain open (see [Testing](docs/TESTING.md)). This is **not** a stream ripper: it never saves audio from SoundCloud streams. A URL alone does **not** guarantee that browser security rules or the SoundCloud API permit direct audio retrieval.

**Design goals:** GitHub Pages hosting · no application backend · no database · no tracking · browser-local processing · preserve source quality · mobile-accessible UI.

## What it does

1. Accept a SoundCloud track URL and normalize it, removing analytics parameters such as `utm_*` or `si` while **preserving private-track access tokens and other functional parameters** (including scheme-less/bare-host handling and shortener rejection).
2. Resolve track and artist information via SoundCloud's public oEmbed endpoint (`src/adapters/oembed.ts`): title, uploader, artwork, description and track ID. When browser CORS blocks the request, provide a local page-source import fallback.
3. Display title, uploader, duration, artwork, description, genre, track link, artist link, publication date and other available fields with provenance and unknown-value handling.
4. Show all advertised streaming renditions, sorted within comparable categories by quality, **separately from artist-authorized downloadable files**. Do not label a stream as a downloadable original.
5. Open official SoundCloud or artist-provided download destinations. Download from a rights-holder file link the user pastes, after a consent confirmation (`src/adapters/link-resolve.ts`: Dropbox, Google Drive, archive.org, GitHub file links, direct audio URLs; landing pages open in a new tab). Never fetch SoundCloud or sndcdn audio. Also process locally imported authorized files.
6. Inspect locally accessible audio (`MP3`, `FLAC`, `WAV`, `MP4/M4A`), compute waveform signal diagnostics, and optionally embed tags, description, JPEG/PNG artwork, source URLs and provenance losslessly into supported formats.
7. Export a track metadata JSON record even when no audio can be downloaded.

## Non-goals and limitations

- No circumvention of download controls, authentication, DRM, geoblocking, CAPTCHA, paywalls or browser origin security.
- No client secret embedded in browser JavaScript, unauthorized scraping service, public CORS proxy or server-side audio relay.
- No assumption that an advertised HLS streaming rendition grants permission to download or persist it.
- No claim that bitrate measures subjective sound quality; conversion to a lossless codec does not restore lost signal.
- A browser cannot reliably fetch arbitrary SoundCloud pages or third-party audio unless the remote host allows cross-origin access. An imported HTML source file enables **metadata inspection only** and does not create download permission.
- An authenticated SoundCloud API may require confidential server credentials. The application must not ship a secret in GitHub Pages. If no compliant browser-only integration exists, the automatic retrieval feature must remain unavailable, not simulated.

## Implementation status

| Capability | Status |
| --- | --- |
| URL normalization (tracking stripped, private tokens kept, scheme-less/bare-host handling, shortener & hostile input rejection) | Implemented, unit + seeded fuzz tested |
| Inert page-source HTML parser (`__sc_hydration` scan skipping non-assignment occurrences/comments, depth/size limits, `/s-TOKEN` & viewer/auth/stream-URL stripping) and metadata JSON export | Implemented, tested with synthetic fixtures + fuzz |
| Automatic track metadata via SoundCloud oEmbed (`src/adapters/oembed.ts`: title, uploader, artwork, description, track ID); page-source import fallback when blocked | Implemented; live browser CORS check open |
| Stream vs download separation, quality grouping, and full 8-state eligibility state machine (`src/rights/state-machine.ts`) | Implemented |
| Official / artist-provided download links (open on the provider site) | Implemented |
| User-triggered authorized media fetch (`src/adapters/media-fetch.ts`: redirects blocked by default, allowlisted file-host redirects only via `allowRedirectHosts`, bounded stream read, shortener/SoundCloud/sndcdn host blocking, SHA-256 verification) | Implemented, unit + stress tested; live external CORS host check open |
| File-link download panel (step 4b: paste file link + consent; resolves direct-download form, fetches, validates audio, loads into tagging; Web Share on mobile) | Implemented; landing-page links open in a new tab |
| Local inspection: `MP3`, `FLAC`, `WAV`, `MP4/M4A` | Implemented; verified against `ffmpeg`, `ffprobe`, and `mediainfo` across 10 fixtures |
| Waveform signal diagnostics | Implemented: WAV PCM streaming in O(1) extra memory + opt-in Web Audio decode for non-WAV ≤ 50 MiB |
| Lossless tag + JPEG/PNG cover-art writing | Implemented: `MP3` (ID3v2.4 + plain ID3v2.3 carry-over), `FLAC` (Vorbis + `PICTURE`), non-fragmented `MP4/M4A` (iTunes atoms + `----` provenance + `stco`/`co64` offset shifting). `WAV` and fragmented MP4: sidecar JSON only |
| Opt-in lossy/lossless format conversion & artwork resizing | Not offered in v0.1 |
| Modular UI (`src/ui/*`), zero-DOM portable core (`src/core/index.ts`), and Node.js 22.15+ CLI (`src/cli/index.ts`) | Implemented; verified by `npm run typecheck:core` and CLI smoke |
| CSP, Pages workflow, `check:dist`, `npm run qa` (8/8 gates), live GitHub Pages deploy | Implemented and deployed at `https://djshellshoxxx.github.io/SoundClouDownloadR/` |
| Non-Chromium browser matrix (Firefox, Edge, Safari), physical macOS/iOS/Android devices, screen-reader audit, independent external security audit | **Open** |

### Where the page source fits (change request, 2026-12-17)

Track data comes from SoundCloud's public oEmbed endpoint, or from the HTML page you import when that request is blocked. From that page it takes public metadata and any download the **page itself advertises** (`downloadable: true` sends you to SoundCloud's own download; an uploader's purchase/free-download link is shown as an unverified external link). It does **not** pull audio out of the page's stream entries when a track is marked not downloadable, because that would bypass the uploader's download setting. See [Specification section 10](docs/SPECIFICATION.md).

## Workflow

```mermaid
flowchart TD
  A[Paste track URL] --> B[Validate and normalize URL]
  B --> C{Approved browser metadata access?}
  C -->|Yes| D[Fetch authorized metadata]
  C -->|No| E[Import page source locally]
  D --> F[Parse track and artist]
  E --> F
  F --> G[Classify streaming formats and download rights]
  G --> H[Show technical details and official source links]
  H --> I{Authorized and browser-accessible audio?}
  I -->|No| J[Export metadata / open official download]
  I -->|Yes| K[Inspect file locally]
  K --> L[Optional metadata and artwork tagging]
  L --> M[Save to device]
```

See [Architecture](docs/ARCHITECTURE.md), [Requirements](docs/SPECIFICATION.md), [Flows](docs/FLOWCHARTS.md), [Metadata](docs/METADATA.md), [Security](docs/SECURITY.md), and [Testing](docs/TESTING.md).

## Interface overview

**Track input:** URL box, clean/copy URL, Analyze button, and clearly presented state (ready, loading, blocked, private, invalid, unsupported, error).

**Track overview:** optional cover thumbnail (loaded only when requested), title, uploader/artist (distinguish roles), description, duration, publish date, genre, licensing, links to artist and track, and public metadata JSON export.

**Audio options:** quality-ranked streaming-reference table (not downloadable by implication), separate **Official download** and **Artist-provided download links** sections (including user-triggered CORS fetch attempt for eligible non-SoundCloud HTTPS links), file type, codec, bitrate, lossless/lossy, channels, sample rate, expected size (labeled estimate), original-versus-transcoded designation, verified/unknown indicators.

**Local processing:** drag-and-drop authorized audio, inspection summary and signal diagnostics, artwork/tag preview, preserve-original behavior (always writes a new copy), export, progress/cancel and errors.

**Privacy:** no server uploads, telemetry, cookies or sensitive request logging; browser-local working state by default.

## Development phases

| Phase | Target | Exit criteria |
| --- | --- | --- |
| 0 | Documentation and threat model | Specification, diagrams, QA matrix approved |
| 1 | Static UI + URL normalization | Valid track paths, safe parameter handling, keyboard and mobile tests |
| 2 | Imported-source parsing + metadata JSON | Malicious/malformed HTML handled safely; fixture-based extraction |
| 3 | Permitted browser metadata retrieval | CORS/API feasibility verified in real browsers; clear fallback on failure |
| 4 | Audio option and permission presentation | Streaming and downloads separated, no false downloadable states |
| 5 | Local audio inspection | Supported files analyzed; no upload; bounded CPU/memory |
| 6 | Tags, artwork and authorized file saving | Byte/format validation, no default re-encode; metadata round-trip |
| 7 | Security, compatibility, accessibility, release | Audited dependencies; browser QA; Pages deployment; documentation updated |

## Example input

```text
https://soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder?si=4393d3c2d0264e0f913b76528231b152&utm_source=clipboard&utm_medium=text&utm_campaign=social_sharing
```

Expected normalized output:

```text
https://soundcloud.com/wolfie_og/space-laces-cyber-step-x-paper-skies-new-and-louder
```

For this example, a captured page source advertised HLS AAC-LC presets at 160 kbps and 96 kbps and an adaptive entry; it marked the track as **not downloadable**. These are streaming advertisements, not download offers. See the fixture and evidence boundary in [Specification](docs/SPECIFICATION.md).

## Local development

Requires Node 22.15 or newer.

```sh
npm ci
npm run dev            # local dev server
npm run typecheck      # full TypeScript check
npm run typecheck:core # zero-DOM portable core & CLI check
npm test               # unit, integration, reference, fuzz, and stress tests (Vitest)
npm run build          # typecheck + production build into dist/
npm run check:dist     # release gate: no secrets, no inline code, CSP present
npm run qa             # full 8-gate QA/QC suite (types, core, tests, build, dist, CLI, audit, SBOM)
npm run cli -- normalize <url>
npm run cli -- parse <html-path> [--url <url>]
npm run cli -- inspect <audio-path>
npm run cli -- tag <audio-path> --out <out-path> [options]
npm run cli -- analyze <url>                                  # oEmbed metadata JSON
npm run cli -- fetch <file-url> --out <path> [--url <soundcloud-url>] [--max-mb N]
```

Production builds use the explicit base path `/SoundClouDownloadR/` (override with `VITE_BASE`). `.github/workflows/pages.yml` builds, checks and deploys to GitHub Pages from `main`: https://djshellshoxxx.github.io/SoundClouDownloadR/

Source layout: `src/url` (normalizer), `src/source` (page parser), `src/model`, `src/rights` (classifier + 8-state machine), `src/quality`, `src/export`, `src/io` (bounded stream read + SHA-256), `src/adapters` (oEmbed metadata, file-link resolver, authorized media fetch), `src/audio` (inspection, diagnostics, lossless tagging, worker), `src/ui` (modular panels), `src/core` (zero-DOM portable barrel), `src/cli` (Node.js CLI), `src/main.ts`.

## Engineering and contribution guidance

Read [SPECIFICATION.md](docs/SPECIFICATION.md) before implementation. Define the data model and tests before adding runtime API integrations. Version-pin packages, audit licensing and permissions, and record browser evidence for download feasibility. Never silently downgrade quality or mislabel stream URLs as downloadable files.

## Licensing and naming

Source repository: https://github.com/djshellshoxxx/SoundClouDownloadR

Code license: [MIT](LICENSE). SoundCloud and audio/cover content retain their respective owners' rights. This is an independent utility, not affiliated with or endorsed by SoundCloud. Do not use SoundCloud's marks to imply endorsement.
