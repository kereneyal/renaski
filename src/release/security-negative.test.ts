import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseNotaryResult, parseSpctl, parseStaplerValidate } from './apple-output';
import { attestationRecordProblems, parseAttestations, type AttestationRecord } from './attestations';
import { AUTHORIZATION_FORMAT } from './authorization';
import { FAKE_SUBJECTS, fakeEnv, fakeFacts, healthyNotarizedDmgDigest, healthySignedDmgDigest, passedRecordFor, type FakeEnv } from './fake-io';
import { identityProblems, type Identity } from '../packaging/identity';
import { ledgerProblems } from './ledger';
import { localRunner } from './local-runner';
import { approvalProblems, runRelease, type ReleaseIo, type RunOptions, type RunResult } from './pipeline';
import { newSpentRecord, spentStore } from './spent-authorizations';
import { ForbiddenCommand } from './tool-policy';

/*
 * The negative security suite of B2a (ADR 1064): one test for each way a release
 * could be forced, faked or leaked, each ending in a refusal. Everything is
 * in memory or a recorded output; nothing here runs an Apple tool, signs with an
 * identity, reads a Keychain or reaches a network (the local runner below is
 * asked only to refuse).
 */

const fx = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures', 'apple', name), 'utf8');
const TEAM = 'ABCDE12345';
const NONCE = '3f9a1c7e5b2d8046a1e9c3b7f5d20864';
const record = (): AttestationRecord => passedRecordFor(healthyNotarizedDmgDigest('developer-id'));
const grant = (env: FakeEnv, over: Record<string, unknown> = {}): unknown => ({
  format: AUTHORIZATION_FORMAT,
  purpose: 'release',
  dmgSha256: healthySignedDmgDigest('developer-id'),
  commit: env.behave.commit,
  teamId: TEAM,
  service: 'apple-notary-service',
  approvedBy: 'The Owner',
  approvedAt: '2026-11-24T23:00:00Z',
  expiresAt: '2026-11-27T00:00:00Z',
  nonce: NONCE,
  submissions: 1,
  ...over,
});
const release = (env: FakeEnv, over: Partial<RunOptions> = {}): RunOptions => ({ mode: 'release', commit: env.behave.commit, termSource: 'personal', identityKind: 'developer-id', teamId: TEAM, record: record(), approvers: ['The Owner'], attestationFacts: fakeFacts(), notarizationAuthorization: grant(env), ...over });
const digests = (io: ReleaseIo) => Object.fromEntries((['unsigned-app', 'signed-app', 'dmg', 'signed-dmg', 'notarized-dmg'] as const).map((a) => [a, io.digest(a)!]));
const refusedAt = (r: RunResult, step: string, why: RegExp): void => {
  assert.equal(r.failed?.step, step, r.failed?.why ?? r.verdict);
  assert.match(r.failed!.why, why);
  assert.equal(r.approval, undefined);
};

test('control: the same in-memory release, untouched, is approved (so every refusal below is caused by its one change)', () => {
  const env = fakeEnv();
  const r = runRelease(env.io, release(env));
  assert.ok(r.approval, r.failed?.why ?? r.verdict);
});

test('negative 1, tampered artifacts: a signed app edited during QA, or a final image edited after approval, is refused', () => {
  const env = fakeEnv({ qaTampers: true });
  refusedAt(runRelease(env.io, release(env)), 'qa-signed', /changed after it was checked/);
  const env2 = fakeEnv();
  const ok = runRelease(env2.io, release(env2));
  env2.files['notarized-dmg'] = 'a different image';
  assert.match(approvalProblems(ok.ledger, record(), digests(env2.io), 'release', fakeFacts()).join('|'), /changed after it was checked/);
});

