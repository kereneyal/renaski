import { inflateRawSync } from 'node:zlib';
import { crc32 } from '../resume/zip-write';

/*
 * Opening what a payload nests (ADR 1064): zip (and every format built on it),
 * gzip, tar and Electron's asar. Pure: bytes in, entries out.
 *
 * Every byte of a container is accounted for. A member's bytes are its
 * entry; the bytes that describe members (headers, names, extra fields,
 * comments, the asar index) come back as `structure`, which the gate reads as
 * text too. A byte that is neither — data appended after the archive, a gap
 * between members, padding that is not zeros, compressed data the stream
 * never reached — makes the archive `uninspectable`, as does a container this
 * module cannot open (a disk image, an installer, 7-Zip, xz…). The gate fails
 * on it: a file nobody read whole is never called clean.
 */

export interface ArchiveEntry {
  name: string;
  data: Buffer;
}

export type Opened =
  | { kind: 'not-archive' }
  | {
      kind: 'archive';
      format: string;
      entries: ArchiveEntry[];
      /** Members that are links or devices: named, never followed. */
      links: string[];
      /** The container's own bytes that are not member data: headers, names, comments, indexes. */
      structure: Buffer;
    }
  | { kind: 'uninspectable'; format: string; reason: string };

/** What a nested archive may inflate to in all; past it the archive is uninspectable, not partly read. */
const MAX_EXPANDED_BYTES = 1024 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
const TAR_BLOCK = 512;
const NSIS_FIRST_HEADER = Buffer.concat([Buffer.from([0xef, 0xbe, 0xad, 0xde]), Buffer.from('NullsoftInst', 'latin1')]);

/** A container that does not hold together; the message says how, and never quotes its bytes. */
class Unverified extends Error {}

const startsWith = (bytes: Buffer, sig: number[], at = 0): boolean => sig.every((b, i) => bytes[at + i] === b);
const allZero = (bytes: Buffer): boolean => bytes.every((b) => b === 0);
/** Describing parts kept apart by a line break, so a name read as text never runs into the next record's bytes. */
const joined = (parts: readonly Buffer[]): Buffer => Buffer.concat(parts.flatMap((part) => [part, Buffer.from('\n')]));

