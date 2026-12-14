# System architecture and component boundaries

**Architecture decision:** static GitHub Pages UI, no backend, DB or telemetry. All imported audio bytes remain on the user's device. Browser origin and provider API policies are hard boundaries.

## Component diagram

```mermaid
flowchart LR
  subgraph Browser["Browser / GitHub Pages"]
    UI[Accessible UI]
    URL[URL normalizer]
    SRC[Inert HTML/source parser]
    NET[Approved metadata adapter]
    MODEL[Versioned track model]
    RIGHTS[Rights & source classifier]
    QUALITY[Quality comparison]
    FILE[Local file loader]
    PROBE[Audio inspector worker]
    TAG[Metadata/tag writer]
    SAVE[Browser file save]
    UI --> URL
    URL --> NET
    UI --> SRC
    SRC --> MODEL
    NET --> MODEL
    MODEL --> RIGHTS
    MODEL --> QUALITY
    UI --> FILE
    FILE --> PROBE
    PROBE --> TAG
    MODEL --> TAG
    TAG --> SAVE
  end
  subgraph External["Third-party services (no application backend)"]
    SC[SoundCloud public site and permitted API]
    ART[Artist-authorized download hosts]
  end
  NET -. "Only if API/CORS permits" .-> SC
  RIGHTS -. "Explicit user open" .-> SC
  RIGHTS -. "Explicit user open" .-> ART
```

## Trust boundaries

```mermaid
flowchart TD
  A[Untrusted URL / pasted HTML / local file] --> B[Size + syntax + origin validation]
  B --> C[Strict schema & fields allowlist]
  C --> D[Display escaped text and safe links]
  D --> E{User explicitly authorizes save?}
  E -->|Yes| F[Local tag/format worker]
  E -->|No| G[No file mutation]
  F --> H[Download to user's device]
```

**Boundary 1 — remote sites:** never assume a SoundCloud page is fetchable due to its visibility to a human browser tab. CORS governs cross-origin scripts. Avoid proxies and private credentials.

**Boundary 2 — HTML/JSON:** user-imported pages can contain scripts, sensitive session material and malicious strings. Parse only permitted public fields, never execute or echo embedded tokens, and set Content Security Policy.

**Boundary 3 — media:** treat files as hostile binary inputs; use limited workers and validated tag writers. Metadata URLs are displayed as hyperlinks after origin/protocol validation.

**Boundary 4 — browser storage:** session-local state only unless user explicitly exports; no IndexedDB persistence by default. Blob URLs must be revoked after save.

## Proposed modules

| Module | Interface | Responsibility |
| --- | --- | --- |
| `url/normalize` | `normalizeTrackUrl(input): Result` | Validate host/path; remove known tracking fields without damaging private links |
| `source/import` | `parseImportedSource(text): Result<TrackRecord>` | Safe bounded extraction from captured HTML |
| `adapters/metadata` | `resolve(url): Promise<Result<TrackRecord>>` | Only approved cross-origin metadata provider; explicit disabled state |
| `model/track` | `TrackRecord` | Versioned data with provenance |
| `rights/classify` | `classifyOptions(track)` | Separate stream, official download and artist link |
| `quality/compare` | `rankComparableFormats(items)` | Explain comparisons; lossless/lossy classification |
| `audio/probe` | `inspect(file)` | Browser-local media properties |
| `audio/tag` | `writeTags(file, metadata, options)` | Preserve payload when possible |
| `export/json` | `exportMetadata(record)` | Strict public fields only |
| `ui/*` | Components | Accessibility, error states, user interaction |

## Processing and export sequence

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Browser UI
  participant P as Parser/Adapter
  participant W as Audio Worker
  participant FS as Local File Save
  U->>UI: Paste track URL
  UI->>UI: Normalize & validate
  UI->>P: Resolve permitted metadata / imported HTML
  P-->>UI: TrackRecord + stream/download distinctions
  UI-->>U: Track info, links, format comparison
  alt Authorized media available locally
    U->>UI: Select authorized file
    UI->>W: Inspect audio and proposed tags
    W-->>UI: Format report and preview
    U->>UI: Confirm save
    UI->>W: Write tags without re-encode if supported
    W-->>FS: Output Blob
    FS-->>U: Download file
  else Retrieval blocked or not authorized
    UI-->>U: Metadata export / official handoff
  end
```

## Build and deployment design (planned)

Vite + TypeScript, static assets served at the GitHub Pages project path. Use reproducible dependency locks, Actions test gates and dependency audit. Keep the build secret-free. The app must function without any external service aside from optional provider navigation or permitted metadata fetch. Add service worker only after cache privacy analysis.
