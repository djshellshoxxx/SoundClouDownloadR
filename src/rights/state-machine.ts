export type EligibilityState =
  | 'not-advertised'
  | 'link-offered'
  | 'requires-official-site'
  | 'browser-accessible'
  | 'blocked'
  | 'local-file-ready'
  | 'ready-to-save'
  | 'saved';

export type EligibilityEvent =
  | { type: 'reset' }
  | { type: 'metadata-loaded'; initial: 'not-advertised' | 'link-offered' | 'requires-official-site' }
  | { type: 'open-official-site' }
  | { type: 'cors-fetch-ok' }
  | { type: 'cors-fetch-blocked'; reason: string }
  | { type: 'local-file-selected' }
  | { type: 'audio-inspected'; ok: boolean; reason?: string }
  | { type: 'file-saved' };

export interface EligibilitySnapshot {
  state: EligibilityState;
  reason: string | null;
}

/**
 * Pure download eligibility state machine (docs/FLOWCHARTS.md and docs/SPECIFICATION.md §6).
 * Returns a valid EligibilitySnapshot for every event and never throws.
 */
export function transitionEligibility(
  current: EligibilitySnapshot,
  event: EligibilityEvent,
): EligibilitySnapshot {
  switch (event.type) {
    case 'reset':
      return { state: 'not-advertised', reason: null };

    case 'metadata-loaded': {
      switch (event.initial) {
        case 'not-advertised':
          return {
            state: 'not-advertised',
            reason: 'No download is offered in the track metadata.',
          };
        case 'link-offered':
          return {
            state: 'link-offered',
            reason: 'An artist-provided download link is available to open.',
          };
        case 'requires-official-site':
          return {
            state: 'requires-official-site',
            reason: 'Download must be completed on the official SoundCloud site.',
          };
      }
      return current;
    }

    case 'open-official-site':
      if (current.state === 'link-offered' || current.state === 'requires-official-site') {
        return {
          state: 'requires-official-site',
          reason: 'Opened external destination. Import the obtained audio file locally when ready.',
        };
      }
      return current;

    case 'cors-fetch-ok':
      if (
        current.state === 'link-offered' ||
        current.state === 'requires-official-site' ||
        current.state === 'browser-accessible'
      ) {
        return {
          state: 'browser-accessible',
          reason: 'Authorized media is accessible for local browser processing.',
        };
      }
      return current;

    case 'cors-fetch-blocked':
      if (
        current.state === 'link-offered' ||
        current.state === 'requires-official-site' ||
        current.state === 'browser-accessible'
      ) {
        return {
          state: 'blocked',
          reason: event.reason || 'Browser access was blocked by CORS, rights, or network policy.',
        };
      }
      return current;

    case 'local-file-selected':
      return {
        state: 'local-file-ready',
        reason: 'Local audio file selected and ready for inspection.',
      };

    case 'audio-inspected':
      if (current.state === 'local-file-ready' || current.state === 'browser-accessible') {
        return event.ok
          ? {
              state: 'ready-to-save',
              reason: event.reason ?? 'Audio inspection passed and the file is ready to save.',
            }
          : {
              state: 'blocked',
              reason: event.reason || 'Audio inspection failed: unreadable, oversized, or unsupported file.',
            };
      }
      return current;

    case 'file-saved':
      if (current.state === 'ready-to-save') {
        return {
          state: 'saved',
          reason: 'Output file saved.',
        };
      }
      return current;
  }
}
