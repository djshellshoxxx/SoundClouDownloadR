import type { Result } from '../model/result';
import type { TrackRecord } from '../model/track';
import { fetchOEmbed, oembedToTrack, type OEmbedError } from './oembed';

export const METADATA_ADAPTER = {
  available: true,
  reason:
    "Uses SoundCloud's public oEmbed endpoint for title, artist and artwork. If the browser blocks it, import the page source instead.",
} as const;

export type AdapterError = OEmbedError;

export async function resolveMetadata(
  url: string,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Result<TrackRecord, AdapterError>> {
  const res = await fetchOEmbed(url, opts);
  if (!res.ok) return res;
  return { ok: true, value: oembedToTrack(res.value, url) };
}
