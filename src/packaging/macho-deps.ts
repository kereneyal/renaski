/*
 * What a Mach-O file says about the libraries it loads (ADR 1064, P3-M1a).
 * Pure: it reads the load commands of every slice from the bytes alone, so the
 * packaging checks need neither `otool` nor a Mac, and can be tested on
 * hand-built files. Only what the checks need is read: the file's own install
 * name, the libraries it names (strong, weak, re-exported, upward) and its
 * run-path entries.
 */

const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const THIN_64_LE = 0xfeedfacf;
const CPU_ARM64 = 0x0100000c;
const CPU_X86_64 = 0x01000007;

const LC_ID_DYLIB = 0xd;
const LC_LOAD_DYLIB = 0xc;
const LC_LOAD_WEAK_DYLIB = 0x80000018;
const LC_REEXPORT_DYLIB = 0x8000001f;
const LC_LOAD_UPWARD_DYLIB = 0x80000023;
const LC_RPATH = 0x8000001c;

export type SliceArch = 'arm64' | 'x86_64' | 'other';

export interface Dependency {
  name: string;
  kind: 'load' | 'weak' | 'reexport' | 'upward';
}

export interface MachOSlice {
  arch: SliceArch;
  /** The file's own install name (a library), or null (a program). */
  installName: string | null;
  dependencies: Dependency[];
  rpaths: string[];
}

function archOf(cputype: number): SliceArch {
  return cputype === CPU_ARM64 ? 'arm64' : cputype === CPU_X86_64 ? 'x86_64' : 'other';
}

function cString(buf: Buffer, start: number, end: number): string | null {
  if (start < 0 || start >= end || end > buf.length) return null;
  const stop = buf.indexOf(0, start);
  return buf.toString('utf8', start, stop === -1 || stop > end ? end : stop);
}

function readThin(buf: Buffer, base: number, length: number): MachOSlice | null {
  if (length < 32 || base + 32 > buf.length) return null;
  const cputype = buf.readUInt32LE(base + 4);
  const ncmds = buf.readUInt32LE(base + 16);
  const sizeofcmds = buf.readUInt32LE(base + 20);
  const end = Math.min(base + length, buf.length);
  if (ncmds > 4096 || base + 32 + sizeofcmds > end) return null;
  const slice: MachOSlice = { arch: archOf(cputype), installName: null, dependencies: [], rpaths: [] };
  let at = base + 32;
  for (let i = 0; i < ncmds; i += 1) {
    if (at + 8 > end) return null;
    const cmd = buf.readUInt32LE(at);
    const size = buf.readUInt32LE(at + 4);
    if (size < 8 || at + size > end) return null;
    const text = (): string | null => cString(buf, at + buf.readUInt32LE(at + 8), at + size);
    if (cmd === LC_ID_DYLIB) slice.installName = text();
    else if (cmd === LC_LOAD_DYLIB) push(slice, text(), 'load');
    else if (cmd === LC_LOAD_WEAK_DYLIB) push(slice, text(), 'weak');
    else if (cmd === LC_REEXPORT_DYLIB) push(slice, text(), 'reexport');
    else if (cmd === LC_LOAD_UPWARD_DYLIB) push(slice, text(), 'upward');
    else if (cmd === LC_RPATH) {
      const p = text();
      if (p !== null) slice.rpaths.push(p);
    }
    at += size;
  }
  return slice;
}

function push(slice: MachOSlice, name: string | null, kind: Dependency['kind']): void {
  if (name !== null) slice.dependencies.push({ name, kind });
}

/** A window onto a file: `read(offset, length)` returns at most that many bytes from there. */
export type ReadAt = (offset: number, length: number) => Buffer;

/** The most of a slice read for its load commands: they are a few kilobytes, never close to this. */
const HEADER_WINDOW = 1 << 20;

/** Every slice of a Mach-O file, read through a window so a 150 MB program is not loaded to read a header; null when the bytes are not a well-formed one (a truncated or inconsistent file is null, never a guess). */
export function readMachOFrom(read: ReadAt, fileSize: number): MachOSlice[] | null {
  const head = read(0, 8);
  if (head.length < 8) return null;
  const be = head.readUInt32BE(0);
  if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
    const count = head.readUInt32BE(4);
    if (count < 1 || count > 8) return null;
    const entry = be === FAT_MAGIC ? 20 : 32;
    const table = read(0, 8 + count * entry);
    const out: MachOSlice[] = [];
    for (let i = 0; i < count; i += 1) {
      const at = 8 + i * entry;
      if (at + entry > table.length) return null;
      const offset = be === FAT_MAGIC ? table.readUInt32BE(at + 8) : Number(table.readBigUInt64BE(at + 8));
      const size = be === FAT_MAGIC ? table.readUInt32BE(at + 12) : Number(table.readBigUInt64BE(at + 16));
      if (offset + 4 > fileSize || size > fileSize) return null;
      const window = read(offset, Math.min(size, HEADER_WINDOW));
      if (window.length < 4 || window.readUInt32LE(0) !== THIN_64_LE) return null;
      const slice = readThin(window, 0, window.length);
      if (!slice) return null;
      out.push(slice);
    }
    return out;
  }
  if (head.readUInt32LE(0) === THIN_64_LE) {
    const window = read(0, Math.min(fileSize, HEADER_WINDOW));
    const slice = readThin(window, 0, window.length);
    return slice ? [slice] : null;
  }
  return null;
}

/** The same, for bytes already in memory. */
export function readMachO(buf: Buffer): MachOSlice[] | null {
  return readMachOFrom((offset, length) => buf.subarray(offset, offset + length), buf.length);
}

/** The name a library is asked for by, without its folder: `@rpath/libz.1.dylib` is `libz.1.dylib`. Null for a name that is not relocatable. */
export function relocatableName(dep: string): { kind: '@rpath' | '@loader_path' | '@executable_path'; rest: string } | null {
  for (const kind of ['@rpath', '@loader_path', '@executable_path'] as const) {
    if (dep.startsWith(`${kind}/`)) return { kind, rest: dep.slice(kind.length + 1) };
  }
  return null;
}
