/*
 * What the Windows build reads out of a program or library file (PE). Pure, and
 * read-only: nothing here changes a byte, so a vendor's signature stays whole.
 * A file that claims to be PE but does not read as one is an error, not "not PE".
 */

export class PeError extends Error {}

export interface PeInfo {
  /** x64 is the only machine this app ships. */
  machine: 'x64' | 'x86' | 'arm64' | 'other';
  /** Every DLL the file asks for, at load and delayed, lower case, sorted. */
  imports: string[];
  /** Whether the file carries an embedded Authenticode signature (carried, not validated). */
  signed: boolean;
}

const MACHINES: Readonly<Record<number, PeInfo['machine']>> = { 0x8664: 'x64', 0x14c: 'x86', 0xaa64: 'arm64' };
const MAX_IMPORTS = 4096;

/** What a PE file says about itself, or null when the bytes are not one. */
export function readPe(d: Buffer): PeInfo | null {
  if (d.length < 64 || d.readUInt16LE(0) !== 0x5a4d) return null;
  try {
    return parse(d);
  } catch (err) {
    if (err instanceof PeError) throw err;
    throw new PeError('the file is cut short or malformed');
  }
}

function parse(d: Buffer): PeInfo | null {
  const pe = d.readUInt32LE(0x3c);
  if (pe + 4 > d.length || d.readUInt32LE(pe) !== 0x4550) return null;
  const sections = d.readUInt16LE(pe + 6);
  const optional = pe + 24;
  const magic = d.readUInt16LE(optional);
  if (magic !== 0x20b && magic !== 0x10b) throw new PeError('unknown optional header');
  const counts = optional + (magic === 0x20b ? 108 : 92);
  const dirs = d.readUInt32LE(counts);
  const directory = (n: number): { rva: number; size: number } => (n < dirs ? { rva: d.readUInt32LE(counts + 4 + n * 8), size: d.readUInt32LE(counts + 8 + n * 8) } : { rva: 0, size: 0 });
  const table = optional + d.readUInt16LE(pe + 20);
  const offsetOf = (rva: number): number => {
    for (let i = 0; i < sections; i++) {
      const s = table + i * 40;
      const va = d.readUInt32LE(s + 12);
      if (rva >= va && rva < va + Math.max(d.readUInt32LE(s + 8), d.readUInt32LE(s + 16))) return rva - va + d.readUInt32LE(s + 20);
    }
    throw new PeError('an address outside every section');
  };
  const nameAt = (rva: number): string => {
    const at = offsetOf(rva);
    const end = d.indexOf(0, at);
    const name = d.toString('latin1', at, end);
    if (end < 0 || !/^[\x21-\x7e]{1,260}$/.test(name)) throw new PeError('an import without a readable name');
    return name.toLowerCase();
  };
  const names = new Set<string>();
  // Load-time imports: 20-byte records, the name at 12; delayed ones: 32-byte records, the name at 4. Both end in a zero record.
  for (const [dir, size, nameField] of [[1, 20, 12], [13, 32, 4]] as const) {
    const { rva } = directory(dir);
    if (rva === 0) continue;
    let at = offsetOf(rva);
    for (let n = 0; ; n++, at += size) {
      if (n > MAX_IMPORTS) throw new PeError('an import table without an end');
      const name = d.readUInt32LE(at + nameField);
      if (name === 0) break;
      names.add(nameAt(name));
    }
  }
  return { machine: MACHINES[d.readUInt16LE(pe + 4)] ?? 'other', imports: [...names].sort(), signed: directory(4).size > 0 };
}

/** A string of the version resource (`ProductVersion`, `CompanyName`…), or null when the file has none. */
export function peVersionString(d: Buffer, name: string): string | null {
  const info = d.indexOf(Buffer.from('VS_VERSION_INFO\0', 'utf16le'));
  if (info < 0) return null;
  const key = Buffer.from(`${name}\0`, 'utf16le');
  const at = d.indexOf(key, info);
  if (at < 0) return null;
  // The value follows on a 4-byte boundary counted from the start of the resource; the padding is one zero pair at most.
  let start = at + key.length;
  if (d.readUInt16LE(start) === 0) start += 2;
  let end = start;
  while (end + 1 < d.length && d.readUInt16LE(end) !== 0) end += 2;
  const value = d.toString('utf16le', start, end).trim();
  return value.length > 0 && value.length < 300 ? value : null;
}
