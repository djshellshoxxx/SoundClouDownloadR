import type { Stream } from '../model/track';

export interface FormatGroup {
  /** Codec name, or null for entries that name no codec (adaptive / playlist MIME). */
  codec: string | null;
  /** true: lossless codec. false: lossy codec. null: cannot be determined from the page. */
  lossless: boolean | null;
  note: string;
  items: Stream[];
}

const LOSSLESS = new Set(['FLAC', 'ALAC', 'PCM', 'WAV']);
const ORDER: Record<string, number> = { FLAC: 0, ALAC: 1, PCM: 2, WAV: 3, 'AAC-LC': 10, 'HE-AAC': 11, 'HE-AACv2': 12, Opus: 20, MP3: 30, Vorbis: 40 };

function groupRank(codec: string | null): number {
  if (codec === null) return 1000;
  return ORDER[codec] ?? 500;
}

/**
 * Group advertised renditions by codec and sort deterministically.
 *
 * Groups are ordered by format family (lossless first), NOT by quality: bitrates of different codecs are
 * not equivalent. Within a group the order is highest advertised nominal bitrate first, unknown last.
 */
export function rankComparableFormats(streams: readonly Stream[]): FormatGroup[] {
  const byCodec = new Map<string | null, Stream[]>();
  for (const s of streams) {
    const list = byCodec.get(s.codec) ?? [];
    list.push(s);
    byCodec.set(s.codec, list);
  }
  const groups: FormatGroup[] = [];
  for (const [codec, items] of byCodec) {
    items.sort((a, b) => {
      const ab = a.bitrateKbps ?? -1;
      const bb = b.bitrateKbps ?? -1;
      if (ab !== bb) return bb - ab;
      return (a.preset ?? '').localeCompare(b.preset ?? '', 'en') || (a.protocol).localeCompare(b.protocol, 'en');
    });
    groups.push({ codec, lossless: codec === null ? null : LOSSLESS.has(codec), note: noteFor(codec), items });
  }
  groups.sort((a, b) => groupRank(a.codec) - groupRank(b.codec) || (a.codec ?? '').localeCompare(b.codec ?? '', 'en'));
  return groups;
}

function noteFor(codec: string | null): string {
  if (codec === null) {
    return 'Adaptive or playlist entries name no codec. The rendition actually delivered cannot be determined from the page alone.';
  }
  if (LOSSLESS.has(codec)) return `${codec} is lossless: no information is discarded by the codec itself. Quality still depends on the source.`;
  return `${codec} is lossy. Nominal bitrates (from preset names) are comparable only within the same codec, not across codecs.`;
}

/** Estimated size in decimal MB from duration and nominal bitrate. Excludes tags, artwork and container overhead. */
export function estimateSizeMB(durationMs: number | null, bitrateKbps: number | null): number | null {
  if (durationMs === null || bitrateKbps === null || !(durationMs > 0) || !(bitrateKbps > 0)) return null;
  return ((durationMs / 1000) * bitrateKbps) / 8 / 1000;
}
