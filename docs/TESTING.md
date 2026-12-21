# Testing and acceptance

Unit tests and builds can verify URL handling, safe filenames and implementation details. They cannot establish that SoundCloud authorizes retrieval or that the deployed app saves playable audio.

Acceptance remains **blocked**. Once an authorized route is documented, verify a real authorized SoundCloud track in the deployed app: paste its URL, confirm automatic identification and retrieval, save the file, and confirm the file plays. Record retrieval failures as failures; metadata, streams, external links and mocks do not satisfy acceptance.

## Candidate checks

`npm ci` installs the locked development dependencies. `npm run qa` checks full TypeScript, the core without DOM libraries, the active test suite, production build, distribution CSP/secrets, dependency advisories and lockfile provenance/licenses. All seven checks passed locally on December 19, 2026 (Pacific time): four test files, 59 tests, zero reported dependency vulnerabilities and zero runtime dependencies. The retired CLI smoke and audio reference-tool installation were removed with that product's archival; its tests remain under `archive/legacy/tests/` without weakened assertions.

The focused UI tests control pending adapter results to check cancellation, duplicate submission and stale progress/files after edits. They do not retrieve or play audio. Retrieval tests confirm valid track URLs fail with `CAPABILITY_UNAVAILABLE` without network or progress events. Filename cases include Windows device prefixes, path characters and a UTF-8 byte limit that preserves the extension.

The distribution gate also rejected two deliberately permissive copies of the built CSP: an extra `https:` connect source and a mixed-case duplicate connect directive. The original built file was restored byte for byte. Independent review confirmed archived files are absent from active compiler inputs and the production bundle.

The published-origin observation in [OBJECTIVE-EVIDENCE.md](OBJECTIVE-EVIDENCE.md) concerns existing main, not this candidate. Cloud Chrome could not connect to the executor's loopback preview (`ERR_CONNECTION_REFUSED`), so candidate visual/mobile browser verification is unavailable. No candidate deployment, real authorized audio acquisition, playback or cross-browser qualification is claimed. Discretionary stress, fuzz and broad QA remain deferred.
