import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { syntheticVersion } from '../packaging/win-fixtures';
import { parseWindowsRecord } from '../packaging/win-record';
import { loadThirdParty } from './third-party-io';
import { WIN_PG, buildWindowsInventory, statedVersion } from './win-inventory';
import { buildWindowsNotices } from './win-notices';

const ROOT = path.resolve(__dirname, '..', '..');
const options = { record: parseWindowsRecord(fs.readFileSync(path.join(ROOT, 'third-party/windows/record.json'), 'utf8')), thirdParty: loadThirdParty(ROOT).index };
const versioned = (v: string): string => syntheticVersion({ ProductVersion: v }).toString('latin1');

function app(t: TestContext, extra: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-wininv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files: Record<string, string> = {
    'resources/app/package.json': JSON.stringify({ name: 'renaski', version: '9.9.9', license: 'MIT' }),
    version: '45.6.1', 'ffmpeg.dll': 'x', 'locales/en-US.pak': 'x',
    [`${WIN_PG}/../package.json`]: JSON.stringify({ name: '@embedded-postgres/windows-x64', version: '1.0.0', license: 'MIT' }),
    [`${WIN_PG}/bin/postgres.exe`]: versioned('16.16'), [`${WIN_PG}/bin/libiconv-2.dll`]: versioned('1.15'), [`${WIN_PG}/bin/libintl-9.dll`]: versioned('0.19.8'),
    [`${WIN_PG}/bin/libcrypto-3-x64.dll`]: versioned('3.5.9'), [`${WIN_PG}/bin/icuuc67.dll`]: versioned('67, 1, 0, 0'),
    ...extra,
  };
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text, 'latin1');
  }
  return dir;
}

test('every Windows library is a component with the version it states, and a text recorded for another version is not used', (t) => {
  const inv = buildWindowsInventory(app(t), options);
  const of = (ref: string) => inv.components.find((c) => c.ref === ref);
  assert.deepEqual(inv.unclaimed, []);
  assert.ok(of('native:openssl@3.5.9')!.licenseFiles.length > 0);
  // ICU 67.1 has a record of its own; the macOS record (68.2) is not borrowed for it.
  assert.deepEqual(of('native:icu@67.1')!.licenseFiles, ['@third-party/licenses/icu-67.txt']);
  assert.ok(!inv.findings.some((f) => f.component === 'native:icu@67.1'));
  // The record's libiconv (1.19) is the macOS one: 1.15 gets neither text nor source from it.
  for (const ref of ['native:libiconv@1.15', 'native:libintl@0.19.8']) {
    assert.deepEqual(of(ref)!.licenseFiles, [], ref);
    assert.ok(inv.findings.some((f) => f.level === 'blocker' && f.code === 'native-license-text-missing' && f.component === ref), ref);
  }
  for (const ref of ['native:libiconv@1.15', 'native:libintl@0.19.8']) assert.ok(inv.findings.some((f) => f.code === 'lgpl-source-missing' && f.component === ref), ref);
  assert.ok(inv.findings.some((f) => f.code === 'open-clean-windows-acceptance' && f.level === 'blocker'));
  const notices = buildWindowsNotices(inv, () => null).text;
  assert.match(notices, /GNU libiconv 1\.15: .*NOT ON RECORD/);
  assert.match(notices, /^RENASKI APPLICATION ICON: the owner's rights notice is NOT ON RECORD/m);
  assert.match(buildWindowsNotices(inv, () => null, 'ICON SECTION').text, /^ICON SECTION\n/m);
  assert.doesNotMatch(notices, /codesign|ditto/);
});

test('planted files still fail: an unknown library beside Postgres, one at the top, and a stray file', (t) => {
  const planted = [`${WIN_PG}/bin/helper.dll`, 'helper.dll', 'resources/notes.txt'];
  const inv = buildWindowsInventory(app(t, Object.fromEntries(planted.map((p) => [p, 'x']))), options);
  assert.deepEqual([...inv.unclaimed].sort(), [...planted].sort());
  assert.ok(inv.findings.some((f) => f.code === 'unclaimed-files' && f.level === 'blocker'));
});

test('another Electron than the recorded one gets no borrowed versions or texts', (t) => {
  const inv = buildWindowsInventory(app(t, { version: '45.6.2' }), options);
  assert.ok(inv.findings.some((f) => f.code === 'electron-unbound'));
  assert.equal(inv.components.find((c) => c.ref === 'native:ffmpeg')!.version, 'unknown');
});

test('versions as the files write them', () => {
  for (const [raw, want] of [['67, 1, 0, 0', '67.1'], ['3.5.9', '3.5.9'], ['14.52.37025.0', '14.52.37025.0'], ['16.16', '16.16'], [null, 'unknown'], ['a b', 'unknown']] as const) assert.equal(statedVersion(raw), want);
});
