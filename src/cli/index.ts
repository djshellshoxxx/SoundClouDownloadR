import { closeSync, constants, existsSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type * as CoreModule from '../core/index';

// Resolve extensionless relative TypeScript imports so `node src/cli/index.ts` works
// directly on Node 22.12+ native type stripping without modifying bundler-style imports.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.(?:[cm]?ts|[cm]?js|json)$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const base = resolve(parentDir, specifier);
      const asTs = `${base}.ts`;
      if (existsSync(asTs)) {
        return nextResolve(pathToFileURL(asTs).href, context);
      }
      const asIndexTs = resolve(base, 'index.ts');
      if (existsSync(asIndexTs)) {
        return nextResolve(pathToFileURL(asIndexTs).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const core = (await import('../core/index')) as typeof CoreModule;

const USAGE = `SoundClouDownloadR CLI (portable zero-DOM core)

Usage:
  node src/cli/index.ts normalize <url>
  node src/cli/index.ts parse <html-path> [--url <url>]
  node src/cli/index.ts inspect <audio-path>
  node src/cli/index.ts tag <audio-path> --out <out-path> [options]
  node src/cli/index.ts analyze <soundcloud-track-url>
  node src/cli/index.ts fetch <direct-file-url> --out <path> [--url <soundcloud-track-url>] [--max-mb N]

Analyze: fetches title/artist/artwork via SoundCloud's public oEmbed endpoint and prints JSON.
Fetch: downloads an authorized direct HTTPS audio file (never SoundCloud hosts) after validating it;
  refuses to overwrite --out; with --url, writes title/artist/source-URL tags from oEmbed.

Tag options:
  --out <path>          Output file path (required; must differ from input path)
  --html <path>         Seed metadata from a saved SoundCloud track HTML file
  --title <text>        Track title
  --artist <text>       Artist name
  --album-artist <text> Album artist name
  --album <text>        Album name
  --genre <text>        Genre
  --date <text>         Date (e.g. 2024-05-06)
  --description <text>  Description / comment
  --copyright <text>    Copyright / license
  --track-id <id>       SoundCloud track ID
  --track-url <url>     Canonical HTTPS track URL
  --artist-url <url>    HTTPS artist profile URL
  --cover <img-path>    JPEG or PNG cover artwork path

General options:
  -h, --help            Show this help message
`;

interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string>;
  help: boolean;
}

function parseArgs(argv: readonly string[], valueFlags: ReadonlySet<string>): { ok: true; value: ParsedArgs } | { ok: false; message: string } {
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq >= 0 ? arg.slice(0, eq) : arg;
      if (!valueFlags.has(name)) {
        return { ok: false, message: `Unknown option: ${name}` };
      }
      let val: string | undefined;
      if (eq >= 0) {
        val = arg.slice(eq + 1);
      } else {
        i++;
        val = argv[i];
      }
      if (val === undefined) {
        return { ok: false, message: `Missing value for option: ${name}` };
      }
      flags.set(name, val);
      continue;
    }
    if (arg.startsWith('-')) {
      return { ok: false, message: `Unknown option: ${arg}` };
    }
    positionals.push(arg);
  }
  return { ok: true, value: { positionals, flags, help } };
}

function assertRegularFileWithinLimit(filePath: string, maxBytes: number): void {
  const st = statSync(filePath);
  if (!st.isFile()) {
    throw new Error('Path is not a regular file.');
  }
  if (st.size > maxBytes) {
    throw new Error(`File size (${st.size} bytes) exceeds limit (${maxBytes} bytes).`);
  }
}

