import { fetchAuthorizedMedia } from '../adapters/media-fetch';
import { sanitizeFilenameStem, suggestFilename } from '../audio/filename';
import { inspectAudio, type AudioReport } from '../audio/probe';
import { fail, ok } from '../model/result';
import type { TrackRecord } from '../model/track';
import { estimateSizeMB, rankComparableFormats } from '../quality/compare';
import { classifyOptions } from '../rights/classify';
import type { EligibilityEvent, EligibilitySnapshot, EligibilityState } from '../rights/state-machine';
import { $, clear, externalLink, formatBytes, h } from './dom';
import { setStatus } from './status';

const STATE_LABELS: Record<EligibilityState, string> = {
  'not-advertised': 'Not advertised',
  'link-offered': 'Link offered',
  'requires-official-site': 'Requires official site',
  'browser-accessible': 'Browser accessible',
  blocked: 'Blocked',
  'local-file-ready': 'Local file ready',
  'ready-to-save': 'Ready to save',
  saved: 'Saved',
};

const DOWNLOAD_STATE: Record<string, string> = {
  'not-advertised': 'No download is offered for this track.',
  'link-offered': 'The uploader offers a link. Check where it goes before you use it.',
  'requires-official-site': 'The uploader enabled downloads. Getting the file happens on SoundCloud (sign-in or other conditions may apply there).',
};