test('negative 2, changed digests: an authorization for another image, and an image swapped at submission, are refused before or at submission', () => {
  const env = fakeEnv();
  refusedAt(runRelease(env.io, release(env, { notarizationAuthorization: grant(env, { dmgSha256: '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0' }) })), 'notarize', /different disk image/);
  assert.ok(!env.calls.includes('notarize'), 'nothing was submitted');
  const env2 = fakeEnv({ submits: 'other' });
  refusedAt(runRelease(env2.io, release(env2)), 'notarize', /not the authorized image/);
});

test('negative 3, incorrect Team ID: an authorization naming another team is refused, and nothing is submitted', () => {
  const env = fakeEnv();
  refusedAt(runRelease(env.io, release(env, { notarizationAuthorization: grant(env, { teamId: 'ZZZZZ99999' }) })), 'notarize', /different signing Team ID/);
  assert.ok(!env.calls.includes('notarize'));
});

test('negative 4, missing attestations: a record without one, or with one open, stops the run before the build', () => {
  const missing = record();
  missing.attestations = missing.attestations.filter((a) => a.id !== 'openssl-review');
  assert.match(attestationRecordProblems(missing).join('|'), /openssl-review is missing/);
  const env = fakeEnv();
  refusedAt(runRelease(env.io, release(env, { record: missing })), 'build', /openssl-review/);
  const open = record();
  open.attestations = open.attestations.map((a) => (a.id === 'legal-lgpl' ? { id: a.id, status: 'open' as const } : a));
  const env2 = fakeEnv();
  refusedAt(runRelease(env2.io, release(env2, { record: open })), 'build', /legal-lgpl/);
  assert.ok(!env2.calls.includes('build'));
});

test('negative 5, simulated Apple responses: replayed or simulated evidence completes a run and is never approved', () => {
  for (const source of ['recorded', 'simulated'] as const) {
    const env = fakeEnv({ evidenceSource: source });
    const r = runRelease(env.io, release(env));
    assert.equal(r.approval, undefined, source);
    assert.match(r.failed?.why ?? r.verdict, new RegExp(`evidence was ${source}|${source}, not measured`), source);
  }
});

test('negative 6, forged notarization success: nothing but a well-formed Accepted with a clean exit is acceptance', () => {
  assert.equal(parseNotaryResult(fx('notarytool-accepted.json'), 0).kind, 'accepted', 'control');
  assert.equal(parseNotaryResult(fx('notarytool-accepted.json'), 1).kind, 'invalid-response');
  assert.equal(parseNotaryResult('Accepted', 0).kind, 'invalid-response');
  assert.equal(parseNotaryResult('{"status":"Accepted"}', 0).kind, 'invalid-response', 'no submission id');
  assert.equal(parseNotaryResult('{"id":"not-a-uuid","status":"Accepted"}', 0).kind, 'invalid-response');
  assert.equal(parseNotaryResult('{"id":"2efe2717-52ef-43a5-96dc-0797e4ca1041","status":"accepted"}', 0).kind, 'invalid-response', 'case matters');
  assert.equal(parseNotaryResult(fx('notarytool-in-progress.json'), 0).kind, 'in-progress');
  assert.equal(parseNotaryResult(fx('notarytool-invalid.json'), 0).kind, 'rejected');
  assert.equal(parseNotaryResult(fx('notarytool-garbled.txt'), 0).kind, 'invalid-response');
  // A ledger entry that claims acceptance cannot be written into a finished ledger without breaking it.
  const env = fakeEnv();
  const ok = runRelease(env.io, release(env));
  const forged = { ...ok.ledger, entries: ok.ledger.entries.map((e) => (e.gate === 'apple-acceptance' ? { ...e, detail: 'Accepted (forged)' } : e)) };
  assert.match(ledgerProblems(forged).join('|'), /changed after it was written/);
});

