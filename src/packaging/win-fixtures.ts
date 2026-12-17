/* Made-up Windows files for the tests: no byte of them is a real program’s. */

/** A minimal PE32+ with one section, importing `imports` (and `delayed` at first call). */
export function syntheticPe(imports: string[], opts: { machine?: number; delayed?: string[]; signed?: boolean } = {}): Buffer {
  const d = Buffer.alloc(0x1000);
  d.write('MZ', 0, 'latin1');
  d.writeUInt32LE(0x80, 0x3c);
  d.writeUInt32LE(0x4550, 0x80);
  d.writeUInt16LE(opts.machine ?? 0x8664, 0x84);
  d.writeUInt16LE(1, 0x86);
  d.writeUInt16LE(240, 0x94);
  const opt = 0x98;
  d.writeUInt16LE(0x20b, opt);
  d.writeUInt32LE(16, opt + 108);
  const section = opt + 240;
  d.writeUInt32LE(0xc00, section + 8);
  d.writeUInt32LE(0x1000, section + 12);
  d.writeUInt32LE(0xc00, section + 16);
  d.writeUInt32LE(0x400, section + 20);
  let text = 0xa00;
  const name = (n: string): number => {
    d.write(`${n}\0`, text, 'latin1');
    const rva = text - 0x400 + 0x1000;
    text += n.length + 1;
    return rva;
  };
  d.writeUInt32LE(0x1000, opt + 112 + 8);
  imports.forEach((n, i) => d.writeUInt32LE(name(n), 0x400 + i * 20 + 12));
  if (opts.delayed) {
    d.writeUInt32LE(0x1300, opt + 112 + 13 * 8);
    opts.delayed.forEach((n, i) => d.writeUInt32LE(name(n), 0x700 + i * 32 + 4));
  }
  if (opts.signed) d.writeUInt32LE(64, opt + 112 + 4 * 8 + 4);
  return d;
}

/** A version resource with these strings, laid out as Windows writes it. */
export function syntheticVersion(strings: Record<string, string>): Buffer {
  const word = (n: number): Buffer => Buffer.from([n & 255, n >> 8]);
  const parts: Buffer[] = [Buffer.from('VS_VERSION_INFO\0', 'utf16le')];
  const size = (): number => 6 + parts.reduce((n, p) => n + p.length, 0);
  const pad = (): void => void (size() % 4 && parts.push(Buffer.alloc(4 - (size() % 4))));
  for (const [key, value] of Object.entries(strings)) {
    pad();
    const text = value ? `${value}\0` : '';
    parts.push(word(0), word(text.length), word(1), Buffer.from(`${key}\0`, 'utf16le'));
    pad();
    parts.push(Buffer.from(text, 'utf16le'));
  }
  return Buffer.concat([word(size()), word(0), word(0), ...parts]);
}
