import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retrieveAuthorizedTrack, TrackRetrievalError } from '../src/adapters/trackRetrieval';
import { initDownloadPanel } from '../src/ui/download-panel';
import { safeSoundCloudHref, saveBlob } from '../src/ui/dom';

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
  focused = false;
  private attrs = new Map<string, string>();

  focus(): void { this.focused = true; }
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
  const fallback = new Control();
  const openLink = new Control();
  openLink.textContent = 'Open track on SoundCloud';
  cancel.hidden = progress.hidden = fallback.hidden = true;
  const elements = new Map([
    ['download-form', form],
    ['track-url', input],
    ['cancel', cancel],
    ['download', download],
    ['download-progress', progress],
    ['download-status', status],
    ['track-fallback', fallback],
    ['open-soundcloud', openLink],
  ]);
  vi.stubGlobal('document', { getElementById: (id: string) => elements.get(id) ?? null });
  initDownloadPanel();
  return {
    form, input, cancel, download, progress, status, fallback, openLink,
    submit: (value: string) => {
      input.value = value;
      form.dispatchEvent(new Event('submit', { cancelable: true }));
    },
  };
}

describe('safeSoundCloudHref', () => {
  it('accepts canonical https soundcloud.com URLs and rejects everything else', () => {
    expect(safeSoundCloudHref('https://soundcloud.com/artist/track')).toBe('https://soundcloud.com/artist/track');
    expect(safeSoundCloudHref('http://soundcloud.com/artist/track')).toBeNull();
    expect(safeSoundCloudHref('https://m.soundcloud.com/artist/track')).toBeNull();
    expect(safeSoundCloudHref('https://soundcloud.com.evil.example/artist/track')).toBeNull();
    expect(safeSoundCloudHref('https://user:pass@soundcloud.com/artist/track')).toBeNull();
    expect(safeSoundCloudHref('https://soundcloud.com:8443/artist/track')).toBeNull();
    expect(safeSoundCloudHref('javascript:alert(1)')).toBeNull();
    expect(safeSoundCloudHref('')).toBeNull();
  });
});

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
    expect(panel.fallback.hidden).toBe(true);
    expect(panel.openLink.getAttribute('href')).toBeNull();

    panel.submit(`${trackUrl}?si=tracking123&utm_source=share`);
    await Promise.resolve();
    expect(panel.input.getAttribute('aria-invalid')).toBeNull();
    expect(panel.status.textContent).toMatch(/automatic downloads are unavailable/i);
    expect(panel.progress.hidden).toBe(true);
    expect(panel.cancel.hidden).toBe(true);
    expect(panel.form.getAttribute('aria-busy')).toBeNull();
    expect(panel.fallback.hidden).toBe(false);
    expect(panel.openLink.getAttribute('href')).toBe(trackUrl);
    expect(panel.openLink.getAttribute('target')).toBe('_blank');
    expect(panel.openLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('never displays private share tokens in visible UI text and clears href on edit', async () => {
    const panel = mount();
    const privateUrl = 'https://soundcloud.com/artist/track/s-Pr1v4t3Tok3n?si=abc';
    panel.submit(privateUrl);
    await Promise.resolve();

    expect(panel.fallback.hidden).toBe(false);
    expect(panel.openLink.getAttribute('href')).toBe('https://soundcloud.com/artist/track/s-Pr1v4t3Tok3n');
    expect(panel.status.textContent).not.toContain('s-Pr1v4t3Tok3n');
    expect(panel.openLink.textContent).not.toContain('s-Pr1v4t3Tok3n');
    expect(panel.openLink.getAttribute('title')).toBeNull();

    panel.input.value = '';
    panel.input.dispatchEvent(new Event('input'));
    expect(panel.fallback.hidden).toBe(true);
    expect(panel.openLink.getAttribute('href')).toBeNull();
  });

  it('withholds fallback link if an adapter returns an unsafe non-SoundCloud URL', async () => {
    const panel = mount();
    retrieve.mockRejectedValueOnce(
      new TrackRetrievalError('CAPABILITY_UNAVAILABLE', 'Unavailable.', {
        url: 'https://evil.example/phish',
        artist: 'a',
        slug: 'b',
        removedParams: [],
        hasPrivateToken: false,
      }),
    );
    panel.submit(trackUrl);
    await Promise.resolve();
    expect(panel.fallback.hidden).toBe(true);
    expect(panel.openLink.getAttribute('href')).toBeNull();
  });

  it('cancels a pending request and ignores its stale progress and file', async () => {
    const panel = mount();
    const stale = Promise.withResolvers<{ file: File }>();
    retrieve.mockReturnValueOnce(stale.promise);
    panel.submit(trackUrl);
    expect(panel.form.getAttribute('aria-busy')).toBe('true');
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
    expect(panel.form.getAttribute('aria-busy')).toBeNull();

    panel.submit(trackUrl);
    options?.onProgress?.({ loaded: 48, total: 48 });
    stale.resolve({ file: new File(['unused'], 'stale.mp3') });
    await Promise.resolve();
    expect(panel.status.textContent).toMatch(/automatic downloads are unavailable/i);
    expect(panel.progress.hidden).toBe(true);
    expect(panel.fallback.hidden).toBe(false);
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it('cancels an active request when Escape is pressed on the form', async () => {
    const panel = mount();
    const pending = Promise.withResolvers<{ file: File }>();
    retrieve.mockReturnValueOnce(pending.promise);
    panel.submit(trackUrl);
    expect(panel.form.getAttribute('aria-busy')).toBe('true');

    const esc = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
    panel.form.dispatchEvent(esc);
    expect(retrieve.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(panel.form.getAttribute('aria-busy')).toBeNull();
    expect(panel.status.textContent).toBe('Download canceled.');
    expect(panel.fallback.hidden).toBe(true);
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
    expect(panel.fallback.hidden).toBe(true);
  });

  it('handles rapid submit/cancel/edit cycles without stale state leakage', async () => {
    const panel = mount();
    const pending: Array<PromiseWithResolvers<{ file: File }>> = [];
    for (let i = 0; i < 40; i++) {
      const p = Promise.withResolvers<{ file: File }>();
      pending.push(p);
      retrieve.mockReturnValueOnce(p.promise);
      panel.submit(`https://soundcloud.com/artist/track-${i}`);
      if (i % 2 === 0) {
        panel.cancel.dispatchEvent(new Event('click'));
      } else {
        panel.input.value = `https://soundcloud.com/artist/edited-${i}`;
        panel.input.dispatchEvent(new Event('input'));
      }
    }
    for (let i = 0; i < pending.length; i++) {
      if (i % 2 === 0) {
        pending[i]!.resolve({ file: new File(['stale'], `stale-${i}.mp3`) });
      } else {
        pending[i]!.reject(new Error(`stale-${i}`));
      }
    }
    await Promise.resolve();
    expect(saveBlob).not.toHaveBeenCalled();
    expect(panel.download.disabled).toBe(false);
    expect(panel.progress.hidden).toBe(true);
    expect(panel.fallback.hidden).toBe(true);
    expect(panel.openLink.getAttribute('href')).toBeNull();
    expect(panel.form.getAttribute('aria-busy')).toBeNull();
  });
});
