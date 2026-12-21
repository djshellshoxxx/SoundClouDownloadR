/** Small bounds-checked byte helpers shared by the audio modules. They throw RangeError on overrun; callers catch. */

export function u8(b: Uint8Array, i: number): number {
  const v = b[i];
  if (v === undefined) throw new RangeError('read past end');
  return v;
}
export const u16be = (b: Uint8Array, i: number): number => (u8(b, i) << 8) | u8(b, i + 1);
export const u16le = (b: Uint8Array, i: number): number => u8(b, i) | (u8(b, i + 1) << 8);
export const u32be = (b: Uint8Array, i: number): number => ((u8(b, i) << 24) | (u8(b, i + 1) << 16) | (u8(b, i + 2) << 8) | u8(b, i + 3)) >>> 0;
export const u32le = (b: Uint8Array, i: number): number => (u8(b, i) | (u8(b, i + 1) << 8) | (u8(b, i + 2) << 16) | (u8(b, i + 3) << 24)) >>> 0;
export const u64be = (b: Uint8Array, i: number): number => u32be(b, i) * 2 ** 32 + u32be(b, i + 4);

export function ascii(b: Uint8Array, start: number, len: number): string {
  if (start < 0 || start + len > b.length) throw new RangeError('read past end');
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(u8(b, start + i));
  return s;
}

export function syncsafe(b: Uint8Array, i: number): number {
  return (u8(b, i) << 21) | (u8(b, i + 1) << 14) | (u8(b, i + 2) << 7) | u8(b, i + 3);
}

/** Total byte length of a leading ID3v2 tag (header + body + footer), or 0 if none. Clipped to the buffer. */
export function id3v2Length(b: Uint8Array): number {
  if (b.length < 10 || ascii(b, 0, 3) !== 'ID3') return 0;
  for (let i = 6; i < 10; i++) if (u8(b, i) & 0x80) return 0;
  const footer = u8(b, 5) & 0x10 ? 10 : 0;
  return Math.min(b.length, 10 + syncsafe(b, 6) + footer);
}

export function rangesEqual(a: Uint8Array, ar: { start: number; end: number }, b: Uint8Array, br: { start: number; end: number }): boolean {
  const n = ar.end - ar.start;
  if (n !== br.end - br.start || n < 0) return false;
  for (let i = 0; i < n; i++) if (a[ar.start + i] !== b[br.start + i]) return false;
  return true;
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
