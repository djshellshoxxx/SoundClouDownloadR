import './styles.css';
import type { ExportInspection } from './export/json';
import type { TrackRecord } from './model/track';
import { classifyOptions } from './rights/classify';
import { transitionEligibility, type EligibilityEvent, type EligibilitySnapshot } from './rights/state-machine';
import { initAudioPanel } from './ui/audio-panel';
import { initOptionsPanel } from './ui/options-panel';
import { initSourcePanel } from './ui/source-panel';
import { initTrackPanel } from './ui/track-panel';
import { initUrlPanel } from './ui/url-panel';

let cleanUrl: string | null = null;
let track: TrackRecord | null = null;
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
  onAuthorizedFileLoaded: (file, sha256) => {
    void audioPanel.loadFile(file, `Fetched locally (SHA-256 ${sha256.slice(0, 12)}…).`);
  },
});

initUrlPanel({
  onCleanUrl: (url) => {
    cleanUrl = url;
  },
});

initSourcePanel({
  getCleanUrl: () => cleanUrl,
  onTrackParsed: (nextTrack) => {
    track = nextTrack;
    const rights = classifyOptions(nextTrack);
    eligibility = transitionEligibility(eligibility, { type: 'metadata-loaded', initial: rights.state });
    trackPanel.render(nextTrack);
    optionsPanel.render(nextTrack, eligibility);
    audioPanel.resetArtwork();
    audioPanel.refreshTagForm();
  },
});