function readBytesBounded(filePath: string, maxBytes: number): Uint8Array {
  assertRegularFileWithinLimit(filePath, maxBytes);
  const buf = readFileSync(filePath);
  if (buf.byteLength > maxBytes) {
    throw new Error(`File size (${buf.byteLength} bytes) exceeds limit (${maxBytes} bytes).`);
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function readTextBounded(filePath: string, maxBytes: number): string {
  assertRegularFileWithinLimit(filePath, maxBytes);
  const buf = readFileSync(filePath);
  if (buf.byteLength > maxBytes) {
    throw new Error(`File size (${buf.byteLength} bytes) exceeds limit (${maxBytes} bytes).`);
  }
  return buf.toString('utf8');
}

function sameResolvedPath(a: string, b: string): boolean {
  const ra = resolve(a);
  const rb = resolve(b);
  if (ra === rb) return true;
  if (existsSync(ra) && existsSync(rb)) {
    try {
      if (realpathSync(ra) === realpathSync(rb)) return true;
    } catch {
      /* fall through to stat check */
    }
    try {
      const sa = statSync(ra, { bigint: true });
      const sb = statSync(rb, { bigint: true });
      if (sa.dev === sb.dev && sa.ino === sb.ino) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function failCli(message: string, code = 1): never {
  process.stderr.write(`Error: ${message}\n`);
  process.exit(code);
}

function cmdNormalize(args: readonly string[]): number {
  const parsed = parseArgs(args, new Set());
  if (!parsed.ok) failCli(parsed.message);
  if (parsed.value.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.value.positionals.length !== 1) {
    failCli('normalize requires exactly one <url> argument.');
  }
  const url = parsed.value.positionals[0]!;
  const res = core.normalizeTrackUrl(url);
  if (!res.ok) failCli(`${res.error}: ${res.message}`);
  process.stdout.write(`${JSON.stringify(res.value, null, 2)}\n`);
  return 0;
}

function cmdParse(args: readonly string[]): number {
  const parsed = parseArgs(args, new Set(['--url']));
  if (!parsed.ok) failCli(parsed.message);
  if (parsed.value.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.value.positionals.length !== 1) {
    failCli('parse requires exactly one <html-path> argument.');
  }
  const htmlPath = parsed.value.positionals[0]!;
  let html: string;
  try {
    html = readTextBounded(htmlPath, core.MAX_SOURCE_CHARS * 2);
  } catch (err) {
    failCli(`Could not read HTML file "${htmlPath}": ${err instanceof Error ? err.message : String(err)}`);
  }
  const userUrl = parsed.value.flags.get('--url');
  const res = core.parseImportedSource(html, userUrl !== undefined ? { userUrl } : {});
  if (!res.ok) failCli(`${res.error}: ${res.message}`);
  for (const w of res.value.warnings) {
    process.stderr.write(`Warning: ${w}\n`);
  }
  process.stdout.write(`${core.exportMetadata(res.value.record)}\n`);
  return 0;
}

async function cmdInspect(args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, new Set());
  if (!parsed.ok) failCli(parsed.message);
  if (parsed.value.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.value.positionals.length !== 1) {
    failCli('inspect requires exactly one <audio-path> argument.');
  }
  const audioPath = parsed.value.positionals[0]!;
  let bytes: Uint8Array;
  try {
    bytes = readBytesBounded(audioPath, core.MAX_AUDIO_BYTES);
  } catch (err) {
    failCli(`Could not read audio file "${audioPath}": ${err instanceof Error ? err.message : String(err)}`);
  }
  const probe = core.inspectAudio(bytes);
  if (!probe.ok) failCli(`${probe.error}: ${probe.message}`);
  const sha256 = await core.sha256Hex(bytes);
  const report = probe.value;
  const tags =
    report.container === 'mp3'
      ? core.readId3v2(bytes)
      : report.container === 'flac'
        ? core.readFlacTags(bytes)
        : report.container === 'mp4'
          ? core.readMp4Tags(bytes)
          : null;
  const diagnosticsResult = report.container === 'wav' ? core.analyzeWavBytes(bytes) : null;
  const output = {
    ...report,
    sha256,
    tags,
    ...(diagnosticsResult !== null
      ? { diagnostics: diagnosticsResult.ok ? diagnosticsResult.value : { error: diagnosticsResult.error, message: diagnosticsResult.message } }
      : {}),
  };
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  return 0;
}

const TAG_FLAGS = new Set([
  '--out',
  '--html',
  '--title',
  '--artist',
  '--album-artist',
  '--album',
  '--genre',
  '--date',
  '--description',
  '--copyright',
  '--track-id',
  '--track-url',
  '--artist-url',
  '--cover',
]);

function cmdTag(args: readonly string[]): number {
  const parsed = parseArgs(args, TAG_FLAGS);
  if (!parsed.ok) failCli(parsed.message);
  if (parsed.value.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.value.positionals.length !== 1) {
    failCli('tag requires exactly one <audio-path> argument.');
  }
  const audioPath = parsed.value.positionals[0]!;
  const outPath = parsed.value.flags.get('--out');
  if (!outPath) {
    failCli('tag requires --out <out-path>.');
  }
  if (sameResolvedPath(audioPath, outPath)) {
    failCli('Refusing to overwrite the input audio file. Provide a different --out path.');
  }

  let inputBytes: Uint8Array;
  try {
    inputBytes = readBytesBounded(audioPath, core.MAX_AUDIO_BYTES);
  } catch (err) {
    failCli(`Could not read audio file "${audioPath}": ${err instanceof Error ? err.message : String(err)}`);
  }

  const meta: CoreModule.TagMeta = {};
  const htmlPath = parsed.value.flags.get('--html');
  if (htmlPath !== undefined) {
    let html: string;
    try {
      html = readTextBounded(htmlPath, core.MAX_SOURCE_CHARS * 2);
    } catch (err) {
      failCli(`Could not read HTML file "${htmlPath}": ${err instanceof Error ? err.message : String(err)}`);
    }
    const srcRes = core.parseImportedSource(html);
    if (!srcRes.ok) failCli(`${srcRes.error}: ${srcRes.message}`);
    const built = core.buildTagMeta(srcRes.value.record, {
      title: true,
      artist: true,
      genre: true,
      description: true,
      urls: true,
      date: true,
      copyright: true,
      trackId: true,
    });
    Object.assign(meta, built.meta);
    for (const note of built.notes) {
      process.stderr.write(`Note: ${note}\n`);
    }
  }

  const assignFlag = (flag: string, key: keyof CoreModule.TagMeta): void => {
    const val = parsed.value.flags.get(flag);
    if (val !== undefined) meta[key] = val;
  };
  assignFlag('--title', 'title');
  assignFlag('--artist', 'artist');
  assignFlag('--album-artist', 'albumArtist');
  assignFlag('--album', 'album');
  assignFlag('--genre', 'genre');
  assignFlag('--date', 'date');
  assignFlag('--description', 'description');
  assignFlag('--copyright', 'copyright');
  assignFlag('--track-id', 'soundcloudTrackId');
  assignFlag('--track-url', 'trackUrl');
  assignFlag('--artist-url', 'artistUrl');

  const coverPath = parsed.value.flags.get('--cover');
  let artwork: CoreModule.Artwork | undefined;
  if (coverPath !== undefined) {
    try {
      artwork = { bytes: readBytesBounded(coverPath, core.MAX_ARTWORK_BYTES) };
    } catch (err) {
      failCli(`Could not read cover artwork "${coverPath}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const tagged = core.writeTags(inputBytes, meta, artwork);
  if (!tagged.ok) failCli(`${tagged.error}: ${tagged.message}`);

  writeOutputFile(outPath, tagged.value.bytes, false);

  process.stdout.write(`${JSON.stringify({ outPath: resolve(outPath), ...tagged.value.report }, null, 2)}\n`);
  return 0;
}

function writeOutputFile(outPath: string, bytes: Uint8Array, exclusive: boolean): void {
  let hasWriteError = false;
  let writeError: unknown = null;
  let fd: number | undefined;
  try {
    const excl = exclusive ? constants.O_EXCL : constants.O_TRUNC;
    fd = openSync(outPath, constants.O_WRONLY | constants.O_CREAT | excl | constants.O_NOFOLLOW, 0o666);
    writeFileSync(fd, bytes);
  } catch (err) {
    hasWriteError = true;
    writeError = err;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch (closeErr) {
        if (!hasWriteError) {
          hasWriteError = true;
          writeError = closeErr;
        }
      }
    }
  }
  if (hasWriteError) {
    failCli(`Could not write output file "${outPath}": ${writeError instanceof Error ? writeError.message : String(writeError)}`);
  }
}

async function cmdAnalyze(args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, new Set());
  if (!parsed.ok) failCli(parsed.message);
  if (parsed.value.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.value.positionals.length !== 1) failCli('analyze requires exactly one <url> argument.');
  const norm = core.normalizeTrackUrl(parsed.value.positionals[0]!);
  if (!norm.ok) failCli(`${norm.error}: ${norm.message}`);
  const meta = await core.resolveMetadata(norm.value.url);
  if (!meta.ok) failCli(`${meta.error}: ${meta.message}`);
  process.stdout.write(`${JSON.stringify(meta.value, null, 2)}\n`);
  return 0;
}

async function cmdFetch(args: readonly string[]): Promise<number> {
  const parsed = parseArgs(args, new Set(['--out', '--url', '--max-mb']));
  if (!parsed.ok) failCli(parsed.message);
  if (parsed.value.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.value.positionals.length !== 1) failCli('fetch requires exactly one <direct-file-url> argument.');
  const fileUrl = parsed.value.positionals[0]!;
  const outPath = parsed.value.flags.get('--out');
  if (!outPath) failCli('fetch requires --out <path>.');
  if (existsSync(outPath)) failCli(`Refusing to overwrite existing file "${outPath}".`);
  let maxBytes = core.MAX_AUDIO_BYTES;
  const maxMb = parsed.value.flags.get('--max-mb');
  if (maxMb !== undefined) {
    const n = Number(maxMb);
    if (!Number.isFinite(n) || n <= 0) failCli('--max-mb must be a positive number.');
    maxBytes = Math.min(Math.floor(n * 1024 * 1024), core.MAX_AUDIO_BYTES);
  }

  let track: CoreModule.TrackRecord | null = null;
  const scUrl = parsed.value.flags.get('--url');
  if (scUrl !== undefined) {
    const norm = core.normalizeTrackUrl(scUrl);
    if (!norm.ok) failCli(`${norm.error}: ${norm.message}`);
    const meta = await core.resolveMetadata(norm.value.url);
    if (!meta.ok) failCli(`${meta.error}: ${meta.message}`);
    track = meta.value;
  }

  const link = core.resolveDirectLink(fileUrl);
  if (!link.direct) failCli(`Not a direct file link: ${link.note}`);
  const res = await core.fetchAuthorizedMedia(link.url, {
    maxBytes,
    allowRedirectHosts: link.allowRedirectHosts,
    validateBytes: (bytes) => {
      const probed = core.inspectAudio(bytes);
      return probed.ok ? core.ok(probed.value) : core.fail('validation-failed', probed.message);
    },
  });
  if (!res.ok) failCli(`${res.error}: ${res.message}`);

  const probe = core.inspectAudio(res.value.bytes);
  if (!probe.ok) failCli(`${probe.error}: ${probe.message}`);
  let bytes = res.value.bytes;
  if (track !== null) {
    const built = core.buildTagMeta(track, { title: true, artist: true, genre: false, description: false, urls: true, date: false, copyright: false, trackId: true });
    for (const note of built.notes) process.stderr.write(`Note: ${note}\n`);
    const tagged = core.writeTags(bytes, built.meta);
    if (!tagged.ok) failCli(`${tagged.error}: ${tagged.message}`);
    bytes = tagged.value.bytes;
  }
  writeOutputFile(outPath, bytes, true);
  const sha256 = await core.sha256Hex(bytes);
  process.stdout.write(
    `${JSON.stringify({ outPath: resolve(outPath), container: probe.value.container, bytes: bytes.byteLength, sha256, tagged: track !== null }, null, 2)}\n`,
  );
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    process.stderr.write(USAGE);
    return 1;
  }
  const cmd = argv[0]!;
  if (cmd === '-h' || cmd === '--help') {
    process.stdout.write(USAGE);
    return 0;
  }
  const rest = argv.slice(1);
  switch (cmd) {
    case 'normalize':
      return cmdNormalize(rest);
    case 'parse':
      return cmdParse(rest);
    case 'inspect':
      return cmdInspect(rest);
    case 'tag':
      return cmdTag(rest);
    case 'analyze':
      return cmdAnalyze(rest);
    case 'fetch':
      return cmdFetch(rest);
    default:
      failCli(`Unknown command: ${cmd}\n\n${USAGE}`);
  }
}

const code = await main();
process.exitCode = code;
