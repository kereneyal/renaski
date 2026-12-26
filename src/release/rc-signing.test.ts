import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fakeFacts, passedRecordFor } from './fake-io';
import { localRunner, rcSigningRunner } from './local-runner';
import type { Artifact } from './model';
import { runRelease, type RunOptions } from './pipeline';
import { RC_REFUSED, RC_SIGNING_FLAGS, RC_STOP_AFTER, rcModeProblems, rcSigningCommands } from './rc-signing';
import { composeReleaseIo, releaseAdapters, type StepPaths, type TreeOps } from './release-adapters';
import { APPLE_TIMESTAMP_ARG, ForbiddenCommand, guarded, rcSigningArgProblems, type CommandResult, type CommandRunner } from './tool-policy';
import { parseCodesignDetails } from '../signing/details';
import { evidenceLeaks } from '../signing/envelope';
import { LIVE_SIGNING_ENABLED } from '../signing/live-refusal';
import { NO_LIBRARY_VALIDATION } from '../signing/policy';
import { signingOrder } from '../signing/plan';
import { signatureProblems, type FileFacts } from '../signing/verify';

/*
 * DR-RC1: the Release Candidate signing path. Everything here runs on invented identities and in-memory machines, or
 * with fake tools on PATH that only record their calls: no test reads the real keychain, uses a Developer ID or reaches
 * Apple. The values below are invented.
 */

const SHA1 = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
const OTHER_SHA1 = '0123456789ABCDEF0123456789ABCDEF01234567';
const TEAM = 'ABCDE12345';
const NAME = `Developer ID Application: Synthetic Example (${TEAM})`;
const CONFIG = { identity: SHA1, teamId: TEAM, timestampUrl: 'http://timestamp.apple.com/ts01' };
const ok = (stdout = '', stderr = ''): CommandResult => ({ status: 0, stdout, stderr });
const sign = (identity: string, ...more: string[]): string[] => ['--force', '--sign', identity, APPLE_TIMESTAMP_ARG, '--options', 'runtime', ...more, '/synthetic/Renaski.app'];

// --- the default stays closed ---------------------------------------------------------------------------------------

test('rc signing: the default paths stay closed: live signing is off, and the local runner refuses every Developer ID signature', () => {
  assert.equal(LIVE_SIGNING_ENABLED, false);
  const r = localRunner();
  assert.throws(() => r.run('codesign', sign(SHA1)), ForbiddenCommand);
  assert.throws(() => r.run('codesign', sign(NAME)), ForbiddenCommand);
  // A guarded runner with no identity named refuses it too, before the inner runner is reached.
  let reached = 0;
  const g = guarded({ run: () => (reached++, ok()) });
  assert.throws(() => g.run('codesign', sign(SHA1)), ForbiddenCommand);
  assert.equal(reached, 0);
});

// --- the narrow exception -------------------------------------------------------------------------------------------

test('rc signing: the runner lets through exactly the authorized identity, with Apple\'s timestamp, and nothing else', () => {
  const calls: string[][] = [];
  const g = guarded({ run: (_c, a) => (calls.push([...a]), ok()) }, { signingIdentity: SHA1 });
  g.run('codesign', sign(SHA1));
  g.run('codesign', sign(SHA1, '--entitlements', '/tmp/x.plist'));
  g.run('codesign', ['--verify', '--deep', '--strict', '/synthetic/Renaski.app']);
  assert.equal(calls.length, 3);
  const refused: [string, string[]][] = [
    ['another identity', sign(OTHER_SHA1)],
    ['the identity by name', sign(NAME)],
    ['--deep', sign(SHA1, '--deep')],
    ['a keychain', sign(SHA1, '--keychain', '/x/login.keychain-db')],
    ['a keychain, joined', sign(SHA1, '--keychain=/x/login.keychain-db')],
    ['no timestamp', ['--force', '--sign', SHA1, '--options', 'runtime', '/a']],
    ['no secure timestamp', ['--force', '--sign', SHA1, '--timestamp=none', '--options', 'runtime', '/a']],
    ['another timestamp server', ['--force', '--sign', SHA1, '--timestamp=http://timestamp.example.invalid/ts', '/a']],
    ['two timestamps', sign(SHA1, APPLE_TIMESTAMP_ARG)],
    ['a second identity by -s', sign(SHA1, '-s', OTHER_SHA1)],
    ['a second identity by --sign=', sign(SHA1, `--sign=${OTHER_SHA1}`)],
    ['the identity twice', sign(SHA1, '--sign', SHA1)],
    ['a remote address', sign(SHA1, '--requirements=https://example.invalid/r')],
  ];
  for (const [why, args] of refused) assert.throws(() => g.run('codesign', args), ForbiddenCommand, why);
  assert.equal(calls.length, 3, 'nothing refused reached the inner runner');
});

