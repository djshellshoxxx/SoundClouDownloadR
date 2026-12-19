# Security, privacy and compliance design

**Status:** Implemented controls reviewed via internal security/binary audit and automated QA gates (`npm run qa`). No independent third-party security audit has been performed.

## Threats and required controls

| Threat | Required mitigation |
| --- | --- |
| Malicious source HTML/scripts | Never execute source; bounded, inert parsing and strict schema allowlist |
| JWT, user email, private links in page source | Discard `meUser`, `track_authorization`, session and geo fields; never export or log |
| Hostname spoofing / URL injection | Parse via URL API; exact allowlist, HTTPS, no credentials |
| SSRF-like link misuse | Browser origin and URL allowlist; never implement an open proxy |
| CORS policy bypass attempts | Treat blocked fetch as final; offer official handoff / local import |
| Unauthorized audio storage | Explicit downloadable permission and user choice; streams treated as reference only |
| Malicious audio or cover payloads | MIME/signature/size checks, image bounds, worker isolation, time/memory limits |
| Memory exhaustion / oversized media | Byte limits, cancellation, streaming processing where available |
| XSS from description or filename | Escape/render as text; sanitize link destinations; restrictive CSP |
| Dependency compromise | Pin versions, lockfile, provenance and vulnerability/license scanning |
| Metadata leakage | No telemetry; export only allowlisted public metadata; no secrets |
| SoundCloud impersonation | Independent project disclaimer and no implied endorsement |

## Security rules

No app backend/relayer/database or third-party content-processing proxy; no private SoundCloud credentials, cookies, token reuse or unsafe download bypass. Explicitly separate provider link opening from direct file downloads. All user data processed locally by default; no silent media uploads. Depend on documented API terms and browser-supported CORS, not undocumented browser loopholes.

Before release: define Content Security Policy, permissions policy, strict redirect handling, request minimization, safe filename rules, dependency SBOM/license review, cross-browser adversarial tests and privacy review. The imported SoundCloud page source may contain sensitive viewer fields; the UI should warn users **not to publicly share raw page source**.

## Implemented controls (v0.1)

- All imported text is rendered with `textContent`; links are HTTPS-only, credential-free, open with `noopener noreferrer`, and display the destination host.
- Production builds inject a `<meta>` Content Security Policy: `default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `img-src 'self' https://*.sndcdn.com`, `connect-src https:` (required for user-triggered `DL-02` CORS fetch against artist-authorized HTTPS hosts; artwork fetch additionally validates `*.sndcdn.com` in code), `worker-src 'self'`, `base-uri 'none'`, `form-action 'none'`, `object-src 'none'`. Because `frame-ancestors` cannot be set via a meta tag, clickjacking protection is not enforced by HTTP headers on GitHub Pages.
- Referrer is suppressed (`no-referrer`). No cookies, persistent storage, service worker, or telemetry.
- Artwork is never requested until the user explicitly clicks to load it; there is no proxy.
- Private share-token redaction strips `/s-TOKEN` path segments, percent-encoded `secret_token` query parameters, and fragments in `publicUrl`, `canonicalUrl` exports, and tag URL cleaning (`cleanMeta` also rejects embedded URL credentials).
- Parsed ID3v2, Vorbis, and MP4 tag maps are created with `Object.create(null)` to prevent prototype pollution.
- User-triggered authorized media fetch (`src/adapters/media-fetch.ts`) enforces `mode: 'cors'`, `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `redirect: 'error'`, trailing-dot/subdomain shortener blocking, SoundCloud host blocking, bounded streaming reads (`readResponseBytesBounded`), timeout/abort handling, and SHA-256 verification.
- The Node.js CLI (`src/cli/index.ts`) enforces `statSync` regular-file and size bounds before reading, refuses overwriting the input via resolved path / `realpathSync` / `(dev, ino)` hardlink checks, and opens output files with `O_NOFOLLOW`.
- `npm run check:dist` fails the build on secrets, stream endpoints, inline code, or a missing/weakened CSP. `npm run qa` passes 8/8 gates including `npm audit --audit-level=high` (0 vulnerabilities), 0 runtime dependencies, and lockfile license/integrity SBOM verification (85 locked permissive dev packages).
- Still open: `frame-ancestors` HTTP header limitation on GitHub Pages, `Permissions-Policy` header, GitHub Actions SHA pinning, full cross-browser adversarial test matrix, and independent third-party security/privacy audit.

## Legal and rights posture

This tool is for viewing metadata and accessing files made downloadable by artists/rightsholders or otherwise legitimately obtained by the user. Streaming authorization is not download authorization. Respect SoundCloud's contractual terms and creator rights; no DRM/paywall/login bypass. External downloads remain subject to host and copyright terms. SoundCloud is a trademark of its owner; project branding must not imply official affiliation.
