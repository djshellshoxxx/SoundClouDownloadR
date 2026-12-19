import { AudioWorkerClient } from '../audio/client';
import { analyzePcmSamples, type SignalDiagnostics } from '../audio/diagnostics';
import { suggestFilename } from '../audio/filename';
import { inspectImage, MAX_ARTWORK_BYTES } from '../audio/image';
import { buildTagMeta, type TagSelection } from '../audio/meta';
import { MAX_AUDIO_BYTES, type AudioReport } from '../audio/probe';
import type { WorkerResponse } from '../audio/protocol';
import type { ExportInspection } from '../export/json';
import { readResponseBytesBounded } from '../io/stream';
import type { TrackRecord } from '../model/track';
import type { EligibilityEvent } from '../rights/state-machine';
import { $, clear, formatBytes, formatDuration, h, safeHttpsHref, saveBlob } from './dom';
import { setStatus } from './status';

const MAX_DECODE_BYTES = 50 * 1024 * 1024;

function row(label: string, value: string): HTMLElement {
  return h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, value));
}

function fmtDb(v: number | null): string {
  return v === null ? 'silence / below floor' : `${v.toFixed(2)} dBFS`;
}

function renderDiagnosticsTable(diag: SignalDiagnostics, caption: string): HTMLElement {
  const table = h('table', { class: 'diagnostics-table' }, h('caption', {}, caption));
  const tb = h('tbody');
  tb.append(
    row('Peak level', `${fmtDb(diag.peakDbfs)} (linear ${diag.peakLinear.toFixed(4)})`),
    row('RMS level', fmtDb(diag.rmsDbfs)),
    row('Crest factor', diag.crestFactorDb === null ? 'n/a (silence)' : `${diag.crestFactorDb.toFixed(2)} dB`),
    row('DC offset', diag.dcOffset.toFixed(6)),
    row('Clipped samples (|x| >= 0.9999)', String(diag.clippedSamples)),
    row('Goertzel ~40 Hz (sub-bass)', fmtDb(diag.bandEnergyDb.subBass)),
    row('Goertzel ~120 Hz (bass)', fmtDb(diag.bandEnergyDb.bass)),
    row('Goertzel ~1 kHz (midrange)', fmtDb(diag.bandEnergyDb.midrange)),
    row('Goertzel ~4 kHz (presence)', fmtDb(diag.bandEnergyDb.presence)),
    row('Goertzel ~10 kHz (brilliance)', fmtDb(diag.bandEnergyDb.brilliance)),
    row('Analyzed frames / rate', `${diag.sampleFrames.toLocaleString()} frames @ ${diag.sampleRateHz} Hz (${diag.channels} ch)`),
  );
  table.append(tb);
  return h('div', {}, table, h('p', { class: 'small' }, diag.disclaimer));
}

function describeMp4Tags(mp4: NonNullable<Extract<WorkerResponse, { type: 'inspected'; ok: true }>['mp4']>): string {
  const parts: string[] = [];
  const atomKeys = Object.keys(mp4.atoms);
  if (atomKeys.length) parts.push(`atoms: ${atomKeys.join(', ')}`);
  const freeformKeys = Object.keys(mp4.freeform);
  if (freeformKeys.length) parts.push(`freeform: ${freeformKeys.join(', ')}`);
  if (mp4.pictures.length) parts.push(`${mp4.pictures.length} picture(s)`);
  return parts.length ? `MP4/M4A: ${parts.join('; ')}` : 'MP4/M4A: no tags';
}

