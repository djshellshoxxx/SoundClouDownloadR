# Architecture

The intended flow is SoundCloud URL input, automatic track identification, authorized audio retrieval, then saving the playable bytes with a safe filename. The current static client has not established an approved route from URL to audio bytes. Metadata or a playback stream cannot substitute for that route.

The active shared core is deliberately small: SoundCloud URL normalization, result types and safe filename generation. Prior import, metadata, quality, inspection, tagging, export, rights UI and CLI modules are preserved under `archive/legacy/`. Browser, adapters and deployment constraints must be resolved before an automatic retrieval architecture can be accepted; see [RETRIEVAL.md](RETRIEVAL.md) and the proposed (unactivated) [OAUTH-BACKEND-DESIGN.md](OAUTH-BACKEND-DESIGN.md).
