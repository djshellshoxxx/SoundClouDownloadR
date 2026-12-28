import { retrieveAuthorizedTrack, TrackRetrievalError } from '../adapters/trackRetrieval';
import { sanitizeDownloadFilename } from '../audio/filename';
import { $, formatBytes, safeSoundCloudHref, saveBlob } from './dom';
import { setStatus } from './status';

export function initDownloadPanel(): void {
  const form = $<HTMLFormElement>('download-form');
  const input = $<HTMLInputElement>('track-url');
  const download = $<HTMLButtonElement>('download');
  const cancel = $<HTMLButtonElement>('cancel');
  const progress = $<HTMLProgressElement>('download-progress');
  const status = $('download-status');
  const fallback = $('track-fallback');
  const openLink = $<HTMLAnchorElement>('open-soundcloud');
  let active: AbortController | null = null;

  function clearFallback(): void {
    fallback.hidden = true;
    openLink.removeAttribute('href');
  }

  function showFallback(trackUrl: string | undefined): void {
    const href = safeSoundCloudHref(trackUrl);
    if (!href) {
      clearFallback();
      return;
    }
    openLink.setAttribute('href', href);
    openLink.setAttribute('target', '_blank');
    openLink.setAttribute('rel', 'noopener noreferrer');
    fallback.hidden = false;
  }

  function settle(): void {
    const hadFocus = document.activeElement === cancel;
    active = null;
    download.disabled = false;
    cancel.hidden = true;
    progress.hidden = true;
    form.removeAttribute('aria-busy');
    if (hadFocus) download.focus();
  }

  function abort(): void {
    const request = active;
    if (!request) return;
    settle();
    request.abort();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (active) return;

    const request = new AbortController();
    const focusCancel = document.activeElement === download;
    active = request;
    clearFallback();
    input.removeAttribute('aria-invalid');
    form.setAttribute('aria-busy', 'true');
    download.disabled = true;
    cancel.hidden = false;
    if (focusCancel) cancel.focus();
    setStatus(status, 'loading', 'Checking the track URL…');

    try {
      const { file } = await retrieveAuthorizedTrack(input.value, {
        signal: request.signal,
        onProgress: ({ loaded, total }) => {
          if (active !== request || !Number.isFinite(loaded) || loaded < 0) return;
          if (progress.hidden) {
            progress.hidden = false;
            setStatus(status, 'loading', 'Downloading audio…');
          }
          const received = formatBytes(loaded);
          if (total !== undefined && Number.isFinite(total) && total > 0 && loaded <= total) {
            progress.max = total;
            progress.value = loaded;
            progress.setAttribute('aria-valuetext', `${received} of ${formatBytes(total)}`);
          } else {
            progress.removeAttribute('value');
            progress.setAttribute('aria-valuetext', `${received} downloaded`);
          }
        },
      });
      if (active !== request) return;
      if (file.size === 0) {
        setStatus(status, 'error', 'The audio file is empty. Download could not start.');
        return;
      }
      const filename = sanitizeDownloadFilename(file.name);
      saveBlob(file, filename, file.type);
      setStatus(status, 'ok', `Download requested for ${filename}. Check your browser’s downloads.`);
    } catch (error) {
      if (active !== request) return;
      if (error instanceof TrackRetrievalError) {
        if (error.code === 'INVALID_TRACK_URL') {
          input.setAttribute('aria-invalid', 'true');
          setStatus(status, 'invalid', error.message);
          input.focus();
        } else {
          setStatus(status, 'blocked', error.message);
          showFallback(error.track?.url);
        }
      } else if (error instanceof DOMException && error.name === 'AbortError') {
        setStatus(status, 'ready', 'Download canceled.');
      } else {
        setStatus(status, 'error', 'The download could not be started.');
      }
    } finally {
      if (active === request) settle();
    }
  });

  cancel.addEventListener('click', () => {
    if (!active) return;
    abort();
    clearFallback();
    setStatus(status, 'ready', 'Download canceled.');
  });

  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !active) return;
    event.preventDefault();
    abort();
    clearFallback();
    setStatus(status, 'ready', 'Download canceled.');
  });

  input.addEventListener('input', () => {
    abort();
    clearFallback();
    input.removeAttribute('aria-invalid');
    setStatus(status, 'ready', '');
  });
}
