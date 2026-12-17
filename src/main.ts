import './styles.css';
import { METADATA_ADAPTER, resolveMetadata } from './adapters/metadata';
import { AudioWorkerClient } from './audio/client';
import { suggestFilename } from './audio/filename';
import { inspectImage, MAX_ARTWORK_BYTES } from './audio/image';
import { buildTagMeta, type TagSelection } from './audio/meta';
import { MAX_AUDIO_BYTES, type AudioReport } from './audio/probe';
import type { WorkerResponse } from './audio/protocol';
import { exportMetadata } from './export/json';
import type { TrackRecord } from './model/track';
import { estimateSizeMB, rankComparableFormats } from './quality/compare';
import { classifyOptions } from './rights/classify';
import { MAX_SOURCE_CHARS, parseImportedSource } from './source/import';
import { $, clear, externalLink, formatBytes, formatDuration, h, saveBlob, safeHttpsHref } from './ui/dom';
import { normalizeTrackUrl, type UrlError } from './url/normalize';

type StatusKind = 'ready' | 'loading' | 'ok' | 'invalid' | 'unsupported' | 'private' | 'blocked' | 'error';

function setStatus(el: HTMLElement, kind: StatusKind, text: string): void {
  el.className = `status status-${kind}`;
  el.textContent = text;
}

const client = new AudioWorkerClient();
let cleanUrl: string | null = null;
let track: TrackRecord | null = null;
let audioFile: File | null = null;
let audioReport: AudioReport | null = null;
let userArtwork: { bytes: ArrayBuffer; label: string } | null = null;
let output: { bytes: ArrayBuffer; filename: string } | null = null;

// ---- 1. URL ---------------------------------------------------------------------------------

const urlInput = $<HTMLInputElement>('url-input');
const urlStatus = $('url-status');
const useClean = $<HTMLButtonElement>('use-clean');
const copyClean = $<HTMLButtonElement>('copy-clean');

$('adapter-note').textContent = `Automatic retrieval is unavailable. ${METADATA_ADAPTER.reason}`;

const UNSUPPORTED: ReadonlySet<UrlError> = new Set(['unsupported-host', 'unsupported-path', 'unsupported-scheme', 'unsupported-port']);

