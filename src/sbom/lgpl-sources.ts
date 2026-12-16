import { createHash } from 'node:crypto';
import { z } from 'zod';

/*
 * The corresponding source of the LGPL libraries the package ships
 * (third-party/lgpl-sources.json). Pure: the pins, the checks that a fetched
 * set matches them, a deterministic tar and gzip writer, and the manifest and
 * SHA256SUMS that describe an archive. The I/O (git, HTTP, the disk) is in
 * src/scripts/lgpl-sources.ts.
 *
 * Determinism: entries are sorted by path, every mtime is 0, every owner is
 * 0:0 and every mode is 0644 or 0755, and the gzip header carries no name and
 * no time. The same pins therefore give the same bytes on any machine, and the
 * uncompressed tar's digest is pinned by the manifest as the reproducibility
 * anchor.
 */

const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const Hex40 = z.string().regex(/^[0-9a-f]{40}$/);

const FileSha = z.object({ name: z.string().min(1), sha256: Hex64 });

const LgplSourcesSchema = z.object({
  format: z.literal('renaski-lgpl-sources/1'),
  note: z.string().min(10),
  ffmpeg: z.object({
    name: z.string().min(1),
    version: z.string().min(1),
    repository: z.string().url(),
    commit: Hex40,
    treeSha1: Hex40,
    chromium: z.string().min(1),
    electron: z.object({
      version: z.string().min(1),
      rawBase: z.string().url(),
      patchesOrder: z.string().min(1),
      patchesOrderSha256: Hex64,
      patches: z.array(FileSha).min(1),
      buildFiles: z.array(FileSha).min(1),
      requiredArgs: z.record(z.string(), z.string().min(1)),
    }),
    sourceArchive: z.object({
      note: z.string().min(10),
      file: z.string().regex(/^[A-Za-z0-9._-]+\.tar\.gz$/),
      bytes: z.number().int().positive(),
      entries: z.number().int().positive(),
      sha256: Hex64,
      tarSha256: Hex64,
    }),
    codecFreeBinary: z.object({
      note: z.string().min(10),
      arm64: z.object({ url: z.string().url(), zipSha256: Hex64, dylibSha256: Hex64 }),
      x64: z.object({ url: z.string().url(), zipSha256: Hex64, dylibSha256: Hex64 }),
      forbiddenSymbols: z.array(z.string().startsWith('_')).min(1),
    }),
  }),
  libiconv: z.object({
    name: z.string().min(1),
    version: z.string().min(1),
    url: z.string().url(),
    sha256: Hex64,
    bytes: z.number().int().positive(),
    signatureUrl: z.string().url(),
    signatureSha256: Hex64,
  }),
});

export type LgplSources = z.infer<typeof LgplSourcesSchema>;

export function parseLgplSources(text: string): LgplSources {
  return LgplSourcesSchema.parse(JSON.parse(text));
}

