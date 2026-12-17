import { normalizeTrackUrl } from './url/normalize';
import { parseImportedSource } from './source/import';
import type { TrackRecord } from './model/track';
import './style.css';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('form');
const input = $<HTMLInputElement>('url');
const status = $('status');
const result = $('result');
const out = $<HTMLAnchorElement>('out');
const removed = $('removed');

form.addEventListener('submit', e => {
  e.preventDefault();
  const r = normalizeTrackUrl(input.value);
  if (!r.ok) {
    result.hidden = true;
    status.textContent = r.message;
    return;
  }
  status.textContent = 'URL normalized.';
  out.href = r.url;
  out.textContent = r.url;
  removed.textContent = r.removedParams.length
    ? `Removed tracking parameters: ${r.removedParams.join(', ')}`
    : 'No tracking parameters found.';
  result.hidden = false;
});

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(out.textContent ?? '');
    status.textContent = 'Copied.';
  } catch {
    status.textContent = 'Copy failed; select the link text manually.';
  }
});

let current: TrackRecord | null = null;
const fields = $('fields');
const streams = $('streams');
const trackBox = $('track');

function row(label: string, value: string) {
  const dt = document.createElement('dt'); dt.textContent = label;
  const dd = document.createElement('dd'); dd.textContent = value;
  fields.append(dt, dd);
}

$('parse').addEventListener('click', () => {
  const norm = normalizeTrackUrl(input.value);
  const r = parseImportedSource($<HTMLTextAreaElement>('src').value, norm.ok ? norm.url : null);
  if (!r.ok) { trackBox.hidden = true; current = null; status.textContent = r.message; return; }
  current = r.track;
  const t = r.track;
  fields.replaceChildren(); streams.replaceChildren();
  const show = (f: { value: unknown; status: string }) => f.value === null ? 'Unknown' : `${f.value} (${f.status})`;
  row('Title', show(t.title)); row('Uploader', show(t.uploader));
  row('Duration (ms)', show(t.durationMs)); row('Genre', show(t.genre));
  row('Published', show(t.createdAt)); row('License', show(t.license));
  row('Download advertised', t.downloadAdvertised === null ? 'Unknown' : t.downloadAdvertised ? 'Yes (verify on official site)' : 'No');
  for (const s of t.streams) {
    const li = document.createElement('li');
    li.textContent = `${s.preset ?? 'unknown preset'} - ${s.protocol}, ${s.codec ?? 'codec not stated'}` +
      (s.bitrateKbps ? `, ~${s.bitrateKbps} kbps nominal` : '') + (s.adaptive ? ', adaptive' : '');
    streams.append(li);
  }
  trackBox.hidden = false;
  status.textContent = 'Source parsed.';
});

$('export').addEventListener('click', () => {
  if (!current) return;
  const blob = new Blob([JSON.stringify(current, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'track-metadata.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
