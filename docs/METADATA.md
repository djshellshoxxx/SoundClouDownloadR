# Metadata and audio preservation specification

## Metadata mapping

| Concept | MP3/ID3 typical field | MP4/M4A | FLAC Vorbis comments | Notes |
| --- | --- | --- | --- | --- |
| Title | TIT2 | ©nam | TITLE | Preserve Unicode |
| Artist | TPE1 | ©ART | ARTIST | Do not confuse uploader with original artist |
| Album artist | TPE2 | aART | ALBUMARTIST | Only when known |
| Album | TALB | ©alb | ALBUM | Only when known |
| Genre | TCON | ©gen | GENRE | |
| Date | TDRC | ©day | DATE | Publication date is not automatically recording date |
| Description | COMM / TXXX | ©cmt or custom | DESCRIPTION | Explicit map and readback |
| Artist source URL | WOAR / WXXX | Custom atom | Custom URL field | May not render in all players |
| Track source URL | WOAS / WXXX | Custom atom | Custom URL field | |
| Copyright | TCOP | cprt | COPYRIGHT | Preserve actual license |
| Cover art | APIC | covr | PICTURE block | Validate MIME/dimensions |
| SoundCloud ID | TXXX | Custom atom | SOUNDCLOUD_TRACK_ID | Provenance field |

**Caution:** tag conventions and player compatibility vary; inspect output round trips across players. MP4 custom metadata atoms need separate verification. WAV metadata/cover support is inconsistent and must not be promised universally.

## Metadata export schema

Export JSON `schemaVersion: 1` with display fields, provenance, source URL, only publicly relevant artist data and format assertions. Never include entire imported HTML, session auth, cookies, JWT, private share secrets, signed media endpoints or personal viewer information. Optionally include timestamps of local inspection, tagged file hash, and original/processed media descriptors.

## Format strategy

1. **Preserve source**: do not re-encode by default. Use tag-only editing where container permits, otherwise offer a sidecar JSON.
2. **Opt-in conversion**: explicit target codec, quality warning, estimated output size, high-memory warning, cancellation support.
3. **Artwork**: prefer original authorized artwork available to browser; resize if required and explain that resize affects image quality, not audio. No external image proxy.
4. **Verification**: after writing, parse the generated output; compare codec/sample rate/channel count/duration and, when possible, compressed frame payload/hash. Verify all requested tags and cover MIME, dimensions.
5. **No source overwrite**: save a new file to the user device and revoke object URLs.

## Audio quality representation

- **Codec:** distinguish PCM/FLAC/ALAC (lossless, subject to source) from MP3/AAC/Opus (lossy).
- **Bitrate:** show advertised nominal vs measured average and variable-bitrate indication separately.
- **Frequency/quality metrics:** spectrum, loudness, peaks and clipping are diagnostics, not proof of encoding history or subjective quality.
- **Sorting:** original lossless files first where legitimately offered; show comparative groups by format, then advertised bitrate; do not imply a low-quality WAV converted from MP3 is better than its source.
- **Size:** estimates exclude network and tag overhead; actual size only from inspected file.

## File naming

Default filename: `Artist - Title.ext`. Normalize forbidden path characters, trim whitespace, cap name length and avoid filename collisions where detectable; preserve Unicode if supported. If original artist unknown, prefer uploader and clearly label that fallback.
