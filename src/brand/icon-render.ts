import { deflateSync, inflateSync } from 'node:zlib';
import { ICON_SPEC, markBox } from './icon';

/*
 * The application icon, drawn by code (ADR 1064, icon addendum). Pure: bytes in,
 * bytes out, no file and no tool. The mark (`renaski-mark.png`, its use as the
 * icon confirmed by the owner in `renaski-mark.source.md`) is placed as it is on
 * the approved light tile of `ICON_SPEC`: macOS's 824-of-1024 artwork square with
 * rounded corners, filled `#F8F5F1`, the mark centred at 64% of the artwork. No
 * other artwork is added (no shadow, no gloss). Every size is drawn from the
 * source itself by area averaging in double precision, so the pixels of each size
 * depend only on the mark's pixels and this file; the `.icns` is assembled here,
 * not by `iconutil`, so nothing outside this file decides its layout.
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The corner radius of macOS's icon grid, against the 824 px artwork. */
const CORNER_RADIUS_OF_ARTWORK = 185 / 824;
/** Samples per pixel side when the tile's rounded edge is anti-aliased. */
const EDGE_SAMPLES = 8;
/** The deflate level of every PNG entry. */
const DEFLATE_LEVEL = 9;

export interface Rgba {
  width: number;
  height: number;
  /** Straight (not premultiplied) RGBA, 8 bits a channel, rows top to bottom. */
  data: Uint8Array;
}

/** The `.icns` entries of a macOS application icon: the PNG-bearing types, and the pixel size each holds. */
export const ICNS_ENTRIES: readonly { type: string; px: number }[] = [
  { type: 'icp4', px: 16 },
  { type: 'icp5', px: 32 },
  { type: 'ic11', px: 32 },
  { type: 'ic12', px: 64 },
  { type: 'ic07', px: 128 },
  { type: 'ic13', px: 256 },
  { type: 'ic08', px: 256 },
  { type: 'ic14', px: 512 },
  { type: 'ic09', px: 512 },
  { type: 'ic10', px: 1024 },
];

// --- PNG ---------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Reads an 8-bit RGBA or RGB PNG, not interlaced: the forms the mark and the icon's own entries use. Anything else is refused. */
export function decodePng(bytes: Uint8Array): Rgba {
  const buf = Buffer.from(bytes);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG');
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (at + 8 <= buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    if (at + 12 + len > buf.length) throw new Error(`PNG chunk ${type} runs past the end`);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (crc32(buf.subarray(at + 4, at + 8 + len)) !== buf.readUInt32BE(at + 8 + len)) throw new Error(`PNG chunk ${type} fails its CRC`);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const [depth, colour, , , interlace] = [body[8], body[9], body[10], body[11], body[12]];
      if (depth !== 8 || (colour !== 6 && colour !== 2) || interlace !== 0) throw new Error(`PNG form not read here (depth ${depth}, colour type ${colour}, interlace ${interlace})`);
      channels = colour === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  if (!width || !height || !channels) throw new Error('PNG without a usable IHDR');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length !== (stride + 1) * height) throw new Error('PNG image data has the wrong length');
  const out = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride);
  const row = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const base = y * (stride + 1);
    const filter = raw[base]!;
    for (let i = 0; i < stride; i += 1) {
      const x = raw[base + 1 + i]!;
      const a = i >= channels ? row[i - channels]! : 0;
      const b = prev[i]!;
      const c = i >= channels ? prev[i - channels]! : 0;
      let v: number;
      if (filter === 0) v = x;
      else if (filter === 1) v = x + a;
      else if (filter === 2) v = x + b;
      else if (filter === 3) v = x + ((a + b) >> 1);
      else if (filter === 4) v = x + paeth(a, b, c);
      else throw new Error(`PNG filter ${filter} unknown`);
      row[i] = v & 0xff;
    }
    for (let xPix = 0; xPix < width; xPix += 1) {
      const o = (y * width + xPix) * 4;
      const s = xPix * channels;
      out[o] = row[s]!;
      out[o + 1] = row[s + 1]!;
      out[o + 2] = row[s + 2]!;
      out[o + 3] = channels === 4 ? row[s + 3]! : 255;
    }
    prev.set(row);
  }
  return { width, height, data: out };
}

