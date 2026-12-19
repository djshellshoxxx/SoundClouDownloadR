import { fetchAuthorizedMedia, type MediaFetchError } from '../adapters/media-fetch';
import { sanitizeFilenameStem, suggestFilename } from '../audio/filename';
import { inspectAudio, type AudioReport } from '../audio/probe';
import { fail, ok, type Result } from '../model/result';
import type { TrackRecord } from '../model/track';
import { formatBytes, h, saveBlob } from './dom';

export interface FetchedAudio {
  file: File;
  sha256: string;
  report: AudioReport | null;
}

function urlStem(url: string): string {
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
    return sanitizeFilenameStem(decodeURIComponent(seg).replace(/\.[a-z0-9]{1,5}$/i, ''), 120);
  } catch {
    return '';
  }
}

/** Track metadata names the file when known; otherwise the URL's last path segment. */
export function fetchedFilename(url: string, track: TrackRecord | null, ext: string): string {
  const safeExt = /^[a-z0-9]{1,5}$/i.test(ext) ? ext.toLowerCase() : 'bin';
  if (!track?.title.value) {
    const stem = urlStem(url);
    if (stem) return `${stem}.${safeExt}`;
  }
  return suggestFilename(
    { artist: track?.originalArtist.value ?? null, uploader: track?.uploader.value ?? null, title: track?.title.value ?? null },
    safeExt,
  ).filename;
}

export function mimeForContainer(container: string, headerMime: string | null): string {
  if (container === 'mp3') return 'audio/mpeg';
  if (container === 'flac') return 'audio/flac';
  if (container === 'wav') return 'audio/wav';
  if (container === 'mp4') return 'audio/mp4';
  return headerMime?.split(';')[0]?.trim() || 'application/octet-stream';
}

/** Bounded, credential-free fetch of an authorized file. Bytes must parse as supported audio. */
export async function fetchAudioFile(
  url: string,
  track: TrackRecord | null,
  opts: { signal: AbortSignal; allowRedirectHosts?: readonly string[] },
): Promise<Result<FetchedAudio, MediaFetchError>> {
  let report: AudioReport | null = null;
  const res = await fetchAuthorizedMedia(url, {
    signal: opts.signal,
    ...(opts.allowRedirectHosts?.length ? { allowRedirectHosts: opts.allowRedirectHosts } : {}),
    validateBytes: (bytes) => {
      const probed = inspectAudio(bytes);
      if (!probed.ok) return fail('validation-failed', `Not a supported audio file: ${probed.message}`);
      report = probed.value;
      return ok(probed.value);
    },
  });
  if (!res.ok) return res;
  const r = report as AudioReport | null;
  const container = r?.container ?? 'bin';
  const ext = container === 'mp4' ? 'm4a' : container;
  const bytes = res.value.bytes;
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const file = new File([buf], fetchedFilename(res.value.finalUrl, track, ext), {
    type: mimeForContainer(container, res.value.mime),
  });
  return ok({ file, sha256: res.value.sha256, report: r });
}

/** Save button plus Share (mobile) for a file exactly as fetched. */
export function saveFileControls(file: File): HTMLElement {
  const save = h('button', { type: 'button', class: 'btn-secondary' }, `Save original ${file.name} (${formatBytes(file.size)})`);
  save.addEventListener('click', () => saveBlob(file, file.name, file.type));
  const row = h('div', { class: 'row' }, save);
  const share = shareButton(file);
  if (share) row.append(share);
  return row;
}

/** Share sheet (iOS/Android "Save to Files"), only where the browser can share files. */
export function shareButton(file: File): HTMLButtonElement | null {
  const nav = globalThis.navigator as Navigator | undefined;
  if (!nav?.canShare || !nav.share) return null;
  try {
    if (!nav.canShare({ files: [file] })) return null;
  } catch {
    return null;
  }
  const btn = h('button', { type: 'button', class: 'btn-secondary' }, 'Share / save to device');
  btn.addEventListener('click', () => {
    void nav.share({ files: [file], title: file.name }).catch(() => {});
  });
  return btn;
}
