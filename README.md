# SoundClouDownloadR

**SoundClouDownloadR** is a planned privacy-first, static-web application for discovering artist-authorized SoundCloud downloads, inspecting track and artist information, comparing advertised audio formats, and preserving metadata and artwork in audio files processed locally.

> **Project status: SPECIFICATION / NOT YET IMPLEMENTED.** This repository currently contains design documentation, not a functioning SoundCloud downloader. A URL alone does **not** guarantee that browser security rules or the SoundCloud API permit direct audio retrieval.

**Design goals:** GitHub Pages hosting · no application backend · no database · no tracking · browser-local processing · preserve source quality · mobile-accessible UI.

## What it will do

1. Accept a SoundCloud track URL and normalize it, removing analytics parameters such as `utm_*` or `si` while **preserving private-track access tokens and other functional parameters**.
2. Resolve track and artist information using explicitly permitted, browser-accessible metadata sources. When browser restrictions block automatic retrieval, provide a local page-source import fallback.
3. Display title, uploader, duration, artwork, description, genre, track link, artist link, publication date and other available fields with provenance and unknown-value handling.
4. Show all advertised streaming renditions, sorted within comparable categories by quality, **separately from artist-authorized downloadable files**. Do not label a stream as a downloadable original.
5. Open official SoundCloud or artist-provided download destinations. Process authorized files locally only when the browser can access their bytes.
6. Inspect locally accessible audio (codec, sample rate, channels, bitrate, container, duration, optional loudness/spectrum) and optionally embed description, artwork, source URLs and provenance into supported formats.
7. Export a track metadata JSON record even when no audio can be downloaded.

## Non-goals and limitations

- No circumvention of download controls, authentication, DRM, geoblocking, CAPTCHA, paywalls or browser origin security.
- No client secret embedded in browser JavaScript, unauthorized scraping service, public CORS proxy or server-side audio relay.
- No assumption that an advertised HLS streaming rendition grants permission to download or persist it.
- No claim that bitrate measures subjective sound quality; conversion to a lossless codec does not restore lost signal.
- A browser cannot reliably fetch arbitrary SoundCloud pages or third-party audio unless the remote host allows cross-origin access. An imported HTML source file enables **metadata inspection only** and does not create download permission.
- An authenticated SoundCloud API may require confidential server credentials. The application must not ship a secret in GitHub Pages. If no compliant browser-only integration exists, the automatic retrieval feature must remain unavailable, not simulated.

## Planned workflow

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

## Proposed interface

**Track input:** URL box, clean/copy URL, Analyze button, and clearly presented state (ready, loading, blocked by CORS, private, invalid, unsupported, rate limited).

**Track overview:** cover thumbnail, title, uploader/artist (distinguish roles), description, duration, publish date, genre, licensing, links to artist and track.

**Audio options:** quality-ranked streaming-reference table (not downloadable by implication), separate **Official download** and **Artist-provided download links** sections, file type, codec, bitrate, lossless/lossy, channels, sample rate, expected size (labeled estimate), original-versus-transcoded designation, verified/unknown indicators.

**Local processing:** drag-and-drop authorized audio, MediaInfo summary, artwork/tag preview, preserve-original checkbox (default on), export, progress/cancel and errors.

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

## Local development (planned)

Once the app scaffold is implemented:

```sh
npm ci
npm run dev
npm run test
npm run build
```

Phases 1–2 are implemented: static UI with URL normalization (`src/url/normalize.ts`), local page-source import and metadata JSON export (`src/source/import.ts`), Vitest tests and a GitHub Pages workflow. Rights classification, audio and tagging phases (3–6) are not yet implemented. No Pages URL is claimed until deployed.

## Engineering and contribution guidance

Read [SPECIFICATION.md](docs/SPECIFICATION.md) before implementation. Define the data model and tests before adding runtime API integrations. Version-pin packages, audit licensing and permissions, and record browser evidence for download feasibility. Never silently downgrade quality or mislabel stream URLs as downloadable files.

## Licensing and naming

Source repository: https://github.com/djshellshoxxx/SoundClouDownloadR

Code license: [MIT](LICENSE). SoundCloud and audio/cover content retain their respective owners' rights. This is an independent utility, not affiliated with or endorsed by SoundCloud. Do not use SoundCloud's marks to imply endorsement.