function chunk(type: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), Buffer.from(body)])), 0);
  return Buffer.concat([head, Buffer.from(body), crc]);
}

/** Writes an 8-bit RGBA PNG with no ancillary chunk (no time, no text, no colour profile): only the pixels say anything. */
export function encodePng(img: Rgba): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = img.width * 4;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y += 1) {
    raw[y * (stride + 1)] = 0;
    raw.set(img.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: DEFLATE_LEVEL })), chunk('IEND', new Uint8Array(0))]);
}

// --- drawing -----------------------------------------------------------------

/** The source resized to `side` x `side` by area averaging, in premultiplied alpha: one value a channel, in [0, 1]. */
function areaResize(src: Rgba, side: number): Float64Array {
  const sw = src.width;
  const sh = src.height;
  // Premultiplied source, so a transparent pixel's colour never bleeds into the edge.
  const pre = new Float64Array(sw * sh * 4);
  for (let i = 0; i < sw * sh; i += 1) {
    const a = src.data[i * 4 + 3]! / 255;
    pre[i * 4] = (src.data[i * 4]! / 255) * a;
    pre[i * 4 + 1] = (src.data[i * 4 + 1]! / 255) * a;
    pre[i * 4 + 2] = (src.data[i * 4 + 2]! / 255) * a;
    pre[i * 4 + 3] = a;
  }
  const weights = (n: number, m: number): { from: number; w: number[] }[] => {
    const scale = n / m;
    const out: { from: number; w: number[] }[] = [];
    for (let t = 0; t < m; t += 1) {
      const lo = t * scale;
      const hi = (t + 1) * scale;
      const from = Math.floor(lo);
      const w: number[] = [];
      for (let s = from; s < Math.min(n, Math.ceil(hi)); s += 1) w.push((Math.min(hi, s + 1) - Math.max(lo, s)) / scale);
      out.push({ from, w });
    }
    return out;
  };
  const wx = weights(sw, side);
  const wy = weights(sh, side);
  const horiz = new Float64Array(side * sh * 4);
  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const { from, w } = wx[x]!;
      for (let k = 0; k < 4; k += 1) {
        let acc = 0;
        for (let j = 0; j < w.length; j += 1) acc += pre[(y * sw + from + j) * 4 + k]! * w[j]!;
        horiz[(y * side + x) * 4 + k] = acc;
      }
    }
  }
  const out = new Float64Array(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    const { from, w } = wy[y]!;
    for (let x = 0; x < side; x += 1) {
      for (let k = 0; k < 4; k += 1) {
        let acc = 0;
        for (let j = 0; j < w.length; j += 1) acc += horiz[((from + j) * side + x) * 4 + k]! * w[j]!;
        out[(y * side + x) * 4 + k] = acc;
      }
    }
  }
  return out;
}

/** How much of the pixel (x, y) the rounded tile covers, from 0 to 1, by sampling a regular grid inside it. */
function tileCoverage(x: number, y: number, lo: number, hi: number, radius: number): number {
  // The signed distance from the pixel's centre to the tile's outline: a pixel well inside or well outside needs no samples.
  const qx = Math.abs(x + 0.5 - (lo + hi) / 2) - ((hi - lo) / 2 - radius);
  const qy = Math.abs(y + 0.5 - (lo + hi) / 2) - ((hi - lo) / 2 - radius);
  const distance = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
  if (distance <= -1) return 1;
  if (distance >= 1) return 0;
  let inside = 0;
  for (let sy = 0; sy < EDGE_SAMPLES; sy += 1) {
    for (let sx = 0; sx < EDGE_SAMPLES; sx += 1) {
      const px = x + (sx + 0.5) / EDGE_SAMPLES;
      const py = y + (sy + 0.5) / EDGE_SAMPLES;
      if (px < lo || px > hi || py < lo || py > hi) continue;
      const cx = Math.min(Math.max(px, lo + radius), hi - radius);
      const cy = Math.min(Math.max(py, lo + radius), hi - radius);
      if ((px - cx) ** 2 + (py - cy) ** 2 <= radius * radius) inside += 1;
    }
  }
  return inside / (EDGE_SAMPLES * EDGE_SAMPLES);
}

function hexRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`not a colour: ${hex}`);
  return [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255];
}

/** One size of the icon: the tile of `ICON_SPEC` with the mark on it, `px` x `px`, transparent outside the tile. */
export function renderIconTile(mark: Rgba, px: number): Rgba {
  if (mark.width !== mark.height) throw new Error('the mark must be square');
  const artwork = (px * ICON_SPEC.artwork) / ICON_SPEC.canvas;
  const lo = (px - artwork) / 2;
  const hi = lo + artwork;
  const radius = artwork * CORNER_RADIUS_OF_ARTWORK;
  const [tr, tg, tb] = hexRgb(ICON_SPEC.background);
  const { side, offset } = markBox(px);
  const resized = areaResize(mark, side);
  const data = new Uint8Array(px * px * 4);
  for (let y = 0; y < px; y += 1) {
    for (let x = 0; x < px; x += 1) {
      const cover = tileCoverage(x, y, lo, hi, radius);
      // The tile, premultiplied.
      let r = tr * cover;
      let g = tg * cover;
      let b = tb * cover;
      let a = cover;
      const mx = x - offset;
      const my = y - offset;
      if (mx >= 0 && my >= 0 && mx < side && my < side) {
        const i = (my * side + mx) * 4;
        const ma = resized[i + 3]!;
        // The mark over the tile (source-over, premultiplied).
        r = resized[i]! + r * (1 - ma);
        g = resized[i + 1]! + g * (1 - ma);
        b = resized[i + 2]! + b * (1 - ma);
        a = ma + a * (1 - ma);
      }
      const o = (y * px + x) * 4;
      const byte = (v: number): number => Math.min(255, Math.max(0, Math.round(v * 255)));
      data[o] = a > 0 ? byte(r / a) : 0;
      data[o + 1] = a > 0 ? byte(g / a) : 0;
      data[o + 2] = a > 0 ? byte(b / a) : 0;
      data[o + 3] = byte(a);
    }
  }
  return { width: px, height: px, data };
}

// --- ICNS --------------------------------------------------------------------

/** Assembles an `.icns` from PNG entries, in the order given: a header, then each entry's type, length and bytes. */
export function buildIcns(entries: readonly { type: string; png: Uint8Array }[]): Buffer {
  const parts = entries.map(({ type, png }) => {
    if (!/^[a-z0-9]{4}$/.test(type)) throw new Error(`not an icns type: ${type}`);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([head, Buffer.from(png)]);
  });
  const header = Buffer.alloc(8);
  header.write('icns', 0, 'latin1');
  header.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([header, ...parts]);
}

/** Reads an `.icns` back into its entries; a length that does not add up is refused. */
export function readIcns(bytes: Uint8Array): { type: string; data: Buffer }[] {
  const buf = Buffer.from(bytes);
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'icns' || buf.readUInt32BE(4) !== buf.length) throw new Error('not an icns file, or its length is wrong');
  const out: { type: string; data: Buffer }[] = [];
  let at = 8;
  while (at < buf.length) {
    if (at + 8 > buf.length) throw new Error('icns entry header runs past the end');
    const len = buf.readUInt32BE(at + 4);
    if (len < 8 || at + len > buf.length) throw new Error('icns entry runs past the end');
    out.push({ type: buf.toString('latin1', at, at + 4), data: buf.subarray(at + 8, at + len) });
    at += len;
  }
  return out;
}

/** The whole icon from the mark: every entry of `ICNS_ENTRIES`, each size drawn once from the source. */
export function renderIcns(mark: Rgba): Buffer {
  const pngBySize = new Map<number, Buffer>();
  for (const { px } of ICNS_ENTRIES) if (!pngBySize.has(px)) pngBySize.set(px, encodePng(renderIconTile(mark, px)));
  return buildIcns(ICNS_ENTRIES.map(({ type, px }) => ({ type, png: pngBySize.get(px)! })));
}
