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
| Description | COMM | ©cmt + `----:com.apple.iTunes:DESCRIPTION` | DESCRIPTION | Explicit map and readback |
| Artist source URL | WXXX / WOAR | `----:com.apple.iTunes:SOUNDCLOUD_ARTIST_URL` | SOUNDCLOUD_ARTIST_URL | May not render in all players |
| Track source URL | WXXX / WOAS | `----:com.apple.iTunes:SOUNDCLOUD_TRACK_URL` | SOUNDCLOUD_TRACK_URL | |
| Copyright | TCOP | cprt | COPYRIGHT | Preserve actual license |
| Cover art | APIC | covr | PICTURE block | Validate MIME/dimensions (readback checks MIME; FLAC also checks dimensions) |
| SoundCloud ID | TXXX | `----:com.apple.iTunes:SOUNDCLOUD_TRACK_ID` | SOUNDCLOUD_TRACK_ID | Provenance field |

**Implementation notes (v0.1):**
- `album` and `albumArtist` are supported in the core tagger (`src/audio/tag.ts`, `src/audio/mp4-tag.ts`) and CLI (`--album`, `--album-artist`), but are not yet exposed in the HTML UI tag checkboxes or extracted by the SoundCloud source parser.
- MP3 writes description to `COMM` (UTF-8, `eng`).
- On write verification, MP3 checks picture type `3` + MIME, FLAC checks picture type `3` + MIME + width/height dimensions, and MP4 checks `covr` MIME.
- Tag conventions and player compatibility vary; WAV and fragmented MP4 tagging are unsupported in v0.1 (sidecar JSON only).

## Metadata export schema

Export JSON wraps the record with `schemaVersion: 1`, `generator: 'SoundClouDownloadR'`, optional `inspectedAt` and `inspection` descriptors, `track`, and `rights`. Export only allowlisted public display fields, provenance, public source URLs (stripping `/s-TOKEN`, `secret_token`, and fragments), and format assertions. Never include entire imported HTML, session auth, cookies, JWT, private share secrets, signed media endpoints or personal viewer information.

## Format strategy

1. **Preserve source**: do not re-encode by default. Tag-only editing is implemented for `MP3` (ID3v2.4 with safe flag-free ID3v2.3 carry-over), `FLAC` (Vorbis comments + `PICTURE`), and non-fragmented `MP4/M4A` (iTunes atoms, `----` provenance, `stco`/`co64` offset shifting). `WAV` and fragmented MP4 offer a sidecar JSON instead.
2. **Opt-in conversion**: not offered in v0.1.
3. **Artwork**: prefer original authorized artwork available to the browser (loaded only when requested, validated to `*.sndcdn.com`). Artwork resizing is not offered in v0.1; images larger than 5 MiB or outside 1–4096 px are rejected. No external image proxy.
4. **Verification**: after writing, parse the generated output; compare codec/sample rate/channel count/duration and compressed audio frame payload byte-for-byte (verified against decoded PCM SHA-256 via `ffmpeg` in CI). Verify all requested tags and cover MIME (and dimensions for FLAC).
5. **No source overwrite**: save a new file to the user device and revoke object URLs.

## Audio quality representation

- **Codec:** distinguish PCM/FLAC/ALAC (lossless, subject to source) from MP3/AAC/Opus (lossy).
- **Bitrate:** show advertised nominal vs measured average and variable-bitrate indication separately.
- **Frequency/quality metrics:** waveform signal diagnostics (`src/audio/diagnostics.ts`) measure peak/RMS dBFS, crest factor, DC offset, clipped sample count (`|sample| >= 0.9999`), and 5-band Goertzel energy estimates (~40 Hz, 120 Hz, 1 kHz, 4 kHz, 10 kHz). LUFS loudness and full FFT spectrum analysis are not implemented. Diagnostics do not prove encoding history or subjective quality.
- **Sorting:** original lossless files first where legitimately offered; show comparative groups by format, then advertised bitrate; do not imply a low-quality WAV converted from MP3 is better than its source.
- **Size:** estimates exclude network and tag overhead; actual size only from inspected file.

## File naming

Default filename: `Artist - Title.ext`. Normalize forbidden path characters, trim whitespace, cap name length and avoid filename collisions where detectable; preserve Unicode if supported. If original artist unknown, prefer uploader and clearly label that fallback.
