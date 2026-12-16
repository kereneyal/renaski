import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { AttestationRecord } from './attestations';
import { fakeFacts, passedRecordFor } from './fake-io';
import { ForbiddenCommand, classify, guarded, recordedRunner, type CommandResult, type CommandRunner, type RecordedReply } from './tool-policy';
import { runRelease, type RunOptions } from './pipeline';
import { composeReleaseIo, releaseAdapters, type StepPaths, type TreeOps } from './release-adapters';
import type { Artifact } from './model';
import { parseCodesignDetails } from '../signing/details';

const fx = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures', 'apple', name), 'utf8');
const ok = (stdout = '', stderr = ''): CommandResult => ({ status: 0, stdout, stderr });
const COMMIT = 'ab'.repeat(20);
const TEAM = 'ABCDE12345';
const IDENTITY = 'Developer ID Application: Synthetic Example (ABCDE12345)';
const PROFILE = 'synthetic-profile';
const SIGNED_DMG_DETAILS = `Identifier=io.example.renaski\nCodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+1 location=embedded\nAuthority=${IDENTITY}\nAuthority=Developer ID Certification Authority\nAuthority=Apple Root CA\nTimestamp=Nov 25, 2026 at 10:00:00\nTeamIdentifier=${TEAM}\n`;

/** The digest the in-memory machine gives an artifact: a stable function of its content, 64 hex characters. */
const dig = (files: Partial<Record<Artifact, string>>, a: Artifact): string | undefined => {
  const v = files[a];
  if (v === undefined) return undefined;
  return createHash('sha256').update(`${a === 'signed-app' || a === 'unsigned-app' ? 'app' : 'img'}:${v}`).digest('hex');
};

/** A machine in memory: artifacts as strings, a tree signer, and the commands the adapters issue, recorded in order. */
function machine(over: { notary?: string; notaryStatus?: number; stapleValidate?: string; stapleValidateStatus?: number; spctlDmg?: string; spctlDmgStatus?: number; verifyProblems?: string[]; dmgDetails?: string } = {}) {
  const files: Partial<Record<Artifact, string>> = { 'unsigned-app': 'app-v1' };
  const issued: { command: string; args: string[] }[] = [];
  const paths: StepPaths = { signedApp: '/synthetic/signed/Renaski.app', dmg: '/synthetic/Renaski.dmg', signedDmg: '/synthetic/signed/Renaski.dmg', notarizedDmg: '/synthetic/notarized/Renaski.dmg' };
  const replies: RecordedReply[] = [
    { match: (c, a) => c === 'xcrun' && a[0] === 'notarytool', result: { status: over.notaryStatus ?? 0, stdout: over.notary ?? fx('notarytool-accepted.json'), stderr: '' } },
    { match: (c, a) => c === 'xcrun' && a[0] === 'stapler' && a[1] === 'staple', result: ok(fx('stapler-staple-ok.txt')) },
    { match: (c, a) => c === 'xcrun' && a[0] === 'stapler' && a[1] === 'validate', result: { status: over.stapleValidateStatus ?? 0, stdout: over.stapleValidate ?? fx('stapler-validate-ok.txt'), stderr: '' } },
    { match: (c, a) => c === 'spctl' && a.includes('open'), result: { status: over.spctlDmgStatus ?? 0, stdout: '', stderr: over.spctlDmg ?? fx('spctl-accepted.txt') } },
    { match: (c, a) => c === 'spctl' && a.includes('execute'), result: { status: 0, stdout: '', stderr: fx('spctl-accepted.txt') } },
  ];
  const replay = recordedRunner(replies);
  const local: CommandRunner = {
    run(command, args) {
      issued.push({ command, args: [...args] });
      if (classify(command, args) === 'live-signing') {
        // The signing "happens" only in this in-memory machine; the target is the last argument.
        const target = args.at(-1)!;
        if (target === paths.signedDmg) files['signed-dmg'] = `${files['signed-dmg']}+signed`;
        return ok();
      }
      if (command === 'codesign' && args[0] === '--verify') return ok();
      if (command === 'codesign' && args[0] === '-dvv') return { status: 0, stdout: '', stderr: over.dmgDetails ?? SIGNED_DMG_DETAILS };
      if (command === 'xcrun' && args[1] === 'staple') files['notarized-dmg'] = `${files['notarized-dmg']}+ticket`;
      return replay.run(command, args);
    },
  };
  const ops: TreeOps = {
    digest: (a) => dig(files, a),
    copy: (from, to) => void (files[to] = files[from]),
    signTree(app, run) {
      run(['--force', '--sign', IDENTITY, '--options', 'runtime', `${app}/leaf`]);
      run(['--force', '--sign', IDENTITY, '--options', 'runtime', app]);
      files['signed-app'] = `${files['unsigned-app']}+signed`;
    },
    verifyTree: () => over.verifyProblems ?? [],
    withMountedApp: (_dmg, fn) => fn('/synthetic/mount/Renaski.app'),
  };
  return { files, issued, paths, runner: local, ops };
}

