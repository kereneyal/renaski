import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { Identity } from '../packaging/identity';
import { ICON_PROVENANCE_PATH, iconRights } from '../brand/icon';
import { readIconState } from '../brand/icon-io';
import { parseAttestations } from './attestations';
import { fakeFacts, passedRecordFor } from './fake-io';
import { GATES } from './model';
import { finalGateReport, releaseReadinessProblems, subjectsFromRepository, type ReadinessFacts } from './readiness';

const root = path.resolve(__dirname, '..', '..');
const shipped = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'identity.json'), 'utf8')) as Identity;
const finalIdentity: Identity = { ...shipped, status: 'final', appId: 'com.example.renaski', proposal: { appId: 'com.example.renaski', domain: 'example.com', domainOwner: 'Owner', ownershipDeclaredByOwner: true } };
const ready: ReadinessFacts = { identity: finalIdentity, iconRightsEstablished: true, stockIcon: false, termSource: 'personal' };

test('readiness: the repository today is not ready, for the reason a person still has to settle; the identity and the icon are no longer ones', () => {
  const icon = readIconState(root);
  assert.deepEqual(icon.problems, []);
  const now = releaseReadinessProblems({ identity: shipped, iconRightsEstablished: iconRights(fs.readFileSync(path.join(root, ICON_PROVENANCE_PATH), 'utf8')).established, stockIcon: icon.approvedSha256 === undefined, termSource: 'synthetic' }).join('|');
  assert.doesNotMatch(now, /identity:/);
  assert.doesNotMatch(now, /icon:/);
  assert.match(now, /privacy: a release is scanned with the owner's own terms/);
});

test('readiness: every requirement alone is enough to refuse', () => {
  assert.deepEqual(releaseReadinessProblems(ready), []);
  assert.deepEqual(releaseReadinessProblems({ ...ready, identity: shipped }), [], 'the shipped identity is a release identity');
  assert.match(releaseReadinessProblems({ ...ready, identity: { ...shipped, status: 'local-qa', appId: 'local.renaski.desktop' } }).join('|'), /identity/);
  assert.match(releaseReadinessProblems({ ...ready, identity: { ...finalIdentity, appId: 'local.example.renaski' } }).join('|'), /not `local.`/);
  assert.match(releaseReadinessProblems({ ...ready, identity: { ...finalIdentity, proposal: { ...finalIdentity.proposal, ownershipDeclaredByOwner: false } } }).join('|'), /declared by the owner/);
  assert.match(releaseReadinessProblems({ ...ready, iconRightsEstablished: false }).join('|'), /icon/);
  assert.match(releaseReadinessProblems({ ...ready, stockIcon: true }).join('|'), /stock icon/);
  assert.match(releaseReadinessProblems({ ...ready, termSource: 'synthetic' }).join('|'), /privacy/);
});

test('readiness: the facts are read from the repository\'s own records, and only exact versions count', () => {
  const read = (...p: string[]): string => fs.readFileSync(path.join(root, ...p), 'utf8');
  const s = subjectsFromRepository({ identity: read('desktop', 'identity.json'), desktopPackage: read('desktop', 'package.json'), licenseIndex: read('third-party', 'licenses', 'index.json') });
  assert.equal(s.bundleId, 'io.github.kereneyal.renaski', 'the permanent identifier');
  assert.match(s.electronVersion ?? '', /^\d+\.\d+\.\d+$/);
  assert.match(s.chromiumVersion ?? '', /^\d+\.\d+\.\d+\.\d+$/, 'the Chromium the licence record binds to the pinned Electron');
  assert.match(s.postgresVersion ?? '', /^16\.\d+$/);
  assert.match(s.opensslVersion ?? '', /^3\.\d+\.\d+$/);
  // The libraries the package ships, by their npm source digest and their canonical digest (the record's pins); no Prisma engine ships (ADR 1071), so none is stated.
  assert.match(s.libsslSha256 ?? '', /^[0-9a-f]{64}$/);
  assert.match(s.libcryptoSha256 ?? '', /^[0-9a-f]{64}$/);
  assert.match(s.libsslCanonicalSha256 ?? '', /^[0-9a-f]{64}$/);
  assert.match(s.libcryptoCanonicalSha256 ?? '', /^[0-9a-f]{64}$/);
  assert.equal(s.iconSha256, undefined, 'no approved icon exists');
  const ranged = subjectsFromRepository({ identity: '{}', desktopPackage: '{"devDependencies":{"electron":"^45.0.0"}}', licenseIndex: '{"components":[{"id":"openssl","version":"unknown"}]}', approvedIconSha256: 'a'.repeat(64) });
  assert.deepEqual(ranged, { iconSha256: 'a'.repeat(64) });
});

test('readiness: the shipped OpenSSL libraries are facts only when the record pins them with well-formed digests', () => {
  const read = (...p: string[]): string => fs.readFileSync(path.join(root, ...p), 'utf8');
  const index = JSON.parse(read('third-party', 'licenses', 'index.json'));
  const pins = index.bindings.postgresBundle.payloadLibraries;
  const subjects = (i: unknown) => subjectsFromRepository({ identity: '{}', desktopPackage: '{}', licenseIndex: JSON.stringify(i) });
  const full = subjects(index);
  assert.equal(full.libsslSha256, pins.libssl.sourceSha256, 'the npm source digest, stable for every stage');
  assert.equal(full.libcryptoSha256, pins.libcrypto.sourceSha256);
  assert.equal(full.libsslCanonicalSha256, pins.libssl.canonicalSha256, 'the canonical digest, unchanged by a signature');
  assert.equal(full.libcryptoCanonicalSha256, pins.libcrypto.canonicalSha256);
  assert.equal(full.postgresArchiveSha256, index.bindings.postgresBundle.edbArchive.sha256, 'the archive the bundle comes from is provenance the record already states');
  assert.ok(!('prismaOpensslVersion' in full) && !('prismaEnginesSha256' in full), 'no Prisma engine ships, so no engine is a fact');
  const unpinned = structuredClone(index);
  delete unpinned.bindings.postgresBundle.payloadLibraries;
  assert.equal(subjects(unpinned).libsslSha256, undefined, 'a version or digest the record does not pin is not a fact');
  const badDigest = structuredClone(index);
  badDigest.bindings.postgresBundle.payloadLibraries.libssl.sourceSha256 = 'not a digest';
  assert.equal(subjects(badDigest).libsslSha256, undefined);
  const otherDigest = structuredClone(index);
  otherDigest.bindings.postgresBundle.payloadLibraries.libcrypto.canonicalSha256 = '0'.repeat(64);
  assert.notEqual(subjects(otherDigest).libcryptoCanonicalSha256, full.libcryptoCanonicalSha256, 'another canonical library is another subject');
  assert.equal(subjects(otherDigest).opensslVersion, full.opensslVersion);
});

test('readiness: the Chromium is a fact only while the licence record is about the pinned Electron', () => {
  const read = (...p: string[]): string => fs.readFileSync(path.join(root, ...p), 'utf8');
  const index = JSON.parse(read('third-party', 'licenses', 'index.json'));
  const pkg = read('desktop', 'package.json');
  const subjects = (i: unknown, p = pkg) => subjectsFromRepository({ identity: '{}', desktopPackage: p, licenseIndex: JSON.stringify(i) });
  assert.equal(subjects(index).chromiumVersion, index.bindings.electron.chromium);
  const moved = structuredClone(index);
  moved.bindings.electron.version = '45.5.0';
  assert.equal(subjects(moved).chromiumVersion, undefined, 'a record about another Electron says nothing about this one');
  assert.equal(subjects(index, '{"devDependencies":{"electron":"46.0.0"}}').chromiumVersion, undefined, 'a pin the record does not describe has no known Chromium');
  const junk = structuredClone(index);
  junk.bindings.electron.chromium = '156';
  assert.equal(subjects(junk).chromiumVersion, undefined);
});

test('readiness: the final gate report holds nothing a release would not accept', () => {
  const record = parseAttestations(fs.readFileSync(path.join(root, 'desktop', 'release-gates.json'), 'utf8'));
  const report = finalGateReport({ record, facts: fakeFacts() });
  assert.equal(report.rows.length, GATES.length);
  assert.equal(report.holding, 0);
  for (const r of report.rows) assert.ok(r.why, r.id);
  // Every attestation passed for the right facts holds; machine gates still need a release ledger.
  const passed = finalGateReport({ record: passedRecordFor('8d3b6e9a2c5f18b4e7a0d3c6f9b2e5a8d1c4f7b0e3a6d9c2f5b8e1a4d7c0f3b6'), facts: fakeFacts() });
  const pre = passed.rows.filter((r) => r.stage === 'pre-build');
  assert.ok(pre.every((r) => r.holds), JSON.stringify(pre));
  assert.ok(passed.rows.filter((r) => r.kind === 'machine').every((r) => !r.holds));
  assert.ok(!passed.rows.find((r) => r.id === 'clean-user-install')!.holds, 'an install attestation needs the final image on disk');
});

test('readiness: against the repository\'s own facts no gate holds, because this repository carries no release evidence', () => {
  const read = (...p: string[]): string => fs.readFileSync(path.join(root, ...p), 'utf8');
  const record = parseAttestations(read('desktop', 'release-gates.json'));
  const icon = readIconState(root);
  const subjects = subjectsFromRepository({ identity: read('desktop', 'identity.json'), desktopPackage: read('desktop', 'package.json'), licenseIndex: read('third-party', 'licenses', 'index.json'), ...(icon.approvedSha256 && { approvedIconSha256: icon.approvedSha256 }) });
  assert.equal(subjects.iconSha256, 'a7904ba01f10da26ce67320301251428168f9068b814e1622083d9f67774c881');
  const readiness = releaseReadinessProblems({ identity: shipped, iconRightsEstablished: true, stockIcon: icon.approvedSha256 === undefined, termSource: 'synthetic' });
  assert.equal(finalGateReport({ record, facts: { subjects, today: '2026-12-15', readiness } }).holding, 0);
});

test('readiness: the LGPL source pins are facts only while they are for the pinned Electron', () => {
  const read = (...p: string[]): string => fs.readFileSync(path.join(root, ...p), 'utf8');
  const lgpl = read('third-party', 'lgpl-sources.json');
  const pins = JSON.parse(lgpl) as { ffmpeg: { version: string; electron: { version: string }; sourceArchive: { sha256: string } }; libiconv: { version: string; sha256: string } };
  const base = { identity: read('desktop', 'identity.json'), desktopPackage: read('desktop', 'package.json'), licenseIndex: read('third-party', 'licenses', 'index.json') };
  const s = subjectsFromRepository({ ...base, lgplSources: lgpl });
  assert.equal(s.ffmpegVersion, pins.ffmpeg.version);
  assert.equal(s.ffmpegSourceSha256, pins.ffmpeg.sourceArchive.sha256);
  assert.equal(s.libiconvVersion, pins.libiconv.version);
  assert.equal(s.libiconvSourceSha256, pins.libiconv.sha256);
  // Pins for another Electron describe another build's source: none of it is a fact.
  const moved = JSON.stringify({ ...pins, ffmpeg: { ...pins.ffmpeg, electron: { ...pins.ffmpeg.electron, version: '45.5.0' } } });
  const m = subjectsFromRepository({ ...base, lgplSources: moved });
  assert.deepEqual([m.ffmpegVersion, m.ffmpegSourceSha256, m.libiconvVersion, m.libiconvSourceSha256], [undefined, undefined, undefined, undefined]);
  // Without the pins nothing is guessed.
  assert.equal(subjectsFromRepository(base).ffmpegSourceSha256, undefined);
});
