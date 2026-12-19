# User flows and state machines

## Full user journey

```mermaid
flowchart TD
 A[Paste SoundCloud URL] --> B{Valid track URL?}
 B -->|No| B1[Explain invalid URL]
 B -->|Yes| C[Remove only tracking parameters]
 C --> D{Metadata can be retrieved legitimately?}
 D -->|Yes| E[Fetch minimal metadata]
 D -->|No / CORS blocked| F[Offer paste/upload page source]
 F --> G{Imported source valid?}
 G -->|No| G1[Show import error]
 G -->|Yes| H[Extract public fields only]
 E --> H
 H --> I[Show title, artwork, artist, description]
 I --> J[Classify stream and download options]
 J --> K[Display quality and source info]
 K --> L{Official/artist-authorized download?}
 L -->|No| M[Export metadata or open SoundCloud]
 L -->|Yes| N[Open authorized destination]
 N --> O{Audio available to browser?}
 O -->|No| P[User downloads on official site and imports local file]
 O -->|Yes| Q[Load file locally]
 P --> Q
 Q --> R[Inspect audio]
 R --> S{Tagging requested?}
 S -->|No| T[Save unchanged]
 S -->|Yes| U[Prepare safe metadata / artwork]
 U --> V[Validate preview and user approval]
 V --> W[Write tags without re-encoding when possible]
 W --> T
```

## Input normalization

```mermaid
flowchart TD
 A[Input] --> B[Trim, strip view-source prefix, add https:// for bare hosts]
 B --> C{Parse with URL?}
 C -->|No| X[Reject]
 C -->|Yes| D{HTTPS or HTTP upgraded + exact supported host?}
 D -->|No| X
 D -->|Yes| E{Recognized track path?}
 E -->|No| X
 E -->|Yes| F[Remove known tracking query keys]
 F --> G[Retain unknown and private-access parameters]
 G --> H[Canonical display URL]
```

## Download eligibility state machine

```mermaid
stateDiagram-v2
 [*] --> InspectMetadata
 InspectMetadata --> NotAdvertised: No download offer
 InspectMetadata --> LinkOffered: Artist-provided link
 InspectMetadata --> OfficialSite: Official SoundCloud download
 LinkOffered --> OfficialSite: open-official-site (external/official destination)
 LinkOffered --> BrowserAccessible: cors-fetch-ok (authorized & CORS allowed)
 OfficialSite --> BrowserAccessible: cors-fetch-ok
 LinkOffered --> Blocked: cors-fetch-blocked
 OfficialSite --> Blocked: cors-fetch-blocked
 OfficialSite --> LocalFileReady: local-file-selected
 BrowserAccessible --> LocalFileReady: local-file-selected
 BrowserAccessible --> ReadyToSave: audio-inspected (ok)
 BrowserAccessible --> Blocked: audio-inspected (failed)
 LocalFileReady --> ReadyToSave: audio-inspected (ok)
 LocalFileReady --> Blocked: audio-inspected (failed)
 ReadyToSave --> Saved: file-saved
 Saved --> [*]
 NotAdvertised --> [*]
 Blocked --> [*]
```

## Processing failures

```mermaid
flowchart TD
 A[Process audio] --> B{File within limits?}
 B -->|No| Z[Clear error; source remains unchanged]
 B -->|Yes| C{Container supported?}
 C -->|No| Z
 C -->|Yes| D[Probe]
 D --> E{Tags writable without re-encoding?}
 E -->|Yes| F[Write metadata / artwork]
 E -->|No| G[Offer JSON sidecar only in v0.1]
 F --> H[Round-trip validation]
 G --> H
 H --> I{Validation passed?}
 I -->|No| Z
 I -->|Yes| J[Save new file]
```
