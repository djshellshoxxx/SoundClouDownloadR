const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i;
const MAX_PART = 60;
const MAX_NAME = 120;
const MAX_FILENAME_BYTES = 255;
const encoder = new TextEncoder();

/** Sanitize a single filename stem (no extension) into a safe, bounded path segment. */
export function sanitizeFilenameStem(s: string | null | undefined, maxLen = MAX_PART): string {
  if (!s) return '';
  let t = s.replace(FORBIDDEN, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');
  if (typeof t.toWellFormed === 'function') t = t.toWellFormed();
  t = [...t].slice(0, maxLen).join('').replace(/[. ]+$/g, '');
  return RESERVED.test(t) ? `_${t}` : t;
}

/**
 * Default `Artist - Title.ext`. Uses the original artist; if unknown, falls back to the uploader
 * and reports `artistFallback` so the UI can say so. Output is always a single safe path segment.
 */
export function suggestFilename(
  input: { artist: string | null; uploader?: string | null; title: string | null },
  ext: string,
): { filename: string; artistFallback: boolean } {
  const artist = sanitizeFilenameStem(input.artist);
  const fallback = artist === '' ? sanitizeFilenameStem(input.uploader) : '';
  const who = artist || fallback;
  const title = sanitizeFilenameStem(input.title);
  let name = who && title ? `${who} - ${title}` : who || title || 'track';
  if ([...name].length > MAX_NAME) name = [...name].slice(0, MAX_NAME).join('').replace(/[. ]+$/g, '');
  return { filename: withFileExtension(name, ext), artistFallback: artist === '' && fallback !== '' };
}

/** Sanitize an audio filename supplied by the retrieval adapter. */
export function sanitizeDownloadFilename(filename: string): string {
  const dot = filename.lastIndexOf('.');
  const title = dot === -1 ? filename : filename.slice(0, dot);
  const ext = dot === -1 ? '' : filename.slice(dot + 1);
  return withFileExtension(sanitizeFilenameStem(title, MAX_NAME) || 'track', ext);
}

function withFileExtension(stem: string, ext: string): string {
  const suffix = /^[a-z0-9]{1,5}$/i.test(ext) ? `.${ext.toLowerCase()}` : '.bin';
  const { read } = encoder.encodeInto(stem, new Uint8Array(MAX_FILENAME_BYTES - suffix.length));
  return `${stem.slice(0, read).replace(/[. ]+$/g, '')}${suffix}`;
}
