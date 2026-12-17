/**
 * Inert extraction of public track fields from user-imported page source.
 * Never executes or renders the input; bounded; drops everything outside an allowlist.
 */
import type { Field, Stream, TrackRecord } from '../model/track';

export const MAX_SOURCE_CHARS = 5_000_000;
const MAX_JSON_CHARS = 2_000_000;
const MARKER = '__sc_hydration';

export type ImportError = 'too-large' | 'no-data' | 'bad-json' | 'no-track';
export type ImportResult =
  | { ok: true; track: TrackRecord }
  | { ok: false; error: ImportError; message: string };

const fail = (error: ImportError, message: string): ImportResult => ({ ok: false, error, message });

/** Find the balanced JSON array/object after `marker =`, string-aware, bounded. */
export function extractJsonAfterMarker(text: string, marker: string): string | null {
  const at = text.indexOf(marker);
  if (at < 0) return null;
  let i = text.indexOf('=', at + marker.length);
  if (i < 0) return null;
  i++;
  while (i < text.length && /\s/.test(text[i])) i++;
  const open = text[i];
  if (open !== '[' && open !== '{') return null;
  let depth = 0, inStr = false, esc = false;
  const limit = Math.min(text.length, i + MAX_JSON_CHARS);
  for (let j = i; j < limit; j++) {
    const c = text[j];
    if (inStr) {
      if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') { if (--depth === 0) return text.slice(i, j + 1); }
  }
  return null;
}

const fld = <T>(value: T | null | undefined, status: 'advertised' | 'verified' = 'advertised'): Field<T> =>
  value === null || value === undefined || value === ''
    ? { value: null, source: 'imported-source', status: 'unknown' }
    : { value, source: 'imported-source', status };

const str = (v: unknown, max = 5000): string | null =>
  typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null;

/** Only https links on a soundcloud.com host (or its image CDN) are kept. */
export function safeHttpsUrl(v: unknown, hosts: RegExp = /(^|\.)soundcloud\.com$/i): string | null {
  const s = str(v, 2048);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password || !hosts.test(u.hostname)) return null;
    u.hash = '';
    return u.toString();
  } catch { return null; }
}
const IMAGE_HOSTS = /(^|\.)(soundcloud\.com|sndcdn\.com)$/i;

export function parseCodec(mime: string | null): string | null {
  const m = mime && /codecs="?([^";]+)"?/i.exec(mime);
  if (!m) return null;
  return m[1].trim() === 'mp4a.40.2' ? 'AAC-LC' : m[1].trim();
}

/** `aac_160k` -> 160. Nominal advertised preset only; not a measurement. */
export function presetBitrate(preset: string | null): number | null {
  const m = preset && /_(\d{2,4})k$/.exec(preset);
  return m ? Number(m[1]) : null;
}

function parseStreams(media: unknown): Stream[] {
  const list = (media as { transcodings?: unknown })?.transcodings;
  if (!Array.isArray(list)) return [];
  const out: Stream[] = [];
  for (const t of list.slice(0, 50)) {
    if (!t || typeof t !== 'object') continue;
    const o = t as Record<string, any>;
    const preset = str(o.preset, 64);
    const mime = str(o.format?.mime_type, 200);
    out.push({
      kind: 'stream',
      protocol: str(o.format?.protocol, 32) ?? 'unknown',
      mime, preset, codec: parseCodec(mime),
      bitrateKbps: presetBitrate(preset),
      quality: str(o.quality, 16),
      adaptive: !!preset && preset.startsWith('abr'),
      downloadable: false, // never inferred from stream metadata
    });
  }
  // lossless-agnostic deterministic order: known bitrate desc, then preset name
  return out.sort((a, b) => (b.bitrateKbps ?? -1) - (a.bitrateKbps ?? -1) || (a.preset ?? '').localeCompare(b.preset ?? ''));
}

export function parseImportedSource(text: string, canonicalUrl: string | null = null): ImportResult {
  if (text.length > MAX_SOURCE_CHARS) return fail('too-large', 'Source is too large to import.');
  const raw = extractJsonAfterMarker(text, MARKER);
  if (!raw) return fail('no-data', 'No SoundCloud hydration data found in the pasted source.');
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return fail('bad-json', 'Hydration data could not be parsed.'); }
  if (!Array.isArray(data)) return fail('bad-json', 'Unexpected hydration data shape.');

  const entry = data.find(e => e && typeof e === 'object' && (e as any).hydratable === 'sound') as any;
  const d = entry?.data;
  if (!d || typeof d !== 'object') return fail('no-track', 'No track found in the imported source.');

  const user = d.user && typeof d.user === 'object' ? d.user : {};
  const duration = typeof d.duration === 'number' && Number.isFinite(d.duration) && d.duration >= 0 ? d.duration : null;
  const trackId = typeof d.id === 'number' || typeof d.id === 'string' ? String(d.id).slice(0, 32) : undefined;
  const permalink = safeHttpsUrl(d.permalink_url);

  const track: TrackRecord = {
    schemaVersion: 1,
    canonicalUrl: canonicalUrl ?? permalink,
    ...(trackId ? { trackId } : {}),
    title: fld(str(d.title, 500)),
    description: fld(str(d.description, 20000)),
    uploader: fld(str(user.username, 200)),
    uploaderUrl: fld(safeHttpsUrl(user.permalink_url)),
    artworkUrl: fld(safeHttpsUrl(d.artwork_url, IMAGE_HOSTS)),
    durationMs: fld(duration),
    genre: fld(str(d.genre, 200)),
    createdAt: fld(str(d.display_date ?? d.created_at, 64)),
    license: fld(str(d.license, 100)),
    streams: parseStreams(d.media),
    downloads: [], // official/artist links require explicit rights classification (Phase 4)
    downloadAdvertised: typeof d.downloadable === 'boolean' ? d.downloadable : null,
  };
  return { ok: true, track };
}
