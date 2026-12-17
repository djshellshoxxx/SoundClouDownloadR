/** URL normalization per docs/SPECIFICATION.md section 3. No network access. */

export type NormalizeError =
  | 'empty' | 'too-long' | 'malformed' | 'bad-scheme' | 'credentials'
  | 'unsupported-host' | 'unsupported-path';

export type NormalizeResult =
  | { ok: true; url: string; removedParams: string[] }
  | { ok: false; error: NormalizeError; message: string };

const MAX_LENGTH = 2048;
const HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const TRACKING = new Set(['si', 'fbclid', 'gclid']);
// Non-track top-level routes that look like /artist/slug
const RESERVED_FIRST = new Set([
  'discover', 'stream', 'search', 'you', 'upload', 'pages', 'settings', 'charts', 'feed', 'messages', 'notifications',
]);
// Second segments that denote artist sub-pages, not tracks
const RESERVED_SECOND = new Set([
  'sets', 'tracks', 'albums', 'reposts', 'likes', 'followers', 'following', 'popular-tracks', 'comments', 'spotlight',
]);

const fail = (error: NormalizeError, message: string): NormalizeResult => ({ ok: false, error, message });

export function normalizeTrackUrl(input: string): NormalizeResult {
  let text = input.trim();
  if (text.startsWith('view-source:')) text = text.slice('view-source:'.length).trim();
  if (!text) return fail('empty', 'Enter a SoundCloud track URL.');
  if (text.length > MAX_LENGTH) return fail('too-long', 'URL is too long.');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = 'https://' + text;

  let u: URL;
  try { u = new URL(text); } catch { return fail('malformed', 'Not a valid URL.'); }

  if (u.protocol !== 'https:' && u.protocol !== 'http:') return fail('bad-scheme', 'Only https links are supported.');
  if (u.username || u.password) return fail('credentials', 'URLs containing credentials are rejected.');
  const host = u.hostname.toLowerCase();
  if (!HOSTS.has(host)) return fail('unsupported-host', 'Only soundcloud.com track links are supported.');

  let segments: string[];
  try {
    segments = u.pathname.split('/').filter(Boolean).map(s => decodeURIComponent(s));
  } catch { return fail('malformed', 'Malformed percent-encoding in path.'); }
  if (segments.some(s => s === '.' || s === '..' || /[\\/\u0000-\u001f]/.test(s))) {
    return fail('unsupported-path', 'Invalid path.');
  }
  const privateOk = segments.length === 3 && /^s-[A-Za-z0-9]+$/.test(segments[2]);
  if ((segments.length !== 2 && !privateOk) || RESERVED_FIRST.has(segments[0].toLowerCase()) ||
      RESERVED_SECOND.has(segments[1].toLowerCase())) {
    return fail('unsupported-path', 'Expected a track link like soundcloud.com/artist/track.');
  }

  const kept = new URLSearchParams();
  const removed: string[] = [];
  for (const [k, v] of u.searchParams) {
    const lk = k.toLowerCase();
    if (TRACKING.has(lk) || lk.startsWith('utm_')) removed.push(k);
    else kept.append(k, v);
  }
  const out = new URL('https://soundcloud.com/');
  out.pathname = '/' + segments.map(s => encodeURIComponent(s)).join('/');
  out.search = kept.toString();
  return { ok: true, url: out.toString(), removedParams: removed };
}
