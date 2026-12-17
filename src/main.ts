import { normalizeTrackUrl } from './url/normalize';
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
