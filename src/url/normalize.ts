import { fail, ok, type Result } from '../model/result';

export const MAX_URL_LENGTH = 2048;

export type UrlError =
  | 'empty'
  | 'too-long'
  | 'invalid-url'
  | 'unsupported-scheme'
  | 'credentials'
  | 'unsupported-port'
  | 'unsupported-host'
  | 'unsupported-path';

export interface NormalizedTrackUrl {
  /** Canonical, display-safe URL. Safe to show/copy. Never logged or sent anywhere. */
  url: string;
  artist: string;
  slug: string;
  /** Query keys that were stripped (names only, never values). */
  removedParams: string[];
  /** True when the URL carries a private-access token (secret_token param or /s-TOKEN path). */
  hasPrivateToken: boolean;
}

const HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);

export const SHORTENER_HOSTS: ReadonlySet<string> = new Set([
  'on.soundcloud.com',
  'snd.sc',
  'bit.ly',
  't.co',
  'tinyurl.com',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'buff.ly',
  'rebrand.ly',
  'cutt.ly',
  'shorturl.at',
]);

export function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, '');
}

export function isSoundCloudHost(hostname: string): boolean {
  const h = normalizeHostname(hostname);
  return h === 'soundcloud.com' || h.endsWith('.soundcloud.com');
}

export function isSndcdnHost(hostname: string): boolean {
  const h = normalizeHostname(hostname);
  return h === 'sndcdn.com' || h.endsWith('.sndcdn.com');
}

export function isKnownShortenerHost(hostname: string): boolean {
  const h = normalizeHostname(hostname);
  if (h === '') return false;
  if (SHORTENER_HOSTS.has(h)) return true;
  for (const s of SHORTENER_HOSTS) {
    if (h.endsWith(`.${s}`)) return true;
  }
  return false;
}

/** Known tracking params. Everything else is preserved (it may be needed for private access). */
function isTrackingParam(key: string): boolean {
  const k = key.toLowerCase();
  return k === 'si' || k === 'fbclid' || k === 'gclid' || k.startsWith('utm_');
}

/** First path segments that are site sections, not artists. */
const RESERVED_ARTIST = new Set([
  'you', 'discover', 'search', 'stream', 'feed', 'stations', 'upload', 'pages', 'charts', 'settings',
  'messages', 'notifications', 'terms-of-use', 'popular', 'mobile', 'jobs', 'imprint', 'tags', 'people',
  'community-guidelines', 'creators', 'artists', 'for', 'go', 'download', 'login', 'signin', 'logout',
]);
/** Second path segments that are artist sub-pages, not tracks. */
const RESERVED_TRACK = new Set([
  'tracks', 'sets', 'albums', 'likes', 'reposts', 'followers', 'following', 'popular-tracks', 'comments',
  'spotlight', 'playlists', 'insights', 'station', 'recommended', 'related',
]);

const SEGMENT = /^[\p{L}\p{N}_.~%-]+$/u;
const PRIVATE_SEGMENT = /^s-[A-Za-z0-9_-]{1,64}$/;

export function isPrivatePathSegment(seg: string): boolean {
  return PRIVATE_SEGMENT.test(seg);
}

export function isSecretQueryKey(decodedKey: string): boolean {
  return decodedKey.toLowerCase() === 'secret_token';
}

function safeSegment(raw: string): boolean {
  if (!SEGMENT.test(raw)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return false;
  }
  if (decoded === '.' || decoded === '..' || decoded === '') return false;
  if (/[\u0000-\u001f\u007f/\\]/.test(decoded)) return false;
  if (/^\.+$/.test(raw)) return false;
  return true;
}

export function normalizeTrackUrl(input: string): Result<NormalizedTrackUrl, UrlError> {
  if (typeof input !== 'string') return fail('invalid-url', 'Input is not text.');
  // Length check before any regex/parse work: bounds CPU on hostile input.
  if (input.length > MAX_URL_LENGTH + 64) return fail('too-long', 'Input is too long.');
  let text = input.trim();
  if (/^view-source:/i.test(text)) text = text.slice('view-source:'.length).trim();
  if (text === '') return fail('empty', 'Paste a SoundCloud track URL.');
  if (text.length > MAX_URL_LENGTH) return fail('too-long', `URL is longer than ${MAX_URL_LENGTH} characters.`);
  // Pasted links often lack the scheme (soundcloud.com/a/b or soundcloud.com:8080/a/b).
  // Real schemes (javascript:, data:, http:, https:, etc.) are left alone.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text) || /^[a-z0-9-]+(\.[a-z0-9-]+)+:\d+/i.test(text)) {
    text = `https://${text}`;
  }
  if (/\s/.test(text)) return fail('invalid-url', 'URL contains whitespace.');

  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return fail('invalid-url', 'This is not a valid URL.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return fail('unsupported-scheme', 'Only https:// SoundCloud URLs are supported.');
  }
  if (u.username !== '' || u.password !== '') return fail('credentials', 'URLs with embedded credentials are rejected.');
  if (u.port !== '') return fail('unsupported-port', 'Custom ports are not supported.');
  if (isKnownShortenerHost(u.hostname)) {
    return fail(
      'unsupported-host',
      'Short-link redirect domains are not followed automatically. Open the link yourself and paste the resolved soundcloud.com track URL.',
    );
  }
  // Host check happens after scheme so http is upgraded only for a verified host.
  if (!HOSTS.has(u.hostname)) return fail('unsupported-host', 'Only soundcloud.com track URLs are supported.');

  const segments = u.pathname.split('/').filter((s, i, a) => !(s === '' && (i === 0 || i === a.length - 1)));
  if (segments.some((s) => s === '')) return fail('unsupported-path', 'Unsupported SoundCloud path.');
  if (segments.length < 2 || segments.length > 3) {
    return fail('unsupported-path', 'Expected a track URL like soundcloud.com/artist/track.');
  }
  const [artist, slug, extra] = segments as [string, string, string | undefined];
  if (!segments.every(safeSegment)) return fail('unsupported-path', 'Path contains unsafe characters.');
  if (RESERVED_ARTIST.has(artist.toLowerCase()) || RESERVED_TRACK.has(slug.toLowerCase())) {
    return fail('unsupported-path', 'This is not a track URL. Playlists and artist pages are not supported yet.');
  }
  let pathPrivate = false;
  if (extra !== undefined) {
    if (!isPrivatePathSegment(extra)) return fail('unsupported-path', 'Unsupported SoundCloud path.');
    pathPrivate = true;
  }

  // Query: keep the raw text of every retained pair (preserves encoding and order exactly).
  const removedParams: string[] = [];
  const kept: string[] = [];
  let queryPrivate = false;
  const rawQuery = u.search.replace(/^\?+/, '');
  if (rawQuery !== '') {
    for (const pair of rawQuery.split('&')) {
      if (pair === '') continue;
      const rawKey = pair.split('=', 1)[0] ?? '';
      let key = rawKey;
      try {
        key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      } catch {
        /* keep raw key */
      }
      if (isTrackingParam(key)) removedParams.push(key);
      else {
        kept.push(pair);
        if (isSecretQueryKey(key)) queryPrivate = true;
      }
    }
  }

  const path = `/${segments.join('/')}`;
  const url = `https://soundcloud.com${path}${kept.length > 0 ? `?${kept.join('&')}` : ''}`;
  return ok({
    url,
    artist: decodeSafe(artist),
    slug: decodeSafe(slug),
    removedParams,
    hasPrivateToken: pathPrivate || queryPrivate,
  });
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