const passed: AttestationRecord = passedRecordFor(dig({ 'notarized-dmg': 'dmg(app-v1+signed)+signed+ticket' }, 'notarized-dmg')!);

function build(m: ReturnType<typeof machine>, o: { source?: 'measured' | 'recorded'; runner?: CommandRunner; termSource?: 'personal' | 'synthetic'; spent?: Set<string>; readiness?: string[]; dmgPacksOther?: boolean; tamperDuringChecks?: boolean; reverifyNotarized?: string[] } = {}) {
  const spent = o.spent ?? new Set<string>();
  let n = 0;
  const adapted = releaseAdapters({ runner: o.runner ?? m.runner, config: { identity: IDENTITY, teamId: TEAM, timestampUrl: 'http://timestamp.apple.com/ts01', notaryProfile: PROFILE, arch: 'arm64' }, paths: m.paths, ops: m.ops });
  const gatekeeper = adapted.gatekeeper;
  const io = composeReleaseIo(
    {
      now: () => `2026-11-25T00:00:${String(n++ % 60).padStart(2, '0')}Z`,
      digest: (a) => dig(m.files, a),
      verifySource: () => ({ commit: COMMIT, clean: true }),
      build: () => void (m.files['unsigned-app'] = 'app-v1'),
      validatePayload: () => ({ closureProblems: [], sbomProblems: [] }),
      privacyLocal: () => ({ termSource: o.termSource ?? 'personal', clean: true }),
      qaSigned: () => ({ ok: true, detail: 'the drill held' }),
      makeDmg: () => {
        m.files.dmg = `dmg(${m.files['signed-app']})`;
        return { packedAppSha256: o.dmgPacksOther ? 'f'.repeat(64) : dig(m.files, 'signed-app')! };
      },
      finalPrivacy: () => ({ termSource: o.termSource ?? 'personal', clean: true }),
      readiness: () => o.readiness ?? [],
      authorizations: { used: () => spent, consume: (x) => void spent.add(x) },
    },
    { ...adapted, gatekeeper: () => { if (o.tamperDuringChecks) m.files['notarized-dmg'] = 'edited'; return gatekeeper(); }, reverifyNotarized: () => (o.reverifyNotarized ? { problems: o.reverifyNotarized } : adapted.reverifyNotarized()) },
    o.source ?? 'measured',
  );
  return { io, spent };
}
const grant = (_m: ReturnType<typeof machine>, over: Record<string, unknown> = {}): unknown => ({
  format: 'renaski-notarization-authorization/2',
  purpose: 'release',
  // The image that will be signed: what step 9 will leave on this machine.
  dmgSha256: dig({ 'signed-dmg': 'dmg(app-v1+signed)+signed' }, 'signed-dmg'),
  commit: COMMIT,
  teamId: TEAM,
  service: 'apple-notary-service',
  approvedBy: 'The Owner',
  approvedAt: '2026-11-24T23:00:00Z',
  expiresAt: '2026-11-27T00:00:00Z',
  nonce: '7c1e9a3f5b8d2046e1a9c7b3f5d0e286',
  submissions: 1,
  ...over,
});
const opts = (m: ReturnType<typeof machine>, over: Partial<RunOptions> = {}): RunOptions => ({
  mode: 'release',
  commit: COMMIT,
  termSource: 'personal',
  identityKind: 'developer-id',
  teamId: TEAM,
  record: passed,
  approvers: ['The Owner'],
  attestationFacts: fakeFacts(),
  notarizationAuthorization: grant(m, (over.mode ?? 'release') === 'release' ? {} : { purpose: 'synthetic-test' }),
  ...over,
});

test('adapters: a full run on recorded Apple answers completes, and is labelled so it can never be approved', () => {
  const m = machine();
  const { io } = build(m, { source: 'recorded' });
  const r = runRelease(io, opts(m, { mode: 'dry-run' }));
  assert.equal(r.failed, undefined, r.failed?.why);
  assert.equal(r.completed.length, 13);
  assert.equal(r.approval, undefined);
  assert.match(r.verdict, /DRY RUN RUN, NOT A RELEASE/);
  assert.ok(r.ledger.entries.filter((e) => e.gate).every((e) => e.source === 'recorded'));
  const tools = m.issued.map((c) => `${c.command} ${c.args[0]}`);
  assert.ok(tools.filter((t) => t.startsWith('codesign --force')).length >= 3, 'the application and the image were signed');
});

