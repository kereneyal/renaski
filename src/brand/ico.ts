/*
 * The Windows icon out of the approved macOS one. Pure. Both formats hold
 * finished pictures at fixed sizes: the .ico takes the .icns' own PNGs, byte
 * for byte, so nothing is drawn, scaled or recoloured.
 */

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The .icns entries used, smallest first, and the size each must be. */
const ENTRIES: readonly [type: string, size: number][] = [['icp4', 16], ['icp5', 32], ['ic12', 64], ['ic07', 128], ['ic08', 256]];

export function icnsEntries(icns: Buffer): Map<string, Buffer> {
  if (icns.toString('latin1', 0, 4) !== 'icns' || icns.readUInt32BE(4) !== icns.length) throw new Error('not an .icns file');
  const out = new Map<string, Buffer>();
  for (let at = 8; at < icns.length; ) {
    const size = icns.readUInt32BE(at + 4);
    if (size < 8 || at + size > icns.length) throw new Error('a damaged .icns file');
    out.set(icns.toString('latin1', at, at + 4), icns.subarray(at + 8, at + size));
    at += size;
  }
  return out;
}

export function icoFromIcns(icns: Buffer): Buffer {
  const entries = icnsEntries(icns);
  const images = ENTRIES.map(([type, size]) => {
    const png = entries.get(type);
    if (!png || !png.subarray(0, 8).equals(PNG) || png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) throw new Error(`the .icns has no ${size} px PNG (${type})`);
    return { size, png };
  });
  const head = Buffer.alloc(6 + images.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    head.writeUInt8(size === 256 ? 0 : size, at);
    head.writeUInt8(size === 256 ? 0 : size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.png)]);
}
