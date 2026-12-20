# Deployed download objective

**Status: blocked.** The deployed application accepted a valid SoundCloud track URL, then stopped at a manual page-source instruction. It produced zero audio files. The acceptance criterion is a playable file saved by the deployed app using only an authorized SoundCloud track URL and the Download action. [Authoritative scope](SPECIFICATION.md#acceptance)

## Live browser observation

| Check | Result | Evidence |
| --- | --- | --- |
| App loads at the GitHub Pages origin | Pass | Chrome opened `https://djshellshoxxx.github.io/SoundClouDownloadR/` and showed the track URL form, a page-source import form, and a local-file input. The [repository inventory](WORK-INVENTORY.json) records the successful [Pages deploy check](https://github.com/djshellshoxxx/SoundClouDownloadR/actions/runs/50450346834/job/155667444802) for `61ece91cec1928b64ef57eef3083c710f716bc51`. |
| Submit a SoundCloud track URL | Pass | Entered `https://soundcloud.com/forss/flickermood` and clicked **Analyze**. The app displayed the cleaned URL and recognized it as valid. SoundCloud's oEmbed documentation identifies this example as “Flickermood by Forss.” [SoundCloud oEmbed](https://developers.soundcloud.com/docs/oembed) |
| Resolve authorized audio from the URL | Blocked | Chrome showed “URL is valid. No tracking parameters found. Automatic retrieval is blocked by design: import the page source in step 2.” The deployed-source URL handler calls an adapter that returns `adapter-disabled` without a request. [URL handler](https://github.com/djshellshoxxx/SoundClouDownloadR/blob/61ece91cec1928b64ef57eef3083c710f716bc51/src/ui/url-panel.ts#L49-L66) · [Adapter](https://github.com/djshellshoxxx/SoundClouDownloadR/blob/61ece91cec1928b64ef57eef3083c710f716bc51/src/adapters/metadata.ts#L9-L19) |
| Save and verify playback | Unavailable | The URL flow exposed no file to save. No download or playback check was possible. Uploader download permission for this public example was unverified. |

Review performed on December 19, 2026 (Pacific time), in cloud Chrome from the published origin. The browser observation establishes the application's refusal. The review had no authenticated session or owner-provided authorized test track.

Independent unauthenticated Node HTTPS requests supplied `Origin: https://djshellshoxxx.github.io` and disabled automatic redirects. The track page returned HTTP 200 HTML without `Access-Control-Allow-Origin`. oEmbed returned HTTP 200 JSON with `Access-Control-Allow-Origin: *`, including the example track title, author fields and widget markup. `/resolve` returned HTTP 429 JSON with `Access-Control-Allow-Origin: *`. These observations describe the public responses and their headers. The rate-limited request leaves authenticated `/resolve` behavior unverified.

## Provider constraints

| Route | Finding |
| --- | --- |
| SoundCloud oEmbed | SoundCloud documents an embed response with title, description, and widget markup. It documents no downloadable audio bytes in that response. [oEmbed](https://developers.soundcloud.com/docs/oembed) |
| Documented `/resolve` API | The endpoint resolves a permalink to a resource representation. The API requires an access token. SoundCloud's documented client-credentials flow and PKCE authorization-code exchange both require a confidential client secret. A GitHub Pages bundle is public. [Permalink resolution](https://developers.soundcloud.com/docs/api/guide#resolving) · [Authentication](https://developers.soundcloud.com/docs/api/guide#authentication) |
| File saving by an API app | SoundCloud's standard API terms restrict file saving and offline downloads of user content, including when the uploader enables downloading on SoundCloud itself. A confidential token exchange would address credential handling only. [API Terms of Use](https://developers.soundcloud.com/docs/api/terms-of-use#caching) |
| Native SoundCloud download | SoundCloud documents the **Download file** control on its signed-in website for tracks whose uploaders enabled downloads. This is a separate native download workflow. [Downloading tracks](https://help.soundcloud.com/hc/en-us/articles/115003448787-Downloading-tracks) |

The deployed acceptance gate stays open. A future attempt needs a provider-permitted retrieval route, approval for any change to the hosting model, and an authorized live track whose resulting file can be opened and played. Local or mocked tests can verify behavior around that boundary. [Authoritative scope](SPECIFICATION.md#acceptance)
