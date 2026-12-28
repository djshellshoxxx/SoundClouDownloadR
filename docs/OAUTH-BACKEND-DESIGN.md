# First-Party Confidential OAuth Backend Design (Proposed)

**Status: Design only — not implemented, not deployed, not approved for activation.**

This document specifies the minimum first-party backend service outlined in [RETRIEVAL.md](RETRIEVAL.md#architecture-decision) so SoundClouDownloadR can support authorized SoundCloud track downloads if and only if all provider and owner gates below are satisfied.

## 1. Prerequisites and Hard Gates

No backend code, OAuth credentials, or CSP relaxation may be activated until all three gates are met and recorded:

1. **Provider written authorization:** Written confirmation from SoundCloud explicitly permitting this registered application to initiate original-file saving/downloading of uploader-authorized tracks (superseding the prohibition in standard [API Terms of Use — Caching and Downloading](https://developers.soundcloud.com/docs/api/terms-of-use#caching)).
2. **Verified direct delivery contract:** Verification against a live authorized account and uploader-enabled track that SoundCloud's approved download endpoint returns a single-track media URL that the browser can fetch directly with CORS (or a documented redirect/delivery mechanism compatible with bounded client validation). If the provider cannot deliver original audio directly to the browser, this design is insufficient and requires a separate architecture and legal review.
3. **Owner operational approval:** Explicit repository owner sign-off on hosting provider, monthly operational cost, secret custody/rotation, rate limits, and zero-retention privacy policy.

## 2. Explicit Non-Goals and Forbidden Patterns

- **No media proxying or caching:** The backend never fetches, buffers, transcodes, stores, or streams audio bytes on behalf of users. Audio bytes travel directly from SoundCloud's verified media host to the user's browser.
- **No general URL fetcher:** The backend only accepts canonical SoundCloud track URLs validated by the shared zero-DOM [`normalizeTrackUrl`](../src/url/normalize.ts) contract. Arbitrary URLs, custom ports, embedded credentials, playlists, and link shorteners are rejected before any outbound request.
- **No playback-stream ripping or undocumented APIs:** Scraping `soundcloud.com` HTML, extracting `client_id` values from web bundles, calling undocumented `api-v2.soundcloud.com` endpoints, or capturing non-downloadable playback transcodes/HLS streams is explicitly out of scope and prohibited.
- **No client-side secrets or provider tokens:** `SOUNDCLOUD_CLIENT_ID` (if restricted), `SOUNDCLOUD_CLIENT_SECRET`, OAuth authorization codes, access tokens, and refresh tokens never enter the GitHub Pages bundle, `localStorage`, `sessionStorage`, or browser-readable cookies.

## 3. Architecture Overview

The static frontend remains hosted on GitHub Pages (`https://djshellshoxxx.github.io/SoundClouDownloadR/`). The first-party backend runs on a dedicated HTTPS origin (for example `https://auth.example.com`) and handles only two responsibilities:

1. Confidential OAuth 2.1 + PKCE token exchange and short-lived session lifecycle.
2. Single-track authorized download resolution using the signed-in listener's server-held SoundCloud token.

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Pages as Static App (GitHub Pages)
  participant BFF as First-Party OAuth Service
  participant SC_Auth as SoundCloud OAuth / API
  participant SC_Media as SoundCloud Media Host (Verified Origin)

  User->>Pages: Click "Sign in with SoundCloud"
  Pages->>BFF: Top-level navigation GET /auth/login
  BFF->>BFF: Generate state + PKCE verifier/challenge; set HttpOnly state cookie
  BFF-->>User: 302 Redirect to SoundCloud Authorize (code_challenge, state)
  User->>SC_Auth: Authenticate & approve scope
  SC_Auth-->>BFF: 302 Redirect GET /auth/callback?code=...&state=...
  BFF->>BFF: Verify state & consume one-time cookie
  BFF->>SC_Auth: POST /oauth2/token (code, code_verifier, client_secret)
  SC_Auth-->>BFF: access_token, refresh_token, expires_in
  BFF->>BFF: Store encrypted tokens server-side (short TTL); set HttpOnly session cookie
  BFF-->>Pages: 302 Redirect back to /SoundClouDownloadR/

  User->>Pages: Paste SoundCloud track URL & click Download
  Pages->>Pages: Local normalizeTrackUrl(input)
  Pages->>BFF: POST /api/v1/tracks/resolve-download { trackUrl } (credentials: include)
  BFF->>BFF: Verify Origin, CSRF header, rate limit, normalizeTrackUrl(trackUrl)
  BFF->>SC_Auth: GET /resolve + provider-approved download endpoint (Bearer token)
  SC_Auth-->>BFF: Track metadata + verified downloadability + single-track downloadUrl
  BFF->>BFF: Validate downloadable === true & downloadUrl host allowlist
  BFF-->>Pages: 200 { trackId, artist, uploader, title, ext, downloadUrl, expiresAt }

  Pages->>SC_Media: Direct browser GET downloadUrl (AbortSignal, bounded bytes, progress)
  SC_Media-->>Pages: Original audio bytes (CORS allowed)
  Pages->>Pages: Verify non-empty bytes, sanitize filename, trigger saveBlob()
```

## 4. Service Endpoints and Contracts

### 4.1 Authentication Endpoints

| Endpoint | Method | Purpose | Security Controls |
| --- | --- | --- | --- |
| `/auth/login` | `GET` | Starts OAuth 2.1 + PKCE (S256) flow. | Sets `__Host-oauth-state` (`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300`) storing encrypted `{ state, codeVerifier, nonce }`. |
| `/auth/callback` | `GET` | Validates `state`, exchanges `code` + `code_verifier` + `client_secret` with SoundCloud, creates short-lived session. | Constant-time `state` verification; single-use cookie immediately cleared; redirects only to fixed configured Pages URL (never open `redirect_uri`). |
| `/auth/session` | `GET` | Reports `{ authenticated: boolean, expiresAt?: string }` so the static UI can show Sign-in vs. Download state. | Exact `Origin` check; `Cache-Control: no-store`; never returns tokens or PII. |
| `/auth/logout` | `POST` | Deletes server-side token record and clears session cookie. | Exact `Origin` check + required custom header (`X-Requested-With: SoundClouDownloadR`) to block cross-site CSRF. |

### 4.2 Authorized Track Resolution Endpoint

`POST /api/v1/tracks/resolve-download`

- **Required request headers:**
  - `Origin: https://djshellshoxxx.github.io` (exact allowlist match)
  - `Content-Type: application/json`
  - `X-Requested-With: SoundClouDownloadR` (forces CORS preflight, mitigating simple-request CSRF)
  - Session cookie (`__Host-scdr-session`, `HttpOnly; Secure; SameSite=None; Path=/`)
- **Request body (max 4 KiB):**
  ```json
  {
    "trackUrl": "https://soundcloud.com/artist/track"
  }
  ```
- **Server validation steps:**
  1. Verify active session and non-expired SoundCloud access token (refresh server-side only if within refresh window; otherwise return `401 UNAUTHENTICATED`).
  2. Enforce per-session and per-IP sliding-window rate limits (e.g., 20 requests/minute/session).
  3. Validate `trackUrl` using the exact shared [`normalizeTrackUrl`](../src/url/normalize.ts) module. Reject invalid, non-track, credentialed, custom-port, or shortener URLs with `400 INVALID_TRACK_URL`.
  4. Resolve the track via SoundCloud's authenticated `/resolve` endpoint with a bounded upstream timeout (e.g., 8 seconds) and `redirect: 'manual'` checking only SoundCloud API origins.
  5. Confirm the resolved resource is a single `track` (not a playlist or user) and that SoundCloud explicitly reports it as downloadable for this authorized context.
  6. Obtain the provider-authorized download target from the provider-approved endpoint and validate that its URL uses `https:`, carries no embedded credentials or custom port, and matches the documented provider media host allowlist (e.g., `sndcdn.com` / verified signed storage host).
- **Success response (`200 OK`, `Cache-Control: no-store`):**
  ```json
  {
    "trackId": "123456789",
    "artist": "Forss",
    "uploader": "forss",
    "title": "Flickermood",
    "ext": "wav",
    "downloadUrl": "https://<verified-provider-media-host>/...",
    "expiresAt": "2026-12-28T11:05:00Z",
    "contentLength": 42184912
  }
  ```
- **Structured error responses (`Cache-Control: no-store`):**

| HTTP Status | Error `code` | Client Behavior |
| --- | --- | --- |
| `400` | `INVALID_TRACK_URL` | Mark `#track-url` `aria-invalid="true"` and focus input. |
| `401` | `UNAUTHENTICATED` | Prompt user to sign in with SoundCloud. |
| `403` | `NOT_DOWNLOADABLE` | Inform user the uploader has not enabled downloads for this track; show safe "Open track on SoundCloud" link. |
| `404` | `TRACK_NOT_FOUND` | Report track not found or inaccessible to the signed-in account. |
| `429` | `RATE_LIMITED` | Surface retry-after guidance; do not auto-retry in a tight loop. |
| `502` / `503` | `UPSTREAM_UNAVAILABLE` | Report temporary provider/service unavailability; preserve cancellation and retry controls. |

## 5. Frontend Integration and CSP Delta (Only Upon Activation)

When (and only when) the gates in Section 1 are met:

1. **Adapter replacement:** Replace the parked stub in [`src/adapters/trackRetrieval.ts`](../src/adapters/trackRetrieval.ts) with an adapter implementing the same `retrieveAuthorizedTrack(url, { signal, onProgress })` signature:
   - Calls `POST <BFF_ORIGIN>/api/v1/tracks/resolve-download` with `credentials: 'include'`, `signal`, and `X-Requested-With: SoundClouDownloadR`.
   - Validates returned `downloadUrl` client-side against the strict verified media host allowlist before fetching.
   - Fetches `downloadUrl` directly with `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `redirect: 'error'` (unless a specific provider-documented redirect contract is audited and verified), and `signal`.
   - Streams the body via `response.body.getReader()`, reporting real `onProgress({ loaded, total })` events and aborting if total or streamed bytes exceed an explicit client ceiling (e.g., 250 MiB).
   - Verifies `bytes.byteLength > 0` and constructs the suggested filename with [`suggestFilename`](../src/audio/filename.ts).
2. **CSP update ([`vite.config.ts`](../vite.config.ts) & [`scripts/check-dist.mjs`](../scripts/check-dist.mjs)):**
   - Only `connect-src` changes from `'none'` to the exact pinned origins:
     `connect-src https://<first-party-auth-origin> https://<verified-provider-media-origin>`
   - All other directives remain locked (`default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `img-src 'self'`, `worker-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `object-src 'none'`).
   - Wildcards (`*`), `'unsafe-inline'`, `'unsafe-eval'`, and broad `https:` remain forbidden by the distribution gate.

## 6. Security, Privacy, Logging, and Retention Controls

- **CORS:** Exact `Access-Control-Allow-Origin: https://djshellshoxxx.github.io`, `Access-Control-Allow-Credentials: true`, `Vary: Origin`. Never echo arbitrary `Origin` headers.
- **Secret custody:** Store `SOUNDCLOUD_CLIENT_ID`, `SOUNDCLOUD_CLIENT_SECRET`, and `SESSION_ENCRYPTION_KEY` (256-bit AEAD key) in the hosting platform's secret manager/KMS. Rotate `SESSION_ENCRYPTION_KEY` with dual-key decryption support so active sessions drain cleanly.
- **Token storage & retention:** Store SoundCloud OAuth tokens server-side encrypted with AEAD (AES-256-GCM or ChaCha20-Poly1305) keyed by opaque random 256-bit session ID with a strict TTL (max 24 hours idle / immediate purge on `/auth/logout`). Store zero user track history and zero audio files.
- **Log redaction:** Never log query strings, `secret_token` parameters, `/s-...` private path segments, `Authorization` headers, cookies, OAuth codes, or signed download URLs. Structured access logs record only timestamp, route name, HTTP status, error `code`, latency, and hashed rate-limit bucket.
- **Abuse controls:** Enforce request body size caps (4 KiB), strict JSON content-type checks, upstream timeouts, and per-IP/per-session rate limits.

## 7. Acceptance Verification Checklist (Before Removing Blocked Status)

Per [SPECIFICATION.md](SPECIFICATION.md#acceptance) and [TESTING.md](TESTING.md), activating this architecture requires live deployed evidence for every item below:

- [ ] Sign in via OAuth 2.1 + PKCE on the deployed origin; verify no secrets or tokens appear in browser storage, DOM, or DevTools network responses.
- [ ] Submit an uploader-enabled SoundCloud track URL for which this app has documented permission; verify automatic identification, progress updates, safe filename, saved file on disk, and real audio playback matching the uploader's original file.
- [ ] Submit a track with downloads disabled by the uploader; verify `NOT_DOWNLOADABLE` refusal, zero saved files, and safe "Open track on SoundCloud" fallback link.
- [ ] Trigger mid-transfer cancellation (Cancel button, `Escape`, and URL edit); verify the fetch aborts cleanly and no file is saved.
- [ ] Submit a private share URL (`/s-TOKEN` or `?secret_token=...`); verify the token never appears in UI status text, link labels, or server logs.
- [ ] Verify production CSP gate rejects any unpinned `connect-src`, wildcard, inline script/style, or leaked credential string.
