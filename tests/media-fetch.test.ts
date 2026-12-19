import { describe, expect, it, vi } from 'vitest';
import { fetchAuthorizedMedia } from '../src/adapters/media-fetch';
import { sha256Hex } from '../src/audio/probe';
import { readResponseBytesBounded } from '../src/io/stream';
import { fail, ok } from '../src/model/result';
import { transitionEligibility, type EligibilityEvent, type EligibilitySnapshot, type EligibilityState } from '../src/rights/state-machine';

function streamFromChunks(chunks: Uint8Array[], onCancel?: () => void): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(chunks[i++]!);
      } else {
        controller.close();
      }
    },
    cancel() {
      onCancel?.();
    },
  });
}

describe('readResponseBytesBounded', () => {
  it('reads an exact-size body cleanly', async () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const res = new Response(payload, { headers: { 'content-length': '5' } });
    const out = await readResponseBytesBounded(res, 5);
    expect(out).toEqual(payload);
  });

  it('fast-fails when Content-Length exceeds maxBytes and cancels body', async () => {
    let cancelled = false;
    const body = streamFromChunks([new Uint8Array(10)], () => {
      cancelled = true;
    });
    const res = new Response(body, { headers: { 'content-length': '100' } });
    await expect(readResponseBytesBounded(res, 10)).rejects.toThrow(RangeError);
    expect(cancelled).toBe(true);
  });

  it('cancels stream immediately on chunked overflow without Content-Length', async () => {
    let cancelled = false;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled <= 5) {
          controller.enqueue(new Uint8Array(4).fill(pulled));
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = new Response(body);
    await expect(readResponseBytesBounded(res, 6)).rejects.toThrow(RangeError);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(2);
  });

  it('falls back to arrayBuffer when res.body is null and enforces cap', async () => {
    const small = new Uint8Array([9, 8, 7]);
    const resOk = {
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => small.buffer.slice(0),
    } as unknown as Response;
    expect(await readResponseBytesBounded(resOk, 3)).toEqual(small);

    const resBig = {
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => new Uint8Array(10).buffer,
    } as unknown as Response;
    await expect(readResponseBytesBounded(resBig, 5)).rejects.toThrow(RangeError);
  });

  it('handles AbortSignal cancellation before and during streaming', async () => {
    const pre = new AbortController();
    pre.abort();
    await expect(readResponseBytesBounded(new Response('hi'), 10, pre.signal)).rejects.toMatchObject({ name: 'AbortError' });

    const ctl = new AbortController();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => {
          /* never resolves until cancelled */
        });
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = new Response(body);
    const p = readResponseBytesBounded(res, 100, ctl.signal);
    ctl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toBe(true);
  });

  it('rejects non-positive or non-integer maxBytes', async () => {
    await expect(readResponseBytesBounded(new Response('a'), 0)).rejects.toThrow(RangeError);
    await expect(readResponseBytesBounded(new Response('a'), -5)).rejects.toThrow(RangeError);
    await expect(readResponseBytesBounded(new Response('a'), 1.5)).rejects.toThrow(RangeError);
  });
});

