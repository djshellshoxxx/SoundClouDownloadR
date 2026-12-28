# SoundCloud original-file retrieval

The GitHub Pages app has no verified and permitted automatic route from a SoundCloud URL to the uploader’s original audio file. The retrieval adapter validates the URL and reports that the capability is unavailable. The URL stays in the browser, and the adapter sends no requests or progress events.

## SoundCloud policy and API

- SoundCloud’s website lets signed-in listeners download the original upload when the uploader enables downloads for an individual track. [Downloading tracks](https://help.soundcloud.com/hc/en-us/articles/115003448787-Downloading-tracks)
- The public API terms prohibit apps from offering file saving and offline downloads of user content even when the uploader enables downloads on SoundCloud. The section permits limited caching that ceases to be available at the end of the session. [API Terms of Use, Caching and Downloading](https://developers.soundcloud.com/docs/api/terms-of-use#caching)
- The API guide supports permalink resolution through authenticated `GET /resolve`. It documents CORS for API requests and treats OAuth clients as confidential. Both authorization-code and client-credentials token exchanges require a client secret. GitHub Pages serves public static assets. The token exchange requires a server outside Pages. [API Guide](https://developers.soundcloud.com/docs/api/guide) · [What is GitHub Pages?](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)
- SoundCloud’s rate-limit documentation names `GET /tracks/:id/download`. The current public OpenAPI specification lists `/resolve` and a nullable `Track.download_url` field. Its operation list contains no download route. Authorization and delivery requirements for that route remain unverified. [API Rate Limits](https://developers.soundcloud.com/docs/api/rate-limits) · [Public API specification](https://developers.soundcloud.com/docs/api/explorer/api.json)
- The official oEmbed endpoint returns widget markup and metadata. The widget and stream API play SoundCloud’s transcodes. [API Guide, Playing Tracks](https://developers.soundcloud.com/docs/api/guide#playing)

## Observed public responses

On December 19, 2026 (Pacific time), credential-free HTTPS requests used the Origin `https://djshellshoxxx.github.io` and the public track URL `https://soundcloud.com/forss/flickermood`. The check used a Node HTTP client and covered public responses and browser-relevant response headers. Uploader download permission for this example was not established; no audio was acquired. These HTTP header observations are not a live browser audio-delivery qualification.

| Request | Observed response | What the result shows |
| --- | --- | --- |
| SoundCloud track page | `200`, `text/html`, no `Access-Control-Allow-Origin` | Browser JavaScript at the Pages origin cannot read this cross-origin response. |
| SoundCloud oEmbed | `200`, JSON, `Access-Control-Allow-Origin: *` | The response contained title, author, provider, thumbnail and HTML embed fields. |
| SoundCloud API `/resolve` | `429`, JSON, `Access-Control-Allow-Origin: *` | This request met a rate limit. Authenticated behavior remains unverified. |

The same check parsed SoundCloud’s public OpenAPI JSON. It reported OpenAPI 3.0.4 and 55 declared paths, with no path containing `download`.

## Architecture decision

No architecture change has been approved or implemented. The smallest choices are:

| Choice | Change and consequence | Gate |
| --- | --- | --- |
| Keep the static app parked | No network, credentials or service. The app reports unavailable; it does not meet the playable-file objective. | Current state. |
| Add a first-party confidential OAuth service, conditionally | Keep the static frontend. Add only registered-app OAuth/callback handling and provider-approved track authorization. Secrets and provider tokens stay server-side; original audio must be delivered directly by the provider to the browser, with supported CORS and a validated source. No general URL fetcher or media proxy. This adds operation costs and trust in the service operator. | First obtain provider permission specifically for file saving and a supported delivery contract; then obtain owner approval for the service, credentials, hosting and retention policy. |

The second choice is the minimum candidate for continuing the original objective under confidential OAuth. It is conditional, not a claim that the provider will approve it. If provider delivery cannot support direct browser access, this proposal is insufficient and must return for a separate decision. See [OAUTH-BACKEND-DESIGN.md](OAUTH-BACKEND-DESIGN.md) for the full proposed endpoint contract, OAuth 2.1 + PKCE flow, security controls, and CSP delta (not implemented or activated).

Keep GitHub Pages and the explicit unavailable state under the current terms. After validating and normalizing a SoundCloud track URL locally, the static UI provides a direct `noopener noreferrer` link to open that track on `https://soundcloud.com` so the user can check for SoundCloud’s own **Download file** action without leaving the strict `connect-src 'none'` boundary. The user completes any download on SoundCloud.

Before adding automatic retrieval, obtain SoundCloud’s written authorization for this app to save uploader-authorized original files and verify the provider-supported endpoint, account authorization and delivery behavior under that arrangement. If the provider requires confidential OAuth, seek owner approval to keep the Pages frontend and add a first-party server-side OAuth service. Keep credentials and token exchanges on the service. Verify the provider authorizes each file and limits delivery to the matching track, with origin checks and bounded resource use. The provider’s delivery contract must support browser access to the original bytes if the app is to validate the file and report its own transfer progress.

Acceptance requires a real deployed run with an uploader-enabled track for which this app has permission. Paste the URL, save and play the file, and verify that the file matches the provider’s original delivery. Exercise a disabled download, cancellation and a network failure. Unit tests for URL validation and the unavailable state cover the static boundary.
