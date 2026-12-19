import { suggestFilename } from '../audio/filename';
import { exportMetadata, type ExportInspection } from '../export/json';
import type { TrackRecord } from '../model/track';
import { isSndcdnHost } from '../url/normalize';
import { $, clear, externalLink, formatDuration, h, safeHttpsHref, saveBlob } from './dom';

function statusBadge(f: { status: string; source?: string } | string): HTMLElement {
  const { status, source } = typeof f === 'string' ? { status: f, source: undefined } : f;
  const label =
    status === 'advertised'
      ? source === 'soundcloud-public'
        ? 'from SoundCloud oEmbed'
        : 'from imported page'
      : status === 'unknown'
        ? 'unknown'
        : status;
  return h('span', { class: 'badge' }, label);
}

function safeSndcdnHref(url: string | null | undefined): string | null {
  const href = safeHttpsHref(url);
  if (!href) return null;
  try {
    return isSndcdnHost(new URL(href).hostname) ? href : null;
  } catch {
    return null;
  }
}

export function initTrackPanel(opts: {
  getInspection: () => ExportInspection | undefined;
}): { render(track: TrackRecord): void } {
  let currentTrack: TrackRecord | null = null;
  const section = $('track-section');
  const body = $('track-body');
  const exportBtn = $('export-json');
  const exportNote = h('p', { class: 'small', role: 'status', 'aria-live': 'polite' });
  exportBtn.parentElement?.after(exportNote);

  exportBtn.addEventListener('click', () => {
    if (!currentTrack) return;
    const { filename, artistFallback } = suggestFilename(
      {
        artist: currentTrack.originalArtist.value,
        uploader: currentTrack.uploader.value,
        title: currentTrack.title.value,
      },
      'json',
    );
    const inspection = opts.getInspection();
    saveBlob(exportMetadata(currentTrack, inspection ? { inspection } : {}), filename, 'application/json');
    exportNote.textContent = artistFallback
      ? `Exported ${filename}. Note: no original artist was named on the page, so the uploader name was used.`
      : `Exported ${filename}.`;
  });

  function render(t: TrackRecord): void {
    currentTrack = t;
    section.hidden = false;
    exportNote.textContent = '';
    clear(body);
    const dl = h('dl', { class: 'fields' });
    const add = (label: string, content: Node | string | null, status: { status: string; source?: string } | string) => {
      dl.append(
        h('dt', {}, label),
        h('dd', {}, content ?? h('em', {}, 'Not stated in the page'), statusBadge(status)),
      );
    };
    add('Title', t.title.value, t.title);
    add(
      'Uploader',
      t.uploader.value && t.uploaderUrl.value ? externalLink(t.uploaderUrl.value, t.uploader.value) : t.uploader.value,
      t.uploader,
    );
    add('Original artist', t.originalArtist.value, t.originalArtist);
    add('Duration', t.durationMs.value === null ? null : formatDuration(t.durationMs.value / 1000), t.durationMs);
    add('Published', t.createdAt.value, t.createdAt);
    add('Genre', t.genre.value, t.genre);
    add('License', t.license.value, t.license);
    add(
      'Downloads enabled by uploader',
      t.downloadFlag.value === null ? null : t.downloadFlag.value ? 'Yes' : 'No',
      t.downloadFlag,
    );
    add('Track page', externalLink(t.canonicalUrl, t.canonicalUrl), 'advertised');
    body.append(dl);

    if (t.description.value) {
      body.append(h('details', { open: true }, h('summary', {}, 'Description'), h('pre', {}, t.description.value)));
    }

    if (t.artworkUrl.value) {
      const url = t.artworkUrl.value;
      const slot = h('div');
      const btn = h('button', { type: 'button', class: 'btn-secondary' }, 'Load artwork preview (contacts sndcdn.com)');
      btn.addEventListener('click', () => {
        const href = safeSndcdnHref(url);
        if (!href) {
          slot.replaceChildren(
            h('p', { class: 'notice' }, 'Artwork preview withheld: host is not an allowed https *.sndcdn.com address.'),
          );
          return;
        }
        slot.replaceChildren(
          h('img', {
            class: 'art',
            src: href,
            alt: `Artwork for ${t.title.value ?? 'this track'}`,
            referrerpolicy: 'no-referrer',
            crossorigin: 'anonymous',
            decoding: 'async',
          }),
        );
      });
      body.append(
        h(
          'p',
          {},
          'Artwork is not loaded automatically, so this page makes no request to SoundCloud servers until you ask.',
        ),
        btn,
        slot,
      );
    }
  }

  return { render };
}