test('negative 7, missing or invalid stapling: no worked-line, a failed validate, or a dropped ticket entry is refused', () => {
  assert.equal(parseStaplerValidate(fx('stapler-validate-ok.txt'), 0).ok, true, 'control');
  assert.equal(parseStaplerValidate(fx('stapler-validate-missing.txt'), 65).ok, false);
  assert.equal(parseStaplerValidate(fx('stapler-validate-ok.txt'), 1).ok, false);
  assert.equal(parseStaplerValidate('', 0).ok, false);
  const env = fakeEnv({ stapleValid: false });
  refusedAt(runRelease(env.io, release(env)), 'staple', /does not validate/);
  const env2 = fakeEnv();
  const ok = runRelease(env2.io, release(env2));
  const dropped = { ...ok.ledger, entries: ok.ledger.entries.filter((e) => e.gate !== 'stapled') };
  assert.ok(approvalProblems(dropped, record(), digests(env2.io), 'release', fakeFacts()).length > 0);
});

test('negative 8, Gatekeeper rejection: rejected, or accepted without notarization, is not a pass', () => {
  assert.equal(parseSpctl(fx('spctl-accepted.txt'), 0).ok, true, 'control');
  assert.equal(parseSpctl(fx('spctl-rejected.txt'), 3).ok, false);
  assert.match(parseSpctl(fx('spctl-accepted-not-notarized.txt'), 0).why ?? '', /not as a notarized Developer ID/);
  assert.equal(parseSpctl(fx('spctl-accepted.txt'), 1).ok, false);
  const env = fakeEnv({ gatekeeperAccepted: false });
  refusedAt(runRelease(env.io, release(env)), 'final-checks', /Gatekeeper/);
});

test('negative 9, evidence-ledger tampering: an edited, removed, reordered or re-headed entry breaks the chain', () => {
  const env = fakeEnv();
  const r = runRelease(env.io, release(env));
  const l = r.ledger;
  assert.deepEqual(ledgerProblems(l), [], 'control');
  assert.match(ledgerProblems({ ...l, entries: l.entries.map((e, i) => (i === 4 ? { ...e, ok: !e.ok } : e)) }).join('|'), /changed after it was written/);
  assert.match(ledgerProblems({ ...l, entries: l.entries.slice(1) }).join('|'), /sequence|broken|header/);
  assert.match(ledgerProblems({ ...l, entries: [l.entries[1]!, l.entries[0]!, ...l.entries.slice(2)] }).join('|'), /sequence|broken/);
  assert.match(ledgerProblems({ ...l, commit: 'cd'.repeat(20) }).join('|'), /header was edited/);
});

