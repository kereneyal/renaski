import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CPU_ARM64, CPU_X86_64, MachoCanonicalError, canonicalMachoDigest } from './macho-canonical';

/*
 * A synthetic universal library, built in the test: two slices (arm64 and
 * x86_64), each a 64-bit dylib with a __LINKEDIT segment and a code signature at
 * its end, laid out the way codesign lays a real one. The real OpenSSL libraries
 * are checked by the engineering run, not here: their bytes are too large to keep
 * in the repository.
 */

const PAGE = 0x4000;
const ALIGN = 14;
const FAT_ARCH = 20;

interface Options {
  code?: number;
  sigBytes?: number;
  sigFill?: number;
  linkeditBytes?: number;
  trailer?: number;
}

interface Built {
  file: Buffer;
  /** Where each slice starts, and the offsets of the fields the tests change. */
  slices: { off: number; size: number; sigCmd: number; linkedit: number; sigoff: number; codeAt: number }[];
}

function roundUp(n: number, to: number): number {
  return Math.ceil(n / to) * to;
}

function thin(cpu: number, subtype: number, o: Required<Options>): { bytes: Buffer; sigCmd: number; linkedit: number; sigoff: number; codeAt: number } {
  const cmdsSize = 72 + 16;
  const codeAt = 32 + cmdsSize;
  const fileoff = codeAt + o.code;
  const sigoff = fileoff + o.linkeditBytes;
  const filesize = o.linkeditBytes + o.sigBytes;
  const total = sigoff + o.sigBytes;
  const b = Buffer.alloc(total + o.trailer, 0);
  // Mach-O header
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(cpu, 4);
  b.writeUInt32LE(subtype, 8);
  b.writeUInt32LE(6, 12); // MH_DYLIB
  b.writeUInt32LE(2, 16);
  b.writeUInt32LE(cmdsSize, 20);
  // LC_SEGMENT_64 __LINKEDIT
  const seg = 32;
  b.writeUInt32LE(0x19, seg);
  b.writeUInt32LE(72, seg + 4);
  b.write('__LINKEDIT', seg + 8, 'latin1'); // the rest of the 16-byte name stays NUL
  b.writeBigUInt64LE(BigInt(roundUp(filesize, PAGE)), seg + 32); // vmsize
  b.writeBigUInt64LE(BigInt(fileoff), seg + 40);
  b.writeBigUInt64LE(BigInt(filesize), seg + 48);
  // LC_CODE_SIGNATURE
  const sig = seg + 72;
  b.writeUInt32LE(0x1d, sig);
  b.writeUInt32LE(16, sig + 4);
  b.writeUInt32LE(sigoff, sig + 8);
  b.writeUInt32LE(o.sigBytes, sig + 12);
  // code, linkedit content and signature
  b.fill(0x90, codeAt, codeAt + o.code);
  b.fill(0x22, fileoff, sigoff);
  b.fill(o.sigFill, sigoff, sigoff + o.sigBytes);
  return { bytes: b.subarray(0, total + o.trailer), sigCmd: sig, linkedit: seg, sigoff, codeAt };
}

function build(options: Options = {}): Built {
  const o: Required<Options> = { code: 256, sigBytes: 128, sigFill: 0xab, linkeditBytes: 64, trailer: 0, ...options };
  const arm = thin(CPU_ARM64, 0, o);
  const x86 = thin(CPU_X86_64, 3, o);
  const off0 = 16384;
  const off1 = roundUp(off0 + arm.bytes.length, 2 ** ALIGN);
  const file = Buffer.alloc(off1 + x86.bytes.length, 0);
  file.writeUInt32BE(0xcafebabe, 0);
  file.writeUInt32BE(2, 4);
  const put = (i: number, cpu: number, sub: number, off: number, size: number) => {
    const at = 8 + i * FAT_ARCH;
    file.writeUInt32BE(cpu, at);
    file.writeUInt32BE(sub, at + 4);
    file.writeUInt32BE(off, at + 8);
    file.writeUInt32BE(size, at + 12);
    file.writeUInt32BE(ALIGN, at + 16);
  };
  put(0, CPU_ARM64, 0, off0, arm.bytes.length);
  put(1, CPU_X86_64, 3, off1, x86.bytes.length);
  arm.bytes.copy(file, off0);
  x86.bytes.copy(file, off1);
  return {
    file,
    slices: [
      { off: off0, size: arm.bytes.length, sigCmd: off0 + arm.sigCmd, linkedit: off0 + arm.linkedit, sigoff: off0 + arm.sigoff, codeAt: off0 + arm.codeAt },
      { off: off1, size: x86.bytes.length, sigCmd: off1 + x86.sigCmd, linkedit: off1 + x86.linkedit, sigoff: off1 + x86.sigoff, codeAt: off1 + x86.codeAt },
    ],
  };
}

function refuses(file: Buffer, pattern?: RegExp): void {
  assert.throws(() => canonicalMachoDigest(file), (e: unknown) => e instanceof MachoCanonicalError && (pattern === undefined || pattern.test(e.message)));
}