function safeFetchedFilename(url: string, track: TrackRecord | null, ext: string): string {
  const safeExt = /^[a-z0-9]{1,5}$/i.test(ext) ? ext.toLowerCase() : 'bin';
  try {
    const pathname = new URL(url).pathname;
    const rawSeg = pathname.split('/').filter(Boolean).pop() ?? '';
    if (rawSeg) {
      const decoded = decodeURIComponent(rawSeg);
      const withoutExt = decoded.replace(/\.[a-z0-9]{1,5}$/i, '');
      if (withoutExt.trim() !== '') {
        const stem = sanitizeFilenameStem(withoutExt, 120);
        if (stem) return `${stem}.${safeExt}`;
      }
    }
  } catch {
    /* fall through to suggested filename */
  }
  return suggestFilename(
    {
      artist: track?.originalArtist.value ?? null,
      uploader: track?.uploader.value ?? null,
      title: track?.title.value ?? null,
    },
    safeExt,
  ).filename;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function mimeForContainer(container: string, headerMime: string | null): string {
  if (container === 'mp3') return 'audio/mpeg';
  if (container === 'flac') return 'audio/flac';
  if (container === 'wav') return 'audio/wav';
  if (container === 'mp4') return 'audio/mp4';
  return headerMime?.split(';')[0]?.trim() || 'application/octet-stream';
}

export function initOptionsPanel(opts: {
  onAuthorizedFileLoaded: (file: File, sha256: string) => void;
  onStateEvent: (event: EligibilityEvent) => void;
}): {
  render(track: TrackRecord | null, eligibility: EligibilitySnapshot): void;
  updateState(eligibility: EligibilitySnapshot): void;
} {
  const section = $('options-section');
  const body = $('options-body');
  let activeController: AbortController | null = null;
  let renderGen = 0;
  let stateBadgeEl: HTMLElement | null = null;
  let stateReasonEl: HTMLElement | null = null;

  function abortActiveFetch(): void {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  }

  function updateState(eligibility: EligibilitySnapshot): void {
    if (!stateBadgeEl || !stateReasonEl) return;
    stateBadgeEl.className = `eligibility-badge eligibility-${eligibility.state}`;
    stateBadgeEl.textContent = `State: ${STATE_LABELS[eligibility.state]}`;
    stateReasonEl.textContent = eligibility.reason ?? '';
  }

  function render(t: TrackRecord | null, eligibility: EligibilitySnapshot): void {
    renderGen++;
    abortActiveFetch();
    clear(body);
    stateBadgeEl = null;
    stateReasonEl = null;

    if (!t) {
      section.hidden = true;
      return;
    }
    section.hidden = false;

    const rights = classifyOptions(t);

    stateBadgeEl = h('span', { class: `eligibility-badge eligibility-${eligibility.state}` });
    stateReasonEl = h('span', { class: 'small' });
    const stateRow = h('div', { class: 'state-row', role: 'status', 'aria-live': 'polite' }, stateBadgeEl, stateReasonEl);
    updateState(eligibility);

    body.append(
      stateRow,
      h('h3', {}, 'Downloads'),
      h('p', { class: 'status status-ok', role: 'status', 'aria-live': 'polite' }, DOWNLOAD_STATE[rights.state] ?? ''),
    );

    if (rights.downloads.length > 0) {
      const ul = h('ul');
      for (const d of rights.downloads) {
        const linkEl = externalLink(d.destinationUrl, d.title);
        if (d.source === 'official' && linkEl instanceof HTMLAnchorElement) {
          linkEl.addEventListener('click', () => {
            opts.onStateEvent({ type: 'open-official-site' });
          });
        }
        const li = h(
          'li',
          {},
          linkEl,
          d.isShortener ? h('span', { class: 'badge badge-warn' }, 'Shortener — never followed automatically') : false,
          h('br'),
          h('span', { class: 'small' }, `${d.source === 'official' ? 'Official' : 'Artist-provided'} · ${d.warning}`),
        );

        if (d.canAttemptLocalFetch) {
          const fetchBtn = h(
            'button',
            { type: 'button', class: 'btn-secondary' },
            'Fetch authorized file locally (CORS-permitting)',
          );
          const cancelBtn = h('button', { type: 'button', class: 'btn-secondary', disabled: true }, 'Cancel fetch');
          const fetchStatus = h('p', { class: 'small', role: 'status', 'aria-live': 'polite' });

          cancelBtn.addEventListener('click', () => {
            cancelBtn.disabled = true;
            abortActiveFetch();
          });

          fetchBtn.addEventListener('click', async () => {
            abortActiveFetch();
            const gen = renderGen;
            const ctl = new AbortController();
            activeController = ctl;
            fetchBtn.disabled = true;
            cancelBtn.disabled = false;
            setStatus(fetchStatus, 'loading', 'Requesting authorized file directly (no proxy, redirects blocked)…');

            const validated: { report: AudioReport | null } = { report: null };
            try {
              const res = await fetchAuthorizedMedia(d.destinationUrl, {
                signal: ctl.signal,
                validateBytes: (bytes) => {
                  const probed = inspectAudio(bytes);
                  if (probed.ok) {
                    validated.report = probed.value;
                    return ok(probed.value);
                  }
                  return fail('validation-failed', probed.message);
                },
              });

              if (gen !== renderGen) return;
              if (activeController !== null && activeController !== ctl) return;
              activeController = null;
              fetchBtn.disabled = false;
              cancelBtn.disabled = true;

              if (!res.ok) {
                if (res.error === 'aborted') {
                  if (ctl.signal.aborted) {
                    setStatus(fetchStatus, 'ready', 'Fetch cancelled.');
                  } else {
                    const fallback = `${res.message} No proxy is used. Open the link above, download the file yourself, and choose it in step 5.`;
                    setStatus(fetchStatus, 'blocked', fallback);
                    opts.onStateEvent({ type: 'cors-fetch-blocked', reason: res.message });
                  }
                  return;
                }
                const fallback = `${res.message} No proxy is used. Open the link above, download the file yourself, and choose it in step 5.`;
                setStatus(fetchStatus, 'blocked', fallback);
                opts.onStateEvent({ type: 'cors-fetch-blocked', reason: res.message });
                return;
              }

              const report = validated.report ?? (() => {
                const probed = inspectAudio(res.value.bytes);
                return probed.ok ? probed.value : null;
              })();
              const container = report ? report.container : 'bin';
              const ext = container === 'mp4' ? 'm4a' : container;
              const filename = safeFetchedFilename(res.value.finalUrl, t, ext);
              const mime = mimeForContainer(container, res.value.mime);
              const file = new File([toArrayBuffer(res.value.bytes)], filename, { type: mime });

              setStatus(
                fetchStatus,
                'ok',
                `Fetched ${filename} (${formatBytes(res.value.bytes.byteLength)}, SHA-256 ${res.value.sha256.slice(0, 12)}…). Loading into step 5…`,
              );
              opts.onStateEvent({ type: 'cors-fetch-ok' });
              opts.onAuthorizedFileLoaded(file, res.value.sha256);
            } catch {
              if (gen !== renderGen) return;
              if (activeController !== null && activeController !== ctl) return;
              activeController = null;
              fetchBtn.disabled = false;
              cancelBtn.disabled = true;
              const reason = 'Could not fetch media directly (CORS or network error).';
              setStatus(
                fetchStatus,
                'blocked',
                `${reason} No proxy is used. Download the file manually and import it in step 5.`,
              );
              opts.onStateEvent({ type: 'cors-fetch-blocked', reason });
            }
          });

          li.append(h('div', { class: 'row' }, fetchBtn, cancelBtn), fetchStatus);
        }

        ul.append(li);
      }
      body.append(ul);
    }

    for (const m of rights.messages) body.append(h('p', { class: 'small' }, m));

    body.append(h('h3', {}, 'Streaming references (playback only, not downloads)'));
    if (rights.streams.length === 0) {
      body.append(h('p', {}, 'The page advertised no streaming renditions.'));
      return;
    }
    body.append(
      h(
        'p',
        { class: 'small' },
        'These are what the page says SoundCloud streams. Bitrates come from preset names (nominal), not measurements. Nothing here can be saved by this app.',
      ),
    );
    for (const g of rankComparableFormats(rights.streams)) {
      const table = h('table', {}, h('caption', {}, g.codec ?? 'Codec not named (adaptive or playlist entries)'));
      table.append(
        h(
          'thead',
          {},
          h('tr', {}, ...['Preset', 'Protocol', 'Nominal bitrate', 'Flags', 'Size estimate'].map((c) => h('th', { scope: 'col' }, c))),
        ),
      );
      const tb = h('tbody');
      for (const s of g.items) {
        const mb = estimateSizeMB(t.durationMs.value, s.bitrateKbps);
        const flags = [s.adaptive ? 'adaptive' : '', s.snipped ? 'preview only' : '', s.quality ?? ''].filter(Boolean).join(', ') || '-';
        tb.append(
          h(
            'tr',
            {},
            h('td', {}, s.preset ?? '-'),
            h('td', {}, s.protocol),
            h('td', {}, s.bitrateKbps === null ? 'unknown' : `${s.bitrateKbps} kbps (nominal)`),
            h('td', {}, flags),
            h('td', {}, mb === null ? 'unknown' : `≈ ${mb.toFixed(2)} MB (estimate)`),
          ),
        );
      }
      table.append(tb);
      body.append(h('div', { class: 'table-wrap' }, table), h('p', { class: 'small' }, g.note));
    }
  }

  return { render, updateState };
}
