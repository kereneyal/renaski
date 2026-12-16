import { createHash } from 'node:crypto';

/*
 * The canonical digest of a universal (fat) Mach-O library: the digest of its
 * bytes with the code signature and the fields a signature rewrites taken out,
 * and nothing else. Two copies of one library that differ only in the signature
 * they carry (EDB's, an ad-hoc one from desktop:build, a Developer ID later) have
 * the same canonical digest; a copy that differs anywhere else does not. Pure:
 * it reads bytes and throws on anything it does not understand, so a malformed
 * file is refused rather than hashed.
 *
 * What is taken out, per slice, and nothing more:
 *   - the LC_CODE_SIGNATURE command's dataoff and datasize (zeroed);
 *   - the __LINKEDIT segment's filesize and vmsize, which a signature grows: set
 *     to what the file holds without the signature (filesize = signature offset
 *     minus the segment's file offset; vmsize = that rounded up to 16 KiB).
 * Everything before the signature blob is hashed; the signature blob itself is
 * dropped, and it must end the slice exactly (no trailing or overlapping bytes).
 *
 * The fat header's slice offsets and sizes are not hashed: a different signature
 * changes them. Each slice's cpu type, cpu subtype and alignment are hashed, so
 * the set of architectures is part of the digest.
 */

export const CPU_X86_64 = 0x01000007;
export const CPU_ARM64 = 0x0100000c;
/** The architectures a shipped library must carry, exactly once each. */
const REQUIRED_CPUS = [CPU_ARM64, CPU_X86_64] as const;

const FAT_MAGIC = 0xcafebabe;
const FAT_HEADER_BYTES = 8;
const FAT_ARCH_BYTES = 20;
const MH_MAGIC_64 = 0xfeedfacf;
const MH_HEADER_BYTES = 32;
const MH_DYLIB = 6;
const LC_SEGMENT_64 = 0x19;
const LC_CODE_SIGNATURE = 0x1d;
const LC_CODE_SIGNATURE_BYTES = 16;
const LINKEDIT = '__LINKEDIT';
const SEGMENT_64_MIN_BYTES = 72;
/** The page size the linkedit vmsize is rounded to (arm64 pages; the x86_64 slices hold the same rounding). */
const PAGE = 0x4000;
const MAX_SLICE_ARCHS = 2;

export class MachoCanonicalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MachoCanonicalError';
  }
}

export interface CanonicalSlice {
  cpu: number;
  /** The bytes the signature occupies at the end of this slice. */
  signatureBytes: number;
}

export interface CanonicalDigest {
  sha256: string;
  slices: CanonicalSlice[];
}

function fail(message: string): never {
  throw new MachoCanonicalError(message);
}

function u64(buf: Buffer, at: number): number {
  const v = buf.readBigUInt64LE(at);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail(`a 64-bit field at ${at} is past the safe range`);
  return Number(v);
}

function roundUp(n: number, to: number): number {
  return Math.ceil(n / to) * to;
}

interface FatSlice {
  cpu: number;
  cpuSubtype: number;
  align: number;
  offset: number;
  size: number;
}

function readFatSlices(file: Buffer): FatSlice[] {
  if (file.length < FAT_HEADER_BYTES) fail('the file is shorter than a universal header');
  if (file.readUInt32BE(0) !== FAT_MAGIC) fail('not a universal (fat) Mach-O');
  const count = file.readUInt32BE(4);
  if (count !== MAX_SLICE_ARCHS) fail(`a universal library carries ${MAX_SLICE_ARCHS} architectures, this one ${count}`);
  const tableEnd = FAT_HEADER_BYTES + count * FAT_ARCH_BYTES;
  if (tableEnd > file.length) fail('the architecture table runs past the end of the file');

  const slices: FatSlice[] = [];
  for (let i = 0; i < count; i++) {
    const at = FAT_HEADER_BYTES + i * FAT_ARCH_BYTES;
    slices.push({
      cpu: file.readUInt32BE(at),
      cpuSubtype: file.readUInt32BE(at + 4),
      offset: file.readUInt32BE(at + 8),
      size: file.readUInt32BE(at + 12),
      align: file.readUInt32BE(at + 16),
    });
  }

  const cpus = slices.map((s) => s.cpu).sort((a, b) => a - b);
  const wanted = [...REQUIRED_CPUS].sort((a, b) => a - b);
  if (cpus.length !== wanted.length || cpus.some((c, i) => c !== wanted[i])) {
    fail(`the architectures are ${cpus.map((c) => `0x${c.toString(16)}`).join(', ')}; a library must carry exactly arm64 and x86_64, each once`);
  }

  const ordered = [...slices].sort((a, b) => a.offset - b.offset);
  let previousEnd = tableEnd;
  for (const s of ordered) {
    if (s.size === 0) fail('a slice is empty');
    if (s.align > 31) fail('a slice declares an alignment past 2^31');
    const align = 2 ** s.align;
    if (s.offset % align !== 0) fail('a slice is not aligned to its declared boundary');
    if (s.offset < previousEnd) fail('two slices overlap, or a slice starts inside the table');
    // Between slices there may be only the alignment padding, and it must be zero.
    if (file.subarray(previousEnd, s.offset).some((b) => b !== 0)) fail('non-zero bytes lie between the slices');
    if (s.offset + s.size > file.length) fail('a slice runs past the end of the file (truncated)');
    previousEnd = s.offset + s.size;
  }
  if (previousEnd !== file.length) fail('bytes follow the last slice (trailing data)');
  return slices;
}

interface ThinLayout {
  canonical: Buffer;
  signatureBytes: number;
}

