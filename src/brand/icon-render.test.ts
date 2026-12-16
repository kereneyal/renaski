import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ICON_MARK_PATH, ICON_SPEC, STOCK_ICON_SHA256, markBox } from './icon';
import { ICNS_ENTRIES, buildIcns, decodePng, encodePng, readIcns, renderIcns, renderIconTile, type Rgba } from './icon-render';

const root = path.resolve(__dirname, '..', '..');
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** A synthetic square "mark": an opaque disc of one colour on transparency. */
function disc(side: number, rgb: [number, number, number]): Rgba {
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) {
    const inside = (x + 0.5 - side / 2) ** 2 + (y + 0.5 - side / 2) ** 2 <= (side / 2.5) ** 2;
    const o = (y * side + x) * 4;
    if (inside) { data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2]; data[o + 3] = 255; }
  }
  return { width: side, height: side, data };
}

const px = (img: Rgba, x: number, y: number): number[] => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

test('icon render: a PNG written here reads back as the same pixels, and a damaged one is refused', () => {
  const img = disc(40, [120, 40, 200]);
  const png = encodePng(img);
  const back = decodePng(png);
  assert.deepEqual([back.width, back.height], [40, 40]);
  assert.deepEqual(Buffer.from(back.data), Buffer.from(img.data));
  const bad = Buffer.from(png); bad[40]! ^= 0xff;
  assert.throws(() => decodePng(bad), /CRC|PNG/);
  assert.throws(() => decodePng(Buffer.from('not a png')), /not a PNG/);
});

test('icon render: the tile is the approved one: transparent corners, the tile colour, the mark in its box', () => {
  const tile = renderIconTile(disc(256, [255, 0, 0]), 256);
  assert.deepEqual(px(tile, 0, 0), [0, 0, 0, 0], 'outside the 824/1024 artwork is transparent');
  const margin = Math.ceil((256 - (256 * ICON_SPEC.artwork) / ICON_SPEC.canvas) / 2);
  assert.deepEqual(px(tile, margin + 2, margin + 2), [0, 0, 0, 0], 'the rounded corner is cut');
  assert.deepEqual(px(tile, 128, margin + 3), [0xf8, 0xf5, 0xf1, 255], 'the tile is #F8F5F1');
  assert.deepEqual(px(tile, 128, 128), [255, 0, 0, 255], 'the mark sits in the middle, as it is');
  const { side, offset } = markBox(256);
  assert.deepEqual(px(tile, offset + 1, offset + 1), [0xf8, 0xf5, 0xf1, 255], 'the mark\'s own transparency shows the tile');
  assert.ok(side > 0 && offset > margin);
});

test('icon render: the same mark always draws the same bytes', () => {
  const mark = disc(128, [90, 30, 180]);
  assert.equal(sha(renderIcns(mark)), sha(renderIcns(mark)));
  assert.throws(() => renderIconTile({ width: 2, height: 1, data: new Uint8Array(8) }, 16), /square/);
});

test('icon render: the .icns holds every macOS size once, in order, and reads back', () => {
  assert.deepEqual(ICNS_ENTRIES.map((e) => e.px), [16, 32, 32, 64, 128, 256, 256, 512, 512, 1024]);
  const icns = renderIcns(disc(64, [0, 0, 255]));
  const entries = readIcns(icns);
  assert.deepEqual(entries.map((e) => e.type), ICNS_ENTRIES.map((e) => e.type));
  entries.forEach((e, i) => assert.equal(decodePng(e.data).width, ICNS_ENTRIES[i]!.px));
  assert.throws(() => buildIcns([{ type: 'bad!', png: new Uint8Array(1) }]), /icns type/);
  assert.throws(() => readIcns(Buffer.from('icnsXXXX')), /length is wrong|not an icns/);
});

test('icon render: the committed icon is the mark drawn by this file, its digest recorded, and not the stock icon', () => {
  const record = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'icon', 'icon.json'), 'utf8')) as { source: string; sourceSha256: string; icnsSha256: string; previewSha256: string };
  assert.equal(record.source, ICON_MARK_PATH, 'the icon is drawn from the Quantum Sphinx mark');
  const markBytes = fs.readFileSync(path.join(root, ICON_MARK_PATH));
  const icns = fs.readFileSync(path.join(root, 'desktop', 'icon', 'Renaski.icns'));
  assert.equal(sha(markBytes), record.sourceSha256);
  assert.equal(sha(icns), record.icnsSha256);
  assert.equal(sha(fs.readFileSync(path.join(root, 'desktop', 'icon', 'Renaski-1024.png'))), record.previewSha256);
  assert.notEqual(record.icnsSha256, STOCK_ICON_SHA256);
  // Pixel for pixel (bytes depend on the zlib that compressed them): every entry is what the renderer draws from the mark.
  const drawn = readIcns(renderIcns(decodePng(markBytes)));
  const kept = readIcns(icns);
  assert.deepEqual(kept.map((e) => e.type), drawn.map((e) => e.type));
  kept.forEach((e, i) => assert.ok(Buffer.from(decodePng(e.data).data).equals(Buffer.from(decodePng(drawn[i]!.data).data)), e.type));
});
