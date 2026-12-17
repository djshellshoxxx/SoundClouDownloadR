# Verification and release qualification plan

**Current evidence (2026-12-17):** automated tests run with `npm test` (Vitest, Node). One Chromium smoke run drove the production build under its CSP. Nothing else has been run. Cases below not marked as covered remain **planned acceptance criteria**.

| ID | Status |
| --- | --- |
| T-URL-01..04 | Covered: `tests/url.test.ts` (incl. seeded fuzz) |
| T-META-01..04 | Covered: `tests/source.test.ts` (synthetic fixtures only) |
| T-DL-01, T-DL-02 | Covered at unit level: `tests/rights-quality.test.ts`, smoke run shows no download button |
| T-DL-03 | Not run. Metadata route is disabled; artwork fetch fallback not tested against a live host |
| T-DL-04 | Not implemented (the app does not fetch authorized audio) |
| T-FILE-01 | Partly: synthetic MP3/FLAC/WAV/M4A; not compared with MediaInfo or ffprobe |
| T-FILE-02 | Not run |
| T-TAG-01, T-TAG-02 | Covered for MP3 and FLAC (`tests/tag.test.ts`); WAV and M4A are unsupported by design |
| T-PRIV-01 | One Chromium run: zero non-local requests through import, inspect, tag and export |
| T-UX-01 | Not run (no keyboard, screen-reader or mobile audit; one 375 px layout screenshot only) |
| T-DEPLOY-01 | Smoke only: `vite preview` at `/SoundClouDownloadR/`. Not a real Pages deploy |
| T-SEC-01 | Partly: parser/probe fuzz in unit tests. No independent audit |

**Release decision: NO-GO.** Browser matrix, accessibility audit, MediaInfo comparison and a real Pages deploy are outstanding.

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