test('rc signing: Apple\'s tools, the keychain tool and the network stay refused, even where the identity is authorized', () => {
  let reached = 0;
  const g = guarded({ run: () => (reached++, ok()) }, { signingIdentity: SHA1 });
  for (const [c, a] of [
    ['xcrun', ['notarytool', 'submit', 'x.dmg', '--keychain-profile', 'p', '--wait']],
    ['notarytool', ['submit', 'x.dmg']],
    ['xcrun', ['stapler', 'staple', 'x.dmg']],
    ['stapler', ['staple', 'x.dmg']],
    ['spctl', ['--assess', 'x.dmg']],
    ['altool', ['--upload-app', 'x']],
    ['security', ['find-identity', '-v', '-p', 'codesigning']],
    ['security', ['export', '-k', 'login.keychain-db', '-t', 'identities', '-f', 'pkcs12', '-o', 'x.p12']],
    ['curl', ['-T', 'x.dmg', 'https://uploads.example.invalid']],
    ['gh', ['release', 'create', 'v1', 'x.dmg']],
    ['git', ['push', 'origin', 'main']],
    ['git', ['tag', 'v1']],
    ['sh', ['-c', `codesign ${sign(SHA1).join(' ')}`]],
  ] as [string, string[]][]) assert.throws(() => g.run(c, a), ForbiddenCommand, `${c} ${a.join(' ')}`);
  assert.equal(reached, 0);
  // The runner is made for one identity, named by its SHA-1, and starts nothing it refuses.
  assert.throws(() => rcSigningRunner(NAME), /one identity, named by its SHA-1/);
  assert.throws(() => rcSigningRunner(SHA1).run('xcrun', ['notarytool', 'history']), ForbiddenCommand);
  assert.throws(() => rcSigningRunner(SHA1).run('codesign', sign(OTHER_SHA1)), ForbiddenCommand);
});

test('rc signing: the explicit mode takes no other mode beside it, and cannot be told to go past the signed image', () => {
  const base = [RC_SIGNING_FLAGS.mode, '--source', 's', '--arch', 'arm64', '--sources', 'l', '--out', 'o', RC_SIGNING_FLAGS.identity, SHA1, RC_SIGNING_FLAGS.team, TEAM, RC_SIGNING_FLAGS.authorized];
  assert.deepEqual(rcModeProblems(base), []);
  for (const extra of ['--prepare', '--engineering', '--dry-run', '--gates', '--artifact-set', '--stop-after', '--stop-after=notarize', '--prepared']) assert.equal(rcModeProblems([...base, extra]).length, 1, extra);
  assert.equal(rcModeProblems([...base, RC_SIGNING_FLAGS.mode]).length, 1);
  assert.equal(RC_STOP_AFTER, 'sign-dmg');
  for (const f of Object.values(RC_SIGNING_FLAGS)) assert.doesNotMatch(f, /sign-|release|developer|notar|staple|upload|publish|execute|live/, `${f} must not look like a live request`);
});

// --- the commands ----------------------------------------------------------------------------------------------------

const UNITS = signingOrder(
  [
    'Contents/MacOS/Renaski',
    'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
    'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib',
    'Contents/Frameworks/Renaski Helper (Renderer).app/Contents/MacOS/Renaski Helper (Renderer)',
    'Contents/Frameworks/Renaski Helper (Plugin).app/Contents/MacOS/Renaski Helper (Plugin)',
    'Contents/Resources/app/node_modules/@embedded-postgres/darwin-arm64/native/bin/postgres',
    'Contents/Resources/app/node_modules/@embedded-postgres/darwin-arm64/native/lib/libiconv.2.dylib',
  ],
  ['Contents/Frameworks/Electron Framework.framework', 'Contents/Frameworks/Renaski Helper (Renderer).app', 'Contents/Frameworks/Renaski Helper (Plugin).app'],
);

