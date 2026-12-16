// `npm run signing:selftest`
//
// Attacks the signing check (ADR 1064, P3-M1a) on a small invented app built
// here with clang, signed ad hoc with the hardened runtime in the order the plan
// gives: a sound package must pass, and each of the faults below must be named.
// A check that cannot fail is not a check; this is the proof that it can. macOS
// with the command line tools only. Local, in a throwaway folder, no network.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeFixtureApp } from '../signing/fixture';
import { signApp } from '../signing/sign';
import { verifyApp, type VerifyAppOptions } from '../signing/run';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-signing-selftest-'));
const results: { name: string; ok: boolean; detail: string }[] = [];
const expect = (name: string, ok: boolean, detail = ''): void => {
  results.push({ name, ok, detail });
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : ` — ${detail}`}\n`);
};

function sh(cmd: string, args: string[]): void {
  execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
}

function sign(app: string, entitlementsByPath: Record<string, string[]> = {}): void {
  signApp(app, { hardened: true, entitlementsFor: (rel) => entitlementsByPath[rel] });
}

function fixture(): string {
  const app = makeFixtureApp(work, 'Good.app');
  sign(app);
  return app;
}

let n = 0;
function copyOf(good: string): string {
  const dest = path.join(work, `case-${(n += 1)}`, 'T.app');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  execFileSync('ditto', [good, dest]);
  return dest;
}

function attack(name: string, mutate: (app: string) => void, expected: RegExp, options: VerifyAppOptions = { mode: 'adhoc' }, good = fixtureApp): void {
  const app = copyOf(good);
  mutate(app);
  const r = verifyApp(app, options);
  expect(`${name}: refused, and the reason is named`, r.problems.length > 0 && r.problems.some((p) => expected.test(p)), r.problems.length === 0 ? 'the check passed it' : r.problems.slice(0, 2).join(' | '));
}

if (process.platform !== 'darwin') throw new Error('the self-test runs on macOS');
const fixtureApp = fixture();

const sound = verifyApp(fixtureApp, { mode: 'adhoc' });
expect('a sound ad hoc package with the hardened runtime and the policy entitlements passes', sound.problems.length === 0, sound.problems.join(' | '));
expect('the same package passes with the right architecture named', verifyApp(fixtureApp, { mode: 'adhoc', arch: 'arm64' }).problems.length === 0 || process.arch !== 'arm64');

attack('a byte changed in a signed library', (app) => {
  const f = path.join(app, 'Contents', 'Frameworks', 'libx.dylib');
  const b = fs.readFileSync(f);
  b[b.length - 20] = (b[b.length - 20] ?? 0) ^ 0xff;
  fs.writeFileSync(f, b);
}, /does not verify/);
attack('a library whose signature was removed', (app) => sh('codesign', ['--remove-signature', path.join(app, 'Contents', 'Frameworks', 'libx.dylib')]), /not signed|does not verify/);
attack('an extra, unsigned library added', (app) => {
  const f = path.join(app, 'Contents', 'Frameworks', 'extra.dylib');
  fs.copyFileSync(path.join(app, 'Contents', 'Frameworks', 'libx.dylib'), f);
  sh('codesign', ['--remove-signature', f]);
}, /extra\.dylib.*not signed/);
attack('a library signed without the hardened runtime', (app) => sh('codesign', ['--force', '--sign', '-', path.join(app, 'Contents', 'Frameworks', 'libx.dylib')]), /hardened runtime is not enabled/);
attack('a forbidden entitlement on the program', (app) => sign(app, { 'Contents/MacOS/Renaski': ['com.apple.security.cs.allow-jit', 'com.apple.security.device.camera'], '': ['com.apple.security.cs.allow-jit', 'com.apple.security.device.camera'] }), /forbidden entitlement/);
attack('an entitlement the policy does not give a helper program', (app) => {
  fs.mkdirSync(path.join(app, 'Contents', 'Resources'), { recursive: true });
  fs.copyFileSync(path.join(app, 'Contents', 'MacOS', 'Renaski'), path.join(app, 'Contents', 'Resources', 'tool'));
  sign(app, { 'Contents/Resources/tool': ['com.apple.security.cs.allow-jit'] });
}, /not in the policy/);
attack('library validation switched off', (app) => sign(app, { 'Contents/MacOS/Renaski': ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.disable-library-validation'], '': ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.disable-library-validation'] }), /library validation off/);
attack('a dependency outside the bundle', (app) => {
  const prog = path.join(app, 'Contents', 'MacOS', 'Renaski');
  sh('install_name_tool', ['-change', '@rpath/libx.dylib', '/usr/local/lib/libx.dylib', prog]);
  sign(app);
}, /outside the bundle/);
attack('a library the program needs, gone', (app) => {
  fs.rmSync(path.join(app, 'Contents', 'Frameworks', 'libx.dylib'));
  sign(app);
}, /not found in the bundle/);
attack('a native file with a damaged header', (app) => {
  const f = path.join(app, 'Contents', 'Frameworks', 'libx.dylib');
  fs.writeFileSync(f, fs.readFileSync(f).subarray(0, 300));
}, /cannot be read|does not verify/);
attack('the wrong architecture', () => undefined, /has no x86_64 slice/, { mode: 'adhoc', arch: 'x64' });
attack('an engineering signature offered as a release', () => undefined, /ad hoc signature in a release|Developer ID/, { mode: 'release', team: 'ABCDE12345' });
attack('a release with a name tolerated', () => undefined, /nothing tolerated|--tolerate is refused/, { mode: 'release', team: 'ABCDE12345', arch: 'arm64', tolerate: ['libx.dylib'] });
attack('a release verified with the scaffold', () => undefined, /scaffold/, { mode: 'release', team: 'ABCDE12345', scaffold: true });

fs.rmSync(work, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok).length;
process.stdout.write(`\n${results.length - failed}/${results.length} checks held.\n`);
process.exit(failed === 0 ? 0 : 1);