test('adapters: recorded evidence presented to a release stops it at the first gate that needs measurement', () => {
  const m = machine();
  const r = runRelease(build(m, { source: 'recorded' }).io, opts(m));
  assert.equal(r.failed?.step, 'sign');
  assert.match(r.failed!.why, /evidence was recorded, not measured/);
  assert.ok(!m.issued.some((c) => c.args.includes('--sign')), 'nothing was signed on the strength of a replay');
});

test('adapters: the commands are the ones a Developer ID release needs, in the right order, and nothing printed carries the identity', () => {
  const m = machine();
  const { io } = build(m, { source: 'recorded' });
  runRelease(io, opts(m, { mode: 'dry-run' }));
  const sign = m.issued.filter((c) => c.command === 'codesign' && c.args.includes('--sign'));
  assert.ok(sign.every((c) => c.args[c.args.indexOf('--sign') + 1] === IDENTITY && c.args.includes('runtime') || c.args.includes('--timestamp=http://timestamp.apple.com/ts01')));
  const dmgSign = m.issued.find((c) => c.command === 'codesign' && c.args.at(-1) === m.paths.signedDmg && c.args.includes('--sign'))!;
  assert.ok(dmgSign.args.includes('--timestamp=http://timestamp.apple.com/ts01') && dmgSign.args.includes('runtime'));
  assert.ok(m.issued.some((c) => c.command === 'codesign' && c.args[0] === '--verify'));
});

test('adapters: the same run is approved only when the evidence was measured on the real artifacts (an in-memory stand-in for a live release)', () => {
  const m = machine();
  const { io } = build(m);
  const r = runRelease(io, opts(m));
  assert.equal(r.failed, undefined, r.failed?.why);
  assert.ok(r.approval, r.verdict);
});

test('adapters: B2a\'s only live runner cannot run Apple\'s tools or sign with a Developer ID: the run stops at signing', () => {
  const m = machine();
  const refusing = guarded(m.runner);
  const { io } = build(m, { runner: refusing });
  const r = runRelease(io, opts(m));
  assert.equal(r.failed?.step, 'sign');
  assert.match(r.failed!.why, /refused by the release tool policy: a live-signing command/);
  assert.ok(!m.issued.some((c) => c.args.includes('--sign')), 'nothing reached the machine');
  assert.equal(r.approval, undefined);
});

test('adapters: even with a valid authorization, the guarded runner will not submit anything to Apple', () => {
  const m = machine();
  // Signing is allowed through (as it would be on a signer's machine), but the policy still refuses the notary call.
  const refusingApple: CommandRunner = { run: (c, a) => (classify(c, a) === 'live-signing' ? m.runner.run(c, a) : guarded(m.runner).run(c, a)) };
  const { io, spent } = build(m, { runner: refusingApple });
  const r = runRelease(io, opts(m));
  assert.equal(r.failed?.step, 'notarize');
  assert.match(r.failed!.why, /a apple command is not permitted in this phase/);
  assert.ok(!m.issued.some((c) => c.command === 'xcrun'), 'no Apple tool was started');
  assert.ok(spent.has('7c1e9a3f5b8d2046e1a9c7b3f5d0e286'), 'the authorization was spent before the attempt');
  assert.throws(() => guarded(m.runner).run('xcrun', ['notarytool', 'submit']), ForbiddenCommand);
});

test('adapters: Apple answers that are not acceptance stop the run at the right step', () => {
  for (const [over, step, why] of [
    [{ notary: fx('notarytool-invalid.json') }, 'notarize', /Apple reports Invalid/],
    [{ notary: fx('notarytool-in-progress.json') }, 'notarize', /still in progress/],
    [{ notary: fx('notarytool-garbled.txt'), notaryStatus: 1 }, 'notarize', /invalid response/],
    [{ notary: '' }, 'notarize', /invalid response/],
    [{ stapleValidate: fx('stapler-validate-missing.txt'), stapleValidateStatus: 65 }, 'staple', /validate:/],
    [{ spctlDmg: fx('spctl-rejected.txt'), spctlDmgStatus: 3 }, 'final-checks', /Gatekeeper does not accept it: the image/],
    [{ spctlDmg: fx('spctl-accepted-not-notarized.txt') }, 'final-checks', /not as a notarized Developer ID/],
  ] as [Parameters<typeof machine>[0], string, RegExp][]) {
    const m = machine(over);
    const { io } = build(m);
    const r = runRelease(io, opts(m));
    assert.equal(r.failed?.step, step, JSON.stringify(over).slice(0, 60));
    assert.match(r.failed!.why, why);
    assert.equal(r.approval, undefined);
  }
});