test('rc signing: the tree is signed inside out, every piece with the identity, the hardened runtime, Apple\'s timestamp and the policy\'s entitlements', () => {
  const commands = rcSigningCommands(UNITS, CONFIG);
  assert.equal(commands.length, UNITS.length);
  // Inside out: every file before every bundle, deeper first, the app last.
  assert.equal(commands.at(-1)!.path, '');
  const firstBundle = commands.findIndex((c) => UNITS.find((u) => u.path === c.path)!.kind === 'bundle');
  assert.ok(commands.slice(0, firstBundle).every((c) => UNITS.find((u) => u.path === c.path)!.kind === 'file'));
  const lib = commands.findIndex((c) => c.path.endsWith('libffmpeg.dylib'));
  const framework = commands.findIndex((c) => c.path === 'Contents/Frameworks/Electron Framework.framework');
  assert.ok(lib < framework, 'the library before its framework');
  for (const c of commands) {
    assert.deepEqual(rcSigningArgProblems('codesign', c.args, SHA1), [], c.path);
    assert.deepEqual(c.args, ['--force', '--sign', SHA1, APPLE_TIMESTAMP_ARG, '--options', 'runtime'], c.path);
    assert.ok(!c.entitlements.includes(NO_LIBRARY_VALIDATION), `${c.path}: library validation stays on in a release`);
  }
  const ent = (p: string): string[] => commands.find((c) => c.path === p)!.entitlements;
  assert.deepEqual(ent(''), ['com.apple.security.cs.allow-jit']);
  assert.deepEqual(ent('Contents/MacOS/Renaski'), ['com.apple.security.cs.allow-jit']);
  assert.deepEqual(ent('Contents/Frameworks/Renaski Helper (Renderer).app'), ['com.apple.security.cs.allow-jit']);
  assert.deepEqual(ent('Contents/Frameworks/Renaski Helper (Plugin).app'), []);
  assert.deepEqual(ent('Contents/Frameworks/Electron Framework.framework'), []);
  assert.deepEqual(ent('Contents/Resources/app/node_modules/@embedded-postgres/darwin-arm64/native/bin/postgres'), []);
  // A command the runner would refuse is refused before the first signature.
  assert.throws(() => rcSigningCommands(UNITS, { ...CONFIG, timestampUrl: 'https://timestamp.apple.com/ts01' }), /secure timestamp/);
  assert.throws(() => rcSigningCommands(UNITS, { ...CONFIG, keychain: '/x/login.keychain-db' }), /keychain/);
});

// --- the run, in memory ---------------------------------------------------------------------------------------------

const DETAILS = (team = TEAM, name = NAME): string =>
  `Identifier=io.example.renaski\nCodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+1 location=embedded\nAuthority=${name}\nAuthority=Developer ID Certification Authority\nAuthority=Apple Root CA\nTimestamp=Dec 15, 2026 at 10:00:00\nTeamIdentifier=${team}\n`;

function machine(over: { dmgTeam?: string; verifyProblems?: string[]; packsOther?: boolean } = {}) {
  const files: Partial<Record<Artifact, string>> = {};
  const issued: { command: string; args: string[] }[] = [];
  const paths: StepPaths = { signedApp: '/synthetic/signed/Renaski.app', dmg: '/synthetic/Renaski.dmg', signedDmg: '/synthetic/signed-dmg/Renaski.dmg', notarizedDmg: '/synthetic/never' };
  const inner: CommandRunner = {
    run(command, args) {
      issued.push({ command, args: [...args] });
      if (command === 'codesign' && args.includes('--sign') && args.at(-1) === paths.signedDmg) files['signed-dmg'] = `${files['signed-dmg']}+signed`;
      if (command === 'codesign' && args[0] === '-dvv') return ok('', DETAILS(over.dmgTeam));
      return ok();
    },
  };
  const dig = (a: Artifact): string | undefined => (files[a] === undefined ? undefined : createHash('sha256').update(`${a.includes('app') ? 'app' : 'img'}:${files[a]}`).digest('hex'));
  const ops: TreeOps = {
    digest: dig,
    copy: (from, to) => void (files[to] = files[from]),
    signTree(app, run) {
      for (const c of rcSigningCommands(UNITS, CONFIG)) run([...c.args, c.path === '' ? app : `${app}/${c.path}`]);
      files['signed-app'] = `${files['unsigned-app']}+signed`;
    },
    verifyTree: () => over.verifyProblems ?? [],
    withMountedApp: (_d, fn) => fn('/synthetic/mount/Renaski.app'),
  };
  const adapted = releaseAdapters({ runner: guarded(inner, { signingIdentity: SHA1 }), config: { ...CONFIG, notaryProfile: '', arch: 'arm64' }, paths, ops });
  let n = 0;
  const io = composeReleaseIo(
    {
      now: () => `2026-12-15T00:00:${String(n++ % 60).padStart(2, '0')}Z`,
      digest: dig,
      verifySource: () => ({ commit: 'ab'.repeat(20), clean: true }),
      build: () => void (files['unsigned-app'] = 'app-v1'),
      validatePayload: () => ({ closureProblems: [], sbomProblems: [] }),
      privacyLocal: () => ({ termSource: 'personal', clean: true }),
      qaSigned: () => ({ ok: true, detail: 'the drill held' }),
      makeDmg: () => {
        files.dmg = `dmg(${files['signed-app']})`;
        return { packedAppSha256: over.packsOther ? 'f'.repeat(64) : dig('signed-app')! };
      },
      finalPrivacy: RC_REFUSED.finalPrivacy,
      readiness: () => [],
      authorizations: { used: () => new Set(), consume: () => assert.fail('nothing is ever authorized in an RC signing run') },
    },
    { ...adapted, ...RC_REFUSED },
    'measured',
  );
  return { io, issued, files };
}