test('negative 10, accidental live Apple commands: the only runner refuses every Apple, signing and keychain command before it starts', () => {
  const r = localRunner();
  for (const [c, a] of [
    ['xcrun', ['notarytool', 'submit', 'x.dmg', '--wait']],
    ['/usr/bin/xcrun', ['stapler', 'staple', 'x.dmg']],
    ['spctl', ['--assess', 'x.dmg']],
    ['codesign', ['--sign', 'Developer ID Application: An Invented Name (ABCDE12345)', 'x']],
    ['codesign', ['--sign=ABCDEF0123456789ABCDEF0123456789ABCDEF01', 'x']],
    ['codesign', ['-fs', 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', 'x']],
    ['security', ['find-identity', '-v', '-p', 'codesigning']],
    ['sh', ['-c', 'xcrun notarytool history']],
    ['/usr/bin/env', ['xcrun', 'notarytool', 'history']],
  ] as [string, string[]][]) assert.throws(() => r.run(c, a), ForbiddenCommand, `${c} ${a.join(' ')}`);
});

test('negative 11, missing privacy or legal approval: synthetic terms, an open legal review, or a stale one is never a release', () => {
  const synth = fakeEnv({ termSource: 'synthetic', finalTermSource: 'synthetic' });
  const rs = runRelease(synth.io, release(synth, { termSource: 'synthetic' }));
  assert.equal(rs.approval, undefined);
  assert.match(rs.failed?.why ?? rs.verdict, /owner's own privacy terms|synthetic/);
  const stale = fakeEnv();
  refusedAt(runRelease(stale.io, release(stale, { attestationFacts: fakeFacts({ subjects: { ...FAKE_SUBJECTS, postgresVersion: '16.17' } }) })), 'build', /legal-(lgpl|edb).*stale/);
  const old = fakeEnv();
  refusedAt(runRelease(old.io, release(old, { attestationFacts: fakeFacts({ today: '2027-02-01' }) })), 'build', /days old/);
  const unchecked = fakeEnv();
  refusedAt(runRelease(unchecked.io, release(unchecked, { attestationFacts: undefined })), 'build', /cannot be checked/);
  // An OpenSSL review of the libraries as they were pinned says nothing about another build of them.
  const otherLibrary = fakeEnv();
  refusedAt(runRelease(otherLibrary.io, release(otherLibrary, { attestationFacts: fakeFacts({ subjects: { ...FAKE_SUBJECTS, libsslSha256: 'e'.repeat(64) } }) })), 'build', /openssl-review.*stale/);
  const unpinned = fakeEnv();
  refusedAt(runRelease(unpinned.io, release(unpinned, { attestationFacts: fakeFacts({ subjects: { ...FAKE_SUBJECTS, libcryptoSha256: undefined } }) })), 'build', /openssl-review.*not known/);
});

test('negative 12, unauthorized identity changes: a moved data folder or Keychain service, a local identifier called final, or another identifier than reviewed, is refused', () => {
  const shipped = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'desktop', 'identity.json'), 'utf8')) as Identity;
  assert.equal(shipped.appId, 'io.github.kereneyal.renaski', 'the permanent identifier the owner approved');
  assert.match(identityProblems({ ...shipped, preserved: { ...shipped.preserved, dataFolders: ['Renaski'] } }).join('|'), /data folders changed/);
  assert.match(identityProblems({ ...shipped, preserved: { ...shipped.preserved, keychainServices: ['Renaski'] } }).join('|'), /Keychain services changed/);
  assert.ok(identityProblems({ ...shipped, status: 'local-qa', appId: 'local.renaski.desktop' }, { release: true }).length > 0, 'a local-QA identity is not a release identity');
  assert.ok(identityProblems({ ...shipped, appId: 'local.renaski.desktop', proposal: { ...shipped.proposal, appId: 'local.renaski.desktop' } }).length > 0, 'a local identifier is never final');
  assert.ok(identityProblems({ ...shipped, appId: 'io.github.someone-else.renaski' }).length > 0, 'another identifier than the approved one is refused');
  const env = fakeEnv();
  refusedAt(runRelease(env.io, release(env, { attestationFacts: fakeFacts({ subjects: { ...FAKE_SUBJECTS, bundleId: 'io.example.someone-else' } }) })), 'build', /identity-final.*stale/);
  const env2 = fakeEnv();
  refusedAt(runRelease(env2.io, release(env2, { attestationFacts: fakeFacts({ readiness: ['identity: a release build needs a final identity: it is still local-QA'] }) })), 'build', /identity record contradicts it/);
});

