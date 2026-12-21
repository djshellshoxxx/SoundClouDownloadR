# Product scope and acceptance

## Goal

Accept one SoundCloud track URL, identify its track automatically, retrieve audio through an authorized route, and save a playable audio file. Use a safe artist/title filename when available, show progress and cancellation, and explain failures clearly.

The active product does not support pasted HTML, metadata exports, stream-quality comparison, local audio inspection or tagging, or a standalone CLI. Historical implementations are retained under `archive/legacy/`.

## Current status

No approved automatic retrieval path has been established. Available research found that SoundCloud API terms prohibit offering download/offline listening and require API credentials to stay server-side. The static client cannot hold a server secret. No architecture change can be treated as approval to retrieve audio.

## Acceptance

Acceptance is **blocked**. It requires evidence from the deployed app that a real, authorized SoundCloud track URL resolves automatically and saves playable audio. A metadata record, playback stream, artist link, external file link, mock test or green build is not a successful download.
