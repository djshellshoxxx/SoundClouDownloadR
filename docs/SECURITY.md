# Security and authorization

Automatic audio retrieval is not approved or verified. Research found that SoundCloud API terms prohibit offering download/offline listening and require API credentials to remain server-side. Keep secrets out of the static client. A server-side design alone does not establish permission to retrieve or distribute audio.

When an authorized retrieval path is established, preserve URL validation, origin restrictions, bounded response sizes, safe filenames, cancellation and clear failure handling. Never report metadata, a playback stream or an external link as a saved audio file. Do not expose private share tokens or credentials in logs or UI.
