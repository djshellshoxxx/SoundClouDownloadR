import { publicUrl } from '../export/json';
import { fail, ok, type Result } from '../model/result';
import type { Download, Field, FieldStatus, Stream, TrackRecord } from '../model/track';
import { isSndcdnHost, isSoundCloudHost, normalizeTrackUrl } from '../url/normalize';

/** Imported pages are untrusted text. 5 MiB covers real pages with headroom. */
export const MAX_SOURCE_CHARS = 5 * 1024 * 1024;
export const MAX_JSON_CHARS = 4 * 1024 * 1024;
export const MAX_JSON_DEPTH = 64;
const MAX_TRANSCODINGS = 50;
const MAX_URL = 2048;

export type SourceError = 'too-large' | 'invalid-source' | 'unrecognized-format' | 'unsupported-kind';

export interface ParsedSource {
  record: TrackRecord;
  warnings: string[];
}

/**
 * Parse a user-imported SoundCloud page into a TrackRecord.
 *
 * The page is treated as inert text: nothing is executed, no DOM is built, nothing is fetched.
 * Only an explicit allowlist of public track/uploader fields is copied out. Everything else
 * (viewer account, auth, geo, feature flags, transcoding endpoints, track_authorization) is dropped.
 */
export function parseImportedSource(text: string, opts: { userUrl?: string } = {}): Result<ParsedSource, SourceError> {
  if (typeof text !== 'string' || text.trim() === '') return fail('unrecognized-format', 'The imported source is empty.');
  if (text.length > MAX_SOURCE_CHARS) return fail('too-large', 'The imported source is larger than 5 MiB.');

  const json = locateHydrationJson(text);
  if (json === 'too-large') return fail('too-large', 'The hydration data exceeds the maximum allowed size.');
  if (json === 'too-deep') return fail('invalid-source', 'The hydration data is nested too deeply.');
  if (json === 'truncated') return fail('invalid-source', 'The hydration data is cut off (unterminated). Re-save the full page source.');
  if (json === null) return fail('unrecognized-format', 'No SoundCloud hydration data found. The page format may have changed, or this is not a track page.');

  let items: unknown;
  try {
    items = JSON.parse(json);
  } catch {
    return fail('invalid-source', 'The hydration data is not valid JSON (or is nested too deeply).');
  }
  if (!Array.isArray(items)) return fail('unrecognized-format', 'Unexpected hydration shape.');

  let sound: Rec | null = null;
  let sawOtherKind = false;
  for (const item of items) {
    if (!isRec(item)) continue;
    if (item['hydratable'] === 'sound' && isRec(item['data'])) {
      sound = item['data'];
      break;
    }
    if (item['hydratable'] === 'playlist' || item['hydratable'] === 'user') sawOtherKind = true;
  }
  if (sound === null) {
    return sawOtherKind
      ? fail('unsupported-kind', 'This page is a playlist or profile. Only single track pages are supported.')
      : fail('unrecognized-format', 'No track data found in the page. The page format may have changed.');
  }
  if (sound['kind'] !== undefined && sound['kind'] !== 'track') return fail('unsupported-kind', 'Only single tracks are supported.');

  const permalink = soundcloudUrl(sound['permalink_url']);
  if (permalink === null) return fail('unrecognized-format', 'The track has no valid soundcloud.com link, so it cannot be identified.');
  const canon = normalizeTrackUrl(permalink);
  if (!canon.ok) return fail('unrecognized-format', 'The track link in the page is not a supported track URL.');
  // Public canonical URL only: private share tokens are never copied into the record.
  const canonicalUrl = publicUrl(canon.value.url);

  const warnings: string[] = [];
  if (opts.userUrl) {
    const typed = normalizeTrackUrl(opts.userUrl);
    if (typed.ok) {
      const a = `${typed.value.artist}/${typed.value.slug}`.toLowerCase();
      const b = `${canon.value.artist}/${canon.value.slug}`.toLowerCase();
      if (a !== b) warnings.push('The imported page does not match the URL you entered. Showing data from the imported page.');
    }
  }

  const user = isRec(sound['user']) ? sound['user'] : null;
  const publisher = isRec(sound['publisher_metadata']) ? sound['publisher_metadata'] : null;

  const downloadable = sound['downloadable'];
  const downloads: Download[] = [];
  if (downloadable === true && sound['has_downloads_left'] !== false) {
    downloads.push({ kind: 'authorized-download', title: 'Download on SoundCloud', source: 'official', destinationUrl: canonicalUrl, isLocallyFetchable: null });
  }
  const purchase = httpsUrl(sound['purchase_url']);
  if (purchase !== null) {
    downloads.push({
      kind: 'authorized-download',
      title: cleanText(sound['purchase_title'], 200) ?? 'Artist-provided link',
      source: 'artist-provided',
      destinationUrl: purchase,
      isLocallyFetchable: null,
    });
  }

  const record: TrackRecord = {
    schemaVersion: 1,
    canonicalUrl,
    trackId: idString(sound['id']),
    title: field(cleanText(sound['title'], 1000)),
    description: field(cleanText(sound['description'], 20000)),
    uploader: field(cleanText(user?.['username'], 200)),
    uploaderUrl: field(soundcloudUrl(user?.['permalink_url'], true)),
    originalArtist: field(cleanText(publisher?.['artist'], 200)),
    artworkUrl: field(sndcdnUrl(sound['artwork_url'])),
    durationMs: field(durationMs(sound['full_duration']) ?? durationMs(sound['duration'])),
    genre: field(cleanText(sound['genre'], 200)),
    createdAt: field(isoDate(sound['created_at']) ?? isoDate(sound['display_date'])),
    license: field(cleanText(sound['license'], 200)),
    downloadFlag: field(typeof downloadable === 'boolean' ? downloadable : null),
    streams: parseStreams(sound['media']),
    downloads,
  };
  return ok({ record, warnings });
}

