import type { TrackRecord } from '../model/track';
import { estimateSizeMB, rankComparableFormats } from '../quality/compare';
import { classifyOptions } from '../rights/classify';
import type { EligibilityEvent, EligibilitySnapshot, EligibilityState } from '../rights/state-machine';
import { $, clear, externalLink, formatBytes, h } from './dom';
import { fetchAudioFile, saveFileControls } from './fetch-file';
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

        if (d.resolved && !d.resolved.direct) {
          li.append(h('p', { class: 'small' }, d.resolved.note));
        }
        if (d.canAttemptLocalFetch) {
          const fetchBtn = h(
            'button',
            { type: 'button' },
            d.resolved?.provider ? `Download file (${d.resolved.provider})` : 'Download file',
          );
          const cancelBtn = h('button', { type: 'button', class: 'btn-secondary', disabled: true }, 'Cancel fetch');
          const fetchStatus = h('p', { class: 'small', role: 'status', 'aria-live': 'polite' });
          const saveHolder = h('div');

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
            setStatus(fetchStatus, 'loading', 'Requesting the file directly (no proxy; only known file-host redirects)…');

            try {
              const res = await fetchAudioFile(d.fetchUrl ?? d.destinationUrl, t, {
                signal: ctl.signal,
                allowRedirectHosts: d.resolved?.allowRedirectHosts ?? [],
              });

              if (gen !== renderGen) return;
              if (activeController !== null && activeController !== ctl) return;
              activeController = null;
              fetchBtn.disabled = false;
              cancelBtn.disabled = true;

              if (!res.ok) {
                if (res.error === 'aborted' && ctl.signal.aborted) {
                  setStatus(fetchStatus, 'ready', 'Fetch cancelled.');
                  return;
                }
                const fallback = `${res.message} No proxy is used. Open the link above, download the file yourself, and choose it in step 5.`;
                setStatus(fetchStatus, 'blocked', fallback);
                opts.onStateEvent({ type: 'cors-fetch-blocked', reason: res.message });
                return;
              }
              const { file, sha256 } = res.value;
              setStatus(
                fetchStatus,
                'ok',
                `Fetched ${file.name} (${formatBytes(file.size)}, SHA-256 ${sha256.slice(0, 12)}…). Loaded into step 5 for tagging.`,
              );
              clear(saveHolder);
              saveHolder.append(saveFileControls(file));
              opts.onStateEvent({ type: 'cors-fetch-ok' });
              opts.onAuthorizedFileLoaded(file, sha256);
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

          li.append(h('div', { class: 'row' }, fetchBtn, cancelBtn), fetchStatus, saveHolder);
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
