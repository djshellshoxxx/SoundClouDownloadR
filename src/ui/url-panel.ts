import { METADATA_ADAPTER, resolveMetadata } from '../adapters/metadata';
import type { TrackRecord } from '../model/track';
import { normalizeTrackUrl, type UrlError } from '../url/normalize';
import { $, clear, externalLink } from './dom';
import { setStatus } from './status';

const UNSUPPORTED: ReadonlySet<UrlError> = new Set([
  'unsupported-host',
  'unsupported-path',
  'unsupported-scheme',
  'unsupported-port',
]);

export function initUrlPanel(opts: {
  onCleanUrl: (url: string | null) => void;
  onMetadata: (track: TrackRecord) => void;
}): void {
  const urlInput = $<HTMLInputElement>('url-input');
  const urlStatus = $('url-status');
  const useClean = $<HTMLButtonElement>('use-clean');
  const copyClean = $<HTMLButtonElement>('copy-clean');
  const cleanWrap = $('clean-wrap');
  const cleanUrlOut = $('clean-url');
  const privateNote = $('private-note');
  const openTrack = $('open-track');
  let cleanUrl: string | null = null;

  $('adapter-note').textContent = METADATA_ADAPTER.available
    ? `Title, artist and artwork load automatically after Analyze. Import the page source only to see download links and extra details. ${METADATA_ADAPTER.reason}`
    : `Automatic retrieval is unavailable. ${METADATA_ADAPTER.reason}`;

  $<HTMLFormElement>('url-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const r = normalizeTrackUrl(urlInput.value);
    useClean.disabled = copyClean.disabled = true;
    cleanWrap.hidden = true;
    privateNote.hidden = true;
    if (!r.ok) {
      cleanUrl = null;
      opts.onCleanUrl(null);
      setStatus(urlStatus, UNSUPPORTED.has(r.error) ? 'unsupported' : 'invalid', r.message);
      clear(openTrack);
      openTrack.textContent = '(enter a valid URL first)';
      return;
    }
    cleanUrl = r.value.url;
    opts.onCleanUrl(cleanUrl);
    cleanUrlOut.textContent = cleanUrl;
    cleanWrap.hidden = false;
    useClean.disabled = copyClean.disabled = false;
    privateNote.hidden = !r.value.hasPrivateToken;
    const removed = r.value.removedParams.length
      ? ` Removed tracking: ${r.value.removedParams.join(', ')}.`
      : ' No tracking parameters found.';
    setStatus(urlStatus, 'loading', `URL looks good.${removed} Fetching public track details…`);
    clear(openTrack);
    openTrack.append(externalLink(cleanUrl, 'Open the track page'));
    const submittedUrl = cleanUrl;
    const meta = await resolveMetadata(submittedUrl);
    if (cleanUrl !== submittedUrl) return;
    if (!meta.ok) {
      setStatus(
        urlStatus,
        r.value.hasPrivateToken ? 'private' : 'blocked',
        `URL is valid.${removed} Track details could not be loaded automatically (${meta.message}). Import the page source in step 2.`,
      );
    } else {
      setStatus(
        urlStatus,
        'ok',
        `URL is valid.${removed} Track details loaded. For download links, import the page source in step 2, or paste a file link in step 4b.`,
      );
      opts.onMetadata(meta.value);
    }
  });

  useClean.addEventListener('click', () => {
    if (cleanUrl) urlInput.value = cleanUrl;
    urlInput.focus();
  });

  copyClean.addEventListener('click', async () => {
    if (!cleanUrl) return;
    try {
      await navigator.clipboard.writeText(cleanUrl);
      setStatus(urlStatus, 'ok', 'Clean URL copied.');
    } catch {
      setStatus(urlStatus, 'error', 'Copy was blocked by the browser. Select the clean URL and copy it by hand.');
    }
  });
}
