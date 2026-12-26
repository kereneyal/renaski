import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  DEVELOPER_ID_CA,
  TEST_COPY_FLAGS,
  maskedSigner,
  parseIdentityListing,
  phaseBForbiddenFlags,
  protectedTargetRefusals,
  resolveTestCopySigner,
  signTestCopy,
  signerSecrets,
  testCopyInputProblems,
  testCopySigningProblems,
  type CertificateFacts,
  type ListedIdentity,
  type TestCopySignIo,
} from './devid-test-copy';
import { parseCertificates } from './devid-test-copy-io';
import { ENVELOPE_FORMAT, compareEnvelopes, evidenceLeaks, redactTeamId, teamIdDigest, type Envelope, type EnvelopeComponent } from './envelope';
import { LIVE_SIGNING_ENABLED } from './live-refusal';
import type { SigningUnit } from './plan';
import { JIT } from './policy';
import type { FileFacts } from './verify';

/*
 * F7 Phase B, the Developer ID test-copy mode (src/signing/devid-test-copy.ts). Every identity, certificate and Team ID
 * here is invented, and nothing runs `codesign` with an identity or reads a keychain: the resolution, the arguments,
 * the signing run and the refusals are tested on facts and fakes.
 */

const SHA = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
const TEAM = 'QZ12345678';
const NAME = `Developer ID Application: Test Person (${TEAM})`;
const listing: ListedIdentity[] = [
  { sha1: SHA, name: NAME },
  { sha1: '1111111111111111111111111111111111111111', name: 'Apple Development: Test Person (DEVTEAM123)' },
];
const cert = (over: Partial<CertificateFacts> = {}): CertificateFacts => ({ sha1: SHA, subjectCN: NAME, subjectOU: TEAM, issuerCN: DEVELOPER_ID_CA, validNow: true, ...over });
const input = (over: Partial<{ identity: string; expectTeam: string; authorized: boolean }> = {}) => ({ identity: SHA, expectTeam: TEAM, authorized: true, ...over });
const resolve = (i = input(), l: ListedIdentity[] = listing, c: CertificateFacts[] = [cert()]) => resolveTestCopySigner(i, l, c);

test('test copy: the identity is resolved by SHA-1 to exactly one Developer ID Application identity, with the certificate\'s Team ID', () => {
  const r = resolve(input({ identity: SHA.toLowerCase() }));
  assert.deepEqual(r.problems, []);
  assert.equal(r.signer?.identity, SHA);
  assert.equal(r.signer?.teamId, TEAM);
  assert.equal(r.signer?.timestampUrl, 'http://timestamp.apple.com/ts01');
  assert.equal(maskedSigner(r.signer!), 'Developer ID test copy, identity ABCDEF…');
});

test('test copy: missing or malformed inputs, and a missing authorization, are refused before the keychain matters', () => {
  assert.match(testCopyInputProblems({ identity: undefined, expectTeam: TEAM, authorized: true }).join('|'), /--f7-test-copy-identity is missing/);
  assert.match(testCopyInputProblems({ identity: 'Developer ID Application: Test Person', expectTeam: TEAM, authorized: true }).join('|'), /not a SHA-1/);
  assert.match(testCopyInputProblems({ identity: SHA.slice(1), expectTeam: TEAM, authorized: true }).join('|'), /not a SHA-1/);
  assert.match(testCopyInputProblems({ identity: SHA, expectTeam: undefined, authorized: true }).join('|'), /--f7-expect-team is missing/);
  assert.match(testCopyInputProblems({ identity: SHA, expectTeam: 'qz12345678', authorized: true }).join('|'), /not ten capital letters/);
  assert.match(testCopyInputProblems({ identity: SHA, expectTeam: TEAM, authorized: false }).join('|'), /--f7-phase-b-authorized is missing/);
  // A refused input never reaches the listing: an empty one gives the same answer.
  assert.deepEqual(resolve(input({ authorized: false })).problems, resolve(input({ authorized: false }), [], []).problems);
});