// ---------------------------------------------------------------------------------------------

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function field<T>(value: T | null): Field<T> {
  const status: FieldStatus = value === null ? 'unknown' : 'advertised';
  return { value, source: 'imported-source', status };
}

/** Find the JSON text of `__sc_hydration = [...]` by string-aware bracket matching. No eval. */
function locateHydrationJson(text: string): string | 'truncated' | 'too-large' | 'too-deep' | null {
  const MARKER = '__sc_hydration';
  let start = -1;
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const marker = text.indexOf(MARKER, searchFrom);
    if (marker < 0) break;
    let p = marker + MARKER.length;
    while (p < text.length && /\s/.test(text.charAt(p))) p++;
    if (text.charAt(p) === '=') {
      p++;
      while (p < text.length && /\s/.test(text.charAt(p))) p++;
      if (text.charAt(p) === '[') {
        start = p;
        break;
      }
    }
    searchFrom = marker + MARKER.length;
  }
  if (start < 0) {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('[')) return null;
    start = text.length - trimmed.length;
  }
  if (text.charAt(start) !== '[') return null;

  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    if (i - start >= MAX_JSON_CHARS) return 'too-large';
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++; // backslash escapes next char
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) {
      inString = true;
    } else if (c === 0x5b || c === 0x7b) {
      depth++;
      if (depth > MAX_JSON_DEPTH) return 'too-deep';
    } else if (c === 0x5d || c === 0x7d) {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
      if (depth < 0) return null;
    }
  }
  return 'truncated';
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  let s = v.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim();
  if (s.length > max) s = s.slice(0, max);
  if (typeof s.toWellFormed === 'function') s = s.toWellFormed();
  return s === '' ? null : s;
}

function idString(v: unknown): string | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  if (typeof v === 'string' && /^\d{1,20}$/.test(v)) return v;
  return null;
}

function durationMs(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 7 * 24 * 3600 * 1000 ? Math.round(v) : null;
}

function isoDate(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 40 || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  return Number.isFinite(Date.parse(v)) ? v : null;
}

function parseUrl(v: unknown): URL | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_URL) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && u.username === '' && u.password === '' && u.port === '' ? u : null;
  } catch {
    return null;
  }
}

function soundcloudUrl(v: unknown, stripQuery = false): string | null {
  const u = parseUrl(v);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  if (!isSoundCloudHost(host) || !['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'].includes(host)) {
    return null;
  }
  if (stripQuery) u.search = '';
  u.hash = '';
  return u.href;
}

function sndcdnUrl(v: unknown): string | null {
  const u = parseUrl(v);
  if (!u || !isSndcdnHost(u.hostname)) return null;
  return u.href;
}

function httpsUrl(v: unknown): string | null {
  const u = parseUrl(v);
  return u ? u.href : null;
}

function parseStreams(media: unknown): Stream[] {
  if (!isRec(media) || !Array.isArray(media['transcodings'])) return [];
  const out: Stream[] = [];
  for (const t of media['transcodings'].slice(0, MAX_TRANSCODINGS)) {
    if (!isRec(t)) continue;
    const fmt = isRec(t['format']) ? t['format'] : {};
    const mime = cleanText(fmt['mime_type'], 200);
    const preset = cleanText(t['preset'], 100);
    const kbps = preset ? /_(\d{2,4})k$/.exec(preset) : null;
    out.push({
      kind: 'stream',
      protocol: cleanText(fmt['protocol'], 40) ?? 'unknown',
      mime,
      preset,
      codec: codecFromMime(mime),
      bitrateKbps: kbps ? Number(kbps[1]) : null,
      bitrateBasis: kbps ? 'preset-name' : null,
      quality: cleanText(t['quality'], 40),
      adaptive: preset !== null && preset.startsWith('abr_'),
      snipped: t['snipped'] === true,
      downloadable: false,
    });
  }
  return out;
}

/** Codec comes from MIME `codecs=` only. Playlist MIME types (audio/mpegurl) name no codec. */
export function codecFromMime(mime: string | null): string | null {
  if (!mime) return null;
  const m = /codecs\s*=\s*"?([^";]+)"?/i.exec(mime);
  const tag = m?.[1]?.trim().toLowerCase();
  if (tag) {
    if (tag === 'mp4a.40.2') return 'AAC-LC';
    if (tag === 'mp4a.40.5') return 'HE-AAC';
    if (tag === 'mp4a.40.29') return 'HE-AACv2';
    if (tag.startsWith('mp4a.40.')) return `AAC (${tag})`;
    if (tag === 'mp3' || tag === 'mp4a.6b' || tag === 'mp4a.69') return 'MP3';
    if (tag === 'opus') return 'Opus';
    if (tag === 'vorbis') return 'Vorbis';
    if (tag === 'flac') return 'FLAC';
    return tag;
  }
  const base = mime.split(';', 1)[0]?.trim().toLowerCase();
  if (base === 'audio/mpeg') return 'MP3';
  return null;
}
