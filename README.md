# SoundClouDownloadR

SoundClouDownloadR is intended to accept one SoundCloud track URL and save the corresponding playable audio when SoundCloud authorizes retrieval and the browser can access it. The current app does not establish an approved automatic retrieval path; a successful audio download has not been demonstrated.

## Current scope

- One SoundCloud track URL, automatic track identification and automatic retrieval of authorized audio.
- Save the playable audio file with a safe artist/title filename, progress, cancellation and clear errors.
- Keep the interface minimal and report retrieval limits honestly.

Metadata inspection, pasted HTML imports, metadata exports, quality comparisons, local audio inspection and tagging, and the standalone CLI are out of active scope. Their prior implementation is preserved under [`archive/legacy/`](archive/legacy/); shared URL, result and filename helpers remain active.

## Retrieval status

The available research found no approved automatic download route for this static client. SoundCloud API terms prohibit offering download/offline listening, and API credentials must remain server-side. A suitable authorized route has not been established. Do not treat track metadata, playback streams or external links as a downloaded audio file.

Acceptance is **blocked** until an authorized retrieval path is established and a real authorized track is saved as playable audio in the deployed app. Mocked tests and successful builds do not establish that outcome.

See [the specification](docs/SPECIFICATION.md), [security notes](docs/SECURITY.md) and [testing criteria](docs/TESTING.md).