$<HTMLFormElement>('url-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const r = normalizeTrackUrl(urlInput.value);
  useClean.disabled = copyClean.disabled = true;
  $('clean-wrap').hidden = true;
  $('private-note').hidden = true;
  if (!r.ok) {
    cleanUrl = null;
    setStatus(urlStatus, UNSUPPORTED.has(r.error) ? 'unsupported' : 'invalid', r.message);
    clear($('open-track'));
    $('open-track').textContent = '(enter a valid URL first)';
    return;
  }
  cleanUrl = r.value.url;
  $('clean-url').textContent = cleanUrl;
  $('clean-wrap').hidden = false;
  useClean.disabled = copyClean.disabled = false;
  $('private-note').hidden = !r.value.hasPrivateToken;
  const removed = r.value.removedParams.length ? ` Removed tracking: ${r.value.removedParams.join(', ')}.` : ' No tracking parameters found.';
  setStatus(urlStatus, 'loading', `URL looks good.${removed} Checking for an approved metadata route…`);
  const open = $('open-track');
  clear(open);
  open.append(externalLink(cleanUrl, 'Open the track page'));
  const meta = await resolveMetadata(cleanUrl);
  if (!meta.ok) {
    setStatus(urlStatus, r.value.hasPrivateToken ? 'private' : 'blocked', `URL is valid.${removed} Automatic retrieval is blocked by design: import the page source in step 2.`);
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

// ---- 2. Page source -------------------------------------------------------------------------

const sourceInput = $<HTMLTextAreaElement>('source-input');
const sourceFile = $<HTMLInputElement>('source-file');
const sourceStatus = $('source-status');

$<HTMLFormElement>('source-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  let text = sourceInput.value;
  const f = sourceFile.files?.[0];
  if (f) {
    if (f.size > MAX_SOURCE_CHARS * 2) {
      setStatus(sourceStatus, 'invalid', 'That file is larger than 5 MiB, so it is probably not a track page.');
      return;
    }
    text = await f.text();
  }
  if (text.trim() === '') {
    setStatus(sourceStatus, 'invalid', 'Paste the page source or choose a file first.');
    return;
  }
  setStatus(sourceStatus, 'loading', 'Reading page source…');
  const r = parseImportedSource(text, cleanUrl ? { userUrl: cleanUrl } : {});
  // Drop the raw source right away: it can hold viewer details and is no longer needed.
  sourceInput.value = '';
  sourceFile.value = '';
  text = '';
  if (!r.ok) {
    setStatus(sourceStatus, r.error === 'unsupported-kind' ? 'unsupported' : 'invalid', r.message);
    return;
  }
  track = r.value.record;
  output = null;
  setStatus(sourceStatus, 'ok', `Track read from the imported page.${r.value.warnings.length ? ` ${r.value.warnings.join(' ')}` : ''} The raw source was cleared.`);
  renderTrack(track);
  renderOptions(track);
  refreshTagForm();
  $('h-track').focus();
});

// ---- 3. Track overview ----------------------------------------------------------------------

function statusBadge(status: string): HTMLElement {
  const label = status === 'advertised' ? 'from imported page' : status === 'unknown' ? 'unknown' : status;
  return h('span', { class: 'badge' }, label);
}

function renderTrack(t: TrackRecord): void {
  $('track-section').hidden = false;
  const body = $('track-body');
  clear(body);
  const dl = h('dl', { class: 'fields' });
  const add = (label: string, content: Node | string | null, status: string) => {
    dl.append(h('dt', {}, label), h('dd', {}, content ?? h('em', {}, 'Not stated in the page'), statusBadge(status)));
  };
  add('Title', t.title.value, t.title.status);
  add('Uploader', t.uploader.value && t.uploaderUrl.value ? externalLink(t.uploaderUrl.value, t.uploader.value) : t.uploader.value, t.uploader.status);
  add('Original artist', t.originalArtist.value, t.originalArtist.status);
  add('Duration', t.durationMs.value === null ? null : formatDuration(t.durationMs.value / 1000), t.durationMs.status);
  add('Published', t.createdAt.value, t.createdAt.status);
  add('Genre', t.genre.value, t.genre.status);
  add('License', t.license.value, t.license.status);
  add('Downloads enabled by uploader', t.downloadFlag.value === null ? null : t.downloadFlag.value ? 'Yes' : 'No', t.downloadFlag.status);
  add('Track page', externalLink(t.canonicalUrl, t.canonicalUrl), 'advertised');
  body.append(dl);

  if (t.description.value) {
    body.append(h('details', { open: true }, h('summary', {}, 'Description'), h('pre', {}, t.description.value)));
  }

  if (t.artworkUrl.value) {
    const url = t.artworkUrl.value;
    const slot = h('div');
    const btn = h('button', { type: 'button' }, 'Load artwork preview (contacts sndcdn.com)');
    btn.addEventListener('click', () => {
      const href = safeHttpsHref(url);
      if (!href) return;
      slot.replaceChildren(h('img', { class: 'art', src: href, alt: `Artwork for ${t.title.value ?? 'this track'}`, referrerpolicy: 'no-referrer', crossorigin: 'anonymous', decoding: 'async' }));
    });
    body.append(h('p', {}, 'Artwork is not loaded automatically, so this page makes no request to SoundCloud servers until you ask.'), btn, slot);
  }
}

$('export-json').addEventListener('click', () => {
  if (!track) return;
  const { filename } = suggestFilename({ artist: track.originalArtist.value, uploader: track.uploader.value, title: track.title.value }, 'json');
  saveBlob(exportMetadata(track), filename, 'application/json');
});

// ---- 4. Audio options -----------------------------------------------------------------------

const DOWNLOAD_STATE: Record<string, string> = {
  'not-advertised': 'No download is offered for this track.',
  'link-offered': 'The uploader offers a link. Check where it goes before you use it.',
  'requires-official-site': 'The uploader enabled downloads. Getting the file happens on SoundCloud (sign-in or other conditions may apply there).',
};

function renderOptions(t: TrackRecord): void {
  $('options-section').hidden = false;
  const body = $('options-body');
  clear(body);
  const rights = classifyOptions(t);

  body.append(h('h3', {}, 'Downloads'), h('p', { class: 'status status-ok' }, DOWNLOAD_STATE[rights.state] ?? ''));
  if (rights.downloads.length > 0) {
    const ul = h('ul');
    for (const d of rights.downloads) {
      ul.append(h('li', {}, externalLink(d.destinationUrl, d.title), h('br'), h('span', { class: 'small' }, `${d.source === 'official' ? 'Official' : 'Artist-provided'} · ${d.warning}`)));
    }
    body.append(ul);
  }
  for (const m of rights.messages) body.append(h('p', { class: 'small' }, m));

  body.append(h('h3', {}, 'Streaming references (playback only, not downloads)'));
  if (rights.streams.length === 0) {
    body.append(h('p', {}, 'The page advertised no streaming renditions.'));
    return;
  }
  body.append(h('p', { class: 'small' }, 'These are what the page says SoundCloud streams. Bitrates come from preset names (nominal), not measurements. Nothing here can be saved by this app.'));
  for (const g of rankComparableFormats(rights.streams)) {
    const table = h('table', {}, h('caption', {}, g.codec ?? 'Codec not named (adaptive or playlist entries)'));
    table.append(h('thead', {}, h('tr', {}, ...['Preset', 'Protocol', 'Nominal bitrate', 'Flags', 'Size estimate'].map((c) => h('th', { scope: 'col' }, c)))));
    const tb = h('tbody');
    for (const s of g.items) {
      const mb = estimateSizeMB(t.durationMs.value, s.bitrateKbps);
      const flags = [s.adaptive ? 'adaptive' : '', s.snipped ? 'preview only' : '', s.quality ?? ''].filter(Boolean).join(', ') || '-';
      tb.append(h('tr', {}, h('td', {}, s.preset ?? '-'), h('td', {}, s.protocol), h('td', {}, s.bitrateKbps === null ? 'unknown' : `${s.bitrateKbps} kbps (nominal)`), h('td', {}, flags), h('td', {}, mb === null ? 'unknown' : `≈ ${mb.toFixed(2)} MB (estimate)`)));
    }
    table.append(tb);
    body.append(table, h('p', { class: 'small' }, g.note));
  }
}

// ---- 5. Local audio -------------------------------------------------------------------------

const audioInput = $<HTMLInputElement>('audio-input');
const audioStatus = $('audio-status');
const progress = $<HTMLProgressElement>('progress');
const cancelBtn = $<HTMLButtonElement>('cancel');
const drop = $('drop');

function busy(on: boolean, text = ''): void {
  progress.hidden = !on;
  cancelBtn.disabled = !on;
  $<HTMLButtonElement>('write-tags').disabled = on;
  audioInput.disabled = on;
  if (on) setStatus(audioStatus, 'loading', text);
}

cancelBtn.addEventListener('click', () => {
  client.cancel();
  busy(false);
  setStatus(audioStatus, 'ready', 'Cancelled. Your file was not changed.');
});

audioInput.addEventListener('change', () => {
  const f = audioInput.files?.[0];
  if (f) void selectAudio(f);
});
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer?.files[0];
  if (f) void selectAudio(f);
});

