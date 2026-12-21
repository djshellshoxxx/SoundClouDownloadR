/** Deterministic PRNG and small property/fuzz helpers (zero dependencies). */

export interface Rng {
  next(): number;
  int(min: number, max: number): number;
  bool(p?: number): boolean;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: readonly T[]): T[];
  bytes(len: number): Uint8Array;
  str(alphabet: string, minLen: number, maxLen: number): string;
}

/** Mulberry32 seeded PRNG: reproducible across platforms and runs. */
export function makeRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const bool = (p = 0.5): boolean => next() < p;
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)]!;
  const shuffle = <T>(items: readonly T[]): T[] => {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(0, i);
      const tmp = out[i]!;
      out[i] = out[j]!;
      out[j] = tmp;
    }
    return out;
  };
  const bytes = (len: number): Uint8Array => {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = int(0, 255);
    return out;
  };
  const str = (alphabet: string, minLen: number, maxLen: number): string => {
    const chars = [...alphabet];
    const n = int(minLen, maxLen);
    let out = '';
    for (let i = 0; i < n; i++) out += pick(chars);
    return out;
  };
  return { next, int, bool, pick, shuffle, bytes, str };
}

/** Run a property assertion `iterations` times with clear counterexample reporting. */
export function checkProperty(name: string, seed: number, iterations: number, fn: (rng: Rng, i: number) => void): void {
  const rng = makeRng(seed);
  for (let i = 0; i < iterations; i++) {
    try {
      fn(rng, i);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`Property "${name}" failed on iteration ${i} (seed ${seed}): ${msg}`);
    }
  }
}
