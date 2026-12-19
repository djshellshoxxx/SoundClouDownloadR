import { readResponseBytesBounded } from '../io/stream';
import { fail, ok, type Result } from '../model/result';
import { isKnownShortenerHost } from '../url/normalize';

export type MediaFetchError =
  | 'invalid-url'
  | 'shortener-blocked'
  | 'soundcloud-host-blocked'
  | 'cors-or-network'
  | 'redirect-blocked'
  | 'http-error'
  | 'too-large'
  | 'aborted'
  | 'validation-failed';

export const DEFAULT_MAX_MEDIA_BYTES = 200 * 1024 * 1024;
export const DEFAULT_MEDIA_TIMEOUT_MS = 30_000;

export interface MediaFetchResult {
  bytes: Uint8Array;
  sha256: string;
  mime: string | null;
  finalUrl: string;
}

export interface MediaFetchOptions {
  fetchImpl?: typeof fetch;
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  validateBytes?: (bytes: Uint8Array) => Result<unknown, string>;
}

/**
 * Attempt a strictly bounded, credential-free, redirect-blocking CORS fetch
 * for an artist-provided HTTPS URL outside SoundCloud and known shorteners.
 */
export async function fetchAuthorizedMedia(
  url: string,
  opts: MediaFetchOptions = {},
): Promise<Result<MediaFetchResult, MediaFetchError>> {
  let parsed: URL;
  try {
    if (typeof url !== 'string' || url.trim() === '') {
      return fail('invalid-url', 'URL is empty.');
    }
    parsed = new URL(url);
  } catch {
    return fail('invalid-url', 'This is not a valid URL.');
  }

  if (parsed.protocol !== 'https:') {
    return fail('invalid-url', 'Only https:// URLs are allowed.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return fail('invalid-url', 'URLs with embedded credentials are rejected.');
  }
  if (parsed.port !== '') {
    return fail('invalid-url', 'Custom ports are not supported.');
  }

  const host = parsed.hostname.toLowerCase();
  if (isKnownShortenerHost(host)) {
    return fail(
      'shortener-blocked',
      'Short-link redirect domains are not followed automatically.',
    );
  }
  if (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) {
    return fail(
      'soundcloud-host-blocked',
      'SoundCloud hosts are not fetched directly from the browser. Open SoundCloud instead.',
    );
  }

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return fail('cors-or-network', 'Fetch API is not available in this environment.');
  }

  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_MEDIA_BYTES;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_MEDIA_TIMEOUT_MS;

  if (opts.signal?.aborted) {
    return fail('aborted', 'Fetch was aborted.');
  }

  const ctl = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => {
    ctl.abort(opts.signal?.reason);
  };
  if (opts.signal) {
    opts.signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          ctl.abort();
        }, timeoutMs)
      : undefined;

  try {
    const res = await fetchImpl(parsed.href, {
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: ctl.signal,
    });

    if (res.type === 'opaqueredirect' || res.redirected) {
      await res.body?.cancel().catch(() => {});
      return fail('redirect-blocked', 'Cross-origin redirects are not followed automatically.');
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return fail('http-error', `Server responded with HTTP ${res.status}.`);
    }

    const bytes = await readResponseBytesBounded(res, maxBytes, ctl.signal);

    if (opts.validateBytes) {
      const check = opts.validateBytes(bytes);
      if (!check.ok) {
        return fail('validation-failed', check.message || 'Fetched media failed validation.');
      }
    }

    const sha256 = await sha256Hex(bytes);
    const mime = res.headers?.get('content-type') ?? null;
    const finalUrl = res.url || parsed.href;
    return ok({ bytes, sha256, mime, finalUrl });
  } catch (err) {
    if (ctl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return fail('aborted', timedOut ? 'Fetch timed out.' : 'Fetch was aborted.');
    }
    if (err instanceof RangeError) {
      return fail('too-large', err.message || 'Response exceeds byte limit.');
    }
    if (err instanceof Error && /redirect/i.test(err.message)) {
      return fail('redirect-blocked', 'Redirects are not followed automatically.');
    }
    return fail(
      'cors-or-network',
      'Could not fetch media directly (CORS or network error). Download it manually and import the local file.',
    );
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (opts.signal) {
      opts.signal.removeEventListener('abort', onCallerAbort);
    }
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const input: ArrayBuffer =
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.slice().buffer;
  const digest = await crypto.subtle.digest('SHA-256', input);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += (view[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}
