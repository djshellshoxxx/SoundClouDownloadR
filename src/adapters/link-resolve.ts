import { isKnownShortenerHost, isSndcdnHost, isSoundCloudHost } from '../url/normalize';

export interface ResolvedLink {
  url: string;
  host: string;
  provider: string | null;
  direct: boolean;
  allowRedirectHosts: readonly string[];
  note: string;
}

const AUDIO_EXT = /\.(mp3|flac|wav|m4a|aac|ogg|opus|aif|aiff|alac|wv)$/i;
const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const LANDING_NOTE = 'Landing page: open it and download there.';

const LANDING: ReadonlyArray<[string, string]> = [
  ['bandcamp.com', 'bandcamp'],
  ['hypeddit.com', 'hypeddit'],
  ['toneden.io', 'toneden'],
  ['gate.fm', 'gate.fm'],
  ['mediafire.com', 'mediafire'],
  ['wetransfer.com', 'wetransfer'],
  ['we.tl', 'wetransfer'],
  ['box.com', 'box'],
  ['mega.nz', 'mega'],
  ['beatport.com', 'beatport'],
  ['apple.com', 'apple'],
  ['spotify.com', 'spotify'],
  ['linktr.ee', 'linktree'],
  ['ffm.to', 'ffm.to'],
];

/** Entry `x` allows host `x` or `*.x`. */
export function hostMatchesAllowlist(host: string, allow: readonly string[]): boolean {
  const h = host.toLowerCase();
  return allow.some((a) => {
    const e = a.toLowerCase();
    return e !== '' && (h === e || h.endsWith(`.${e}`));
  });
}

function out(
  url: string,
  host: string,
  provider: string | null,
  direct: boolean,
  allow: readonly string[],
  note: string,
): ResolvedLink {
  return { url, host, provider, direct, allowRedirectHosts: allow, note };
}

function isAmazon(h: string): boolean {
  return /(^|\.)amazon\.[a-z.]+$/.test(h);
}

export function resolveDirectLink(input: string): ResolvedLink {
  let u: URL;
  try {
    u = new URL(typeof input === 'string' ? input.trim() : '');
  } catch {
    return out(String(input ?? ''), '', null, false, [], 'Not a valid URL.');
  }
  const host = u.hostname.toLowerCase();
  const raw = u.href;
  if (u.protocol !== 'https:') return out(input, host, null, false, [], 'Only https links can be fetched.');
  if (u.username !== '' || u.password !== '') return out(raw, host, null, false, [], 'Links with credentials are rejected.');
  if (u.port !== '') return out(raw, host, null, false, [], 'Custom ports are not supported.');
  if (isSoundCloudHost(host) || isSndcdnHost(host)) {
    return out(raw, host, 'soundcloud', false, [], 'SoundCloud link: open it on SoundCloud.');
  }
  if (isKnownShortenerHost(host)) {
    return out(raw, host, null, false, [], 'Short link: not followed automatically. Open it yourself.');
  }

  const segs = u.pathname.split('/').filter((s) => s !== '');

  if (host === 'www.dropbox.com' || host === 'dropbox.com') {
    const allow = ['dl.dropboxusercontent.com'];
    if (segs[0] === 's' && segs.length >= 3) {
      const url = `https://dl.dropboxusercontent.com/${segs.join('/')}`;
      return out(url, 'dl.dropboxusercontent.com', 'dropbox', true, allow, 'Dropbox shared file.');
    }
    if (segs[0] === 'scl' && segs[1] === 'fi' && segs.length >= 4) {
      const q = new URLSearchParams();
      const rl = u.searchParams.get('rlkey');
      if (rl) q.set('rlkey', rl);
      const st = u.searchParams.get('st');
      if (st) q.set('st', st);
      q.set('dl', '1');
      const url = `https://dl.dropboxusercontent.com/${segs.join('/')}?${q.toString()}`;
      return out(url, 'dl.dropboxusercontent.com', 'dropbox', true, allow, 'Dropbox shared file.');
    }
    return out(raw, host, 'dropbox', false, [], 'Dropbox link is not a single shared file.');
  }

  if (host === 'drive.google.com') {
    let id: string | null = null;
    if (segs[0] === 'file' && segs[1] === 'd' && segs[2]) id = segs[2];
    else if ((segs[0] === 'open' || segs[0] === 'uc') && u.searchParams.get('id')) id = u.searchParams.get('id');
    if (id !== null && DRIVE_ID.test(id)) {
      const url = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
      return out(url, 'drive.usercontent.google.com', 'google-drive', true, ['drive.usercontent.google.com'], 'Google Drive shared file.');
    }
    return out(raw, host, 'google-drive', false, [], 'Google Drive link is not a single shared file.');
  }

  if (host === 'archive.org' || host === 'www.archive.org') {
    const allow = ['archive.org'];
    if ((segs[0] === 'details' || segs[0] === 'download') && segs.length >= 3) {
      const url = `https://archive.org/download/${segs.slice(1).join('/')}`;
      const last = segs[segs.length - 1] ?? '';
      const direct = AUDIO_EXT.test(last);
      return out(url, 'archive.org', 'archive.org', direct, allow, direct ? 'Internet Archive file.' : 'Not a direct file link.');
    }
    return out(raw, host, 'archive.org', false, [], 'Not a direct file link.');
  }

  if (host === 'github.com' || host === 'www.github.com') {
    if (segs.length >= 5 && segs[2] === 'blob') {
      const url = `https://raw.githubusercontent.com/${segs[0]}/${segs[1]}/${segs.slice(3).join('/')}`;
      const direct = AUDIO_EXT.test(segs[segs.length - 1] ?? '');
      return out(url, 'raw.githubusercontent.com', 'github', direct, [], direct ? 'GitHub file.' : 'Not a direct file link.');
    }
    return out(raw, host, 'github', false, [], 'Not a direct file link.');
  }

  for (const [dom, name] of LANDING) {
    if (host === dom || host.endsWith(`.${dom}`)) return out(raw, host, name, false, [], LANDING_NOTE);
  }
  if (isAmazon(host)) return out(raw, host, 'amazon', false, [], LANDING_NOTE);

  if (AUDIO_EXT.test(u.pathname)) return out(raw, host, null, true, [], 'Direct audio file link.');
  return out(raw, host, null, false, [], 'Not a direct file link.');
}