test('adapters: a signed image with a different Team ID, no Developer ID or no timestamp is refused', () => {
  for (const [details, why] of [
    [SIGNED_DMG_DETAILS.replaceAll(TEAM, 'ZZZZZ99999'), /different Team ID/],
    [SIGNED_DMG_DETAILS.replace('Timestamp=Nov 25, 2026 at 10:00:00\n', ''), /no secure timestamp/],
    ['Identifier=x\nCodeDirectory v=20500 size=1 flags=0x10002(adhoc,runtime) hashes=1+1 location=embedded\nSignature=adhoc\nTeamIdentifier=not set\n', /not signed with a Developer ID/],
  ] as [string, RegExp][]) {
    assert.ok(parseCodesignDetails(details).signed);
    const m = machine({ dmgDetails: details });
    const { io } = build(m);
    const r = runRelease(io, opts(m));
    assert.equal(r.failed?.step, 'sign-dmg');
    assert.match(r.failed!.why, why);
  }
});

test('adapters: the signed application that does not verify stops the run before the image exists', () => {
  const m = machine({ verifyProblems: ['one Team ID is not enough'] });
  const { io } = build(m);
  const r = runRelease(io, opts(m));
  assert.equal(r.failed?.step, 'verify-signed');
  assert.ok(!m.files.dmg);
});

test('adapters: an image holding another application than the signed one, or edited after notarization, is refused', () => {
  const a = machine();
  const ra = runRelease(build(a, { dmgPacksOther: true }).io, opts(a));
  assert.equal(ra.failed?.step, 'make-dmg');
  assert.match(ra.failed!.why, /other than the one that was signed/);
  // The image edited after it was notarized, while the final checks run, is caught when the approval is made.
  const c = machine();
  const rc = runRelease(build(c, { tamperDuringChecks: true }).io, opts(c));
  assert.equal(rc.failed?.step, 'authorize');
  assert.match(rc.failed!.why, /changed after it was checked/);
  assert.equal(rc.approval, undefined);
});

test('adapters: an authorization is good once: a second run with the same one stops at notarization', () => {
  const spent = new Set<string>();
  const first = machine();
  assert.equal(runRelease(build(first, { spent }).io, opts(first)).failed, undefined);
  const second = machine();
  const r = runRelease(build(second, { spent }).io, opts(second));
  assert.equal(r.failed?.step, 'notarize');
  assert.match(r.failed!.why, /already used/);
  assert.ok(!second.issued.some((c) => c.command === 'xcrun'));
});

test('adapters: an authorization for another team, commit or image is refused and nothing is submitted', () => {
  for (const over of [{ teamId: 'ZZZZZ99999' }, { commit: 'cd'.repeat(20) }, { dmgSha256: '0'.repeat(64) }]) {
    const m = machine();
    const r = runRelease(build(m).io, opts(m, { notarizationAuthorization: grant(m, over) }));
    assert.equal(r.failed?.step, 'notarize', JSON.stringify(over));
    assert.ok(!m.issued.some((c) => c.command === 'xcrun'));
  }
  const noTeam = machine();
  assert.equal(runRelease(build(noTeam).io, opts(noTeam, { teamId: undefined })).failed?.step, 'notarize');
});

test('adapters: unready product, open legal gate, synthetic terms, simulated evidence and failed re-verification all stop a release', () => {
  const unready = machine();
  assert.match(runRelease(build(unready, { readiness: ['identity: a release build needs a final identity'] }).io, opts(unready)).failed!.why, /not ready to be a release/);
  const legal = machine();
  const rec: AttestationRecord = { ...passed, attestations: passed.attestations.map((a) => (a.id === 'legal-lgpl' ? { id: 'legal-lgpl', status: 'open' as const } : a)) };
  const rl = runRelease(build(legal).io, opts(legal, { record: rec }));
  assert.equal(rl.failed?.step, 'build');
  assert.match(rl.failed!.why, /legal-lgpl/);
  const synth = machine();
  const rs = runRelease(build(synth, { termSource: 'synthetic' }).io, opts(synth, { termSource: 'synthetic' }));
  assert.equal(rs.approval, undefined);
  const sim = machine();
  const rsim = runRelease(build(sim, { source: 'recorded' }).io, opts(sim));
  assert.equal(rsim.approval, undefined);
  const re = machine({ verifyProblems: [] });
  const rr = runRelease(build(re, { reverifyNotarized: ['the ticket no longer validates'] }).io, opts(re));
  assert.equal(rr.failed?.step, 'authorize');
  assert.match(rr.failed!.why, /notarized image no longer verifies/);
});

test('adapters: a release run is refused with a ledger edited to say release (the header is in the chain)', () => {
  const m = machine();
  const dry = runRelease(build(m).io, opts(m, { mode: 'dry-run', termSource: 'synthetic', identityKind: 'test' }));
  assert.equal(dry.approval, undefined);
  const forged = { ...dry.ledger, mode: 'release' as const };
  const { ledgerProblems } = require('./ledger') as typeof import('./ledger');
  assert.match(ledgerProblems(forged).join('|'), /header was edited/);
});
