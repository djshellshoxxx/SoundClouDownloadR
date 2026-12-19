# Verification and release qualification plan

**Current evidence (2026-12-19):** `npm run qa` passes **8/8 gates**: `typecheck`, `typecheck:core`, full Vitest suite (16 test files / 223 tests), production Vite `build`, `check:dist`, portable CLI smoke, `npm audit --audit-level=high` (0 vulnerabilities), and lockfile license SBOM (0 runtime dependencies, 85 locked permissive dev packages). Reference media verification runs against real `ffmpeg`, `ffprobe`, and `mediainfo` (installed in CI). Desktop (`1280x800`) and mobile (`375x812`) Chromium checks ran against the production build.

| ID | Status |
| --- | --- |
| T-URL-01..04 | Covered: `tests/url.test.ts` and seeded property/fuzz suite (`tests/fuzz.test.ts`) |
| T-META-01..04 | Covered: `tests/source.test.ts`, synthetic fixtures, and seeded fuzz non-leakage (`tests/fuzz.test.ts`) |
| T-DL-01, T-DL-02 | Covered: `tests/rights-quality.test.ts` and Chromium UI smoke (no direct-download CTA on non-downloadable tracks) |
| T-DL-03, T-DL-04 | Implemented and unit-tested (`tests/media-fetch.test.ts` + bounded 500 MiB stream abort stress test in `tests/stress.test.ts`); live browser CORS check against an external host remains unverified |
| T-FILE-01 | Verified against real `ffmpeg`, `ffprobe`, and `mediainfo` across 10 fixtures (`MP3` CBR/VBR/ID3v2.3, `FLAC` 24/96, `WAV` 16/24/float32, `M4A` faststart/normal/ALAC 96k) in `tests/reference-probe.test.ts` (installed in CI) |
| T-FILE-02 | Light stress tests passing (`tests/stress.test.ts`: 5,000 URLs, ~4.5 MiB HTML, 32 MiB WAV, 10k-frame MP3, 16 MiB FLAC, 16 MiB M4A, O(1) >200 MiB reject, 500 MiB virtual stream abort) |
| T-TAG-01, T-TAG-02 | Covered for `MP3`, `FLAC`, and non-fragmented `MP4/M4A` (`tests/tag.test.ts`, `tests/mp4-tag.test.ts`, `tests/reference-probe.test.ts`) with identical decoded PCM SHA-256 verified via `ffmpeg`; `WAV` and fragmented MP4 are unsupported by design (sidecar JSON) |
| T-PRIV-01 | Verified via CSP `default-src 'none'` + Chromium smoke (0 unexpected requests, 0 JS errors; note the automated browser tool surface cannot capture raw network logs directly) |
| T-UX-01 | Desktop (`1280x800`) and mobile (`375x812`) Chromium checks completed (`Skip to content`, labels, `role="status" aria-live="polite"`, 44 px controls, responsive `.table-wrap` & `<h1>` wrapping fix); manual screen-reader audit and non-Chromium browsers (Safari, Firefox, Edge, iOS, Android) remain unverified |
| T-DEPLOY-01 | Verified GitHub Pages deployment workflow (`https://djshellshoxxx.github.io/SoundClouDownloadR/`) |
| T-SEC-01 | Covered by parallel security/binary audit, regression tests, deterministic property/fuzz tests (`tests/fuzz.test.ts`), `check:dist`, `npm audit`, and SBOM check; no independent third-party audit performed |

**Release status: Verified for Chromium + Node CLI / Partial.** Non-Chromium browser matrix (Safari, Firefox, Edge, iOS, Android), live external CORS host check, manual screen-reader audit, and an independent third-party security audit remain pending.

## Test matrix

| ID | Level | Scenario | Pass condition |
| --- | --- | --- | --- |
| T-URL-01 | Unit | `?si=...&utm_source=...` | Tracking removed, path stable |
| T-URL-02 | Unit | `?secret_token=...&utm_medium=...` | Access token retained; tracking removed |
| T-URL-03 | Security | `soundcloud.com.attacker.tld`, `javascript:` | Rejected |
| T-URL-04 | Fuzz | malformed percent encodings, Unicode, huge inputs | Bounded parser, no crash |
| T-META-01 | Unit | imported sound with AAC 160/96 and ABR entry | Three advertised entries, no false download |
| T-META-02 | Security | imported HTML with scripts and viewer JWT | No script execution or token output |
| T-META-03 | Regression | missing/renamed hydration shape | Clear unrecognized format, not invented metadata |
| T-META-04 | Unit | artist != uploader | Preserve distinction |
| T-DL-01 | Integration | track has no native download | Do not show direct-download CTA |
| T-DL-02 | Integration | artist provides external file link | Safe inspect/open, link not mislabeled verified |
| T-DL-03 | Browser | host CORS denies media or metadata | Graceful fallback, no proxy or secret |
| T-DL-04 | Integration | browser-accessible authorized file | Save original bytes/hash |
| T-FILE-01 | Unit | MP3, AAC/M4A, FLAC, WAV fixtures | Correct container/codec and declared limits |
| T-FILE-02 | Stress | larger input near limit | No UI freeze, accurate progress/cancel |
| T-TAG-01 | Integration | title, URLs, description, cover art | Tagged output round-trips |
| T-TAG-02 | Regression | tag-only original preservation | No unnecessary audio re-encoding |
| T-PRIV-01 | Browser | metadata import and local file processing | No unexpected network exfiltration |
| T-UX-01 | Browser | keyboard/screen reader/mobile flows | Accessible errors and controls |
| T-DEPLOY-01 | E2E | GitHub Pages subpath reload | Static routes/assets load |
| T-SEC-01 | Audit | malicious links, binary file fuzz | Fail safely without script execution |

## Browser matrix

Chrome/Chromium, Microsoft Edge, Firefox, Safari desktop; current iOS Safari and Android Chromium. Record browser version, device RAM, fixture hashes, expected/actual behavior, CSP/CORS headers and network requests. Do not substitute Chromium-only testing for Safari.

## Test data policy

Use synthetic HTML snapshots and owned/permissively licensed audio samples in CI. Do not commit protected tracks, access tokens, copied private page sources, session cookies or original artwork without rights. Redact public logs and screenshots.

## Release gates

- URL normalization and token preservation pass unit + fuzz tests.
- No secret in Pages bundles; allowed API/CORS behavior backed by browser evidence.
- Download rights states correct: streamability never implies download.
- Metadata output contains only public allowlisted fields.
- Audio tag round-trip and source preservation verified where supported.
- No high/critical dependency findings without documented resolution.
- Mobile/desktop accessibility and functional browser matrix passes.
- GitHub Pages deployment validated with actual static base path.
- User-facing documentation distinguishes supported from proposed features.

Any failed core gate = **NO-GO**. A format or browser not verified must be marked unsupported or experimental, not claimed as complete.