/** One slice, checked and reduced to its canonical bytes. */
function canonicalSlice(slice: Buffer, cpu: number, cpuSubtype: number): ThinLayout {
  if (slice.length < MH_HEADER_BYTES) fail('a slice is shorter than a Mach-O header');
  if (slice.readUInt32LE(0) !== MH_MAGIC_64) fail('a slice is not a 64-bit little-endian Mach-O');
  if (slice.readUInt32LE(4) !== cpu) fail('a slice header names another cpu type than the universal table');
  if (slice.readUInt32LE(8) !== cpuSubtype) fail('a slice header names another cpu subtype than the universal table');
  if (slice.readUInt32LE(12) !== MH_DYLIB) fail('a slice is not a dynamic library');
  const ncmds = slice.readUInt32LE(16);
  const sizeofcmds = slice.readUInt32LE(20);
  const cmdsEnd = MH_HEADER_BYTES + sizeofcmds;
  if (ncmds === 0) fail('a slice has no load commands');
  if (cmdsEnd > slice.length) fail('the load commands run past the end of the slice');

  let pos = MH_HEADER_BYTES;
  let signatureAt = -1;
  let signatureOffset = 0;
  let signatureSize = 0;
  let linkeditAt = -1;
  let linkeditFileoff = 0;
  let linkeditFilesize = 0;
  let linkeditVmsize = 0;
  let linkeditCount = 0;
  let signatureCount = 0;
  for (let i = 0; i < ncmds; i++) {
    if (pos + 8 > cmdsEnd) fail('a load command header runs past the load commands');
    const cmd = slice.readUInt32LE(pos);
    const cmdsize = slice.readUInt32LE(pos + 4);
    if (cmdsize < 8 || cmdsize % 8 !== 0) fail('a load command has an impossible size');
    if (pos + cmdsize > cmdsEnd) fail('a load command runs past the load commands');
    if (cmd === LC_SEGMENT_64) {
      if (cmdsize < SEGMENT_64_MIN_BYTES) fail('a 64-bit segment command is too short');
      const name = slice.subarray(pos + 8, pos + 24).toString('latin1').replace(/\0.*$/s, '');
      if (name === LINKEDIT) {
        linkeditCount++;
        linkeditAt = pos;
        linkeditVmsize = u64(slice, pos + 32);
        linkeditFileoff = u64(slice, pos + 40);
        linkeditFilesize = u64(slice, pos + 48);
      }
    } else if (cmd === LC_CODE_SIGNATURE) {
      signatureCount++;
      if (cmdsize !== LC_CODE_SIGNATURE_BYTES) fail('the code signature command has the wrong size');
      signatureAt = pos;
      signatureOffset = slice.readUInt32LE(pos + 8);
      signatureSize = slice.readUInt32LE(pos + 12);
    }
    pos += cmdsize;
  }
  if (pos !== cmdsEnd) fail('the load commands do not fill their declared size');
  if (signatureCount !== 1) fail(`a slice carries ${signatureCount} code signature commands; exactly one is expected`);
  if (linkeditCount !== 1) fail(`a slice carries ${linkeditCount} __LINKEDIT segments; exactly one is expected`);

  if (signatureSize === 0) fail('the code signature is empty');
  if (signatureOffset < cmdsEnd) fail('the code signature starts inside the header or load commands');
  if (signatureOffset + signatureSize !== slice.length) fail('the code signature does not end the slice (trailing or overlapping bytes)');
  if (linkeditFileoff > signatureOffset) fail('the __LINKEDIT segment starts after its code signature');
  // The layout a signature leaves: __LINKEDIT ends where the signature begins, the signature ends the slice.
  if (linkeditFileoff + linkeditFilesize !== slice.length) fail('__LINKEDIT does not end at the code signature (its filesize is inconsistent)');
  if (linkeditVmsize !== roundUp(linkeditFilesize, PAGE)) fail('__LINKEDIT vmsize is not its filesize rounded to the page size');

  const canonical = Buffer.from(slice.subarray(0, signatureOffset));
  canonical.writeUInt32LE(0, signatureAt + 8);
  canonical.writeUInt32LE(0, signatureAt + 12);
  const unsignedFilesize = signatureOffset - linkeditFileoff;
  canonical.writeBigUInt64LE(BigInt(unsignedFilesize), linkeditAt + 48);
  canonical.writeBigUInt64LE(BigInt(roundUp(unsignedFilesize, PAGE)), linkeditAt + 32);
  return { canonical, signatureBytes: signatureSize };
}

/**
 * The canonical digest of a universal library, over its slices in cpu order.
 * Throws `MachoCanonicalError` for anything it does not accept.
 */
export function canonicalMachoDigest(file: Buffer): CanonicalDigest {
  const fat = readFatSlices(file);
  const sorted = [...fat].sort((a, b) => a.cpu - b.cpu);
  const hash = createHash('sha256');
  const slices: CanonicalSlice[] = [];
  for (const s of sorted) {
    const { canonical, signatureBytes } = canonicalSlice(file.subarray(s.offset, s.offset + s.size), s.cpu, s.cpuSubtype);
    const head = Buffer.alloc(12);
    head.writeUInt32BE(s.cpu, 0);
    head.writeUInt32BE(s.cpuSubtype, 4);
    head.writeUInt32BE(s.align, 8);
    const len = Buffer.alloc(8);
    len.writeBigUInt64LE(BigInt(canonical.length));
    hash.update(head).update(len).update(canonical);
    slices.push({ cpu: s.cpu, signatureBytes });
  }
  return { sha256: hash.digest('hex'), slices };
}
