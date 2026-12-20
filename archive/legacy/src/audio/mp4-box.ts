import { ascii, u32be, u64be } from './bytes';

export interface Box {
  type: string;
  start: number;
  header: number;
  end: number;
  truncated: boolean;
}

export function boxAt(b: Uint8Array, pos: number, limit: number): Box | null {
  if (pos < 0 || limit > b.length || pos + 8 > limit) return null;
  let size = u32be(b, pos);
  const type = ascii(b, pos + 4, 4);
  let header = 8;
  if (size === 1) {
    if (pos + 16 > limit) return null;
    size = u64be(b, pos + 8);
    if (!Number.isSafeInteger(size)) return null;
    header = 16;
  } else if (size === 0) {
    size = limit - pos;
  }
  if (size < header) return null;
  const declared = pos + size;
  return { type, start: pos, header, end: Math.min(declared, limit), truncated: declared > limit };
}

export function children(b: Uint8Array, parent: Box, from = parent.start + parent.header): Box[] {
  const out: Box[] = [];
  let pos = from;
  for (let i = 0; i < 100_000; i++) {
    const c = boxAt(b, pos, parent.end);
    if (!c) break;
    out.push(c);
    if (c.end <= pos) break;
    pos = c.end;
  }
  return out;
}

export const child = (b: Uint8Array, p: Box, type: string, from?: number): Box | undefined =>
  children(b, p, from).find((c) => c.type === type);

export const be32 = (n: number): Uint8Array =>
  Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);

export const le32 = (n: number): Uint8Array =>
  Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
