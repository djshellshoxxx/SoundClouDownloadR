import type { SignalDiagnostics } from './diagnostics';
import type { AudioReport, ProbeError } from './probe';
import type { FlacTags, Id3Tags, Mp4Tags, TagError, TagMeta, TagReport } from './tag';

export type WorkerRequest =
  | { id: number; type: 'inspect'; bytes: ArrayBuffer }
  | { id: number; type: 'tag'; bytes: ArrayBuffer; meta: TagMeta; artwork?: ArrayBuffer };

export type WorkerResponse =
  | { id: number; type: 'progress'; stage: string }
  | {
      id: number;
      type: 'inspected';
      ok: true;
      report: AudioReport;
      sha256: string;
      id3: Id3Tags | null;
      flac: FlacTags | null;
      mp4: Mp4Tags | null;
      diagnostics: SignalDiagnostics | null;
    }
  | { id: number; type: 'inspected'; ok: false; error: ProbeError; message: string }
  | { id: number; type: 'tagged'; ok: true; bytes: ArrayBuffer; report: TagReport; sha256: string }
  | { id: number; type: 'tagged'; ok: false; error: TagError; message: string }
  | { id: number; type: 'failed'; message: string };
