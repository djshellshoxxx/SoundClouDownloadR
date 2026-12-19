import { readResponseBytesBounded, cancelBodyQuietly } from '../io/stream';
import { fail, ok, type Result } from '../model/result';
import type { Field, TrackRecord } from '../model/track';
import { isSndcdnHost, isSoundCloudHost } from '../url/normalize';

export interface OEmbedInfo {
  title: string | null;
  authorName: string | null;
  authorUrl: string | null;
  thumbnailUrl: string | null;
  description: string | null;
  trackId: string | null;
}

export type OEmbedError = 'invalid-url' | 'blocked' | 'http-error' | 'invalid-response' | 'aborted';

/** SoundCloud's public, documented oEmbed endpoint. No key, no credentials. */
export const OEMBED_ENDPOINT = 'https://soundcloud.com/oembed';

const MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TITLE = 500;
const MAX_DESCRIPTION = 5000;
const MAX_SHORT = 300;
const MAX_URL = 2048;

function cleanString(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (s === '') return null;
  return s.length > max ? s.slice(0, max) : s;
}

function httpsUrlOnHost(v: unknown, hostOk: (h: string) => boolean): URL | null {
  const s = cleanString(v, MAX_URL);
  if (s === null) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || !hostOk(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

function upgradeThumbnail(u: URL): string {
  const out = new URL(u.href);
  out.pathname = out.pathname.replace(/-(?:large|t\d+x\d+|crop|badge|small|tiny|mini|original)(\.[A-Za-z0-9]+)$/, '-t500x500$1');
  return out.href;
}

export async function fetchOEmbed(
  cleanUrl: string,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Result<OEmbedInfo, OEmbedError>> {
  let target: URL;
  try {
    target = new URL(cleanUrl);
  } catch {
    return fail('invalid-url', 'This is not a valid URL.');
  }
  if (target.protocol !== 'https:' || !isSoundCloudHost(target.hostname) || target.username !== '' || target.password !== '') {
    return fail('invalid-url', 'Only https://soundcloud.com track URLs can be looked up.');
  }

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onOuterAbort = () => ctl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer);
      return fail('aborted', 'Lookup was cancelled.');
    }
    opts.signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  const abortedResult = () =>
    fail('aborted', timedOut ? 'Lookup timed out.' : 'Lookup was cancelled.');

  try {
    const endpoint = `${OEMBED_ENDPOINT}?format=json&url=${encodeURIComponent(target.href)}`;
    let res: Response;
    try {
      res = await fetchImpl(endpoint, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: ctl.signal,
      });
    } catch (err) {
      if (ctl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return abortedResult();
      return fail('blocked', 'The browser or network blocked the lookup (CORS or offline).');
    }

    if (!res.ok) {
      await cancelBodyQuietly(res.body);
      const hint = res.status === 404 ? ' Track not found or private.' : '';
      return fail('http-error', `SoundCloud oEmbed returned HTTP ${res.status}.${hint}`);
    }

    let bytes: Uint8Array;
    try {
      bytes = await readResponseBytesBounded(res, MAX_BODY_BYTES, ctl.signal);
    } catch (err) {
      if (ctl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return abortedResult();
      if (err instanceof RangeError) return fail('invalid-response', 'oEmbed response was too large.');
      return fail('blocked', 'Could not read the oEmbed response.');
    }

    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch {
      return fail('invalid-response', 'oEmbed response was not valid JSON.');
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return fail('invalid-response', 'oEmbed response was not a JSON object.');
    }
    const o = data as Record<string, unknown>;

    const authorName = cleanString(o.author_name, MAX_SHORT);
    let title = cleanString(o.title, MAX_TITLE);
    if (title !== null && authorName !== null) {
      const suffix = ` by ${authorName}`;
      if (title.endsWith(suffix) && title.length > suffix.length) title = title.slice(0, -suffix.length).trim();
    }
    const authorUrl = httpsUrlOnHost(o.author_url, isSoundCloudHost);
    const thumb = httpsUrlOnHost(o.thumbnail_url, isSndcdnHost);
    const html = typeof o.html === 'string' ? o.html.slice(0, 20_000) : '';
    const idMatch = /api\.soundcloud\.com(?:%2F|\/)tracks(?:%2F|\/)(\d{1,20})/i.exec(html);

    return ok({
      title,
      authorName,
      authorUrl: authorUrl ? authorUrl.href : null,
      thumbnailUrl: thumb ? upgradeThumbnail(thumb) : null,
      description: cleanString(o.description, MAX_DESCRIPTION),
      trackId: idMatch ? idMatch[1]! : null,
    });
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  }
}

function field<T>(value: T | null): Field<T> {
  return { value, source: 'soundcloud-public', status: value === null ? 'unknown' : 'advertised' };
}

export function oembedToTrack(info: OEmbedInfo, cleanUrl: string): TrackRecord {
  return {
    schemaVersion: 1,
    canonicalUrl: cleanUrl,
    trackId: info.trackId,
    title: field(info.title),
    description: field(info.description),
    uploader: field(info.authorName),
    uploaderUrl: field(info.authorUrl),
    originalArtist: field<string>(null),
    artworkUrl: field(info.thumbnailUrl),
    durationMs: field<number>(null),
    genre: field<string>(null),
    createdAt: field<string>(null),
    license: field<string>(null),
    downloadFlag: field<boolean>(null),
    streams: [],
    downloads: [],
  };
}

/** Fill only null-value fields of `primary` from `fallback`. Streams and downloads stay from primary. */
export function mergeTracks(primary: TrackRecord, fallback: TrackRecord): TrackRecord {
  const pick = <T>(a: Field<T>, b: Field<T>): Field<T> => (a.value === null && b.value !== null ? { ...b } : a);
  return {
    ...primary,
    trackId: primary.trackId ?? fallback.trackId,
    title: pick(primary.title, fallback.title),
    description: pick(primary.description, fallback.description),
    uploader: pick(primary.uploader, fallback.uploader),
    uploaderUrl: pick(primary.uploaderUrl, fallback.uploaderUrl),
    originalArtist: pick(primary.originalArtist, fallback.originalArtist),
    artworkUrl: pick(primary.artworkUrl, fallback.artworkUrl),
    durationMs: pick(primary.durationMs, fallback.durationMs),
    genre: pick(primary.genre, fallback.genre),
    createdAt: pick(primary.createdAt, fallback.createdAt),
    license: pick(primary.license, fallback.license),
    downloadFlag: pick(primary.downloadFlag, fallback.downloadFlag),
  };
}