/** Patches named in the order file must be the pinned list, in the same order, each held to its digest. */
export function pinProblems(pins: LgplSources, observed: { patchesOrder: string; patches: { name: string; sha256: string }[]; buildFiles: { name: string; sha256: string }[] }): string[] {
  const out: string[] = [];
  const e = pins.ffmpeg.electron;
  const order = observed.patchesOrder.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  const pinnedOrder = e.patches.map((p) => p.name.replace(/^patches\/ffmpeg\//, ''));
  if (order.join('|') !== pinnedOrder.join('|')) out.push(`the patch order is ${order.join(', ') || 'empty'}, pinned ${pinnedOrder.join(', ')}`);
  for (const p of e.patches) {
    const got = observed.patches.find((o) => o.name === p.name);
    if (!got) out.push(`missing patch ${p.name}`);
    else if (got.sha256 !== p.sha256) out.push(`patch ${p.name} is ${got.sha256.slice(0, 12)}…, pinned ${p.sha256.slice(0, 12)}…`);
  }
  for (const b of e.buildFiles) {
    const got = observed.buildFiles.find((o) => o.name === b.name);
    if (!got) out.push(`missing build file ${b.name}`);
    else if (got.sha256 !== b.sha256) out.push(`build file ${b.name} is ${got.sha256.slice(0, 12)}…, pinned ${b.sha256.slice(0, 12)}…`);
  }
  return out;
}

/** The build arguments the codec-free binary is built with must say what the pins say, line by line. A missing or different one is a problem. */
export function argProblems(pins: LgplSources, argsText: string): string[] {
  const values = new Map<string, string>();
  for (const raw of argsText.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([a-z_]+)\s*=\s*(.+)$/.exec(line);
    if (m) values.set(m[1]!, m[2]!.trim());
  }
  return Object.entries(pins.ffmpeg.electron.requiredArgs)
    .filter(([k, v]) => values.get(k) !== v)
    .map(([k, v]) => `build arg ${k} must be ${v}, is ${values.get(k) ?? 'absent'}`);
}

/** The FFmpeg source archive a run wrote, against the one the pins record: its name, size, entry count, and both digests. */
export function archiveProblems(pins: LgplSources, written: { file: string; bytes: number; entries: number; sha256: string; tarSha256: string }): string[] {
  const a = pins.ffmpeg.sourceArchive;
  const out: string[] = [];
  if (written.file !== a.file) out.push(`the archive is named ${written.file}, pinned ${a.file}`);
  if (written.entries !== a.entries) out.push(`the archive holds ${written.entries} entries, pinned ${a.entries}`);
  if (written.bytes !== a.bytes) out.push(`the archive is ${written.bytes} bytes, pinned ${a.bytes}`);
  if (written.tarSha256 !== a.tarSha256) out.push(`the tar is ${written.tarSha256.slice(0, 12)}…, pinned ${a.tarSha256.slice(0, 12)}…`);
  if (written.sha256 !== a.sha256) out.push(`the archive is ${written.sha256.slice(0, 12)}…, pinned ${a.sha256.slice(0, 12)}…`);
  return out;
}

/** What is read from the libffmpeg.dylib a package carries, for `codecFreeLibraryProblems`. */
export interface FfmpegLibraryFacts {
  /** SHA-256 of the file. */
  sha256: string;
  /** `nm -gU` of the file: its exported symbols. */
  exported: string;
  /** `nm -a` of the file: every symbol it names, imported ones too. */
  allSymbols: string;
  /** The libraries it loads (`otool -L`, the paths only, its own install name included). */
  loads: string[];
  /** The printable strings in the file. */
  strings: string;
}

/** The codecs the owner's decision (2026-12-14) keeps out of the package, as FFmpeg names its codec objects. */
const EXCLUDED_CODEC = /^_ff_(h264|hevc|aac)[a-z0-9_]*_(decoder|encoder|parser)$/;
/** External codec libraries no package may carry or call. */
const EXTERNAL_CODEC = /x264|x265|fdk[_-]?aac|openh264|lame|mp3lame/i;
const LGPL_PARTS = ['libavcodec', 'libavformat', 'libavutil'] as const;

/**
 * The FFmpeg a package carries must be Electron's codec-free build for its architecture, as pinned in
 * third-party/lgpl-sources.json: that file, byte for byte; no H.264, HEVC or AAC decoder, encoder or parser; no
 * external codec library; LGPL 2.1 or later by its own words, never GPL or nonfree; the pinned FFmpeg version; and
 * nothing loaded but itself and the system library. Any difference is a problem: the notices say exactly this.
 */
export function codecFreeLibraryProblems(pins: LgplSources, cpu: 'arm64' | 'x64', f: FfmpegLibraryFacts): string[] {
  const out: string[] = [];
  const want = pins.ffmpeg.codecFreeBinary[cpu].dylibSha256;
  if (f.sha256 !== want) out.push(`libffmpeg.dylib is ${f.sha256.slice(0, 12)}…, the pinned codec-free build for ${cpu} is ${want.slice(0, 12)}…`);
  const exported = f.exported.split('\n').map((l) => l.trim().split(/\s+/).pop() ?? '').filter(Boolean);
  for (const s of pins.ffmpeg.codecFreeBinary.forbiddenSymbols) if (exported.includes(s)) out.push(`it exports ${s}`);
  for (const s of exported) if (EXCLUDED_CODEC.test(s) && !pins.ffmpeg.codecFreeBinary.forbiddenSymbols.includes(s)) out.push(`it exports ${s}`);
  const external = [...new Set(f.allSymbols.split('\n').map((l) => l.trim().split(/\s+/).pop() ?? '').filter((s) => EXTERNAL_CODEC.test(s)))];
  if (external.length > 0) out.push(`it names an external codec library: ${external.slice(0, 3).join(', ')}`);
  for (const part of LGPL_PARTS) if (!f.strings.includes(`${part} license: LGPL version 2.1 or later`)) out.push(`it does not say "${part} license: LGPL version 2.1 or later"`);
  if (/license: (GPL|nonfree)|nonfree and unredistributable|--enable-(gpl|nonfree|version3)\b/.test(f.strings)) out.push('it says it is GPL or nonfree');
  const versions = [...f.strings.matchAll(/FFmpeg version ([\x21-\x7e]+)/g)].map((m) => m[1]!);
  if (!versions.includes(pins.ffmpeg.version) || versions.some((v) => v !== pins.ffmpeg.version)) out.push(`it says FFmpeg ${[...new Set(versions)].join(', ') || 'nothing'}, pinned ${pins.ffmpeg.version}`);
  const others = f.loads.filter((l) => l !== '@loader_path/libffmpeg.dylib' && l !== '/usr/lib/libSystem.B.dylib');
  if (others.length > 0) out.push(`it loads ${others.join(', ')}`);
  return out;
}

/** The name the FFmpeg source archive must carry for these pins. */
export const archiveFileName = (pins: LgplSources): string => `ffmpeg-${pins.ffmpeg.version}-electron-v${pins.ffmpeg.electron.version}-source.tar.gz`;

/** What the other records say about the two LGPL libraries, as `lgplRecordProblems` reads them. */
export interface LgplRecords {
  /** The exact Electron pin of desktop/package.json. */
  electronPin: string | undefined;
  /** third-party/licenses/index.json, the parts read here. */
  index: {
    bindings: { electron: { version: string; chromium: string } };
    components: { id: string; version: string; sourceRef: string; correspondingSource?: string[]; versionEvidence?: string }[];
  };
}

/**
 * Every record that names FFmpeg or libiconv must name the same build: the pins, the Electron the app is pinned to,
 * and the licence record the SBOM and the notices are written from. A difference means the corresponding source on
 * offer is not the source of what ships.
 */
export function lgplRecordProblems(pins: LgplSources, r: LgplRecords): string[] {
  const out: string[] = [];
  const e = pins.ffmpeg.electron.version;
  if (r.electronPin !== e) out.push(`the pins are for Electron ${e}, the app is pinned to Electron ${r.electronPin ?? 'nothing'}`);
  if (r.index.bindings.electron.version !== e) out.push(`the pins are for Electron ${e}, the licence record for Electron ${r.index.bindings.electron.version}`);
  if (r.index.bindings.electron.chromium !== pins.ffmpeg.chromium) out.push(`the pins name Chromium ${pins.ffmpeg.chromium}, the licence record Chromium ${r.index.bindings.electron.chromium}`);
  if (pins.ffmpeg.sourceArchive.file !== archiveFileName(pins)) out.push(`the pinned archive is ${pins.ffmpeg.sourceArchive.file}, and these pins make ${archiveFileName(pins)}`);
  const ff = r.index.components.find((c) => c.id === 'ffmpeg');
  if (!ff) out.push('the licence record has no FFmpeg entry');
  else {
    if (ff.version !== pins.ffmpeg.version) out.push(`the licence record says FFmpeg ${ff.version}, the pins ${pins.ffmpeg.version}`);
    if (!ff.sourceRef.includes(pins.ffmpeg.commit)) out.push(`the licence record's FFmpeg source is not commit ${pins.ffmpeg.commit}`);
    if (!(ff.versionEvidence ?? '').includes(`Chromium ${pins.ffmpeg.chromium}`)) out.push(`the licence record's FFmpeg evidence does not name Chromium ${pins.ffmpeg.chromium}`);
    const src = ff.correspondingSource ?? [];
    if (!src.some((s) => s.includes(pins.ffmpeg.commit))) out.push('the licence record does not offer the pinned FFmpeg commit as its source');
    if (!src.some((s) => s.includes(`/v${e}/patches/ffmpeg`))) out.push(`the licence record does not offer the patches of Electron ${e}`);
    for (const s of src) for (const v of s.matchAll(/\/v(\d+\.\d+\.\d+)\//g)) if (v[1] !== e) out.push(`the licence record offers source of Electron ${v[1]}, the pins are for ${e}`);
  }
  const iconv = r.index.components.find((c) => c.id === 'libiconv');
  if (!iconv) out.push('the licence record has no libiconv entry');
  else {
    if (iconv.version !== pins.libiconv.version) out.push(`the licence record says libiconv ${iconv.version}, the pins ${pins.libiconv.version}`);
    if (!iconv.sourceRef.includes(pins.libiconv.sha256)) out.push('the licence record does not name the pinned libiconv archive digest');
    if (!(iconv.correspondingSource ?? []).includes(pins.libiconv.url)) out.push(`the licence record does not offer ${pins.libiconv.url}`);
  }
  if (!pins.libiconv.url.endsWith(`libiconv-${pins.libiconv.version}.tar.gz`)) out.push(`the pinned libiconv archive is not version ${pins.libiconv.version}`);
  return out;
}

// --- deterministic tar ------------------------------------------------------

export interface TarEntry {
  path: string;
  mode: 0o644 | 0o755;
  data: Buffer;
}

const BLOCK = 512;

function splitName(path: string): { name: string; prefix: string } {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: '' };
  const parts = path.split('/');
  for (let i = parts.length - 1; i > 0; i--) {
    const prefix = parts.slice(0, i).join('/');
    const name = parts.slice(i).join('/');
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
  }
  throw new Error(`a path too long for ustar: ${path}`);
}

function octal(n: number, width: number): string {
  return n.toString(8).padStart(width - 1, '0') + '\0';
}

/** A ustar archive with the entries in the order given (the caller sorts). Refuses a path it cannot name, an absolute or a parent path. */
export function writeTar(entries: readonly TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.path.startsWith('/') || e.path.split('/').includes('..') || e.path.includes('\\')) throw new Error(`refused path ${e.path}`);
    if (seen.has(e.path)) throw new Error(`duplicate path ${e.path}`);
    seen.add(e.path);
    const { name, prefix } = splitName(e.path);
    const header = Buffer.alloc(BLOCK, 0);
    header.write(name, 0, 100, 'utf8');
    header.write(octal(e.mode, 8), 100, 8, 'ascii');
    header.write(octal(0, 8), 108, 8, 'ascii');
    header.write(octal(0, 8), 116, 8, 'ascii');
    header.write(octal(e.data.length, 12), 124, 12, 'ascii');
    header.write(octal(0, 12), 136, 12, 'ascii');
    header.write('        ', 148, 8, 'ascii');
    header[156] = '0'.charCodeAt(0);
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    header.write(prefix, 345, 155, 'utf8');
    let sum = 0;
    for (const b of header) sum += b;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    blocks.push(header);
    blocks.push(e.data);
    const pad = (BLOCK - (e.data.length % BLOCK)) % BLOCK;
    if (pad) blocks.push(Buffer.alloc(pad, 0));
  }
  blocks.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(blocks);
}

/** The archive's entries in path order, as the writer takes them. */
export function sortEntries(entries: readonly TarEntry[]): TarEntry[] {
  return [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** A gzip of the bytes with no name, no time, and a fixed OS byte, so the same tar gives the same .gz. */
export function deterministicGzip(zlib: { gzipSync(b: Buffer, o: object): Buffer }, bytes: Buffer): Buffer {
  const gz = Buffer.from(zlib.gzipSync(bytes, { level: 9 }));
  gz[4] = 0; gz[5] = 0; gz[6] = 0; gz[7] = 0; // mtime
  gz[9] = 3; // OS: unix
  return gz;
}

export const sha256Hex = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

export interface ArchiveRecord {
  file: string;
  bytes: number;
  sha256: string;
  /** SHA-256 of the uncompressed tar: the reproducibility anchor. */
  tarSha256: string;
}

/** SHA256SUMS in the `sha256sum` format: `<hex>  <name>` per line, sorted by name. */
export function sha256Sums(records: readonly { file: string; sha256: string }[]): string {
  return [...records].sort((a, b) => (a.file < b.file ? -1 : 1)).map((r) => `${r.sha256}  ${r.file}`).join('\n') + '\n';
}
