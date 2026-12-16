import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { AttestationRecord } from './attestations';
import { ATTESTATIONS_FORMAT, attestationGates } from './attestations';
import { append, gateState, ledgerProblems } from './ledger';
import { GATES } from './model';
import { fakeEnv, fakeFacts, healthyNotarizedDmgDigest, healthySignedDmgDigest, passedRecordFor, type FakeEnv } from './fake-io';
import { STEPS, approvalProblems, runRelease, type RunOptions } from './pipeline';

const passedRecord = (): AttestationRecord => passedRecordFor(healthyNotarizedDmgDigest('developer-id'));
const openRecord = (): AttestationRecord => ({ format: ATTESTATIONS_FORMAT, attestations: attestationGates().map((g) => ({ id: g.id, status: 'open' as const })) });

const TEAM = 'ABCDE12345';
const options = (env: FakeEnv, over: Partial<RunOptions> = {}): RunOptions => ({
  mode: 'release',
  teamId: TEAM,
  commit: env.behave.commit,
  termSource: 'personal',
  identityKind: 'developer-id',
  record: passedRecord(),
  approvers: ['The Owner'],
  attestationFacts: fakeFacts(),
  ...over,
});
/** The owner's written authorization for exactly this image, commit and team. */
const grant = (env: FakeEnv, over: Record<string, unknown> = {}, kind = 'developer-id', purpose = 'release'): unknown => ({
  format: 'renaski-notarization-authorization/2',
  purpose,
  dmgSha256: healthySignedDmgDigest(kind),
  commit: env.behave.commit,
  teamId: TEAM,
  service: 'apple-notary-service',
  approvedBy: 'The Owner',
  approvedAt: '2026-11-24T23:00:00Z',
  expiresAt: '2026-11-27T00:00:00Z',
  nonce: '3f9a1c7e5b2d8046a1e9c3b7f5d20864',
  submissions: 1,
  ...over,
});
const authorize = (env: FakeEnv, over: Partial<RunOptions> = {}): RunOptions => options(env, { ...over, notarizationAuthorization: grant(env, {}, over.identityKind ?? 'developer-id', (over.mode ?? 'release') === 'release' ? 'release' : 'synthetic-test') });

test('pipeline: the thirteen steps run in the order the owner set, and a complete strict run is approved', () => {
  assert.deepEqual(STEPS.map((s) => s.id), ['verify-source', 'build', 'validate-payload', 'privacy-local', 'sign', 'verify-signed', 'qa-signed', 'make-dmg', 'sign-dmg', 'notarize', 'staple', 'final-checks', 'authorize']);
  const env = fakeEnv();
  const r = runRelease(env.io, authorize(env));
  assert.equal(r.failed, undefined, r.failed?.why);
  assert.equal(r.completed.length, 13);
  assert.ok(r.approval, r.verdict);
  assert.deepEqual(ledgerProblems(r.ledger), []);
  // The signed application is verified and QA'd before the image exists, and the image before it is signed and sent.
  const order = env.calls;
  assert.ok(order.indexOf('verifySigned') < order.indexOf('qaSigned') && order.indexOf('qaSigned') < order.indexOf('makeDmg') && order.indexOf('makeDmg') < order.indexOf('signDmg:developer-id') && order.indexOf('signDmg:developer-id') < order.indexOf('notarize') && order.indexOf('notarize') < order.indexOf('staple'));
  assert.ok(!order.some((c) => c === 'signApp:adhoc'));
});

test('pipeline: the build waits for the pre-build gates; an open attestation stops it before anything is built', () => {
  const env = fakeEnv();
  const r = runRelease(env.io, options(env, { record: openRecord() }));
  assert.equal(r.failed?.step, 'build');
  assert.match(r.failed!.why, /identity-final/);
  assert.ok(!env.calls.includes('build'));
  assert.ok(r.blocked.includes('sign') && r.blocked.includes('authorize'));
  assert.equal(r.approval, undefined);
});

test('pipeline: a false or missing gate is not a pass (a record with a machine gate, or one that lacks a gate)', () => {
  const env = fakeEnv();
  const missing = passedRecord();
  missing.attestations = missing.attestations.filter((a) => a.id !== 'legal-edb');
  assert.equal(runRelease(env.io, options(env, { record: missing })).failed?.step, 'build');
  const falsely: AttestationRecord = { ...passedRecord(), attestations: [...passedRecord().attestations, { id: 'signing-verified', status: 'passed', by: 'Someone', on: '2026-11-25', evidence: 'I checked it by eye', subject: {} }] };
  const env2 = fakeEnv();
  const r = runRelease(env2.io, authorize(env2, { record: falsely }));
  // The machine gate's own evidence decides, never the line in the record.
  assert.equal(gateState(GATES.find((g) => g.id === 'signing-verified')!, { record: falsely, ledger: r.ledger, current: {}, strict: true }).passed, false);
});

