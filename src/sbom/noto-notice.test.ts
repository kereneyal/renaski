import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { buildInventory } from './inventory';
import { buildNotices } from './notices';
import { notoSansHebrewProblems, type ThirdPartyIndex } from './third-party';
import { loadThirdParty } from './third-party-io';

// The Noto Sans Hebrew web font (#203) ships its OFL.txt, but a file named so is not read as a licence: its notice
// comes from the record in third-party/licenses, bound to the font's files by SHA-256.

const repo = path.resolve(__dirname, '..', '..');
const FONT_DIR = 'src/web/public/fonts/noto-sans-hebrew';
const APP = 'Contents/Resources/app';
const roots: string[] = [];
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

/** A small invented package with the real font folder copied in (or changed by `edit`). */
function packageWithFont(edit?: (fontDir: string) => void): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-noto-'));
  roots.push(root);
  const write = (file: string, data: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), data);
  };
  write(`${APP}/package.json`, JSON.stringify({ name: 'renaski', version: '9.9.9', license: 'MIT', author: 'someone' }));
  write(`${APP}/dist/index.js`, 'x');
  const fontDir = path.join(root, APP, FONT_DIR);
  fs.cpSync(path.join(repo, FONT_DIR), fontDir, { recursive: true });
  edit?.(fontDir);
  return root;
}

const unbound = (inv: ReturnType<typeof buildInventory>) => inv.findings.filter((f) => f.code === 'asset-unbound' && f.component === 'asset:noto-sans-hebrew');
const noto = (inv: ReturnType<typeof buildInventory>) => inv.components.find((c) => c.ref === 'asset:noto-sans-hebrew')!;

test('noto: the shipped font is the recorded one, and its official OFL text is in the notices', () => {
  const tp = loadThirdParty(repo);
  const root = packageWithFont();
  const inv = buildInventory(root, { arch: 'x64', thirdParty: tp.index });
  assert.deepEqual(unbound(inv), []);
  assert.deepEqual(noto(inv).licenseFiles, ['@third-party/licenses/noto-sans-hebrew.txt']);
  assert.equal(noto(inv).license.expression, 'OFL-1.1');
  const notices = buildNotices(inv, tp.readText(root));
  assert.ok(!notices.missing.includes('asset:noto-sans-hebrew'), 'no missing notice for the font');
  assert.match(notices.text, /Used by: [^\n]*Noto Sans Hebrew 3\.001/);
  assert.match(notices.text, /Copyright 2022 The Noto Project Authors \(https:\/\/github\.com\/notofonts\/hebrew\)/);
  assert.match(notices.text, /SIL OPEN FONT LICENSE Version 1\.1 - 26 February 2007/);
  // The record's text is the font's own OFL.txt, byte for byte.
  assert.equal(fs.readFileSync(path.join(repo, 'third-party/licenses/noto-sans-hebrew.txt'), 'utf8'), fs.readFileSync(path.join(repo, FONT_DIR, 'OFL.txt'), 'utf8'));
});

test('noto: a font file whose digest differs is refused and gets no notice', () => {
  const tp = loadThirdParty(repo);
  const root = packageWithFont((dir) => fs.appendFileSync(path.join(dir, 'NotoSansHebrew-VF.woff2'), Buffer.from([0])));
  const inv = buildInventory(root, { arch: 'x64', thirdParty: tp.index });
  assert.equal(unbound(inv).length, 1);
  assert.equal(unbound(inv)[0]!.level, 'blocker');
  assert.match(unbound(inv)[0]!.message, /NotoSansHebrew-VF\.woff2 is not the recorded file/);
  assert.deepEqual(noto(inv).licenseFiles, []);
  assert.ok(buildNotices(inv, tp.readText(root)).missing.includes('asset:noto-sans-hebrew'));
});

test('noto: a package without the font licence file is refused', () => {
  const tp = loadThirdParty(repo);
  const root = packageWithFont((dir) => fs.rmSync(path.join(dir, 'OFL.txt')));
  const inv = buildInventory(root, { arch: 'x64', thirdParty: tp.index });
  assert.match(unbound(inv)[0]?.message ?? '', /OFL\.txt is missing/);
  assert.ok(buildNotices(inv, tp.readText(root)).missing.includes('asset:noto-sans-hebrew'));
});

test('noto: a font the record does not describe (no binding, no licence record, an extra file) is refused', () => {
  const tp = loadThirdParty(repo);
  const clone = (): ThirdPartyIndex => JSON.parse(JSON.stringify(tp.index)) as ThirdPartyIndex;
  const noBinding = clone();
  delete noBinding.bindings.notoSansHebrew;
  const noRecord = clone();
  noRecord.components = noRecord.components.filter((c) => c.id !== 'noto-sans-hebrew');
  for (const [index, why] of [[noBinding, /binds no Noto Sans Hebrew files/], [noRecord, /no licence record "noto-sans-hebrew"/]] as const) {
    const root = packageWithFont();
    const inv = buildInventory(root, { arch: 'x64', thirdParty: index });
    assert.match(unbound(inv)[0]?.message ?? '', why);
    assert.ok(buildNotices(inv, tp.readText(root)).missing.includes('asset:noto-sans-hebrew'));
  }
  const extra = buildInventory(packageWithFont((dir) => fs.writeFileSync(path.join(dir, 'NotoSansHebrew-Bold.ttf'), 'other')), { arch: 'x64', thirdParty: tp.index });
  assert.match(unbound(extra)[0]?.message ?? '', /NotoSansHebrew-Bold\.ttf in .* is not in the record/);
  const noIndex = buildInventory(packageWithFont(), { arch: 'x64' });
  assert.match(unbound(noIndex)[0]?.message ?? '', /no third-party record/);
});

test('noto: a package without the font raises nothing about it', () => {
  const tp = loadThirdParty(repo);
  const root = packageWithFont((dir) => fs.rmSync(dir, { recursive: true }));
  const inv = buildInventory(root, { arch: 'x64', thirdParty: tp.index });
  assert.deepEqual(unbound(inv), []);
});

test('noto: notoSansHebrewProblems names every difference, sorted', () => {
  const { index } = loadThirdParty(repo);
  const files = index.bindings.notoSansHebrew!.files;
  assert.deepEqual(notoSansHebrewProblems(index, { ...files }), []);
  const changed = notoSansHebrewProblems(index, { ...files, 'OFL.txt': '0'.repeat(64), 'x.ttf': '1'.repeat(64) });
  assert.equal(changed.length, 2);
  assert.match(changed.join('\n'), /OFL\.txt is not the recorded file/);
  assert.match(changed.join('\n'), /x\.ttf in .* is not in the record/);
  const { 'METADATA.pb': _gone, ...rest } = files;
  assert.deepEqual(notoSansHebrewProblems(index, rest), [`METADATA.pb is missing from ${FONT_DIR}`]);
});
