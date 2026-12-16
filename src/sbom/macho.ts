/*
 * Which CPU slices a Mach-O file carries (ADR 1064, P3-0). Pure: it reads the
 * first bytes only, so the SBOM can say "arm64", "x86_64" or both for every
 * native file without running it.
 */

const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const THIN_64_LE = 0xfeedfacf;
const CPU_ARM64 = 0x0100000c;
const CPU_X86_64 = 0x01000007;

export type Slice = 'arm64' | 'x86_64' | 'other';

function slice(cputype: number): Slice {
  return cputype === CPU_ARM64 ? 'arm64' : cputype === CPU_X86_64 ? 'x86_64' : 'other';
}

/** The slices of a Mach-O file, sorted; null when the bytes are not a Mach-O (or a Java class sharing the fat magic). */
export function machoSlices(head: Buffer): Slice[] | null {
  if (head.length < 8) return null;
  const be = head.readUInt32BE(0);
  if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
    const count = head.readUInt32BE(4);
    if (count < 1 || count > 8) return null;
    const entry = be === FAT_MAGIC ? 20 : 32;
    if (head.length < 8 + count * entry) return null;
    const out: Slice[] = [];
    for (let i = 0; i < count; i += 1) out.push(slice(head.readUInt32BE(8 + i * entry)));
    return [...new Set(out)].sort();
  }
  if (head.readUInt32LE(0) === THIN_64_LE) return [slice(head.readUInt32LE(4))];
  return null;
}