async function selectAudio(f: File): Promise<void> {
  audioFile = f;
  audioReport = null;
  output = null;
  clear($('audio-report'));
  clear($('tag-result'));
  refreshTagForm();
  if (f.size > MAX_AUDIO_BYTES) {
    setStatus(audioStatus, 'invalid', `File is ${formatBytes(f.size)}. The limit is ${formatBytes(MAX_AUDIO_BYTES)}.`);
    return;
  }
  busy(true, 'Starting…');
  try {
    const bytes = await f.arrayBuffer();
    const res = await client.run({ type: 'inspect', bytes }, [bytes], (s) => setStatus(audioStatus, 'loading', `${s}…`));
    busy(false);
    renderInspect(res);
  } catch (e) {
    busy(false);
    setStatus(audioStatus, 'error', e instanceof Error ? e.message : 'Inspection failed.');
  }
}

function row(label: string, value: string): HTMLElement {
  return h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, value));
}

function renderInspect(res: WorkerResponse): void {
  if (res.type === 'failed') return setStatus(audioStatus, 'error', res.message);
  if (res.type !== 'inspected') return;
  if (!res.ok) return setStatus(audioStatus, res.error === 'unsupported' ? 'unsupported' : 'error', res.message);
  const r = res.report;
  audioReport = r;
  setStatus(audioStatus, 'ok', `Inspected ${audioFile?.name ?? 'file'}.`);
  const t = h('table', {}, h('caption', {}, 'Technical details (measured from the file you chose)'));
  const b = h('tbody');
  b.append(
    row('Container / codec', `${r.container.toUpperCase()} / ${r.codec}`),
    row('Compression', r.lossless ? 'Lossless codec' : 'Lossy codec'),
    row('Sample rate', r.sampleRateHz ? `${r.sampleRateHz} Hz` : 'unknown'),
    row('Channels', r.channels ? String(r.channels) : 'unknown'),
    row('Bit depth', r.bitDepth ? `${r.bitDepth}-bit` : 'n/a (lossy)'),
    row('Duration', formatDuration(r.durationSec)),
    row('Declared bitrate', r.bitrate.nominalKbps === null ? 'not declared or variable' : `${Math.round(r.bitrate.nominalKbps)} kbps`),
    row('Measured average', r.bitrate.averageKbps === null ? 'unknown' : `${Math.round(r.bitrate.averageKbps)} kbps (audio data only; includes container overhead)`),
    row('Variable bitrate', r.bitrate.vbr === null ? 'unknown' : r.bitrate.vbr ? 'yes' : 'no'),
    row('Size', formatBytes(r.sizeBytes)),
    row('SHA-256', res.sha256),
  );
  if (res.id3) b.append(row('Existing tags', `ID3v2.${res.id3.version}: ${res.id3.frameIds.join(', ') || 'no frames'}`));
  if (res.flac) b.append(row('Existing tags', `FLAC: ${Object.keys(res.flac.comments).join(', ') || 'no comments'}${res.flac.pictures.length ? `; ${res.flac.pictures.length} picture(s)` : ''}`));
  t.append(b);
  $('audio-report').append(t, h('p', { class: 'small' }, 'Bitrate is a technical property, not a measure of how good something sounds. Converting a lossy file to a lossless format does not restore anything that was lost.'));
  for (const n of r.notes) $('audio-report').append(h('p', { class: 'small' }, n));
  refreshTagForm();
}