/** Containers by their first bytes (and one by its last); the extension decides only where the format has no signature. */
function unopenableFormat(name: string, bytes: Buffer): string | null {
  const ext = name.toLowerCase().split('.').at(-1) ?? '';
  if (startsWith(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return '7-Zip';
  if (startsWith(bytes, [0x52, 0x61, 0x72, 0x21])) return 'RAR';
  if (startsWith(bytes, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return 'xz';
  if (startsWith(bytes, [0x42, 0x5a, 0x68])) return 'bzip2';
  if (startsWith(bytes, [0x28, 0xb5, 0x2f, 0xfd])) return 'zstd';
  if (startsWith(bytes, [0x04, 0x22, 0x4d, 0x18])) return 'lz4';
  if (startsWith(bytes, [0x1f, 0x9d])) return 'compress (.Z)';
  if (startsWith(bytes, [0x4c, 0x5a, 0x49, 0x50])) return 'lzip';
  if (startsWith(bytes, [0x78, 0x61, 0x72, 0x21])) return 'xar (.pkg)';
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) return 'compound file (.msi)';
  if (startsWith(bytes, [0x4d, 0x53, 0x43, 0x46])) return 'cabinet';
  // A UDIF disk image ends with a 512-byte trailer that opens with "koly".
  if (bytes.length >= TAR_BLOCK && bytes.subarray(bytes.length - TAR_BLOCK, bytes.length - TAR_BLOCK + 4).toString('latin1') === 'koly') return 'disk image (.dmg)';
  // NSIS writes its first header as 0xDEADBEEF then "NullsoftInst", inside a Windows executable.
  if (startsWith(bytes, [0x4d, 0x5a]) && bytes.subarray(0, 64 * 1024 * 1024).includes(NSIS_FIRST_HEADER)) return 'NSIS installer';
  if (findEocd(bytes, true) !== null) return 'zip appended to another file';
  const byExtension: Record<string, string> = { dmg: 'disk image (.dmg)', pkg: 'installer package', msi: 'installer package', '7z': '7-Zip', rar: 'RAR', xz: 'xz', bz2: 'bzip2', zst: 'zstd', lz4: 'lz4', iso: 'disc image', cab: 'cabinet', appx: 'app package', msix: 'app package', br: 'brotli', lzma: 'lzma' };
  return byExtension[ext] ?? null;
}

/** Inflates raw deflate that must use every byte it is given and stay under the room left. */
function inflateWhole(data: Buffer, room: number): Buffer {
  if (room < 1) throw new Unverified('expands past the ceiling');
  let result: { buffer: Buffer; engine: { bytesWritten: number } };
  try {
    result = inflateRawSync(data, { info: true, maxOutputLength: room }) as unknown as typeof result;
  } catch {
    throw new Unverified('compressed data is damaged or expands past the ceiling');
  }
  if (result.engine.bytesWritten !== data.length) throw new Unverified('bytes after a compressed stream');
  return result.buffer;
}

// --- zip ---------------------------------------------------------------------

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const DESCRIPTOR_SIG = 0x08074b50;
const EOCD_LEN = 22;
const MAX_COMMENT = 0xffff;

/**
 * Where the end-of-central-directory record is. A zip proper has it exactly at
 * the end (its comment running to the last byte); `consistentOnly` finds one
 * near the end that a zip glued onto some other file would leave.
 */
function findEocd(bytes: Buffer, consistentOnly = false): number | null {
  for (let pos = bytes.length - EOCD_LEN; pos >= Math.max(0, bytes.length - EOCD_LEN - MAX_COMMENT); pos--) {
    if (bytes.readUInt32LE(pos) !== EOCD_SIG) continue;
    if (!consistentOnly) return pos;
    // Its comment runs exactly to the last byte (a zip `cat`-ed onto another file), or its directory
    // sits right before it (a zip whose offsets were rewritten for the prefix).
    if (pos + EOCD_LEN + bytes.readUInt16LE(pos + 20) === bytes.length) return pos;
    const cdSize = bytes.readUInt32LE(pos + 12);
    const cdOffset = bytes.readUInt32LE(pos + 16);
    if (cdSize > 0 && cdOffset + cdSize === pos && bytes.readUInt32LE(cdOffset) === CENTRAL_SIG) return pos;
  }
  return null;
}

/**
 * A zip read strictly: one disk, no zip64, no encryption, stored or deflate.
 * The local records, their data and descriptors, the central directory and the
 * end record must tile the file from its first byte to its last.
 */
function openZip(bytes: Buffer): Opened {
  const eocd = findEocd(bytes);
  if (eocd === null) throw new Unverified('no end record');
  const entryCount = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);
  const commentLength = bytes.readUInt16LE(eocd + 20);
  if (eocd + EOCD_LEN + commentLength !== bytes.length) throw new Unverified('bytes after the end of the archive');
  if (bytes.readUInt16LE(eocd + 4) !== 0 || bytes.readUInt16LE(eocd + 6) !== 0 || bytes.readUInt16LE(eocd + 8) !== entryCount) throw new Unverified('a multi-part archive');
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Unverified('zip64 is not read');
  if (cdOffset + cdSize !== eocd) throw new Unverified('bytes between the directory and its end record');
  if (entryCount > MAX_ENTRIES) throw new Unverified('too many entries');

  const structure: Buffer[] = [bytes.subarray(eocd, bytes.length)];
  const regions: [number, number][] = [];
  const entries: ArchiveEntry[] = [];
  let expanded = 0;
  let at = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (at + 46 > eocd || bytes.readUInt32LE(at) !== CENTRAL_SIG) throw new Unverified('directory record out of place');
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const crc = bytes.readUInt32LE(at + 16);
    const compressedSize = bytes.readUInt32LE(at + 20);
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const entryCommentLength = bytes.readUInt16LE(at + 32);
    const disk = bytes.readUInt16LE(at + 34);
    const local = bytes.readUInt32LE(at + 42);
    const recordEnd = at + 46 + nameLength + extraLength + entryCommentLength;
    if (recordEnd > eocd) throw new Unverified('directory record out of place');
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    structure.push(bytes.subarray(at, recordEnd));
    at = recordEnd;
    if (flags & 0x1) throw new Unverified('an encrypted entry');
    if (method !== 0 && method !== 8) throw new Unverified(`compression method ${method} is not read`);
    if (disk !== 0 || compressedSize === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw new Unverified('zip64 is not read');

    if (local + 30 > cdOffset || bytes.readUInt32LE(local) !== LOCAL_SIG) throw new Unverified('local record out of place');
    const localNameLength = bytes.readUInt16LE(local + 26);
    const localExtraLength = bytes.readUInt16LE(local + 28);
    if (bytes.subarray(local + 30, local + 30 + localNameLength).toString('utf8') !== name) throw new Unverified('local and directory names differ');
    const dataStart = local + 30 + localNameLength + localExtraLength;
    let end = dataStart + compressedSize;
    if (end > cdOffset) throw new Unverified('entry runs into the directory');
    if (flags & 0x8) {
      const withSig = bytes.readUInt32LE(end) === DESCRIPTOR_SIG ? 4 : 0;
      const d = end + withSig;
      if (bytes.readUInt32LE(d) !== crc || bytes.readUInt32LE(d + 4) !== compressedSize || bytes.readUInt32LE(d + 8) !== size) throw new Unverified('data descriptor does not match');
      end = d + 12;
    }
    structure.push(bytes.subarray(local, dataStart));
    regions.push([local, end]);

    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    if (name.endsWith('/')) {
      if (size !== 0 || compressedSize > (method === 8 ? 2 : 0)) throw new Unverified('a folder entry holds data');
      continue;
    }
    const data = method === 0 ? Buffer.from(raw) : inflateWhole(raw, Math.min(size, MAX_EXPANDED_BYTES - expanded) || 1);
    if (method === 0 && compressedSize !== size) throw new Unverified('stored entry sizes differ');
    if (data.length !== size || crc32(data) !== crc) throw new Unverified('entry does not match its checksum');
    expanded += data.length;
    if (expanded > MAX_EXPANDED_BYTES) throw new Unverified('expands past the ceiling');
    entries.push({ name, data });
  }
  if (at !== eocd) throw new Unverified('bytes inside the directory that no record claims');

  regions.sort((a, b) => a[0] - b[0]);
  let covered = 0;
  for (const [start, end] of regions) {
    if (start !== covered) throw new Unverified(start > covered ? 'bytes between entries that no record claims' : 'entries overlap');
    covered = end;
  }
  if (covered !== cdOffset) throw new Unverified('bytes before the directory that no record claims');
  return { kind: 'archive', format: 'zip', entries, links: [], structure: joined(structure) };
}

// --- gzip --------------------------------------------------------------------

const GZIP_FLAGS = { text: 0x1, hcrc: 0x2, extra: 0x4, name: 0x8, comment: 0x10 } as const;

/** Every member of a gzip file, each to its trailer; anything after the last member is unverified. */
function openGzip(name: string, bytes: Buffer): Opened {
  const parts: Buffer[] = [];
  const structure: Buffer[] = [];
  let at = 0;
  let expanded = 0;
  while (at < bytes.length) {
    if (!startsWith(bytes, [0x1f, 0x8b, 0x08], at)) throw new Unverified('bytes after the compressed stream');
    const flags = bytes[at + 3]!;
    if (flags & 0xe0) throw new Unverified('reserved header flags');
    let p = at + 10;
    if (flags & GZIP_FLAGS.extra) p += 2 + bytes.readUInt16LE(p);
    for (const flag of [GZIP_FLAGS.name, GZIP_FLAGS.comment]) {
      if (!(flags & flag)) continue;
      const nul = bytes.indexOf(0, p);
      if (nul < 0) throw new Unverified('header cut short');
      p = nul + 1;
    }
    if (flags & GZIP_FLAGS.hcrc) p += 2;
    if (p > bytes.length) throw new Unverified('header cut short');
    structure.push(bytes.subarray(at, p));
    let result: { buffer: Buffer; engine: { bytesWritten: number } };
    try {
      result = inflateRawSync(bytes.subarray(p), { info: true, maxOutputLength: Math.max(1, MAX_EXPANDED_BYTES - expanded) }) as unknown as typeof result;
    } catch {
      throw new Unverified('compressed data is damaged or expands past the ceiling');
    }
    const trailer = p + result.engine.bytesWritten;
    if (trailer + 8 > bytes.length) throw new Unverified('trailer cut short');
    if (bytes.readUInt32LE(trailer) !== crc32(result.buffer) || bytes.readUInt32LE(trailer + 4) !== result.buffer.length % 2 ** 32) throw new Unverified('member does not match its checksum');
    parts.push(result.buffer);
    expanded += result.buffer.length;
    at = trailer + 8;
  }
  const base = name.split('/').at(-1) ?? name;
  const innerName = base.toLowerCase().endsWith('.tgz') ? `${base.slice(0, -4)}.tar` : base.replace(/\.gz$/i, '');
  return { kind: 'archive', format: 'gzip', entries: [{ name: innerName || 'content', data: Buffer.concat(parts) }], links: [], structure: joined(structure) };
}

// --- tar ---------------------------------------------------------------------

function tarString(block: Buffer, start: number, length: number): string {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? field.length : end).toString('utf8');
}

function tarChecksumOk(header: Buffer): boolean {
  const stored = Number.parseInt(tarString(header, 148, 8).trim(), 8);
  let sum = 0;
  for (let i = 0; i < TAR_BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
  return stored === sum;
}

/**
 * POSIX ustar with GNU long names and pax `path`. Every header must carry its
 * checksum, every member's padding must be zeros, and nothing but zeros may
 * follow the end-of-archive marker. Anything but a regular file or a folder is
 * reported as a link.
 */
function openTar(bytes: Buffer): Opened {
  const entries: ArchiveEntry[] = [];
  const links: string[] = [];
  const structure: Buffer[] = [];
  let offset = 0;
  let longName: string | null = null;
  while (offset + TAR_BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + TAR_BLOCK);
    if (allZero(header)) {
      if (!allZero(bytes.subarray(offset))) throw new Unverified('bytes after the end-of-archive marker');
      return { kind: 'archive', format: 'tar', entries, links, structure: joined(structure) };
    }
    if (!tarChecksumOk(header)) throw new Unverified('header checksum does not match');
    if (header[124]! & 0x80) throw new Unverified('binary size field is not read');
    const size = Number.parseInt(tarString(header, 124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Unverified('bad header');
    structure.push(header);
    const type = String.fromCharCode(header[156]!);
    const prefix = tarString(header, 345, 155);
    const name = longName ?? (prefix ? `${prefix}/${tarString(header, 0, 100)}` : tarString(header, 0, 100));
    longName = null;
    const dataStart = offset + TAR_BLOCK;
    const padded = Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
    if (dataStart + padded > bytes.length) throw new Unverified('cut short');
    const data = bytes.subarray(dataStart, dataStart + size);
    if (!allZero(bytes.subarray(dataStart + size, dataStart + padded))) throw new Unverified('padding that is not zeros');
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0+$/, '');
      structure.push(data);
    } else if (type === 'x' || type === 'g') {
      if (type === 'x') longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1] ?? null;
      structure.push(data);
    } else if (type === '0' || type === '\0' || type === '7') entries.push({ name, data: Buffer.from(data) });
    else if (type === '5') {
      if (size !== 0) throw new Unverified('a folder entry holds data');
    } else links.push(name);
    if (type !== '0' && type !== '\0' && type !== '7' && type !== 'L' && type !== 'x' && type !== 'g' && size !== 0) throw new Unverified('a link entry holds data');
    if (entries.length > MAX_ENTRIES) throw new Unverified('too many entries');
    offset = dataStart + padded;
  }
  throw new Unverified('no end-of-archive marker');
}

