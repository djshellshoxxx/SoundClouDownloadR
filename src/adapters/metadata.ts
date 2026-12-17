import { fail, type Result } from '../model/result';
import type { TrackRecord } from '../model/track';

/**
 * Phase 3 gate (docs/SPECIFICATION.md §9): automatic metadata retrieval stays OFF until a compliant,
 * browser-only route is verified in real browsers. It is never simulated, proxied or key-backed.
 * To enable it, add browser evidence (docs/TESTING.md) and replace this module.
 */
export const METADATA_ADAPTER = {
  available: false,
  reason:
    'No compliant browser-only metadata route has been verified. SoundCloud pages are blocked by browser cross-origin rules, and its API needs a confidential client credential that must not ship in a static site. Import the page source instead.',
} as const;

export type AdapterError = 'adapter-disabled';

export async function resolveMetadata(_url: string): Promise<Result<TrackRecord, AdapterError>> {
  return fail('adapter-disabled', METADATA_ADAPTER.reason);
}