// ---- Tagging --------------------------------------------------------------------------------

const tagForm = $<HTMLFormElement>('tag-form');
const artInput = $<HTMLInputElement>('art-input');
const artStatus = $('art-status');
const fetchArt = $<HTMLButtonElement>('fetch-art');

function refreshTagForm(): void {
  const ready = !!track && !!audioReport && (audioReport.container === 'mp3' || audioReport.container === 'flac');
  tagForm.hidden = !(track && audioReport);
  fetchArt.hidden = !track?.artworkUrl.value;
  if (track && audioReport && !ready) {
    $('tag-result').replaceChildren(h('p', { class: 'notice' }, `Writing tags into ${audioReport.container === 'wav' ? 'WAV' : 'MP4/M4A'} files is not supported in this version. Use "Export metadata JSON" for a sidecar file. Your file is unchanged.`));
    tagForm.hidden = true;
  } else if (!track && audioReport) {
    $('tag-result').replaceChildren(h('p', { class: 'small' }, 'Import a track page (step 2) to enable tagging from its metadata.'));
  }
}

async function setArtwork(bytes: ArrayBuffer, label: string): Promise<void> {
  const info = inspectImage(new Uint8Array(bytes));
  if (!info.ok) {
    userArtwork = null;
    setStatus(artStatus, 'invalid', info.message);
    return;
  }
  userArtwork = { bytes, label };
  setStatus(artStatus, 'ok', `${label}: ${info.value.mime}, ${info.value.width}×${info.value.height}, ${formatBytes(bytes.byteLength)}.`);
}

