import type { TrackRecord } from '../model/track';
import { MAX_SOURCE_CHARS, parseImportedSource } from '../source/import';
import { $ } from './dom';
import { setStatus } from './status';

export function initSourcePanel(opts: {
  getCleanUrl: () => string | null;
  onTrackParsed: (track: TrackRecord) => void;
}): void {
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
    const cleanUrl = opts.getCleanUrl();
    const r = parseImportedSource(text, cleanUrl ? { userUrl: cleanUrl } : {});
    // Drop the raw source right away: it can hold viewer details and is no longer needed.
    sourceInput.value = '';
    sourceFile.value = '';
    text = '';
    if (!r.ok) {
      setStatus(sourceStatus, r.error === 'unsupported-kind' ? 'unsupported' : 'invalid', r.message);
      return;
    }
    setStatus(
      sourceStatus,
      'ok',
      `Track read from the imported page.${r.value.warnings.length ? ` ${r.value.warnings.join(' ')}` : ''} The raw source was cleared.`,
    );
    opts.onTrackParsed(r.value.record);
    $('h-track').focus();
  });
}
