const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_PART = 60;
const MAX_NAME = 120;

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
  const safeExt = /^[a-z0-9]{1,5}$/i.test(ext) ? ext.toLowerCase() : 'bin';
  return { filename: `${name}.${safeExt}`, artistFallback: artist === '' && fallback !== '' };
}
