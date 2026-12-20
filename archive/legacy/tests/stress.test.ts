import { describe, expect, it } from 'vitest';
import { be32 } from '../src/audio/mp4-box';
import { analyzeWavBytes } from '../src/audio/diagnostics';
import { inspectAudio, MAX_AUDIO_BYTES } from '../src/audio/probe';
import { writeTags } from '../src/audio/tag';
import { readResponseBytesBounded } from '../src/io/stream';
import { parseImportedSource } from '../src/source/import';
import { normalizeTrackUrl } from '../src/url/normalize';
import { buildFlac, buildM4a, buildMp3, buildWav, cat } from './helpers/audio';
import { baseSound, page } from './helpers/page';

function makeBox(type: string, body: Uint8Array): Uint8Array {
  return cat(be32(8 + body.length), new TextEncoder().encode(type), body);
}

describe('Light stress tests & spec performance bounds (T-FILE-02, SPEC §8)', () => {
  it('normalizes 5,000 URLs well under budget', () => {
    const start = performance.now();
    for (let i = 0; i < 5000; i++) {
      const r = normalizeTrackUrl(`https://soundcloud.com/artist_${i}/track-${i}?si=abc${i}&utm_source=clip&secret_token=s-${i}`);
      expect(r.ok).toBe(true);
    }
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(1500);
  });

  it('parses a ~4.5 MiB synthetic HTML page within the 2-second desktop budget', () => {
    const pad = 'x'.repeat(4_500_000);
    const items: unknown[] = Array.from({ length: 40 }, (_, i) => ({ hydratable: `noise_${i}`, data: { n: i } }));
    items.push({ hydratable: 'sound', data: baseSound({ title: 'Large Page Track' }) });
    const html = page(items, { before: `<!-- ${pad} -->` });
    const start = performance.now();
    const r = parseImportedSource(html);
    const elapsed = performance.now() - start;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.record.title.value).toBe('Large Page Track');
    expect(elapsed).toBeLessThan(2000);
  });

  it('inspects and analyzes a 32 MiB WAV PCM file cleanly within budget', () => {
    // 48 kHz * 2 ch * 2 bytes = 192,000 bytes/sec -> ~167 seconds ≈ 32 MiB
    const wav = buildWav({ sampleRate: 48000, channels: 2, bits: 16, seconds: 167 });
    expect(wav.byteLength).toBeGreaterThan(30 * 1024 * 1024);
    const start = performance.now();
    const probe = inspectAudio(wav);
    const diag = analyzeWavBytes(wav);
    const elapsed = performance.now() - start;
    expect(probe.ok).toBe(true);
    expect(diag.ok).toBe(true);
    expect(elapsed).toBeLessThan(2000);
  });

  it('inspects and losslessly tags large MP3 (10,000 frames), FLAC (16 MiB payload), and MP4 (16 MiB mdat)', () => {
    const mp3 = buildMp3({ frames: 10_000 });
    const flac = buildFlac({
      blocks: Array.from({ length: 40 }, () => ({ type: 1, data: new Uint8Array(64) })),
      audioBytes: 16 * 1024 * 1024,
    });
    const m4aBase = buildM4a();
    const bigMdat = makeBox('mdat', new Uint8Array(16 * 1024 * 1024));
    const bigM4a = cat(m4aBase.subarray(0, m4aBase.length - 5008), bigMdat);

    const start = performance.now();
    const rm = writeTags(mp3, { title: 'Stress MP3', artist: 'Stress Artist' });
    const rf = writeTags(flac, { title: 'Stress FLAC', artist: 'Stress Artist' });
    const r4 = writeTags(bigM4a, { title: 'Stress M4A', artist: 'Stress Artist' });
    const elapsed = performance.now() - start;

    expect(rm.ok).toBe(true);
    expect(rf.ok).toBe(true);
    expect(r4.ok).toBe(true);
    expect(elapsed).toBeLessThan(4000);
  });

  it('rejects oversized input (> 200 MiB) in O(1) without scanning', () => {
    const start = performance.now();
    const fakeHuge = { length: MAX_AUDIO_BYTES + 1 } as unknown as Uint8Array;
    const r = inspectAudio(fakeHuge);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('too-large');
    expect(performance.now() - start).toBeLessThan(20);
  });

  it('aborts an endless 500 MiB virtual stream immediately at the 1 MiB byte limit', async () => {
    const chunkSize = 64 * 1024;
    let pulled = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled * chunkSize >= 500 * 1024 * 1024) {
          controller.close();
          return;
        }
        pulled++;
        controller.enqueue(new Uint8Array(chunkSize));
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = new Response(stream);
    await expect(readResponseBytesBounded(res, 1024 * 1024)).rejects.toThrow(RangeError);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(20);
  });
});