const OPTIONS: RunOptions = { mode: 'release', commit: 'ab'.repeat(20), termSource: 'personal', identityKind: 'developer-id', teamId: TEAM, record: passedRecordFor('0'.repeat(64)), attestationFacts: fakeFacts(), stopAfter: RC_STOP_AFTER };

test('rc signing: a release-mode run signs, verifies, drills, images and signs the image, then stops before Apple', () => {
  const m = machine();
  const r = runRelease(m.io, OPTIONS);
  assert.equal(r.failed, undefined, r.failed?.why);
  assert.deepEqual(r.completed, ['verify-source', 'build', 'validate-payload', 'privacy-local', 'sign', 'verify-signed', 'qa-signed', 'make-dmg', 'sign-dmg']);
  assert.equal(r.approval, undefined);
  assert.match(r.verdict, /NOT APPROVED/);
  // Every signature was the authorized identity's, the image's included; nothing of Apple's was started.
  const signs = m.issued.filter((c) => c.args.includes('--sign'));
  assert.equal(signs.length, UNITS.length + 1);
  assert.ok(signs.every((c) => rcSigningArgProblems('codesign', c.args, SHA1).length === 0));
  assert.ok(!m.issued.some((c) => ['xcrun', 'notarytool', 'stapler', 'spctl', 'security'].includes(c.command)));
  // The image is bound to the signed application in the ledger: the step-8 entry names its digest.
  const made = r.ledger.entries.find((e) => e.gate === 'dmg-from-signed-app')!;
  const signedApp = r.ledger.entries.find((e) => e.step === 'sign')!;
  assert.ok(made.detail.includes(signedApp.sha256!.slice(0, 12)));
  assert.ok(r.ledger.entries.some((e) => e.gate === 'dmg-signed' && e.identity === 'developer-id'));
  // Nothing in the ledger carries the identity, the Team ID or the holder's name.
  assert.deepEqual(evidenceLeaks(JSON.stringify(r.ledger), [], [SHA1, TEAM, NAME]), []);
});

test('rc signing: an image holding another application, a tree that does not verify, or an image of another team is refused', () => {
  const other = runRelease(machine({ packsOther: true }).io, OPTIONS);
  assert.equal(other.failed?.step, 'make-dmg');
  assert.match(other.failed!.why, /other than the one that was signed/);
  const unverified = machine({ verifyProblems: ['Contents/MacOS/Renaski: no secure timestamp'] });
  const v = runRelease(unverified.io, OPTIONS);
  assert.equal(v.failed?.step, 'verify-signed');
  assert.equal(unverified.files.dmg, undefined, 'no image is made from an application that does not verify');
  const team = runRelease(machine({ dmgTeam: 'ZZZZZ99999' }).io, OPTIONS);
  assert.equal(team.failed?.step, 'sign-dmg');
  assert.match(team.failed!.why, /different Team ID/);
});

test('rc signing: past the signed image nothing reaches Apple: no authorization exists, the adapters refuse, and the runner refuses', () => {
  // Were the stop removed, step 10 has no authorization and stops before any submission.
  const m = machine();
  const r = runRelease(m.io, { ...OPTIONS, stopAfter: undefined });
  assert.equal(r.failed?.step, 'notarize');
  assert.ok(!m.issued.some((c) => c.command === 'xcrun'));
  // The Apple steps themselves are refusals in this mode.
  assert.throws(() => RC_REFUSED.notarize('0'.repeat(64)), /never contacts Apple/);
  assert.throws(() => RC_REFUSED.staple(), /never contacts Apple/);
  assert.throws(() => RC_REFUSED.gatekeeper(), /never contacts Apple/);
  assert.deepEqual(RC_REFUSED.reverifySigned().problems.length, 1);
});

// --- verification of what was signed --------------------------------------------------------------------------------