test('pipeline: a failed check stops the run, records why and blocks every later step', () => {
  for (const [behave, step, why] of [
    [{ closureProblems: ['libx.dylib missing'] }, 'validate-payload', /does not close/],
    [{ sbomProblems: ['a file belongs to nothing'] }, 'validate-payload', /SBOM/],
    [{ privacyClean: false }, 'privacy-local', /privacy scan found/],
    [{ verifyProblems: ['one Team ID is not enough'] }, 'verify-signed', /signature check found/],
    [{ qaOk: false }, 'qa-signed', /failed its QA/],
    [{ dmgProblems: ['image signature invalid'] }, 'sign-dmg', /does not verify/],
    [{ accepted: false }, 'notarize', /did not accept/],
    [{ stapleValid: false }, 'staple', /does not validate/],
    [{ gatekeeperAccepted: false }, 'final-checks', /Gatekeeper/],
    [{ finalPrivacyClean: false }, 'final-checks', /final privacy scan/],
  ] as [Partial<FakeEnv['behave']>, string, RegExp][]) {
    const env = fakeEnv(behave);
    const r = runRelease(env.io, authorize(env));
    assert.equal(r.failed?.step, step, JSON.stringify(behave));
    assert.match(r.failed!.why, why);
    assert.equal(r.approval, undefined);
    assert.ok(r.blocked.length > 0 || step === 'final-checks');
    assert.equal(r.ledger.entries.at(-1)!.ok, false);
  }
});

test('pipeline: the wrong build is not signed (the application changed since it was checked), and a no-op signing is refused', () => {
  const env = fakeEnv({ signIsNoop: true });
  const r = runRelease(env.io, authorize(env));
  assert.equal(r.failed?.step, 'sign');
  assert.match(r.failed!.why, /wrong build/);
  // The application is replaced after it was checked and before it is signed: the build that was checked is not the one signed.
  const env2 = fakeEnv();
  const swapping = { ...env2.io, privacyLocal: () => { const r = env2.io.privacyLocal(); env2.files['unsigned-app'] = 'a different build'; return r; } };
  const r2 = runRelease(swapping, authorize(env2));
  assert.equal(r2.failed?.step, 'sign');
  assert.match(r2.failed!.why, /changed after it was checked/);
  assert.ok(!env2.calls.includes('signApp:developer-id'));
});

test('pipeline: an ad hoc signature in a release, or after a Developer ID one, is refused', () => {
  const env = fakeEnv();
  const r = runRelease(env.io, options(env, { identityKind: 'adhoc' }));
  assert.equal(r.failed?.step, 'sign');
  assert.match(r.failed!.why, /Developer ID, not adhoc/);
  assert.ok(!env.calls.includes('signApp:adhoc'));
  const env2 = fakeEnv();
  const o = authorize(env2, { dmgIdentityKind: 'adhoc' });
  const r2 = runRelease(env2.io, o);
  assert.equal(r2.failed?.step, 'sign-dmg');
  assert.match(r2.failed!.why, /adhoc after developer-id|no ad hoc signature after a Developer ID|Developer ID, not adhoc/);
});

test('pipeline: a disk image made from the unsigned application, or packing another, is refused', () => {
  const env = fakeEnv({ dmgPacks: 'unsigned' });
  const r = runRelease(env.io, authorize(env));
  assert.equal(r.failed?.step, 'make-dmg');
  assert.match(r.failed!.why, /other than the one that was signed/);
  assert.ok(!env.calls.includes('signDmg:developer-id'));
});

test('pipeline: a file changed after signing voids the approval', () => {
  const env = fakeEnv({ qaTampers: true });
  const r = runRelease(env.io, authorize(env));
  assert.equal(r.failed?.step, 'qa-signed');
  assert.match(r.failed!.why, /changed after it was checked/);
  const env2 = fakeEnv();
  const ok = runRelease(env2.io, authorize(env2));
  assert.ok(ok.approval);
  env2.files['notarized-dmg'] = 'edited afterwards';
  const later = approvalProblems(ok.ledger, passedRecord(), { 'unsigned-app': env2.io.digest('unsigned-app')!, 'signed-app': env2.io.digest('signed-app')!, dmg: env2.io.digest('dmg')!, 'signed-dmg': env2.io.digest('signed-dmg')!, 'notarized-dmg': env2.io.digest('notarized-dmg')! }, 'release', fakeFacts());
  assert.match(later.join('|'), /changed after it was checked/);
});

test('pipeline: a ledger entry changed or removed invalidates the approval', () => {
  const env = fakeEnv();
  const ok = runRelease(env.io, authorize(env));
  const current = Object.fromEntries((['unsigned-app', 'signed-app', 'dmg', 'signed-dmg', 'notarized-dmg'] as const).map((a) => [a, env.io.digest(a)!]));
  assert.deepEqual(approvalProblems(ok.ledger, passedRecord(), current, 'release', fakeFacts()), []);
  const edited = { ...ok.ledger, entries: ok.ledger.entries.map((e, i) => (i === 3 ? { ...e, detail: 'edited' } : e)) };
  assert.match(approvalProblems(edited, passedRecord(), current, 'release', fakeFacts()).join('|'), /changed after it was written/);
  const dropped = { ...ok.ledger, entries: ok.ledger.entries.filter((e) => e.gate !== 'stapled') };
  assert.ok(approvalProblems(dropped, passedRecord(), current, 'release', fakeFacts()).length > 0);
});

