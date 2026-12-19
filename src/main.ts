import './styles.css';
import { mergeTracks } from './adapters/oembed';
import type { ExportInspection } from './export/json';
import type { TrackRecord } from './model/track';
import { classifyOptions } from './rights/classify';
import { transitionEligibility, type EligibilityEvent, type EligibilitySnapshot } from './rights/state-machine';
import { initAudioPanel } from './ui/audio-panel';
import { initOptionsPanel } from './ui/options-panel';
import { initSourcePanel } from './ui/source-panel';
import { initTrackPanel } from './ui/track-panel';
import { initLinkPanel } from './ui/link-panel';
import { initUrlPanel } from './ui/url-panel';

let cleanUrl: string | null = null;
let track: TrackRecord | null = null;
let importedTrack: TrackRecord | null = null;
let publicTrack: TrackRecord | null = null;
let eligibility: EligibilitySnapshot = { state: 'not-advertised', reason: null };
let inspection: ExportInspection | undefined;

const applyStateEvent = (event: EligibilityEvent): void => {
  eligibility = transitionEligibility(eligibility, event);
  optionsPanel.updateState(eligibility);
};

const trackPanel = initTrackPanel({
  getInspection: () => inspection,
});

const audioPanel = initAudioPanel({
  getTrack: () => track,
  onStateEvent: applyStateEvent,
  onInspected: (next) => {
    inspection = next;
  },
});

const optionsPanel = initOptionsPanel({
  onStateEvent: applyStateEvent,
  onAuthorizedFileLoaded: (file, sha256) => loadIntoAudio(file, sha256),
});

function showTrack(): void {
  const next = importedTrack && publicTrack ? mergeTracks(importedTrack, publicTrack) : (importedTrack ?? publicTrack);
  if (!next) return;
  track = next;
  const rights = classifyOptions(next);
  eligibility = transitionEligibility(eligibility, { type: 'metadata-loaded', initial: rights.state });
  trackPanel.render(next);
  optionsPanel.render(next, eligibility);
  audioPanel.resetArtwork();
  audioPanel.refreshTagForm();
}

const loadIntoAudio = (file: File, sha256: string): void => {
  void audioPanel.loadFile(file, `Fetched locally (SHA-256 ${sha256.slice(0, 12)}…).`);
};

initLinkPanel({ getTrack: () => track, onFileLoaded: loadIntoAudio });

initUrlPanel({
  onCleanUrl: (url) => {
    if (url !== cleanUrl) {
      publicTrack = null;
      if (importedTrack && url !== importedTrack.canonicalUrl) importedTrack = null;
    }
    cleanUrl = url;
  },
  onMetadata: (meta) => {
    if (meta.canonicalUrl !== cleanUrl) return;
    publicTrack = meta;
    showTrack();
  },
});

initSourcePanel({
  getCleanUrl: () => cleanUrl,
  onTrackParsed: (nextTrack) => {
    importedTrack = nextTrack;
    if (publicTrack && publicTrack.canonicalUrl !== nextTrack.canonicalUrl) publicTrack = null;
    showTrack();
  },
});