// --- asar --------------------------------------------------------------------

interface AsarNode {
  files?: Record<string, AsarNode>;
  offset?: string;
  size?: number;
  unpacked?: boolean;
  link?: string;
}

/**
 * Electron's asar: a size pickle, a pickled JSON index, then the files back to
 * back. The index's padding must be zeros, and the files must tile the data
 * region exactly. An entry marked `unpacked` lives in `<name>.unpacked/`
 * beside the archive, which the walk reads as an ordinary folder.
 */
function openAsar(bytes: Buffer): Opened {
  if (bytes.length < 16 || bytes.readUInt32LE(0) !== 4) throw new Unverified('not an asar index');
  const headerSize = bytes.readUInt32LE(4);
  const jsonLength = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(8) !== headerSize - 4 || headerSize !== 8 + Math.ceil(jsonLength / 4) * 4) throw new Unverified('index sizes disagree');
  const base = 8 + headerSize;
  if (base > bytes.length) throw new Unverified('cut short');
  if (!allZero(bytes.subarray(16 + jsonLength, base))) throw new Unverified('index padding that is not zeros');
  let header: AsarNode;
  try {
    header = JSON.parse(bytes.subarray(16, 16 + jsonLength).toString('utf8')) as AsarNode;
  } catch {
    throw new Unverified('index is not JSON');
  }
  const entries: ArchiveEntry[] = [];
  const links: string[] = [];
  const regions: [number, number][] = [];
  const walk = (node: AsarNode, at: string) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const path = at ? `${at}/${name}` : name;
      if (child.files) walk(child, path);
      else if (child.link !== undefined) links.push(path);
      else if (!child.unpacked) {
        const start = base + Number(child.offset);
        const size = child.size ?? -1;
        if (!Number.isInteger(start) || !Number.isInteger(size) || size < 0 || start + size > bytes.length) throw new Unverified('entry outside the archive');
        regions.push([start, start + size]);
        entries.push({ name: path, data: Buffer.from(bytes.subarray(start, start + size)) });
      }
      if (entries.length > MAX_ENTRIES) throw new Unverified('too many entries');
    }
  };
  walk(header, '');
  regions.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let covered = base;
  for (const [start, end] of regions) {
    if (start === end && start <= covered) continue;
    if (start !== covered) throw new Unverified(start > covered ? 'bytes between files that the index does not claim' : 'files overlap');
    covered = end;
  }
  if (covered !== bytes.length) throw new Unverified('bytes after the last file');
  return { kind: 'archive', format: 'asar', entries, links, structure: bytes.subarray(0, base) };
}