describe('fetchAuthorizedMedia', () => {
  it('enforces HTTPS-only, rejects credentials and custom ports', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    for (const bad of [
      '',
      'not a url',
      'http://cdn.example.com/file.mp3',
      'ftp://cdn.example.com/file.mp3',
      'https://user:pass@cdn.example.com/file.mp3',
      'https://cdn.example.com:8443/file.mp3',
    ]) {
      const r = await fetchAuthorizedMedia(bad, { fetchImpl });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toBe('invalid-url');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('blocks known shortener domains and SoundCloud hosts', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    for (const url of ['https://on.soundcloud.com/abc', 'https://bit.ly/xyz', 'https://snd.sc/123']) {
      const r = await fetchAuthorizedMedia(url, { fetchImpl });
      expect(r).toMatchObject({ ok: false, error: 'shortener-blocked' });
    }
    for (const url of ['https://soundcloud.com/a/b', 'https://www.soundcloud.com/a/b', 'https://sub.soundcloud.com/file.mp3']) {
      const r = await fetchAuthorizedMedia(url, { fetchImpl });
      expect(r).toMatchObject({ ok: false, error: 'soundcloud-host-blocked' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects redirects (redirect: error, res.redirected, opaqueredirect)', async () => {
    const redirectedRes = Object.defineProperty(new Response('nope'), 'redirected', { value: true });
    const r1 = await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', {
      fetchImpl: vi.fn(async () => redirectedRes),
    });
    expect(r1).toMatchObject({ ok: false, error: 'redirect-blocked' });

    const opaque = { type: 'opaqueredirect', redirected: false, ok: false, status: 0, body: null } as unknown as Response;
    const r2 = await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', {
      fetchImpl: vi.fn(async () => opaque),
    });
    expect(r2).toMatchObject({ ok: false, error: 'redirect-blocked' });

    const r3 = await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', {
      fetchImpl: vi.fn(async () => {
        throw new TypeError('Failed to fetch: redirect mode is set to error');
      }),
    });
    expect(r3).toMatchObject({ ok: false, error: 'redirect-blocked' });
  });

  it('maps CORS/network, HTTP, size, abort, and validation failures accurately', async () => {
    const cors = await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', {
      fetchImpl: vi.fn(async () => {
        throw new TypeError('NetworkError');
      }),
    });
    expect(cors).toMatchObject({ ok: false, error: 'cors-or-network' });

    let cancelled = false;
    const errRes = new Response(streamFromChunks([new Uint8Array(4)], () => { cancelled = true; }), { status: 403 });
    const httpErr = await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', {
      fetchImpl: vi.fn(async () => errRes),
    });
    expect(httpErr).toMatchObject({ ok: false, error: 'http-error' });
    expect(cancelled).toBe(true);

    const tooLarge = await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', {
      maxBytes: 4,
      fetchImpl: vi.fn(async () => new Response(new Uint8Array(10))),
    });
    expect(tooLarge).toMatchObject({ ok: false, error: 'too-large' });

    const abortedCtl = new AbortController();
    abortedCtl.abort();
    const aborted = await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', {
      signal: abortedCtl.signal,
      fetchImpl: vi.fn(),
    });
    expect(aborted).toMatchObject({ ok: false, error: 'aborted' });

    const invalid = await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', {
      fetchImpl: vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))),
      validateBytes: () => fail('bad-audio', 'Not audio bytes'),
    });
    expect(invalid).toMatchObject({ ok: false, error: 'validation-failed', message: 'Not audio bytes' });
  });

  it('succeeds with expected fetch options and verified SHA-256 hash', async () => {
    const data = new TextEncoder().encode('hello authorized audio');
    const expectedHash = await sha256Hex(data);
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(data, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    });

    const res = await fetchAuthorizedMedia('https://downloads.example.org/track.mp3', {
      fetchImpl,
      validateBytes: () => ok(true),
    });
    expect(capturedUrl).toBe('https://downloads.example.org/track.mp3');
    expect(capturedInit).toMatchObject({
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.bytes).toEqual(data);
    expect(res.value.sha256).toBe(expectedHash);
    expect(res.value.mime).toBe('audio/mpeg');
    expect(res.value.finalUrl).toBe('https://downloads.example.org/track.mp3');
  });
});