test('test copy: an unknown, ambiguous, non-Developer-ID, unreadable, expired or foreign-issued identity is refused', () => {
  assert.match(resolve(input({ identity: '2'.repeat(40) })).problems.join('|'), /no valid code-signing identity has that SHA-1/);
  assert.match(resolve(input(), [...listing, { sha1: SHA, name: NAME }]).problems.join('|'), /ambiguous/);
  assert.match(resolve(input(), listing, [cert(), cert({ subjectOU: 'QZ87654321' })]).problems.join('|'), /certificates that differ: it is ambiguous/);
  assert.match(resolve(input({ identity: '1'.repeat(40), expectTeam: 'DEVTEAM123' })).problems.join('|'), /not a Developer ID Application identity/);
  assert.match(resolve(input(), listing, []).problems.join('|'), /could not be read: its Team ID cannot be verified/);
  assert.match(resolve(input(), listing, [cert({ issuerCN: 'Some Other CA' })]).problems.join('|'), /not issued by the Developer ID Certification Authority/);
  assert.match(resolve(input(), listing, [cert({ validNow: false })]).problems.join('|'), /not valid now/);
  assert.match(resolve(input(), listing, [cert({ subjectCN: 'Apple Development: Test Person (QZ12345678)' })]).problems.join('|'), /not a Developer ID Application certificate/);
});

test('test copy: a name mismatch or a Team ID mismatch is refused, and Team IDs that only look alike are different teams', () => {
  assert.match(resolve(input(), listing, [cert({ subjectCN: `Developer ID Application: Someone Else (${TEAM})` })]).problems.join('|'), /name does not match/);
  assert.match(resolve(input(), listing, [cert({ subjectOU: 'QZ87654321' })]).problems.join('|'), /names another team than its certificate/);
  // Same first two characters (the redacted form), same last two, same length: still another team.
  for (const wrong of ['QZ87654321', 'AB12345678', 'QZ12345670']) {
    assert.equal(redactTeamId(wrong) === redactTeamId(TEAM), wrong.startsWith('QZ'));
    assert.match(resolve(input({ expectTeam: wrong })).problems.join('|'), /not the one --f7-expect-team expects/, wrong);
  }
  // Nothing about the identity is ever in a problem.
  const all = [resolve(input({ expectTeam: 'QZ87654321' })), resolve(input(), listing, [cert({ subjectOU: 'QZ87654321' })])].flatMap((r) => r.problems).join('|');
  assert.ok(!all.includes(TEAM) && !all.includes(SHA) && !all.includes('Test Person'));
});

test('test copy: the find-identity listing is read exactly, and nothing after its count line', () => {
  const text = `  1) ${SHA} "${NAME}"\n  2) ${'1'.repeat(40)} "Apple Development: X (DEVTEAM123)"\n     2 valid identities found\n  3) ${'2'.repeat(40)} "late"\n`;
  assert.deepEqual(parseIdentityListing(text).map((l) => l.sha1), [SHA, '1'.repeat(40)]);
  assert.deepEqual(parseIdentityListing('garbage\n'), []);
});

// --- arguments ----------------------------------------------------------------------------------------------------------

const signer = resolve().signer!;

test('test copy: only the authorized identity with Apple\'s timestamp may sign; --deep, keychains, other identities and no timestamp are refused', () => {
  const ok = ['--force', '--sign', SHA, `--timestamp=${signer.timestampUrl}`, '--options', 'runtime'];
  assert.deepEqual(testCopySigningProblems(ok, signer), []);
  const bad: [string[], RegExp][] = [
    [[...ok, '--deep'], /--deep/],
    [['--force', '--deep', '--sign', SHA, `--timestamp=${signer.timestampUrl}`], /--deep/],
    [['--force', '--sign', '-', `--timestamp=${signer.timestampUrl}`], /another identity/],
    [['--force', '--sign', '2'.repeat(40), `--timestamp=${signer.timestampUrl}`], /another identity/],
    [[...ok, '--sign', '2'.repeat(40)], /another identity/],
    [[...ok, '-s', '2'.repeat(40)], /outside --sign/],
    [[...ok, '--keychain', '/k.keychain-db'], /outside --sign/],
    [['--force', '--sign', SHA, '--timestamp=none'], /timestamp/],
    [['--force', '--sign', SHA], /timestamp/],
    [['--force', '--sign', SHA, '--timestamp=http://example.com/ts'], /timestamp/],
  ];
  for (const [args, why] of bad) assert.match(testCopySigningProblems(args, signer).join('|'), why, args.join(' '));
});