test('negative 13, promotion from synthetic runs: a dry-run ledger, a synthetic authorization and a fixture approver are never a release', () => {
  const env = fakeEnv({ termSource: 'synthetic', finalTermSource: 'synthetic' });
  const dry = runRelease(env.io, release(env, { mode: 'dry-run', identityKind: 'test', termSource: 'synthetic', notarizationAuthorization: grant(env, { purpose: 'synthetic-test', dmgSha256: healthySignedDmgDigest('test') }) }));
  assert.equal(dry.failed, undefined, dry.failed?.why);
  assert.equal(dry.approval, undefined);
  assert.match(dry.verdict, /DRY RUN RUN, NOT A RELEASE/);
  const promoted = { ...dry.ledger, mode: 'release' as const, termSource: 'personal' as const };
  assert.match(approvalProblems(promoted, record(), digests(env.io), 'release', fakeFacts()).join('|'), /header was edited/);
  const env2 = fakeEnv();
  refusedAt(runRelease(env2.io, release(env2, { notarizationAuthorization: grant(env2, { purpose: 'synthetic-test' }) })), 'notarize', /synthetic authorization is never the owner's approval/);
  const env3 = fakeEnv();
  refusedAt(runRelease(env3.io, release(env3, { approvers: ['a dry run (no owner)'], notarizationAuthorization: grant(env3, { approvedBy: 'a dry run (no owner)' }) })), 'notarize', /looks synthetic/);
  const env4 = fakeEnv();
  refusedAt(runRelease(env4.io, release(env4, { approvers: [] })), 'notarize', /not signed off by a person this release names/);
  assert.ok(![env2, env3, env4].some((e) => e.calls.includes('notarize')), 'nothing was submitted');
  // The record a person keeps cannot carry a rehearsal's pass either.
  const rehearsal = parseAttestations(JSON.stringify({ ...record(), attestations: record().attestations.map((a) => (a.status === 'passed' ? { ...a, by: 'Synthetic rehearsal' } : a)) }));
  const env5 = fakeEnv();
  refusedAt(runRelease(env5.io, release(env5, { record: rehearsal })), 'build', /names a fixture/);
});

test('negative 14, external uploads: every program that moves data off the machine is refused, and the release interface has no way to send anything', () => {
  const r = localRunner();
  for (const [c, a] of [
    ['curl', ['-T', 'x.dmg', 'https://example.invalid']],
    ['gh', ['release', 'upload', 'v1', 'x.dmg']],
    ['scp', ['x.dmg', 'host:']],
    ['rsync', ['x.dmg', 'host:']],
    ['git', ['push']],
    ['hdiutil', ['attach', 'https://example.invalid/x.dmg']],
    ['ditto', ['x.dmg', 'smb://server/share/x.dmg']],
    ['iTMSTransporter', ['-m', 'upload']],
    ['node', ['-e', 'fetch("https://example.invalid", { method: "POST" })']],
  ] as [string, string[]][]) assert.throws(() => r.run(c, a), ForbiddenCommand, `${c} ${a.join(' ')}`);
  const io = fakeEnv().io as unknown as Record<string, unknown>;
  for (const k of Object.keys(io)) assert.ok(!/upload|publish|distribute|send|post|push/i.test(k), `ReleaseIo.${k}`);
});

test('negative 15, single use: a spent or unprovable authorization is refused before anything leaves', () => {
  const env = fakeEnv();
  env.spent.add(NONCE);
  refusedAt(runRelease(env.io, release(env)), 'notarize', /already used/);
  assert.ok(!env.calls.includes('notarize'));
  // A store over a record that cannot be trusted: the step fails, nothing is submitted.
  const env2 = fakeEnv();
  let file: string | undefined;
  const io = { ...env2.io, authorizations: spentStore({ read: () => file, write: (t) => void (file = t), now: () => '2026-11-25T00:00:00Z' }) };
  refusedAt(runRelease(io, release(env2)), 'notarize', /does not exist/);
  assert.ok(!env2.calls.includes('notarize'));
  // With a trustworthy record the authorization is spent once, recorded, and refused the second time.
  file = newSpentRecord();
  const env3 = fakeEnv();
  const io3 = { ...env3.io, authorizations: spentStore({ read: () => file, write: (t) => void (file = t), now: () => '2026-11-25T00:00:00Z' }) };
  assert.ok(runRelease(io3, release(env3)).approval);
  assert.match(file, new RegExp(NONCE));
  const env4 = fakeEnv();
  const io4 = { ...env4.io, authorizations: spentStore({ read: () => file, write: (t) => void (file = t), now: () => '2026-11-25T00:00:00Z' }) };
  refusedAt(runRelease(io4, release(env4)), 'notarize', /already used/);
});