describe('transitionEligibility state machine', () => {
  const ALL_STATES: EligibilityState[] = [
    'not-advertised',
    'link-offered',
    'requires-official-site',
    'browser-accessible',
    'blocked',
    'local-file-ready',
    'ready-to-save',
    'saved',
  ];

  it('handles reset and metadata-loaded from every state', () => {
    for (const state of ALL_STATES) {
      const cur: EligibilitySnapshot = { state, reason: 'prev' };
      expect(transitionEligibility(cur, { type: 'reset' })).toEqual({ state: 'not-advertised', reason: null });
      expect(transitionEligibility(cur, { type: 'metadata-loaded', initial: 'not-advertised' }).state).toBe('not-advertised');
      expect(transitionEligibility(cur, { type: 'metadata-loaded', initial: 'link-offered' }).state).toBe('link-offered');
      expect(transitionEligibility(cur, { type: 'metadata-loaded', initial: 'requires-official-site' }).state).toBe('requires-official-site');
    }
  });

  it('handles open-official-site only from link-offered and requires-official-site', () => {
    for (const state of ALL_STATES) {
      const cur: EligibilitySnapshot = { state, reason: 'r' };
      const next = transitionEligibility(cur, { type: 'open-official-site' });
      if (state === 'link-offered' || state === 'requires-official-site') {
        expect(next.state).toBe('requires-official-site');
      } else {
        expect(next).toEqual(cur);
      }
    }
  });

  it('handles cors-fetch-ok and cors-fetch-blocked only from eligible fetch states', () => {
    const eligible = new Set<EligibilityState>(['link-offered', 'requires-official-site', 'browser-accessible']);
    for (const state of ALL_STATES) {
      const cur: EligibilitySnapshot = { state, reason: 'r' };
      const okNext = transitionEligibility(cur, { type: 'cors-fetch-ok' });
      const blockedNext = transitionEligibility(cur, { type: 'cors-fetch-blocked', reason: 'CORS denied' });
      const emptyReason = transitionEligibility(cur, { type: 'cors-fetch-blocked', reason: '' });
      if (eligible.has(state)) {
        expect(okNext.state).toBe('browser-accessible');
        expect(blockedNext).toEqual({ state: 'blocked', reason: 'CORS denied' });
        expect(emptyReason.state).toBe('blocked');
        expect(emptyReason.reason).toBeTruthy();
      } else {
        expect(okNext).toEqual(cur);
        expect(blockedNext).toEqual(cur);
      }
    }
  });

  it('handles local-file-selected, audio-inspected, and file-saved across all states', () => {
    for (const state of ALL_STATES) {
      const cur: EligibilitySnapshot = { state, reason: 'r' };
      expect(transitionEligibility(cur, { type: 'local-file-selected' }).state).toBe('local-file-ready');

      const inspectOk = transitionEligibility(cur, { type: 'audio-inspected', ok: true });
      const inspectFail = transitionEligibility(cur, { type: 'audio-inspected', ok: false, reason: 'Bad file' });
      if (state === 'local-file-ready' || state === 'browser-accessible') {
        expect(inspectOk.state).toBe('ready-to-save');
        expect(inspectFail).toEqual({ state: 'blocked', reason: 'Bad file' });
      } else {
        expect(inspectOk).toEqual(cur);
        expect(inspectFail).toEqual(cur);
      }

      const saved = transitionEligibility(cur, { type: 'file-saved' });
      if (state === 'ready-to-save') {
        expect(saved.state).toBe('saved');
      } else {
        expect(saved).toEqual(cur);
      }
    }
  });

  it('completes a full end-to-end happy path without throwing', () => {
    const events: EligibilityEvent[] = [
      { type: 'metadata-loaded', initial: 'link-offered' },
      { type: 'cors-fetch-ok' },
      { type: 'audio-inspected', ok: true },
      { type: 'file-saved' },
    ];
    let snap: EligibilitySnapshot = { state: 'not-advertised', reason: null };
    for (const e of events) snap = transitionEligibility(snap, e);
    expect(snap.state).toBe('saved');
  });
});

describe('fetchAuthorizedMedia allowRedirectHosts', () => {
  const mk = (finalUrl: string) => {
    const res = new Response(new Uint8Array([1, 2, 3]));
    Object.defineProperty(res, 'url', { value: finalUrl });
    Object.defineProperty(res, 'redirected', { value: true });
    return res;
  };
  it('follows redirect to allowed host and uses redirect:follow', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => mk('https://uc123.dl.dropboxusercontent.com/f.mp3'));
    const r = await fetchAuthorizedMedia('https://dl.dropboxusercontent.com/s/a/f.mp3', {
      fetchImpl,
      allowRedirectHosts: ['dropboxusercontent.com'],
    });
    expect(r.ok).toBe(true);
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('follow');
  });
  it('blocks redirect to non-allowed, sndcdn, or soundcloud hosts', async () => {
    for (const to of ['https://evil.example.net/f.mp3', 'https://cf-media.sndcdn.com/x', 'https://soundcloud.com/x', 'https://x.example.com:8443/f']) {
      const r = await fetchAuthorizedMedia('https://dl.dropboxusercontent.com/s/a/f.mp3', {
        fetchImpl: vi.fn(async () => mk(to)),
        allowRedirectHosts: ['dl.dropboxusercontent.com'],
      });
      expect(r).toMatchObject({ ok: false, error: 'redirect-blocked' });
    }
  });
  it('rejects sndcdn input host', async () => {
    const r = await fetchAuthorizedMedia('https://cf-media.sndcdn.com/a.mp3', { fetchImpl: vi.fn() });
    expect(r).toMatchObject({ ok: false, error: 'soundcloud-host-blocked' });
  });
  it('empty allowlist keeps redirect:error', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new Uint8Array([1])));
    await fetchAuthorizedMedia('https://cdn.example.com/a.mp3', { fetchImpl, allowRedirectHosts: [] });
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('error');
  });
});