describe('canonicalMachoDigest', () => {
  it('hashes a well-formed universal library', () => {
    const d = canonicalMachoDigest(build().file);
    assert.match(d.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(d.slices.map((s) => s.cpu), [CPU_X86_64, CPU_ARM64]); // cpu order
    assert.equal(d.slices[0]!.signatureBytes, 128);
  });

  it('is the same for two copies that differ only in their signature (size and bytes)', () => {
    const a = canonicalMachoDigest(build({ sigBytes: 128, sigFill: 0xab }).file);
    const b = canonicalMachoDigest(build({ sigBytes: 4000, sigFill: 0x5c }).file);
    assert.equal(a.sha256, b.sha256);
    assert.notDeepEqual(a.slices.map((s) => s.signatureBytes), b.slices.map((s) => s.signatureBytes));
  });

  it('changes when a code byte changes (a same-version replacement is not the same library)', () => {
    const base = build();
    const changed = build();
    changed.file[base.slices[0]!.codeAt + 7] = 0x91;
    assert.notEqual(canonicalMachoDigest(base.file).sha256, canonicalMachoDigest(changed.file).sha256);
  });

  it('changes when a code byte of the second slice changes', () => {
    const base = build();
    const changed = build();
    changed.file[base.slices[1]!.codeAt + 3] = 0x91;
    assert.notEqual(canonicalMachoDigest(base.file).sha256, canonicalMachoDigest(changed.file).sha256);
  });

  it('changes when a byte of __LINKEDIT content (before the signature) changes', () => {
    const base = build();
    const changed = build();
    changed.file[base.slices[0]!.sigoff - 1] = 0x33;
    assert.notEqual(canonicalMachoDigest(base.file).sha256, canonicalMachoDigest(changed.file).sha256);
  });

  it('refuses a signature offset that points into the load commands', () => {
    const b = build();
    b.file.writeUInt32LE(8, b.slices[0]!.sigCmd + 8);
    refuses(b.file, /signature starts inside/);
  });

  it('refuses a signature that runs past the end of its slice', () => {
    const b = build();
    b.file.writeUInt32LE(b.file.readUInt32LE(b.slices[0]!.sigCmd + 12) + 16, b.slices[0]!.sigCmd + 12);
    refuses(b.file, /does not end the slice|past the end of the file|runs past/);
  });

  it('refuses a signature that does not reach the end of its slice', () => {
    const b = build();
    const size = b.file.readUInt32LE(b.slices[0]!.sigCmd + 12);
    b.file.writeUInt32LE(size - 8, b.slices[0]!.sigCmd + 12);
    refuses(b.file, /does not end the slice|trailing|inconsistent/);
  });

  it('refuses a truncated library', () => {
    const b = build();
    refuses(b.file.subarray(0, b.file.length - 10), /truncated|past the end/);
  });

  it('refuses trailing bytes after the last slice', () => {
    const b = build();
    refuses(Buffer.concat([b.file, Buffer.alloc(16, 0)]), /trailing/);
  });

  it('refuses non-zero bytes in the padding between slices', () => {
    const b = build();
    const gapStart = b.slices[0]!.off + b.slices[0]!.size;
    if (b.slices[1]!.off > gapStart) {
      b.file[gapStart] = 0x7f;
      refuses(b.file, /non-zero bytes lie between/);
    }
  });

  it('refuses a second slice that overlaps the first', () => {
    const b = build();
    b.file.writeUInt32BE(b.slices[0]!.off + 1, 8 + FAT_ARCH + 8);
    refuses(b.file);
  });

  it('refuses a universal library with a third slice', () => {
    const b = build();
    b.file.writeUInt32BE(3, 4);
    refuses(b.file, /architectures|exactly|architectures/);
  });

  it('refuses a universal library whose two slices name the same cpu', () => {
    const b = build();
    b.file.writeUInt32BE(CPU_ARM64, 8 + FAT_ARCH);
    refuses(b.file, /exactly arm64 and x86_64/);
  });

  it('refuses a slice whose header names another cpu than the table', () => {
    const b = build();
    b.file.writeUInt32LE(CPU_X86_64, b.slices[0]!.off + 4);
    refuses(b.file, /another cpu type/);
  });

  it('refuses a __LINKEDIT whose filesize does not end at the signature', () => {
    const b = build();
    b.file.writeBigUInt64LE(b.file.readBigUInt64LE(b.slices[0]!.linkedit + 48) + 16n, b.slices[0]!.linkedit + 48);
    refuses(b.file, /inconsistent|vmsize/);
  });

  it('refuses a __LINKEDIT vmsize that is not the page-rounded filesize', () => {
    const b = build();
    b.file.writeBigUInt64LE(0x8000n, b.slices[0]!.linkedit + 32);
    refuses(b.file, /vmsize/);
  });

  it('refuses a __LINKEDIT slot that has become a second code signature command', () => {
    const b = build();
    b.file.writeUInt32LE(0x1d, b.slices[0]!.linkedit);
    refuses(b.file, /code signature command has the wrong size|exactly one/);
  });

  it('refuses a file that is not a universal Mach-O', () => {
    refuses(Buffer.from('not a library at all, just some text that is long enough to read a header'), /not a universal/);
  });

  it('refuses a file shorter than the universal header', () => {
    refuses(Buffer.from([0xca, 0xfe]), /shorter/);
  });
});