// --- signing the copy ----------------------------------------------------------------------------------------------------

const UNITS: SigningUnit[] = [
  { path: 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib', kind: 'file' },
  { path: 'Contents/Frameworks/Renaski Helper (Renderer).app/Contents/MacOS/Renaski Helper (Renderer)', kind: 'file' },
  { path: 'Contents/MacOS/Renaski', kind: 'file' },
  { path: 'Contents/Frameworks/Electron Framework.framework', kind: 'bundle' },
  { path: 'Contents/Frameworks/Renaski Helper (Renderer).app', kind: 'bundle' },
  { path: '', kind: 'bundle' },
];
const programs = (p: string): boolean => p === '' || p.endsWith('.app') || p === 'Contents/MacOS/Renaski' || /Helper \(Renderer\)$/.test(p);

function fakeSignIo(opts: { alreadyDevId?: boolean; dropRuntimeOn?: string; extraEntitlementOn?: string; verifyFails?: boolean; team?: string; failAt?: string } = {}) {
  const runs: { args: string[]; rel: string; entitlements: readonly string[] }[] = [];
  const signed = new Set<string>();
  const team = opts.team ?? TEAM;
  const facts = (rel: string): FileFacts => {
    const isSigned = signed.has(rel) || opts.alreadyDevId;
    return {
      path: rel,
      kind: UNITS.find((u) => u.path === rel)?.kind ?? 'file',
      verified: true,
      info: isSigned
        ? { signed: true, identifier: rel || 'io.github.kereneyal.renaski', flags: 0x10000, adhoc: false, hardenedRuntime: rel !== opts.dropRuntimeOn, teamId: team, authorities: [`Developer ID Application: Test Person (${team})`], timestamp: true }
        : { signed: true, identifier: rel || 'io.github.kereneyal.renaski', flags: 0x20002, adhoc: true, hardenedRuntime: false, teamId: null, authorities: [], timestamp: false },
      entitlements: [],
    };
  };
  const component = (u: SigningUnit): EnvelopeComponent => ({
    path: u.path,
    kind: u.kind,
    signed: true,
    signatureType: 'developer-id',
    identifier: u.path || 'io.github.kereneyal.renaski',
    teamId: redactTeamId(team),
    teamIdSha256: teamIdDigest(team),
    flags: u.path === opts.dropRuntimeOn ? [] : ['runtime'],
    hardenedRuntime: u.path !== opts.dropRuntimeOn,
    entitlements: [...(programs(u.path) ? [JIT] : []), ...(u.path === opts.extraEntitlementOn ? ['com.apple.security.cs.disable-library-validation'] : [])].sort(),
    libraryValidation: u.path === opts.extraEntitlementOn ? 'disabled-by-entitlement' : 'enforced',
    architectures: u.kind === 'file' ? ['arm64'] : [],
    designatedRequirement: 'identifier "x" and anchor apple generic and certificate leaf[subject.OU] = <team>',
    cdhash: 'c'.repeat(40),
    contentDigest: 'd'.repeat(64),
  });
  const io: TestCopySignIo = {
    units: () => UNITS,
    run: (args, rel, entitlements) => {
      runs.push({ args, rel, entitlements });
      if (rel === opts.failAt) return { ok: false, error: 'codesign said no' };
      signed.add(rel);
      return { ok: true };
    },
    facts,
    verifyDeep: () => (opts.verifyFails ? { ok: false, error: 'a sealed resource is missing or invalid' } : { ok: true }),
    envelope: (): Envelope => ({ format: ENVELOPE_FORMAT, app: 'Renaski.app', bundleId: 'io.github.kereneyal.renaski', architectures: ['arm64'], verify: { strictDeep: !opts.verifyFails, error: opts.verifyFails ? 'refused' : null }, signingOrder: UNITS.map((u) => u.path), components: UNITS.map(component), resources: {} }),
    appDigest: () => (signed.size > 0 ? 'after' : 'before'),
  };
  return { io, runs };
}

test('test copy signing: inside out, every piece with the identity, Apple\'s timestamp, the hardened runtime and the policy\'s entitlements only', () => {
  const { io, runs } = fakeSignIo();
  const r = signTestCopy(io, signer);
  assert.equal(r.verdict, 'PASS', r.problems.join('|'));
  assert.deepEqual(runs.map((x) => x.rel), UNITS.map((u) => u.path));
  for (const x of runs) {
    assert.deepEqual(testCopySigningProblems(x.args, signer), []);
    assert.ok(x.args.includes('runtime'));
    assert.ok(!x.entitlements.includes('com.apple.security.cs.disable-library-validation'));
  }
  assert.deepEqual(runs.find((x) => x.rel === '')!.entitlements, [JIT]);
  assert.deepEqual(runs.find((x) => x.rel.endsWith('libffmpeg.dylib'))!.entitlements, []);
  assert.equal(r.signer, 'Developer ID test copy, identity ABCDEF…');
});

test('test copy signing: an already signed copy, a copy that does not verify, a lost runtime, an unexpected entitlement or another team fail', () => {
  const already = fakeSignIo({ alreadyDevId: true });
  assert.match(signTestCopy(already.io, signer).problems.join('|'), /already signed with a Developer ID/);
  assert.equal(already.runs.length, 0);
  assert.match(signTestCopy(fakeSignIo({ verifyFails: true }).io, signer).problems.join('|'), /refuses the signed copy/);
  assert.match(signTestCopy(fakeSignIo({ dropRuntimeOn: 'Contents/MacOS/Renaski' }).io, signer).problems.join('|'), /Contents\/MacOS\/Renaski has no hardened runtime/);
  const extra = signTestCopy(fakeSignIo({ extraEntitlementOn: '' }).io, signer).problems.join('|');
  assert.match(extra, /the app: the entitlements are not the policy's/);
  assert.match(extra, /library validation is disabled/);
  // A signer whose Team ID redacts like the authorized one is still another team.
  const other = signTestCopy(fakeSignIo({ team: 'QZ87654321' }).io, signer).problems.join('|');
  assert.match(other, /not signed by the expected Developer ID team/);
  assert.match(other, /is signed by another team/);
  const stopped = fakeSignIo({ failAt: 'Contents/MacOS/Renaski' });
  assert.equal(signTestCopy(stopped.io, signer).verdict, 'FAIL');
  assert.equal(stopped.runs.at(-1)!.rel, 'Contents/MacOS/Renaski', 'nothing is signed after a failure');
});

// --- the envelope compares the full Team ID ----------------------------------------------------------------------------

test('envelope: two signers whose Team IDs redact alike are different signers; the decision uses the full Team ID', () => {
  const piece = (team: string): EnvelopeComponent => ({ path: '', kind: 'bundle', signed: true, signatureType: 'developer-id', identifier: 'io.x', teamId: redactTeamId(team), teamIdSha256: teamIdDigest(team), flags: ['runtime'], hardenedRuntime: true, entitlements: [], libraryValidation: 'enforced', architectures: [], designatedRequirement: 'x', cdhash: 'a'.repeat(40), contentDigest: 'b'.repeat(64) });
  const env = (team: string, cdhash = 'a'.repeat(40)): Envelope => ({ format: ENVELOPE_FORMAT, app: 'Renaski.app', bundleId: 'io.x', architectures: [], verify: { strictDeep: true, error: null }, signingOrder: [''], components: [{ ...piece(team), cdhash }], resources: {} });
  assert.equal(redactTeamId('QZ12345678'), redactTeamId('QZ87654321'));
  // Not re-signed, and the signer is another team that looks the same once redacted: refused.
  assert.match(compareEnvelopes(env('QZ12345678'), env('QZ87654321'), { replaced: [], resigned: [], expectAdhoc: false }).problems.join('|'), /the signer changed/);
  // Re-signed, but by the look-alike team: refused against the expected team's digest.
  const want = teamIdDigest('QZ12345678')!;
  assert.match(compareEnvelopes(env('QZ12345678'), env('QZ87654321', 'f'.repeat(40)), { replaced: [], resigned: [''], expectAdhoc: false, expectTeamIdSha256: want }).problems.join('|'), /another signer than the expected Developer ID team/);
  assert.deepEqual(compareEnvelopes(env('QZ12345678'), env('QZ12345678', 'f'.repeat(40)), { replaced: [], resigned: [''], expectAdhoc: false, expectTeamIdSha256: want }).problems, []);
  assert.match(compareEnvelopes(env('QZ12345678'), env('QZ12345678'), { replaced: [], resigned: [], expectAdhoc: true, expectTeamIdSha256: want }).problems.join('|'), /both ad hoc and/);
});

// --- leaks, targets and refusals --------------------------------------------------------------------------------------

test('test copy evidence: the identity\'s SHA-1, full Team ID or certificate name anywhere in a report is refused, named by number only', () => {
  const secrets = signerSecrets(signer);
  assert.deepEqual(secrets, [SHA, TEAM, NAME]);
  assert.deepEqual(evidenceLeaks(JSON.stringify({ signer: maskedSigner(signer), teamId: redactTeamId(TEAM), teamIdSha256: teamIdDigest(TEAM) }), [], secrets), []);
  for (const [text, n] of [[`identity ${SHA.toLowerCase()}`, 1], [`"team": "x ${TEAM} y"`, 2], [`signed by Test Person`, 0]] as const) {
    const leaks = evidenceLeaks(text, [], secrets);
    if (n === 0) assert.deepEqual(leaks.filter((l) => l.startsWith('a signing identity value')), []);
    else assert.ok(leaks.includes(`a signing identity value (#${n})`), leaks.join(','));
    assert.ok(leaks.every((l) => !l.includes(SHA) && !l.includes(TEAM)));
  }
  assert.ok(evidenceLeaks(`"${NAME}"`, [], secrets).includes('a signing identity value (#3)'));
});

test('test copy targets: preserved evidence, protected work and the repository are never a target', () => {
  const repo = '/private/tmp/x/renaski';
  assert.deepEqual(protectedTargetRefusals('/private/var/folders/ab/T/renaski-ffmpeg-drill-1/Renaski.app', repo), []);
  for (const p of [
    '/private/var/folders/ab/T/Renaski-Desktop-DR-U1-Rerun-20261213T214154Z/arm64/Renaski.app',
    '/private/tmp/Renaski-DR-F7-T1T2-Drill-1/Renaski.app',
    '/private/tmp/Renaski-LGPL-Sources-1/Renaski.app',
    '/private/tmp/Renaski-QS-Production-Integration/repo/Renaski.app',
  ]) assert.match(protectedTargetRefusals(p, repo).join('|'), /preserved evidence or protected work/, p);
  assert.match(protectedTargetRefusals(`${repo}/desktop/out/Renaski.app`, repo).join('|'), /inside the repository/);
});

test('test copy: tags, attestations, GitHub releases, notarization profiles, Apple credentials and key moves are refused flags', () => {
  for (const f of ['--tag', '--tag=v1', '--attest', '--attestation', '--gh-release', '--github-release', '--keychain-profile', '--notary-profile', '--apple-id', '--app-password', '--password=x', '--p12', '--pfx', '--export-key', '--private-key']) {
    assert.deepEqual(phaseBForbiddenFlags([f]), [f.split('=')[0]], f);
  }
  assert.deepEqual(phaseBForbiddenFlags([TEST_COPY_FLAGS.identity, SHA, TEST_COPY_FLAGS.team, TEAM, TEST_COPY_FLAGS.authorized, '--app', '/x/--tag']), []);
});

// --- the command line ---------------------------------------------------------------------------------------------------

const ROOT = path.resolve(__dirname, '..', '..');
const roots: string[] = [];
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
/** Runs desktop:replace-ffmpeg with a `security` and a `codesign` on PATH that only record that they were called. */
function cli(...args: string[]): { status: number | null; stderr: string; security: boolean; codesign: boolean } {
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-devid-shim-'));
  roots.push(shim);
  for (const tool of ['security', 'codesign']) fs.writeFileSync(path.join(shim, tool), `#!/bin/sh\ntouch "${path.join(shim, `${tool}.called`)}"\nexit 1\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, ['--import', require.resolve('tsx'), path.join(ROOT, 'src', 'scripts', 'ffmpeg-replace.ts'), ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${shim}:${process.env.PATH}` } });
  return { status: r.status, stderr: r.stderr, security: fs.existsSync(path.join(shim, 'security.called')), codesign: fs.existsSync(path.join(shim, 'codesign.called')) };
}
const flags = [TEST_COPY_FLAGS.identity, SHA, TEST_COPY_FLAGS.team, TEAM, TEST_COPY_FLAGS.authorized];

