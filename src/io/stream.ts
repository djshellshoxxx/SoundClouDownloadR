/**
 * Read a Fetch Response body into a single Uint8Array without exceeding `maxBytes`.
 * Checks Content-Length up front when present, enforces the cap while streaming,
 * and handles AbortSignal cancellation cleanly.
 */
export async function readResponseBytesBounded(
  res: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError('maxBytes must be a positive finite integer.');
  }
  if (signal?.aborted) {
    throw makeAbortError(signal);
  }

  const contentLength = res.headers?.get('content-length');
  if (contentLength !== null && contentLength !== undefined) {
    const trimmed = contentLength.trim();
    if (/^\d+$/.test(trimmed)) {
      const declared = Number(trimmed);
      if (declared > maxBytes) {
        await cancelBodyQuietly(res.body);
        throw new RangeError('Response exceeds byte limit.');
      }
    }
  }

  if (res.body === null || res.body === undefined) {
    // Non-streaming responses cannot be bounded pre-allocation.
    const buf = await raceArrayBufferWithAbort(res, signal);
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength > maxBytes) {
      throw new RangeError('Response exceeds byte limit.');
    }
    return bytes;
  }

  const reader = res.body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await cancelReaderQuietly(reader);
        throw makeAbortError(signal);
      }
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        await cancelReaderQuietly(reader);
        throw makeAbortError(signal);
      }
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          await cancelReaderQuietly(reader);
          throw new RangeError('Response exceeds byte limit.');
        }
        chunks.push(value);
      }
    }
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
  }

  if (chunks.length === 0) return new Uint8Array(0);
  const first = chunks[0];
  if (chunks.length === 1 && first !== undefined && first.byteOffset === 0 && first.byteLength === first.buffer.byteLength) {
    return first;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function makeAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  const err = new Error('Operation aborted.');
  err.name = 'AbortError';
  return err;
}

async function cancelReaderQuietly(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    /* ignore cancel errors */
  }
}

function raceArrayBufferWithAbort(res: Response, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (!signal) return res.arrayBuffer();
  if (signal.aborted) return Promise.reject(makeAbortError(signal));

  return new Promise<ArrayBuffer>((resolve, reject) => {
    const onAbort = () => {
      reject(makeAbortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    res.arrayBuffer().then(
      (buf) => {
        signal.removeEventListener('abort', onAbort);
        resolve(buf);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export async function cancelBodyQuietly(body: ReadableStream<Uint8Array> | null | undefined): Promise<void> {
  if (!body) return;
  try {
    await body.cancel();
  } catch {
    /* ignore cancel errors */
  }
}
