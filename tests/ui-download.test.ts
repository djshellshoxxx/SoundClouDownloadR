import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retrieveAuthorizedTrack } from '../src/adapters/trackRetrieval';
import { initDownloadPanel } from '../src/ui/download-panel';
import { saveBlob } from '../src/ui/dom';

vi.mock(import('../src/adapters/trackRetrieval'), { spy: true });
vi.mock(import('../src/ui/dom'), async (original) => ({
  ...(await original()),
  saveBlob: vi.fn(),
}));

class Control extends EventTarget {
  disabled = false;
  hidden = false;
  textContent = '';
  value = '';
  private attrs = new Map<string, string>();

  focus(): void {}
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
}

const retrieve = vi.mocked(retrieveAuthorizedTrack);
const trackUrl = 'https://soundcloud.com/example-artist/example-track';

function mount() {
  const form = new Control();
  const input = new Control();
  const cancel = new Control();
  const download = new Control();
  const progress = new Control();
  const status = new Control();
  cancel.hidden = progress.hidden = true;
  const elements = new Map([
    ['download-form', form],
    ['track-url', input],
    ['cancel', cancel],
    ['download', download],
    ['download-progress', progress],
    ['download-status', status],
  ]);
  vi.stubGlobal('document', { getElementById: (id: string) => elements.get(id) ?? null });
  initDownloadPanel();
  return {
    input, cancel, download, progress, status,
    submit: (value: string) => {
      input.value = value;
      form.dispatchEvent(new Event('submit', { cancelable: true }));
    },
  };
}

describe('download form', () => {
  beforeEach(() => {
    retrieve.mockReset();
    vi.mocked(saveBlob).mockClear();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('reports actual invalid input and capability errors without showing progress or saving', async () => {
    const panel = mount();
    panel.submit('https://example.org/track');
    await Promise.resolve();
    expect(panel.input.getAttribute('aria-invalid')).toBe('true');
    expect(panel.status.textContent).toMatch(/only soundcloud\.com/i);

    panel.submit(trackUrl);
    await Promise.resolve();
    expect(panel.input.getAttribute('aria-invalid')).toBeNull();
    expect(panel.status.textContent).toMatch(/automatic downloads are unavailable/i);
    expect(panel.progress.hidden).toBe(true);
    expect(panel.cancel.hidden).toBe(true);
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('cancels a pending request and ignores its stale progress and file', async () => {
    const panel = mount();
    const stale = Promise.withResolvers<{ file: File }>();
    retrieve.mockReturnValueOnce(stale.promise);
    panel.submit(trackUrl);
    panel.submit(trackUrl);
    expect(retrieve).toHaveBeenCalledTimes(1);

    const options = retrieve.mock.calls[0]?.[1];
    options?.onProgress?.({ loaded: 24, total: 48 });
    expect(panel.progress.hidden).toBe(false);
    expect(panel.progress.getAttribute('aria-valuetext')).toBe('24 B of 48 B');

    panel.cancel.dispatchEvent(new Event('click'));
    expect(options?.signal?.aborted).toBe(true);
    expect(panel.download.disabled).toBe(false);
    expect(panel.progress.hidden).toBe(true);

    panel.submit(trackUrl);
    options?.onProgress?.({ loaded: 48, total: 48 });
    stale.resolve({ file: new File(['unused'], 'stale.mp3') });
    await Promise.resolve();
    expect(panel.status.textContent).toMatch(/automatic downloads are unavailable/i);
    expect(panel.progress.hidden).toBe(true);
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('aborts if the track URL is edited before the result arrives', async () => {
    const panel = mount();
    const stale = Promise.withResolvers<{ file: File }>();
    retrieve.mockReturnValueOnce(stale.promise);
    panel.submit(trackUrl);

    panel.input.value = 'https://soundcloud.com/different/track';
    panel.input.dispatchEvent(new Event('input'));
    expect(retrieve.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    stale.reject(new Error('stale failure'));
    await Promise.resolve();
    expect(panel.status.textContent).toBe('');
    expect(panel.download.disabled).toBe(false);
  });
});