test('rc signing: the release verification accepts one Developer ID team with timestamps and the runtime, and refuses an ad hoc or foreign piece', () => {
  const facts = (p: string, details: string, entitlements: string[] = []): FileFacts => ({ path: p, kind: p === '' ? 'bundle' : 'file', verified: true, info: parseCodesignDetails(details), entitlements });
  const good = [facts('Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib', DETAILS()), facts('', DETAILS(), ['com.apple.security.cs.allow-jit'])];
  assert.deepEqual(signatureProblems(good, { mode: 'release', team: TEAM }), []);
  const adhoc = 'Identifier=x\nCodeDirectory v=20500 size=1 flags=0x10002(adhoc,runtime) hashes=1+1 location=embedded\nSignature=adhoc\nTeamIdentifier=not set\n';
  assert.match(signatureProblems([good[0]!, facts('', adhoc)], { mode: 'release', team: TEAM }).join('|'), /ad hoc signature in a release/);
  assert.match(signatureProblems([facts('a', DETAILS('ZZZZZ99999', 'Developer ID Application: Other (ZZZZZ99999)')), good[1]!], { mode: 'release', team: TEAM }).join('|'), /more than one Team ID/);
  assert.match(signatureProblems([facts('', DETAILS(), [NO_LIBRARY_VALIDATION])], { mode: 'release', team: TEAM }).join('|'), /switches library validation off/);
});

// --- the command line ------------------------------------------------------------------------------------------------

const TSX = require.resolve('tsx');
const ROOT = path.resolve(__dirname, '..', '..');

function fakeTools(): { root: string; bin: string; log: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-rc-signing-'));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'calls.log');
  fs.mkdirSync(bin);
  for (const tool of ['codesign', 'security', 'xcrun', 'notarytool', 'stapler', 'spctl', 'curl', 'gh']) {
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${log}"\nexit 0\n`);
    fs.chmodSync(path.join(bin, tool), 0o755);
  }
  return { root, bin, log };
}
const release = (args: string[], bin: string) =>
  spawnSync(process.execPath, ['--import', TSX, path.join(ROOT, 'src', 'scripts', 'desktop-release.ts'), ...args], { cwd: ROOT, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: os.tmpdir() } });

test('rc signing: without every explicit input the command refuses before the keychain is read, and live flags beside it are still refused', { skip: process.platform !== 'darwin' && 'RC signing runs on macOS only' }, () => {
  const t = fakeTools();
  try {
    const out = path.join(t.root, 'out');
    const base = [RC_SIGNING_FLAGS.mode, '--source', ROOT, '--arch', 'arm64', '--sources', t.root, '--out', out];
    const cases: [string, string[], number, RegExp][] = [
      ['no inputs', base, 2, /--rc-owner-authorized is missing/],
      ['no authorization', [...base, RC_SIGNING_FLAGS.identity, SHA1, RC_SIGNING_FLAGS.team, TEAM], 2, /--rc-owner-authorized is missing/],
      ['no identity', [...base, RC_SIGNING_FLAGS.team, TEAM, RC_SIGNING_FLAGS.authorized], 2, /--rc-identity is missing/],
      ['an identity by name', [...base, RC_SIGNING_FLAGS.identity, 'Synthetic', RC_SIGNING_FLAGS.team, TEAM, RC_SIGNING_FLAGS.authorized], 2, /is not a SHA-1/],
      ['no team', [...base, RC_SIGNING_FLAGS.identity, SHA1, RC_SIGNING_FLAGS.authorized], 2, /--rc-expect-team is missing/],
      ['another mode beside it', [...base, '--prepare'], 2, /--prepare is not taken/],
      ['a stop past the image', [...base, '--stop-after', 'notarize'], 2, /--stop-after is not taken/],
      ['notarize beside it', [...base, '--notarize'], 3, /Refused: --notarize/],
      ['staple beside it', [...base, '--staple'], 3, /Refused: --staple/],
      ['upload beside it', [...base, '--upload'], 3, /Refused: --upload/],
      ['publish beside it', [...base, '--publish'], 3, /Refused: --publish/],
    ];
    for (const [why, args, status, message] of cases) {
      const r = release(args, t.bin);
      assert.equal(r.status, status, `${why}: exit ${r.status}\n${r.stderr}`);
      assert.match(r.stderr, message, why);
      assert.equal(fs.existsSync(t.log), false, `${why}: a tool was started (${fs.existsSync(t.log) ? fs.readFileSync(t.log, 'utf8') : ''})`);
      assert.equal(fs.existsSync(out), false, `${why}: something was written`);
      assert.equal(`${r.stdout}${r.stderr}`.includes(SHA1), false, `${why}: the identity was printed`);
    }
  } finally {
    fs.rmSync(t.root, { recursive: true, force: true });
  }
});
