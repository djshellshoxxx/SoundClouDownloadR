# Security, privacy and compliance design

**Status:** Threat-model proposal; not an audited implementation.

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

## Legal and rights posture

This tool is for viewing metadata and accessing files made downloadable by artists/rightsholders or otherwise legitimately obtained by the user. Streaming authorization is not download authorization. Respect SoundCloud's contractual terms and creator rights; no DRM/paywall/login bypass. External downloads remain subject to host and copyright terms. SoundCloud is a trademark of its owner; project branding must not imply official affiliation.
