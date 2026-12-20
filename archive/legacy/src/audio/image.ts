import { fail, ok, type Result } from '../model/result';
import { u16be, u32be, u8 } from './bytes';

export const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;
export const MAX_ARTWORK_DIMENSION = 4096;

export interface ImageInfo {
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  /** Bits per pixel (used by the FLAC PICTURE block). */
  depth: number;
}

const PNG_COLOR_INFO: Record<number, { samples: number; depths: readonly number[] }> = {
  0: { samples: 1, depths: [1, 2, 4, 8, 16] },
  2: { samples: 3, depths: [8, 16] },
  3: { samples: 1, depths: [1, 2, 4, 8] },
  4: { samples: 2, depths: [8, 16] },
  6: { samples: 4, depths: [8, 16] },
};

/**
 * Validate artwork by signature and header only (JPEG or PNG, bounded size and dimensions).
 * The extension and any declared MIME type are ignored. This does not decode pixels.
 */
export function inspectImage(bytes: Uint8Array): Result<ImageInfo, 'bad-image'> {
  if (bytes.length > MAX_ARTWORK_BYTES) return fail('bad-image', 'Artwork is larger than 5 MiB.');
  let info: ImageInfo | null = null;
  try {
    if (bytes.length >= 26 && u32be(bytes, 0) === 0x89504e47 && u32be(bytes, 4) === 0x0d0a1a0a && u32be(bytes, 8) === 13 && u32be(bytes, 12) === 0x49484452) {
      const bitDepth = u8(bytes, 24);
      const colorType = u8(bytes, 25);
      const spec = PNG_COLOR_INFO[colorType];
      if (spec && spec.depths.includes(bitDepth)) {
        info = { mime: 'image/png', width: u32be(bytes, 16), height: u32be(bytes, 20), depth: bitDepth * spec.samples };
      }
    } else if (bytes.length >= 4 && u8(bytes, 0) === 0xff && u8(bytes, 1) === 0xd8 && u8(bytes, 2) === 0xff) {
      info = jpegInfo(bytes);
    }
  } catch {
    info = null;
  }
  if (!info) return fail('bad-image', 'Artwork must be a valid JPEG or PNG image.');
  if (info.width < 1 || info.height < 1 || info.width > MAX_ARTWORK_DIMENSION || info.height > MAX_ARTWORK_DIMENSION) {
    return fail('bad-image', `Artwork dimensions must be between 1 and ${MAX_ARTWORK_DIMENSION} pixels.`);
  }
  return ok(info);
}

function jpegInfo(b: Uint8Array): ImageInfo | null {
  let i = 2;
  for (let guard = 0; guard < 4096 && i + 4 <= b.length; guard++) {
    if (u8(b, i) !== 0xff) return null;
    let m = u8(b, i + 1);
    while (m === 0xff && i + 2 < b.length) { i++; m = u8(b, i + 1); }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    if (m === 0xd9 || m === 0xda) return null;
    const len = u16be(b, i + 2);
    if (len < 2 || i + 2 + len > b.length) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (len < 7) return null;
      return { mime: 'image/jpeg', height: u16be(b, i + 5), width: u16be(b, i + 7), depth: 24 };
    }
    i += 2 + len;
  }
  return null;
}
