# Testing and acceptance

Unit tests and builds can verify URL handling, safe filenames and implementation details. They cannot establish that SoundCloud authorizes retrieval or that the deployed app saves playable audio.

Acceptance remains **blocked**. Once an authorized route is documented, verify a real authorized SoundCloud track in the deployed app: paste its URL, confirm automatic identification and retrieval, save the file, and confirm the file plays. Record retrieval failures as failures; metadata, streams, external links and mocks do not satisfy acceptance.

## Candidate checks

`npm ci` installs the locked development dependencies. `npm run qa` checks full TypeScript, the core without DOM libraries, the active test suite, production build, distribution CSP/secrets, dependency advisories and lockfile provenance/licenses. All seven checks passed locally on December 19, 2026 (Pacific time): four test files, 59 tests, zero reported dependency vulnerabilities and zero runtime dependencies. The retired CLI smoke and audio reference-tool installation were removed with that product's archival; its tests remain under `archive/legacy/tests/` without weakened assertions.

The focused UI tests control pending adapter results to check cancellation (button click, `Escape` key, and URL edit), duplicate submission, rapid submit/cancel/edit stress cycles, `aria-busy` state, stale progress/files, and the safe canonical **Open track on SoundCloud** fallback link (including non-exposure of private share tokens and `href` cleanup). They do not retrieve or play audio. Retrieval tests confirm valid track URLs fail with `CAPABILITY_UNAVAILABLE` (returning canonical normalized metadata only) without network or progress events. Filename cases and deterministic fuzz/stress suites (`tests/fuzz-stress.test.ts`) exercise 5,000+ URL normalization cases, 3,000+ filename sanitization cases (Windows device prefixes, path characters, bidi/surrogate inputs, and UTF-8 byte limits), and 1,000+ `safeHttpsHref`/`safeSoundCloudHref` link-guard cases.

The distribution gate also rejected two deliberately permissive copies of the built CSP: an extra `https:` connect source and a mixed-case duplicate connect directive. The original built file was restored byte for byte. Independent review confirmed archived files are absent from active compiler inputs and the production bundle.

On December 21, 2026 (Pacific time), the deployed GitHub Pages build for `3d0d885` was verified in Chromium at desktop (`1280×800`) and mobile (`375×812`) viewports (see [OBJECTIVE-EVIDENCE.md](OBJECTIVE-EVIDENCE.md)), confirming HTTP 200 load, zero console errors, strict `connect-src 'none'` CSP, legacy v0.1 panel removal, invalid-URL rejection, explicit unavailable refusal, and clean responsive layout with no horizontal overflow. Real authorized audio acquisition, playback, non-Chromium browsers, and physical mobile devices remain unverified, and acceptance remains **blocked**.