test('test copy command: notarizing, stapling, uploading, publishing, releasing, tagging or attesting is refused (exit 3) even with the test-copy flags', () => {
  for (const f of ['--notarize', '--staple', '--upload', '--publish', '--release', '--distribute', '--developer-id', '--sign', '--tag', '--attest', '--github-release', '--keychain-profile', '--apple-id']) {
    for (const cmd of ['devid-sign', 'replace']) {
      const r = cli(cmd, '--app', '/nonexistent/Renaski.app', ...flags, f, 'value');
      assert.equal(r.status, 3, `${cmd} ${f}`);
      assert.ok(!r.stderr.includes(SHA) && !r.stderr.includes(TEAM), 'no value is printed');
      assert.equal(r.security || r.codesign, false, 'nothing was run');
    }
  }
});

test('test copy command: bad inputs are refused before the keychain is read or codesign runs', { skip: process.platform !== 'darwin' }, () => {
  const cases: [string[], RegExp][] = [
    [[TEST_COPY_FLAGS.team, TEAM, TEST_COPY_FLAGS.authorized], /--f7-test-copy-identity is missing/],
    [[TEST_COPY_FLAGS.identity, 'not-a-sha', TEST_COPY_FLAGS.team, TEAM, TEST_COPY_FLAGS.authorized], /not a SHA-1/],
    [[TEST_COPY_FLAGS.identity, SHA, TEST_COPY_FLAGS.authorized], /--f7-expect-team is missing/],
    [[TEST_COPY_FLAGS.identity, SHA, TEST_COPY_FLAGS.team, TEAM], /--f7-phase-b-authorized is missing/],
  ];
  for (const [args, why] of cases) {
    const r = cli('devid-sign', '--app', '/nonexistent/Renaski.app', ...args);
    assert.equal(r.status, 2);
    assert.match(r.stderr, why);
    assert.equal(r.security, false, 'the keychain was not read');
    assert.equal(r.codesign, false);
  }
  // Both modes at once is refused.
  assert.match(cli('replace', '--app', '/x', '--replacement', '/y', '--arch', 'arm64', '--ad-hoc', ...flags).stderr, /exclude each other/);
});

