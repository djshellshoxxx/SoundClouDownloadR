import { resolveDirectLink } from '../adapters/link-resolve';
import type { TrackRecord } from '../model/track';
import { isSndcdnHost, isSoundCloudHost } from '../url/normalize';
import { $, clear, externalLink, formatBytes, h } from './dom';
import { fetchAudioFile, saveFileControls } from './fetch-file';
import { setStatus } from './status';

/** Fetch a user-supplied, rights-holder-approved file link. SoundCloud media is never fetched. */
export function initLinkPanel(opts: {
  getTrack: () => TrackRecord | null;
  onFileLoaded: (file: File, sha256: string) => void;
}): void {
  const form = $<HTMLFormElement>('link-form');
  const input = $<HTMLInputElement>('link-input');
  const consent = $<HTMLInputElement>('link-consent');
  const fetchBtn = $<HTMLButtonElement>('link-fetch');
  const cancelBtn = $<HTMLButtonElement>('link-cancel');
  const status = $('link-status');
  const result = $('link-result');
  let ctl: AbortController | null = null;

  cancelBtn.addEventListener('click', () => {
    ctl?.abort();
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clear(result);
    const raw = input.value.trim();
    if (!raw) return setStatus(status, 'invalid', 'Paste a file link first.');
    if (!consent.checked) return setStatus(status, 'invalid', 'Confirm that you own this file or may download it.');
    let host = '';
    try {
      host = new URL(raw).hostname;
    } catch {
      return setStatus(status, 'invalid', 'This is not a valid URL.');
    }
    if (isSoundCloudHost(host) || isSndcdnHost(host)) {
      return setStatus(
        status,
        'blocked',
        'SoundCloud audio is not downloaded here. Put the track URL in step 1. If the uploader enabled downloads, use the official Download button on SoundCloud.',
      );
    }
    const link = resolveDirectLink(raw);
    if (!link.direct) {
      setStatus(status, 'blocked', link.note);
      result.append(h('p', {}, externalLink(raw, 'Open the link and download there')), h('p', { class: 'small' }, 'Then choose the file in step 5.'));
      return;
    }
    ctl?.abort();
    const mine = new AbortController();
    ctl = mine;
    fetchBtn.disabled = true;
    cancelBtn.disabled = false;
    setStatus(status, 'loading', `Downloading from ${link.host}${link.provider ? ` (${link.provider})` : ''}…`);
    try {
      const res = await fetchAudioFile(link.url, opts.getTrack(), { signal: mine.signal, allowRedirectHosts: link.allowRedirectHosts });
      if (ctl !== mine) return;
      if (!res.ok) {
        if (res.error === 'aborted' && mine.signal.aborted) return setStatus(status, 'ready', 'Download cancelled.');
        setStatus(status, 'blocked', `${res.message} No proxy is used.`);
        result.append(h('p', {}, externalLink(raw, 'Open the link and download it yourself')), h('p', { class: 'small' }, 'Then choose the file in step 5.'));
        return;
      }
      const { file, sha256, report } = res.value;
      setStatus(
        status,
        'ok',
        `Downloaded ${file.name} (${formatBytes(file.size)}${report ? `, ${report.container.toUpperCase()}` : ''}, SHA-256 ${sha256.slice(0, 12)}…). Loaded into step 5.`,
      );
      result.append(saveFileControls(file));
      opts.onFileLoaded(file, sha256);
    } finally {
      if (ctl === mine) {
        ctl = null;
        fetchBtn.disabled = false;
        cancelBtn.disabled = true;
      }
    }
  });
}
