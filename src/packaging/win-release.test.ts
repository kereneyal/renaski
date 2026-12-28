import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { CLOSED_ON_THE_CANDIDATE, RELEASE_ARTIFACT_TEMPLATE, candidateAssetNames, candidateManifest, candidateRefusal, releaseInstallerName, splitOpenItems, sumsLine } from './win-release';
import { parseWindowsRecord } from './win-record';

const ok = { openIds: ['signing', 'clean-windows-acceptance'], internalTest: false, unpackedOnly: false, version: '2.64.1' };

test('the public installer name is the one the site names, and electron-builder makes the same name', () => {
  assert.equal(releaseInstallerName('2.64.1'), 'Renaski-Setup-2.64.1-x64.exe');
  assert.equal(RELEASE_ARTIFACT_TEMPLATE.replace('${version}', '2.64.1').replace('${ext}', 'exe'), releaseInstallerName('2.64.1'));
  assert.doesNotMatch(releaseInstallerName('2.64.1'), /internal|unsigned/i);
});

test('a candidate may carry the items closed on the file itself, never an engineering item', () => {
  assert.equal(candidateRefusal(ok), null);
  assert.match(candidateRefusal({ ...ok, openIds: ['signing', 'licence-texts'] }) ?? '', /licence-texts/);
  assert.deepEqual(splitOpenItems(['signing', 'licence-texts', 'lgpl-replacement']), { carried: ['signing', 'lgpl-replacement'], refusing: ['licence-texts'] });
});

test('a candidate is an installer with a release version', () => {
  assert.match(candidateRefusal({ ...ok, internalTest: true }) ?? '', /internal-test/);
  assert.match(candidateRefusal({ ...ok, unpackedOnly: true }) ?? '', /unpacked-only/);
  assert.match(candidateRefusal({ ...ok, version: '0.0.0-dev' }) ?? '', /release version/);
});

test('the manifest never calls a candidate publishable and lists what is left on this file', () => {
  const m = candidateManifest({ commit: 'abc', version: '2.64.1', installer: releaseInstallerName('2.64.1'), installerSha256: 'f'.repeat(64), runtimeMinimum: '14.52.37025.0', openIds: ['signing'], privacyScan: 'synthetic' });
  assert.equal(m.publishable, false);
  assert.equal(m.signed, false);
  assert.deepEqual(m.stillToDoOnThisFile, ['signing', 'privacy-scan-personal']);
  assert.equal(m.prerequisite.delivery, 'downloaded from Microsoft at install time (ADR 1081)');
  assert.equal(m.prerequisite.url, 'https://aka.ms/vc14/vc_redist.x64.exe');
  assert.deepEqual(candidateManifest({ commit: 'abc', version: '2.64.1', installer: m.installer, installerSha256: m.installerSha256, runtimeMinimum: '14.52.37025.0', openIds: [], privacyScan: 'personal' }).stillToDoOnThisFile, []);
});

test('SHA256SUMS lines read as sha256sum writes them', () => {
  assert.equal(sumsLine('a.exe', 'b'.repeat(64)), `${'b'.repeat(64)}  a.exe\n`);
});

test('every item the record lists today is either closed on the candidate or named as an engineering item', () => {
  const record = parseWindowsRecord(fs.readFileSync(path.join(__dirname, '..', '..', 'third-party', 'windows', 'record.json'), 'utf8'));
  const { refusing } = splitOpenItems(record.openForRelease.map((o) => o.id));
  // licence-texts closed with ADR 1081 (no Microsoft file ships): no engineering item stands between this branch and a candidate.
  assert.deepEqual(refusing, []);
  for (const id of CLOSED_ON_THE_CANDIDATE) assert.match(id, /^[a-z0-9-]+$/);
});

test('the Windows files of a release never share a name with the Intel Mac files', () => {
  const names = Object.values(candidateAssetNames('2.64.1'));
  const mac = ['Renaski-2.64.1-x64.dmg', 'Renaski-2.64.1-x64-THIRD_PARTY_NOTICES.txt', 'Renaski-2.64.1-x64.cdx.json'];
  for (const n of names) assert.ok(!mac.includes(n), n);
  assert.equal(new Set(names).size, names.length);
});