export function initAudioPanel(opts: {
  getTrack: () => TrackRecord | null;
  onStateEvent: (event: EligibilityEvent) => void;
  onInspected: (inspection: ExportInspection | undefined) => void;
}): {
  refreshTagForm(): void;
  loadFile(file: File, note?: string): Promise<void>;
} {
  const client = new AudioWorkerClient();
  const audioInput = $<HTMLInputElement>('audio-input');
  const audioStatus = $('audio-status');
  const audioReportEl = $('audio-report');
  const tagResultEl = $('tag-result');
  const progress = $<HTMLProgressElement>('progress');
  const cancelBtn = $<HTMLButtonElement>('cancel');
  const drop = $('drop');
  const tagForm = $<HTMLFormElement>('tag-form');
  const writeTagsBtn = $<HTMLButtonElement>('write-tags');
  const artInput = $<HTMLInputElement>('art-input');
  const artStatus = $('art-status');
  const fetchArt = $<HTMLButtonElement>('fetch-art');

  let audioFile: File | null = null;
  let audioReport: AudioReport | null = null;
  let userArtwork: { bytes: ArrayBuffer; label: string } | null = null;
  let output: { bytes: ArrayBuffer; filename: string } | null = null;

  function busy(on: boolean, text = ''): void {
    progress.hidden = !on;
    cancelBtn.disabled = !on;
    writeTagsBtn.disabled = on;
    audioInput.disabled = on;
    if (on) setStatus(audioStatus, 'loading', text);
  }

  function refreshTagForm(): void {
    const track = opts.getTrack();
    const ready =
      !!track &&
      !!audioReport &&
      (audioReport.container === 'mp3' || audioReport.container === 'flac' || audioReport.container === 'mp4');
    tagForm.hidden = !ready;
    fetchArt.hidden = !track?.artworkUrl.value;
    if (track && audioReport && !ready) {
      tagResultEl.replaceChildren(
        h(
          'p',
          { class: 'notice' },
          'Writing tags into WAV files is not supported in this version. Use "Export metadata JSON" for a sidecar file. Your file is unchanged.',
        ),
      );
    } else if (!track && audioReport) {
      tagResultEl.replaceChildren(
        h('p', { class: 'small' }, 'Import a track page (step 2) to enable tagging from its metadata.'),
      );
    } else if (ready) {
      clear(tagResultEl);
    }
  }

  cancelBtn.addEventListener('click', () => {
    client.cancel();
    busy(false);
    setStatus(audioStatus, 'ready', 'Cancelled. Your file was not changed.');
  });

  audioInput.addEventListener('change', () => {
    const f = audioInput.files?.[0];
    if (f) void selectAudio(f, true);
  });
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer?.files[0];
    if (f) void selectAudio(f, true);
  });

  async function selectAudio(f: File, emitSelected: boolean, note?: string): Promise<void> {
    audioFile = f;
    audioReport = null;
    output = null;
    clear(audioReportEl);
    clear(tagResultEl);
    opts.onInspected(undefined);
    if (emitSelected) opts.onStateEvent({ type: 'local-file-selected' });
    refreshTagForm();
    if (f.size > MAX_AUDIO_BYTES) {
      const msg = `File is ${formatBytes(f.size)}. The limit is ${formatBytes(MAX_AUDIO_BYTES)}.`;
      setStatus(audioStatus, 'invalid', msg);
      opts.onStateEvent({ type: 'audio-inspected', ok: false, reason: msg });
      return;
    }
    busy(true, note ? `${note} Starting inspection…` : 'Starting…');
    try {
      const bytes = await f.arrayBuffer();
      if (audioFile !== f) return;
      const res = await client.run({ type: 'inspect', bytes }, [bytes], (s) =>
        setStatus(audioStatus, 'loading', `${s}…`),
      );
      if (audioFile !== f) return;
      busy(false);
      renderInspect(f, res, note);
    } catch (e) {
      if (audioFile !== f) return;
      busy(false);
      const msg = e instanceof Error ? e.message : 'Inspection failed.';
      setStatus(audioStatus, 'error', msg);
      opts.onStateEvent({ type: 'audio-inspected', ok: false, reason: msg });
    }
  }

  function renderInspect(f: File, res: WorkerResponse, note?: string): void {
    if (res.type === 'failed') {
      setStatus(audioStatus, 'error', res.message);
      opts.onStateEvent({ type: 'audio-inspected', ok: false, reason: res.message });
      return;
    }
    if (res.type !== 'inspected') return;
    if (!res.ok) {
      setStatus(audioStatus, res.error === 'unsupported' ? 'unsupported' : 'error', res.message);
      opts.onStateEvent({ type: 'audio-inspected', ok: false, reason: res.message });
      return;
    }
    const r = res.report;
    audioReport = r;
    const statusText = note ? `Inspected ${f.name}. ${note}` : `Inspected ${f.name}.`;
    setStatus(audioStatus, 'ok', statusText);
    opts.onInspected({
      sha256: res.sha256,
      container: r.container,
      codec: r.codec,
      lossless: r.lossless,
      sampleRateHz: r.sampleRateHz,
      channels: r.channels,
      durationSec: r.durationSec,
    });
    opts.onStateEvent({
      type: 'audio-inspected',
      ok: true,
      reason: `Inspected ${r.container.toUpperCase()} (${r.codec}).`,
    });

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
      row(
        'Measured average',
        r.bitrate.averageKbps === null
          ? 'unknown'
          : `${Math.round(r.bitrate.averageKbps)} kbps (audio data only; includes container overhead)`,
      ),
      row('Variable bitrate', r.bitrate.vbr === null ? 'unknown' : r.bitrate.vbr ? 'yes' : 'no'),
      row('Size', formatBytes(r.sizeBytes)),
      row('SHA-256', res.sha256),
    );
    if (res.id3) b.append(row('Existing tags', `ID3v2.${res.id3.version}: ${res.id3.frameIds.join(', ') || 'no frames'}`));
    if (res.flac) {
      b.append(
        row(
          'Existing tags',
          `FLAC: ${Object.keys(res.flac.comments).join(', ') || 'no comments'}${res.flac.pictures.length ? `; ${res.flac.pictures.length} picture(s)` : ''}`,
        ),
      );
    }
    if (res.mp4) b.append(row('Existing tags', describeMp4Tags(res.mp4)));
    t.append(b);
    audioReportEl.append(
      t,
      h(
        'p',
        { class: 'small' },
        'Bitrate is a technical property, not a measure of how good something sounds. Converting a lossy file to a lossless format does not restore anything that was lost.',
      ),
    );
    for (const n of r.notes) audioReportEl.append(h('p', { class: 'small' }, n));

    if (r.container === 'wav' && res.diagnostics) {
      audioReportEl.append(renderDiagnosticsTable(res.diagnostics, 'WAV signal diagnostics (measured locally)'));
    } else if (r.container !== 'wav' && f.size <= MAX_DECODE_BYTES) {
      const diagSlot = h('div');
      const diagBtn = h(
        'button',
        { type: 'button', class: 'btn-secondary' },
        'Measure waveform diagnostics (decodes locally)',
      );
      const diagStatus = h('p', { class: 'small', role: 'status', 'aria-live': 'polite' });
      diagBtn.addEventListener('click', async () => {
        diagBtn.disabled = true;
        clear(diagSlot);
        setStatus(diagStatus, 'loading', 'Decoding audio locally with Web Audio API…');
        const AudioCtx = window.AudioContext;
        if (typeof AudioCtx !== 'function') {
          setStatus(diagStatus, 'unsupported', 'Web Audio API is not available in this browser.');
          diagBtn.disabled = false;
          return;
        }
        const ctx = new AudioCtx();
        try {
          const raw = await f.arrayBuffer();
          const decoded = await ctx.decodeAudioData(raw.slice(0));
          if (audioFile !== f) return;
          const channels: Float32Array[] = [];
          for (let i = 0; i < decoded.numberOfChannels; i++) {
            channels.push(decoded.getChannelData(i));
          }
          const diagRes = analyzePcmSamples(channels, decoded.sampleRate);
          if (!diagRes.ok) {
            setStatus(diagStatus, 'error', diagRes.message);
            diagBtn.disabled = false;
            return;
          }
          setStatus(diagStatus, 'ok', 'Waveform diagnostics measured locally.');
          diagSlot.append(renderDiagnosticsTable(diagRes.value, 'Decoded waveform diagnostics (measured locally)'));
        } catch {
          if (audioFile !== f) return;
          setStatus(diagStatus, 'error', 'Browser could not decode this file for waveform diagnostics.');
          diagBtn.disabled = false;
        } finally {
          await ctx.close().catch(() => {});
        }
      });
      audioReportEl.append(h('div', { class: 'row' }, diagBtn), diagStatus, diagSlot);
    }

    refreshTagForm();
  }

  async function setArtwork(bytes: ArrayBuffer, label: string): Promise<void> {
    const info = inspectImage(new Uint8Array(bytes));
    if (!info.ok) {
      userArtwork = null;
      setStatus(artStatus, 'invalid', info.message);
      return;
    }
    userArtwork = { bytes, label };
    setStatus(
      artStatus,
      'ok',
      `${label}: ${info.value.mime}, ${info.value.width}×${info.value.height}, ${formatBytes(bytes.byteLength)}.`,
    );
  }

  artInput.addEventListener('change', async () => {
    const f = artInput.files?.[0];
    userArtwork = null;
    if (!f) return;
    if (f.size > MAX_ARTWORK_BYTES) return setStatus(artStatus, 'invalid', 'Artwork is larger than 5 MiB.');
    await setArtwork(await f.arrayBuffer(), f.name);
  });

  fetchArt.addEventListener('click', async () => {
    const href = safeHttpsHref(opts.getTrack()?.artworkUrl.value);
    if (!href) return;
    setStatus(artStatus, 'loading', 'Requesting artwork directly from the image host…');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15_000);
    try {
      const res = await fetch(href, {
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: ctl.signal,
      });
      if (res.type === 'opaqueredirect' || res.redirected) {
        await res.body?.cancel().catch(() => {});
        throw new Error('redirect blocked');
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      const bytes = await readResponseBytesBounded(res, MAX_ARTWORK_BYTES, ctl.signal);
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      await setArtwork(buf, 'Fetched artwork');
    } catch (e) {
      if (e instanceof RangeError) {
        setStatus(artStatus, 'invalid', 'Artwork exceeded the 5 MiB limit.');
      } else {
        setStatus(
          artStatus,
          'blocked',
          'The browser or image host blocked this request, which is expected. No proxy is used. Save the image yourself and choose the file above. The advertised image may also be small.',
        );
      }
    } finally {
      clearTimeout(timer);
    }
  });

  tagForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const track = opts.getTrack();
    if (!track || !audioFile || !audioReport) return;
    const fd = new FormData(tagForm);
    const sel = Object.fromEntries(
      ['title', 'artist', 'genre', 'description', 'urls', 'date', 'copyright', 'trackId'].map((k) => [k, fd.has(k)]),
    ) as unknown as TagSelection;
    const { meta, artistFallback, notes } = buildTagMeta(track, sel);
    if (Object.keys(meta).length === 0 && !userArtwork) {
      setStatus(audioStatus, 'invalid', 'Select at least one field or a cover image.');
      return;
    }
    clear(tagResultEl);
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
      if (!res.ok) {
        return setStatus(audioStatus, res.error === 'unsupported-container' ? 'unsupported' : 'error', res.message);
      }
      const ext = res.report.container === 'mp3' ? 'mp3' : res.report.container === 'flac' ? 'flac' : 'm4a';
      const mime = ext === 'mp3' ? 'audio/mpeg' : ext === 'flac' ? 'audio/flac' : 'audio/mp4';
      const name = suggestFilename(
        { artist: track.originalArtist.value, uploader: track.uploader.value, title: track.title.value },
        ext,
      );
      output = { bytes: res.bytes, filename: name.filename };
      setStatus(audioStatus, 'ok', 'Tags written to a new copy and verified.');
      const save = h('button', { type: 'button' }, `Save ${name.filename}`);
      save.addEventListener('click', () => {
        if (!output) return;
        saveBlob(output.bytes, output.filename, mime);
        opts.onStateEvent({ type: 'file-saved' });
      });
      tagResultEl.append(
        h('h3', {}, 'Result'),
        h(
          'p',
          {},
          `Written: ${res.report.tagsWritten.join(', ') || 'none'}${res.report.pictureWritten ? ', cover art' : ''}. Size ${formatBytes(res.report.sizeBytes)}. SHA-256 ${res.sha256}`,
        ),
        h(
          'p',
          {},
          'Verified after writing: the audio bytes are identical to your original (no re-encoding), the stream properties match, and every tag read back correctly.',
        ),
        ...(artistFallback
          ? [h('p', { class: 'notice' }, 'The page names no original artist, so the uploader name was used as the artist.')]
          : []),
        ...notes.map((n) => h('p', { class: 'small' }, n)),
        ...res.report.warnings.map((w) => h('p', { class: 'notice' }, w)),
        h('div', { class: 'row' }, save),
      );
    } catch (e) {
      busy(false);
      setStatus(audioStatus, 'error', e instanceof Error ? e.message : 'Writing tags failed.');
    }
  });

  async function loadFile(file: File, note?: string): Promise<void> {
    await selectAudio(file, !note, note);
  }

  return { refreshTagForm, loadFile };
}