test('pipeline: notarization needs the owner\'s authorization, for this very image, and submits only that', () => {
  const env = fakeEnv();
  const none = runRelease(env.io, options(env));
  assert.equal(none.failed?.step, 'notarize');
  assert.match(none.failed!.why, /no authorization/);
  assert.ok(!env.calls.includes('notarize'));
  const env2 = fakeEnv();
  const wrong = runRelease(env2.io, options(env2, { notarizationAuthorization: grant(env2, { dmgSha256: '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0' }) }));
  assert.match(wrong.failed!.why, /different disk image/);
  assert.ok(!env2.calls.includes('notarize'));
  const env3 = fakeEnv({ submits: 'other' });
  assert.match(runRelease(env3.io, authorize(env3)).failed!.why, /not the authorized image/);
});

test('pipeline: a run without notarization evidence is not approved, and neither is one with synthetic terms or an engineering signature', () => {
  const env = fakeEnv();
  const stopped = runRelease(env.io, authorize(env, { stopAfter: 'sign-dmg' }));
  assert.equal(stopped.approval, undefined);
  assert.match(stopped.verdict, /NOT APPROVED/);
  const synth = fakeEnv({ termSource: 'synthetic', finalTermSource: 'synthetic' });
  const rs = runRelease(synth.io, authorize(synth, { termSource: 'synthetic' }));
  assert.equal(rs.approval, undefined);
  assert.match(rs.failed?.why ?? rs.verdict, /owner's own privacy terms|synthetic/);
  const eng = fakeEnv({ termSource: 'synthetic', finalTermSource: 'synthetic' });
  const re = runRelease(eng.io, authorize(eng, { mode: 'engineering', identityKind: 'adhoc', termSource: 'synthetic' }));
  assert.equal(re.approval, undefined);
  assert.match(re.verdict, /ENGINEERING RUN, NOT A RELEASE/);
});

test('pipeline: a dry run completes its ordering and is never an approval, whatever it holds', () => {
  const env = fakeEnv({ termSource: 'synthetic', finalTermSource: 'synthetic' });
  const r = runRelease(env.io, authorize(env, { mode: 'dry-run', identityKind: 'test', termSource: 'synthetic', record: passedRecord() }));
  assert.equal(r.failed, undefined, r.failed?.why);
  assert.equal(r.completed.length, 13);
  assert.equal(r.approval, undefined);
  assert.match(r.verdict, /DRY RUN RUN, NOT A RELEASE/);
  assert.equal(r.ledger.mode, 'dry-run');
  const current = Object.fromEntries((['unsigned-app', 'signed-app', 'dmg', 'signed-dmg', 'notarized-dmg'] as const).map((a) => [a, env.io.digest(a)!]));
  assert.match(approvalProblems(r.ledger, passedRecord(), current, 'release', fakeFacts()).join('|'), /ledger says dry-run|synthetic|not a Developer ID/);
});

test('pipeline: the source must be the commit named and clean', () => {
  const dirty = fakeEnv({ clean: false });
  assert.match(runRelease(dirty.io, options(dirty)).failed!.why, /not clean/);
  const other = fakeEnv({ commit: 'cd'.repeat(20) });
  assert.match(runRelease(other.io, options(other, { commit: 'ab'.repeat(20) })).failed!.why, /not the commit/);
});

test('pipeline: the ledger the run writes is chained and every entry is bound to an artifact digest', () => {
  const env = fakeEnv();
  const r = runRelease(env.io, authorize(env));
  assert.deepEqual(ledgerProblems(r.ledger), []);
  for (const e of r.ledger.entries.filter((x) => x.gate)) assert.ok(e.sha256 && e.artifact, e.step);
  let l = r.ledger;
  l = append(l, { at: 'x', step: 'extra', gate: 'identity-final', artifact: 'source', ok: true, detail: 'forged' });
  assert.match(ledgerProblems(l).join('|'), /machine cannot pass/);
});

test('release code: nothing under src/release can reach a network, upload or publish', () => {
  const dir = __dirname;
  const code = (f: string): string => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'));
  assert.ok(files.length > 8);
  // No network API, in any file.
  const network = /(\bfetch\(|from 'node:(?:https?|net|tls|dgram|http2|dns)'|require\('node:(?:https?|net|tls|dgram)'\)|XMLHttpRequest|WebSocket|axios|undici)/;
  for (const f of files) assert.ok(!network.test(code(f)), `${f} uses a network API`);
  // The names of tools that send things out appear only in the policy that refuses them.
  const outbound = /\b(curl|wget|scp|sftp|rsync|rclone|gsutil)\b|'gh'|gh release|altool/;
  for (const f of files.filter((n) => n !== 'tool-policy.ts')) assert.ok(!outbound.test(code(f)), `${f} names a tool that sends things out`);
});