test('test copy command: an unknown identity is refused after reading only the public listing, and nothing is signed', { skip: process.platform !== 'darwin' }, () => {
  // The recording `security` fails, so the listing is empty: no identity, refused, codesign never runs.
  const r = cli('devid-sign', '--app', '/nonexistent/Renaski.app', ...flags);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no valid code-signing identity has that SHA-1/);
  assert.equal(r.codesign, false);
});

// --- reachability -------------------------------------------------------------------------------------------------------

const code = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('test copy: release signing stays refused by default, only the F7 commands reach the test-copy mode, and the RC signing mode shares only the identity check', () => {
  assert.equal(LIVE_SIGNING_ENABLED, false);
  const importers = spawnSync('git', ['grep', '-l', '-E', "devid-test-copy|f7-test-copy-identity|f7-phase-b-authorized", '--', 'src', 'desktop', 'scripts', '.github'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const allowed = new Set(['src/signing/devid-test-copy.ts', 'src/signing/devid-test-copy-io.ts', 'src/signing/devid-test-copy.test.ts', 'src/signing/ffmpeg-replace.ts', 'src/signing/ffmpeg-replace.test.ts', 'src/scripts/ffmpeg-replace.ts', 'src/scripts/ffmpeg-replace-qa.ts', 'src/scripts/desktop-release.ts']);
  for (const f of importers) assert.ok(allowed.has(f), `${f} reaches the Developer ID test-copy mode`);
  for (const f of ['src/scripts/desktop-sign.ts', 'src/scripts/desktop-notarize.ts', 'src/signing/sign.ts', 'src/signing/commands.ts']) {
    if (fs.existsSync(path.join(ROOT, f))) assert.doesNotMatch(code(f), /devid-test-copy|f7-test-copy/, f);
  }
  // DR-RC1: desktop:release --rc-signing resolves its identity with the same check (by SHA-1, Apple's CA, the full Team ID)
  // and takes nothing else of the test-copy mode: not its flags, its signing, its baseline or its comparisons.
  const release = code('src/scripts/desktop-release.ts');
  const imported = [...release.matchAll(/import \{([^}]*)\} from '\.\.\/signing\/devid-test-copy(?:-io)?';/g)].flatMap((m) => m[1]!.split(',').map((n) => n.trim()).filter(Boolean)).sort();
  assert.deepEqual(imported, ['readCertificates', 'readIdentityListing', 'resolveTestCopySigner', 'signerSecrets', 'testCopyInputProblems']);
  assert.doesNotMatch(release, /f7-test-copy|f7-phase-b|f7-expect-team|TEST_COPY_FLAGS|signTestCopy|testCopySigningProblems|testCopyBaselineProblems|compareResigned|phaseBForbiddenFlags/);
});

test('test copy: the keychain reader runs only find-identity and find-certificate, and nothing writes, exports or unlocks', () => {
  const io = code('src/signing/devid-test-copy-io.ts').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  const calls = [...io.matchAll(/spawnSync\('([^']+)', \['([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(calls.sort(), ['security find-certificate', 'security find-identity']);
  assert.doesNotMatch(io, /writeFile|import'|export'|unlock|delete-|set-key-partition-list|add-trusted|dump-keychain|find-generic-password|find-internet-password|\.p12|spawnSync\('codesign'/);
  // The pure module and the scripts never run security themselves.
  for (const f of ['src/signing/devid-test-copy.ts', 'src/scripts/ffmpeg-replace.ts', 'src/scripts/ffmpeg-replace-qa.ts', 'src/signing/ffmpeg-replace.ts']) {
    assert.doesNotMatch(code(f), /spawnSync\(\s*'security'|execFileSync\(\s*'security'/, f);
    assert.doesNotMatch(code(f), /RENASKI_SIGN_IDENTITY|RENASKI_SIGN_TEAM_ID|RENASKI_SIGN_KEYCHAIN/, f);
  }
});

test('test copy: certificates are read from find-certificate output by SHA-1, checked against their own fingerprint', { skip: spawnSync('openssl', ['version']).status !== 0 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-devid-cert-'));
  roots.push(dir);
  // A throwaway self-signed certificate with an invented name: no real identity, and its key is deleted with the folder.
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', `/CN=${NAME}/OU=${TEAM}/O=Test Person/C=US`], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const pem = fs.readFileSync(path.join(dir, 'c.pem'), 'utf8').trim();
  const sha = new X509Certificate(pem).fingerprint.replace(/:/g, '');
  const other = `SHA-256 hash: ${'0'.repeat(64)}\nSHA-1 hash: ${'0'.repeat(40)}\n${pem}\n`;
  const text = `${other}SHA-256 hash: ${'1'.repeat(64)}\nSHA-1 hash: ${sha}\nkeychain: "x"\n${pem}\n`;
  const facts = parseCertificates(text, sha.toLowerCase());
  assert.equal(facts.length, 1);
  assert.deepEqual({ ...facts[0], validNow: true }, { sha1: sha, subjectCN: NAME, subjectOU: TEAM, issuerCN: NAME, validNow: true });
  // Self-issued, so not by Apple's Developer ID CA: the resolution refuses it.
  assert.match(resolveTestCopySigner({ identity: sha, expectTeam: TEAM, authorized: true }, [{ sha1: sha, name: NAME }], facts).problems.join('|'), /not issued by the Developer ID Certification Authority/);
  // A hash line that does not match the certificate's own fingerprint is not believed.
  assert.deepEqual(parseCertificates(`SHA-1 hash: ${'0'.repeat(40)}\n${pem}\n`, '0'.repeat(40)), []);
  assert.equal(parseCertificates(text, sha, new Date(Date.now() + 10 * 86400_000))[0]!.validNow, false);
});