artInput.addEventListener('change', async () => {
  const f = artInput.files?.[0];
  userArtwork = null;
  if (!f) return;
  if (f.size > MAX_ARTWORK_BYTES) return setStatus(artStatus, 'invalid', 'Artwork is larger than 5 MiB.');
  await setArtwork(await f.arrayBuffer(), f.name);
});

fetchArt.addEventListener('click', async () => {
  const href = safeHttpsHref(track?.artworkUrl.value);
  if (!href) return;
  setStatus(artStatus, 'loading', 'Requesting artwork directly from the image host…');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = await fetch(href, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') ?? '0');
    if (len > MAX_ARTWORK_BYTES) throw new Error('too large');
    const buf = await res.arrayBuffer();
    await setArtwork(buf, 'Fetched artwork');
  } catch {
    setStatus(artStatus, 'blocked', 'The browser or image host blocked this request, which is expected. No proxy is used. Save the image yourself and choose the file above. The advertised image may also be small.');
  } finally {
    clearTimeout(timer);
  }
});

tagForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (!track || !audioFile || !audioReport) return;
  const fd = new FormData(tagForm);
  const sel = Object.fromEntries(['title', 'artist', 'genre', 'description', 'urls', 'date', 'copyright', 'trackId'].map((k) => [k, fd.has(k)])) as unknown as TagSelection;
  const { meta, artistFallback, notes } = buildTagMeta(track, sel);
  if (Object.keys(meta).length === 0 && !userArtwork) {
    setStatus(audioStatus, 'invalid', 'Select at least one field or a cover image.');
    return;
  }
  clear($('tag-result'));
  output = null;
  busy(true, 'Starting…');
  try {
    const bytes = await audioFile.arrayBuffer();
    const art = userArtwork ? userArtwork.bytes.slice(0) : undefined;
    const req = art ? { type: 'tag' as const, bytes, meta, artwork: art } : { type: 'tag' as const, bytes, meta };
    const res = await client.run(req, art ? [bytes, art] : [bytes], (s) => setStatus(audioStatus, 'loading', `${s}…`));
    busy(false);
    if (res.type === 'failed') return setStatus(audioStatus, 'error', res.message);
    if (res.type !== 'tagged') return;
    if (!res.ok) return setStatus(audioStatus, res.error === 'unsupported-container' ? 'unsupported' : 'error', res.message);
    const ext = res.report.container === 'mp3' ? 'mp3' : 'flac';
    const name = suggestFilename({ artist: track.originalArtist.value, uploader: track.uploader.value, title: track.title.value }, ext);
    output = { bytes: res.bytes, filename: name.filename };
    setStatus(audioStatus, 'ok', 'Tags written to a new copy and verified.');
    const out = $('tag-result');
    const mime = ext === 'mp3' ? 'audio/mpeg' : 'audio/flac';
    const save = h('button', { type: 'button' }, `Save ${name.filename}`);
    save.addEventListener('click', () => { if (output) saveBlob(output.bytes, output.filename, mime); });
    out.append(
      h('h3', {}, 'Result'),
      h('p', {}, `Written: ${res.report.tagsWritten.join(', ') || 'none'}${res.report.pictureWritten ? ', cover art' : ''}. Size ${formatBytes(res.report.sizeBytes)}. SHA-256 ${res.sha256}`),
      h('p', {}, 'Verified after writing: the compressed audio bytes are identical to your original (no re-encoding), the stream properties match, and every tag read back correctly.'),
      ...(artistFallback ? [h('p', { class: 'notice' }, 'The page names no original artist, so the uploader name was used as the artist.')] : []),
      ...notes.map((n) => h('p', { class: 'small' }, n)),
      ...res.report.warnings.map((w) => h('p', { class: 'notice' }, w)),
      h('div', { class: 'row' }, save),
    );
  } catch (e) {
    busy(false);
    setStatus(audioStatus, 'error', e instanceof Error ? e.message : 'Writing tags failed.');
  }
});
