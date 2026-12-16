import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ICONSET, ICON_PROVENANCE_PATH, ICON_RECORD_FORMAT, ICON_SPEC, STOCK_ICON_SHA256, alphaProblems, alphaReport, approvedIconSha256, iconRecordProblems, iconRights, layoutProblems, markBox, smallSizeReport, sourceProblem, type IconFacts, type IconRecord } from './icon';

test('icon: the owner confirmation is one dated line; a provenance note alone is not it', () => {
  assert.equal(iconRights('- Rights note: this file records provenance only and does not make a claim.').established, false);
  assert.equal(iconRights('').established, false);
  const ok = iconRights('- Rights confirmed by the owner: 2026-12-01 — the mark may be used as the application icon and in releases');
  assert.deepEqual(ok, { established: true, why: 'confirmed on 2026-12-01' });
  assert.equal(iconRights('- Rights confirmed by the owner: soon — yes').established, false);
});

test('icon: the icon\'s provenance file carries the owner\'s confirmation, about this exact mark and the tile', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const text = fs.readFileSync(path.resolve(__dirname, '..', '..', ICON_PROVENANCE_PATH), 'utf8');
  assert.deepEqual(iconRights(text), { established: true, why: 'confirmed on 2026-12-15' });
  const line = /^- Rights confirmed by the owner: .*$/m.exec(text)![0];
  assert.match(line, /14d6d39a29e7309b0800bd92f807969df8fdb3c79b55915b8f2db844d808ff2b/, 'the confirmation names the exact mark');
  assert.match(line, /QS-SYM-01/, 'the approved Quantum Sphinx symbol');
  assert.match(line, /#F8F5F1/, 'and the derived tile');
  assert.match(line, /not legal advice/);
});

const SHA = (c: string): string => c.repeat(64);
const record = (): IconRecord => ({ format: ICON_RECORD_FORMAT, source: 'src/web/public/renaski-mark.png', sourceSha256: SHA('a'), icns: 'desktop/icon/Renaski.icns', icnsSha256: SHA('b'), preview: 'desktop/icon/Renaski-1024.png', previewSha256: SHA('c') });
const facts = (over: Partial<IconFacts> = {}): IconFacts => ({ sourceSha256: SHA('a'), icnsSha256: SHA('b'), previewSha256: SHA('c'), rightsEstablished: true, ...over });

test('icon record: the icon is approved only when the record, the files and the rights agree', () => {
  assert.deepEqual(iconRecordProblems(record(), facts()), []);
  assert.equal(approvedIconSha256(record(), facts()), SHA('b'));
  assert.match(iconRecordProblems(record(), facts({ sourceSha256: SHA('d') })).join('|'), /mark on disk is not the one/);
  assert.match(iconRecordProblems(record(), facts({ icnsSha256: SHA('d') })).join('|'), /\.icns on disk is not the recorded one/);
  assert.match(iconRecordProblems(record(), facts({ icnsSha256: null })).join('|'), /\.icns on disk is not the recorded one/);
  assert.match(iconRecordProblems(record(), facts({ previewSha256: SHA('d') })).join('|'), /preview on disk/);
  assert.match(iconRecordProblems(record(), facts({ rightsEstablished: false })).join('|'), /has not confirmed/);
  assert.match(iconRecordProblems({ ...record(), format: 'x' }, facts()).join('|'), /renaski-app-icon\/1/);
  assert.match(iconRecordProblems({ ...record(), icnsSha256: 'nope' }, facts({ icnsSha256: 'nope' })).join('|'), /not a SHA-256/);
  for (const bad of [facts({ sourceSha256: SHA('d') }), facts({ rightsEstablished: false })]) assert.equal(approvedIconSha256(record(), bad), undefined);
});

test('icon record: electron-builder\'s stock icon is refused, whether recorded or found on disk', () => {
  assert.equal(STOCK_ICON_SHA256, '7b48fad054d8e926725a23b6de421dc3d29f918455d452e3bb1a26bead8f29b9');
  const stock = { ...record(), icnsSha256: STOCK_ICON_SHA256 };
  assert.match(iconRecordProblems(stock, facts({ icnsSha256: STOCK_ICON_SHA256 })).join('|'), /stock icon/);
  assert.equal(approvedIconSha256(stock, facts({ icnsSha256: STOCK_ICON_SHA256 })), undefined);
});

test('icon: the iconset has the ten sizes macOS reads, up to 1024', () => {
  assert.equal(ICONSET.length, 10);
  assert.equal(Math.max(...ICONSET.map((i) => i.px)), 1024);
  assert.equal(new Set(ICONSET.map((i) => i.name)).size, 10);
});

test('icon: a source must be square and at least 1024px', () => {
  assert.equal(sourceProblem(1254, 1254), null);
  assert.match(sourceProblem(1254, 1000) ?? '', /square/);
  assert.match(sourceProblem(512, 512) ?? '', /1024/);
});

test('icon spec: the direction is the approved one and nothing marks it approved', () => {
  assert.equal(ICON_SPEC.background, '#F8F5F1');
  assert.deepEqual([ICON_SPEC.markShare.min, ICON_SPEC.markShare.max], [0.62, 0.66]);
  assert.ok(ICON_SPEC.markShare.target >= ICON_SPEC.markShare.min && ICON_SPEC.markShare.target <= ICON_SPEC.markShare.max);
});

test('icon spec: the mark box is centred and in range at every iconset size', () => {
  for (const { px } of ICONSET) {
    const { side, offset } = markBox(px);
    assert.ok(Math.abs(offset * 2 + side - px) <= 1, `${px}`);
    assert.ok(side / px < 0.66 && side / px >= 0.45, `${px}`);
  }
  assert.equal(markBox(1024).side, Math.round(824 * 0.64));
});

test('icon spec: a share outside the range, or a mark too small, is a problem', () => {
  assert.equal(layoutProblems(1024, 0.64).length, 0);
  assert.match(layoutProblems(1024, 0.8).join('|'), /approved range/);
  assert.match(layoutProblems(1024, 0.5).join('|'), /approved range/);
  assert.match(layoutProblems(16, 0.64).join('|'), /needs to read|^$/);
});

test('icon spec: the small sizes are reported, the 16 px one is the one that may not read', () => {
  const r = smallSizeReport();
  assert.equal(r[0]!.px, 16);
  assert.equal(r.at(-1)!.legible, true);
  assert.ok(r[0]!.markSide >= 1);
});

test('icon spec: stray semi-transparent pixels are caught, an outline is not', () => {
  const px = (a: number): number[] => [0, 0, 0, a];
  const clean = new Uint8Array([...Array(96).fill(px(255)).flat(), ...px(128), ...px(128), ...px(0)]);
  assert.deepEqual(alphaProblems(alphaReport(clean)), []);
  const hazy = new Uint8Array(Array(10).fill(px(255)).flat().concat(Array(10).fill(px(100)).flat()));
  assert.match(alphaProblems(alphaReport(hazy)).join('|'), /semi-transparent/);
  assert.match(alphaProblems(alphaReport(new Uint8Array(px(0)))).join('|'), /no solid pixel/);
});
