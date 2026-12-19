/// <reference lib="webworker" />
import { analyzeWavBytes, type SignalDiagnostics } from './diagnostics';
import type { WorkerRequest, WorkerResponse } from './protocol';
import { inspectAudio, sha256Hex } from './probe';
import { readFlacTags, readId3v2, readMp4Tags, writeTags } from './tag';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: WorkerResponse, transfer: Transferable[] = []) => ctx.postMessage(m, transfer);

ctx.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const m = e.data;
  try {
    post({ id: m.id, type: 'progress', stage: 'Reading file' });
    const bytes = new Uint8Array(m.bytes);
    if (m.type === 'inspect') {
      post({ id: m.id, type: 'progress', stage: 'Inspecting audio' });
      const r = inspectAudio(bytes);
      if (!r.ok) return post({ id: m.id, type: 'inspected', ok: false, error: r.error, message: r.message });
      post({ id: m.id, type: 'progress', stage: 'Computing SHA-256' });
      const sha256 = await sha256Hex(bytes);
      const c = r.value.container;
      const mp4 = c === 'mp4' ? readMp4Tags(bytes) : null;
      let diagnostics: SignalDiagnostics | null = null;
      if (c === 'wav') {
        post({ id: m.id, type: 'progress', stage: 'Measuring WAV signal diagnostics' });
        const diagRes = analyzeWavBytes(bytes);
        diagnostics = diagRes.ok ? diagRes.value : null;
      }
      post({
        id: m.id,
        type: 'inspected',
        ok: true,
        report: r.value,
        sha256,
        id3: c === 'mp3' ? readId3v2(bytes) : null,
        flac: c === 'flac' ? readFlacTags(bytes) : null,
        mp4,
        diagnostics,
      });
    } else {
      post({ id: m.id, type: 'progress', stage: 'Writing tags without re-encoding' });
      const r = writeTags(bytes, m.meta, m.artwork ? { bytes: new Uint8Array(m.artwork) } : undefined);
      if (!r.ok) return post({ id: m.id, type: 'tagged', ok: false, error: r.error, message: r.message });
      post({ id: m.id, type: 'progress', stage: 'Computing SHA-256' });
      const sha256 = await sha256Hex(r.value.bytes);
      const out = r.value.bytes.buffer.slice(r.value.bytes.byteOffset, r.value.bytes.byteOffset + r.value.bytes.byteLength) as ArrayBuffer;
      post({ id: m.id, type: 'tagged', ok: true, bytes: out, report: r.value.report, sha256 }, [out]);
    }
  } catch {
    post({ id: m.id, type: 'failed', message: 'Processing failed unexpectedly. The source file was not changed.' });
  }
};
