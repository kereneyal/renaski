import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { WindowsIconRecordSchema, windowsIconRightsProblems, windowsIconRightsSection, type WindowsIconFacts } from './windows-icon-rights';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (rel: string): Buffer => fs.readFileSync(path.join(ROOT, rel));
const record = WindowsIconRecordSchema.parse(JSON.parse(read('desktop/icon/windows-icon.json').toString('utf8')));
const macRecord = JSON.parse(read('desktop/icon/icon.json').toString('utf8')) as { icnsSha256: string; rightsNotice: { boundTo: string } };
const facts: WindowsIconFacts = {
  ico: read(record.ico),
  icns: read(record.derivedFrom.icns),
  noticeText: read(record.rightsNotice.file).toString('utf8'),
  approvedIcnsSha256: macRecord.rightsNotice.boundTo,
};

test('Renaski.ico is made from the approved icon alone, and the extension of its notice holds', () => {
  assert.equal(macRecord.icnsSha256, macRecord.rightsNotice.boundTo);
  assert.deepEqual(windowsIconRightsProblems(record, facts), []);
});

test('a changed .ico, another .icns or another wording drops the extension', () => {
  const ico = Buffer.from(facts.ico);
  ico.writeUInt8(ico.readUInt8(ico.length - 1) ^ 1, ico.length - 1);
  assert.match(windowsIconRightsProblems(record, { ...facts, ico }).join('|'), /not the recorded one/);
  assert.match(windowsIconRightsProblems(record, { ...facts, approvedIcnsSha256: 'f'.repeat(64) }).join('|'), /other than the approved one/);
  assert.match(windowsIconRightsProblems(record, { ...facts, noticeText: 'Renaski.ico may be used by anyone.\n' }).join('|'), /approved wording/);
  assert.match(windowsIconRightsProblems(record, { ...facts, noticeText: null }).join('|'), /missing/);
});

test('the macOS notice is not changed by the extension', () => {
  assert.equal(record.rightsNotice.extends, 'third-party/licenses/app-icon-rights.txt');
  assert.ok(fs.existsSync(path.join(ROOT, record.rightsNotice.extends)));
});

test("the Windows notices' icon section prints both notices with the digests they are bound to", () => {
  const mac = JSON.parse(read('desktop/icon/icon.json').toString('utf8')).rightsNotice;
  const section = windowsIconRightsSection(record, mac);
  assert.match(section, /^RENASKI APPLICATION ICON: OWNER'S RIGHTS NOTICE/);
  assert.match(section, /Copyright © 2026 Eyal Keren/);
  assert.match(section, /The owner's rights notice for the Renaski application icon \(app-icon-rights\.txt\) applies to Renaski\.ico/);
  assert.ok(section.includes(record.icoSha256) && section.includes(record.rightsNotice.sha256));
});