// --- dispatch ----------------------------------------------------------------

function guarded(format: string, open: () => Opened): Opened {
  try {
    return open();
  } catch (err) {
    const reason = err instanceof Unverified ? err.message : 'unreadable';
    return { kind: 'uninspectable', format, reason };
  }
}

/** What a file is as a container, and its members when it is one this module opens whole. */
export function openArchive(name: string, bytes: Buffer): Opened {
  const lower = name.toLowerCase();
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) return guarded('zip', () => openZip(bytes));
  if (startsWith(bytes, [0x1f, 0x8b])) return guarded('gzip', () => openGzip(name, bytes));
  if (bytes.length >= 262 && bytes.subarray(257, 262).toString('latin1') === 'ustar') return guarded('tar', () => openTar(bytes));
  if (lower.endsWith('.asar')) return guarded('asar', () => openAsar(bytes));
  const unopenable = guarded('archive', () => {
    const format = unopenableFormat(name, bytes);
    return format ? { kind: 'uninspectable', format, reason: 'this gate cannot open it' } : { kind: 'not-archive' };
  });
  if (unopenable.kind !== 'not-archive') return unopenable;
  if (lower.endsWith('.tar') || lower.endsWith('.zip') || lower.endsWith('.gz') || lower.endsWith('.tgz')) {
    return { kind: 'uninspectable', format: lower.split('.').at(-1)!, reason: 'named as an archive but not one' };
  }
  return { kind: 'not-archive' };
}
