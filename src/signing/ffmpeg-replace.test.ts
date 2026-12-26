import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { MachOSlice } from '../packaging/macho-deps';
import {
  BUNDLE_ID,
  DISABLE_LIBRARY_VALIDATION,
  FFMPEG_REL,
  FRAMEWORK_REL,
  inputRefusals,
  libraryValidationProblems,
  loadedLibraryProblems,
  replaceFfmpeg,
  replacementProblems,
  resignArgProblems,
  resignArgs,
  resignOrder,
  signatureChanges,
  unsafeSigningArgs,
  type InputFacts,
  type ReplaceIo,
} from './ffmpeg-replace';
import type { FileFacts } from './verify';
import { ENVELOPE_FORMAT, componentPath, redactTeamId, teamIdDigest, type Envelope, type EnvelopeComponent } from './envelope';
import type { TestCopySigner } from './devid-test-copy';

// Replacing FFmpeg in a copy of the app (F7 Phase A): the rules, the run over a fake disk, and the command itself.

const HELPERS = ['Contents/Frameworks/Renaski Helper (GPU).app', 'Contents/Frameworks/Renaski Helper (Renderer).app', 'Contents/Frameworks/Renaski Helper.app', 'Contents/Frameworks/Renaski Helper (Plugin).app'];

test('ffmpeg replace: the re-signing goes from the inside out, ad hoc, never deep, keeping each piece', () => {
  const order = resignOrder([...HELPERS, 'Contents/Frameworks/Squirrel.framework']);
  assert.equal(order[0], FFMPEG_REL);
  assert.equal(order[1], FRAMEWORK_REL);
  assert.equal(order.at(-1), '', 'the app last');
  assert.deepEqual(order.slice(2, -1), [...HELPERS].sort(), 'every helper app, and nothing else');
  for (const rel of order) {
    const args = resignArgs(rel, `/tmp/x/${rel}`);
    assert.deepEqual(unsafeSigningArgs(args), [], rel);
    assert.ok(!args.includes('--deep'));
    assert.equal(args[args.indexOf('--sign') + 1], '-');
    if (rel !== FFMPEG_REL) assert.ok(args.includes('--preserve-metadata=identifier,entitlements,flags'), rel);
  }
  assert.deepEqual(unsafeSigningArgs(['--force', '--deep', '--sign', '-', 'a']), ['signing with --deep']);
  assert.match(unsafeSigningArgs(['--force', '--sign', 'Developer ID Application: X (ABCDE12345)', 'a']).join('|'), /not ad hoc/);
  assert.match(unsafeSigningArgs(['--force', '--sign', '-', '--keychain', 'login.keychain', 'a']).join('|'), /keychain/);
});

const input = (over: Partial<InputFacts> = {}): InputFacts => ({
  appReal: '/private/var/folders/x/T/renaski-ffmpeg-drill-1/Renaski.app',
  tempRoot: '/private/var/folders/x/T',
  linked: false,
  onMountedVolume: false,
  copyRecord: { source: '/somewhere/build/Renaski.app' },
  appSignature: { identifier: BUNDLE_ID, teamId: null, adhoc: true },
  appArch: ['x86_64'],
  expectedArch: 'x64',
  adHocCopyConfirmed: false,
  ...over,
});

test('ffmpeg replace: only a copy in the temporary folder, of this app and this architecture, is worked on', () => {
  assert.deepEqual(inputRefusals(input()), []);
  assert.match(inputRefusals(input({ linked: true })).join('|'), /is or passes through a link/);
  assert.match(inputRefusals(input({ onMountedVolume: true })).join('|'), /mounted disk image/);
  assert.match(inputRefusals(input({ appReal: '/Users/someone/build/Renaski.app' })).join('|'), /outside the temporary QA folder/);
  assert.match(inputRefusals(input({ copyRecord: null })).join('|'), /no copy record.*may be the original/);
  assert.match(inputRefusals(input({ copyRecord: { source: input().appReal } })).join('|'), /it is the original/);
  assert.match(inputRefusals(input({ appSignature: { identifier: 'io.example.other', teamId: null, adhoc: true } })).join('|'), /not io\.github\.kereneyal\.renaski/);
  assert.match(inputRefusals(input({ appArch: ['arm64'] })).join('|'), /is arm64, not x64/);
  // A copy of a Developer ID app needs the person's confirmation that it will be ad hoc from now on.
  const devId = { identifier: BUNDLE_ID, teamId: 'ABCDE12345', adhoc: false };
  assert.match(inputRefusals(input({ appSignature: devId })).join('|'), /signed by Team ABCDE12345.*--ad-hoc-copy-confirmed/);
  assert.deepEqual(inputRefusals(input({ appSignature: devId, adHocCopyConfirmed: true })), []);
});

const lib = (over: Partial<MachOSlice> = {}): MachOSlice => ({ arch: 'x86_64', installName: '@loader_path/libffmpeg.dylib', dependencies: [{ name: '@loader_path/libffmpeg.dylib', kind: 'load' }, { name: '/usr/lib/libSystem.B.dylib', kind: 'load' }], rpaths: [], ...over });

test('ffmpeg replace: the replacement must be a Mach-O library of the architecture, install name and closure of the original', () => {
  assert.deepEqual(replacementProblems([lib()], [lib()], 'x64'), []);
  assert.match(replacementProblems([lib()], null, 'x64').join('|'), /not a Mach-O file/);
  assert.match(replacementProblems([lib()], [lib({ arch: 'arm64' })], 'x64').join('|'), /no x86_64 code/);
  assert.match(replacementProblems([lib()], [lib({ installName: '/usr/local/lib/libffmpeg.dylib' })], 'x64').join('|'), /install name is \/usr\/local\/lib\/libffmpeg\.dylib/);
  assert.match(replacementProblems([lib()], [lib({ dependencies: [{ name: '/opt/homebrew/lib/libx264.dylib', kind: 'load' }] })], 'x64').join('|'), /needs \/opt\/homebrew\/lib\/libx264\.dylib/);
  assert.deepEqual(replacementProblems([lib()], [lib({ dependencies: [{ name: '/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation', kind: 'load' }] })], 'x64'), [], 'a system library is not a new dependency');
});

const facts = (p: string, over: { identifier?: string; hardened?: boolean; entitlements?: string[]; verified?: boolean } = {}): FileFacts => ({
  path: p,
  kind: p === FFMPEG_REL ? 'file' : 'bundle',
  verified: over.verified ?? true,
  info: { signed: true, identifier: over.identifier ?? (p || BUNDLE_ID), flags: 2, adhoc: true, hardenedRuntime: over.hardened ?? false, teamId: null, authorities: [], timestamp: false },
  entitlements: over.entitlements ?? [],
});

test('ffmpeg replace: a hardened piece without the library-validation exception cannot keep its entitlements with an ad hoc library', () => {
  assert.deepEqual(libraryValidationProblems([facts(''), facts(FRAMEWORK_REL)]), []);
  assert.deepEqual(libraryValidationProblems([facts('', { hardened: true, entitlements: ['com.apple.security.cs.allow-jit', DISABLE_LIBRARY_VALIDATION] })]), []);
  assert.match(libraryValidationProblems([facts('', { hardened: true, entitlements: ['com.apple.security.cs.allow-jit'] })]).join('|'), /the app runs with the hardened runtime and library validation/);
  assert.match(libraryValidationProblems([facts(HELPERS[1]!, { hardened: true, entitlements: ['com.apple.security.cs.allow-jit'] })]).join('|'), /Renderer\)\.app runs with the hardened runtime/);
  // A hardened framework or library does not enforce library validation: only the programs that load them do.
  assert.deepEqual(libraryValidationProblems([facts(FRAMEWORK_REL, { hardened: true }), facts(FFMPEG_REL, { hardened: true }), facts('', { hardened: true, entitlements: [DISABLE_LIBRARY_VALIDATION] })]), []);
});

test('ffmpeg replace: an identifier, the entitlements or the hardened runtime that change, or a piece that stops verifying, is refused', () => {
  const before = [facts(''), facts(FRAMEWORK_REL, { entitlements: ['com.apple.security.cs.allow-jit'] })];
  assert.deepEqual(signatureChanges(before, before), []);
  assert.match(signatureChanges(before, [facts('', { identifier: 'io.example.x' }), before[1]!]).join('|'), /identifier changed/);
  // The replaced library's own identifier comes from its UUID: it is reported, never held to the old one.
  assert.deepEqual(signatureChanges([facts(FFMPEG_REL, { identifier: 'libffmpeg-aaaa' })], [facts(FFMPEG_REL, { identifier: 'libffmpeg-bbbb' })]), []);
  assert.match(signatureChanges(before, [before[0]!, facts(FRAMEWORK_REL)]).join('|'), /entitlements changed/);
  assert.match(signatureChanges(before, [facts('', { hardened: true }), before[1]!]).join('|'), /hardened runtime changed/);
  assert.match(signatureChanges(before, [facts('', { verified: false }), before[1]!]).join('|'), /does not verify/);
  assert.match(signatureChanges(before, [before[0]!]).join('|'), /missing after re-signing/);
});

/** A copy on a fake disk: digests by name, the library's bytes, a backup, and failures where a test asks for them. */
const hex = (s: string, n = 64): string => [...s].reduce((h, ch) => ((h * 31 + ch.charCodeAt(0)) >>> 0), 7).toString(16).padStart(8, '0').repeat(8).slice(0, n);
const FRAMEWORK_BUNDLE = componentPath(FRAMEWORK_REL);
const FRAMEWORK_EXE = `${FRAMEWORK_BUNDLE}/Versions/A/Electron Framework`;

/** The fake copy's signing envelope: what each piece is, its signature (changing with each re-signing) and its content. */
function fakeEnvelope(state: { library: string; signed: string[] }, hardened: boolean, team: string | null = null): Envelope {
  const lib = state.library === 'LIB0' ? 'old-code' : 'new-code';
  const sig = (rel: string): string => hex(`${rel}#${state.signed.filter((s) => componentPath(s) === rel).length}`, 40);
  const piece = (path: string, kind: 'file' | 'bundle', content: string, cdhashOf = path): EnvelopeComponent => ({
    path,
    kind,
    signed: true,
    signatureType: team ? 'developer-id' : 'adhoc',
    identifier: path === '' ? BUNDLE_ID : path === FFMPEG_REL ? `libffmpeg-${lib}` : path,
    teamId: redactTeamId(team),
    teamIdSha256: teamIdDigest(team),
    flags: team ? ['runtime'] : hardened ? ['adhoc', 'runtime'] : ['adhoc', 'linker-signed'],
    hardenedRuntime: hardened || team !== null,
    entitlements: team ? (path === '' || path.endsWith('.app') ? ['com.apple.security.cs.allow-jit'] : []) : hardened && (path === '' || path.endsWith('.app')) ? ['com.apple.security.cs.allow-jit', DISABLE_LIBRARY_VALIDATION] : [],
    libraryValidation: team ? 'enforced' : hardened && (path === '' || path.endsWith('.app')) ? 'disabled-by-entitlement' : hardened ? 'enforced' : 'not-enforced',
    architectures: kind === 'file' ? ['x86_64'] : [],
    designatedRequirement: 'cdhash H"<hash>"',
    cdhash: sig(cdhashOf),
    contentDigest: hex(content),
  });
  const components = [
    piece(FFMPEG_REL, 'file', lib),
    piece(FRAMEWORK_EXE, 'file', 'framework-code', FRAMEWORK_BUNDLE),
    piece(FRAMEWORK_BUNDLE, 'bundle', `framework+${lib}`),
    ...[...HELPERS].sort().map((h) => piece(h, 'bundle', h)),
    piece('', 'bundle', `app+${lib}`),
  ];
  return {
    format: ENVELOPE_FORMAT,
    app: 'Renaski.app',
    bundleId: BUNDLE_ID,
    architectures: ['x86_64'],
    verify: { strictDeep: state.library !== 'LIB1', error: state.library === 'LIB1' ? 'a sealed resource is missing or invalid' : null },
    signingOrder: components.map((c) => c.path),
    components,
    resources: { 'Contents/Info.plist': hex('plist'), 'Contents/Resources/app/package.json': hex('pkg') },
  };
}

function fakeIo(opts: { failSignAt?: string; restoreThrows?: boolean; restoreWrong?: boolean; entitlementsAfter?: string[]; libraryStaysOld?: boolean; sealHolds?: boolean; baselineBroken?: boolean; devid?: TestCopySigner; afterTeam?: string; baselineTeam?: string; envelopeBaselineBroken?: boolean; hardened?: boolean; tamper?: (e: Envelope) => void } = {}) {
  const state = { app: 'APP0', library: 'LIB0', backedUp: false, replaced: false, signed: [] as string[], args: [] as string[][], restored: 0, envelopes: 0 };
  const io: ReplaceIo = {
    abs: (rel) => `/tmp/copy/${rel}`,
    appDigest: () => state.app,
    fileDigest: (rel) => (rel === FFMPEG_REL ? state.library : 'X'),
    replacementDigest: () => 'LIB1',
    signedReplacementDigest: () => 'LIB1-signed',
    // The code without its signature: the same for the replacement however it is signed.
    codeDigest: (rel) => (rel === FFMPEG_REL ? (state.library.startsWith('LIB1') ? 'code-1' : 'code-0') : 'code-x'),
    replacementCodeDigest: () => 'code-1',
    facts: (rel) => {
      const f = facts(rel, { entitlements: state.signed.includes(rel) && opts.entitlementsAfter ? opts.entitlementsAfter : [] });
      if (!opts.devid) return f;
      const team = state.signed.includes(rel) ? (opts.afterTeam ?? opts.devid.teamId) : (opts.baselineTeam ?? opts.devid.teamId);
      return { ...f, info: { ...f.info, adhoc: false, flags: 0x10000, hardenedRuntime: true, teamId: team, authorities: [`Developer ID Application: Test Person (${team})`, 'Developer ID Certification Authority', 'Apple Root CA'], timestamp: true } };
    },
    helpers: () => HELPERS,
    backup: () => void (state.backedUp = true),
    replaceLibrary: () => {
      state.replaced = true;
      state.library = opts.libraryStaysOld ? 'LIB0' : 'LIB1';
      state.app = 'APP-changed';
    },
    codesign: (args) => {
      const rel = args.at(-1)!.replace('/tmp/copy/', '');
      if (rel === opts.failSignAt) return { ok: false, error: 'codesign said no' };
      state.signed.push(rel);
      state.args.push(args);
      // A timestamped Developer ID signature differs every time; an ad hoc one of the same bytes does not.
      if (rel === FFMPEG_REL && state.library === 'LIB1') state.library = opts.devid ? `LIB1-devid-${state.signed.length}` : 'LIB1-signed';
      state.app = `APP-signed-${state.signed.length}`;
      return { ok: true };
    },
    // A replaced library that is not signed yet breaks the framework's seal, and so the app's.
    verifyDeep: () =>
      opts.baselineBroken && !state.replaced
        ? { ok: false, error: 'code has no resources but signature indicates they must be present' }
        : state.library === 'LIB1' && !opts.sealHolds
          ? { ok: false, error: 'a sealed resource is missing or invalid' }
          : { ok: true },
    closureProblems: () => [],
    envelope: () => {
      const e = fakeEnvelope(state, opts.hardened ?? false, opts.devid ? (state.envelopes > 0 && opts.afterTeam ? opts.afterTeam : (opts.baselineTeam ?? opts.devid.teamId)) : null);
      if (opts.envelopeBaselineBroken && state.envelopes === 0) e.verify = { strictDeep: false, error: 'a sealed resource is missing or invalid' };
      if (state.envelopes++ > 0) opts.tamper?.(e);
      return e;
    },
    restore: () => {
      state.restored++;
      if (opts.restoreThrows) throw new Error('disk full');
      state.app = opts.restoreWrong ? 'APP-wrong' : 'APP0';
      state.library = 'LIB0';
    },
  };
  return { io, state };
}

test('ffmpeg replace: a full run replaces the library, re-signs in order and reports every digest', () => {
  const { io, state } = fakeIo();
  const r = replaceFfmpeg(io, { replacement: [] });
  assert.equal(r.outcome, 'replaced', r.problems.join('|'));
  assert.deepEqual(state.signed, resignOrder(HELPERS));
  assert.equal(r.libraryBefore, 'LIB0');
  assert.equal(r.libraryAfter, 'LIB1-signed');
  assert.equal(r.replacementSigned, 'LIB1-signed');
  assert.equal(r.appBefore, 'APP0');
  assert.ok(r.appAfter && r.appAfter !== 'APP0');
  assert.equal(state.backedUp, true);
});

test('ffmpeg replace: a baseline that does not verify is refused before anything is replaced, backed up or signed', () => {
  for (const opts of [{ baselineBroken: true }, { envelopeBaselineBroken: true }]) {
    const { io, state } = fakeIo(opts);
    const r = replaceFfmpeg(io, { replacement: [] });
    assert.equal(r.outcome, 'refused', JSON.stringify(opts));
    assert.equal(r.verdict, 'FAIL');
    assert.match(r.problems.join('|'), /the baseline (envelope )?does not verify/);
    assert.equal(state.replaced, false);
    assert.equal(state.backedUp, false);
    assert.deepEqual(state.signed, []);
    assert.equal(r.envelopeBefore, null, 'a baseline that does not verify is never kept as the state before');
    assert.equal(state.app, 'APP0');
  }
  // A sound baseline still goes the whole way.
  assert.equal(replaceFfmpeg(fakeIo().io, { replacement: [] }).verdict, 'PASS');
});

test('ffmpeg replace: a failure in the middle rolls the copy back to its digest; a failed rollback says so', () => {
  const mid = fakeIo({ failSignAt: FRAMEWORK_REL });
  const r1 = replaceFfmpeg(mid.io, { replacement: [] });
  assert.equal(r1.outcome, 'rolled-back');
  assert.match(r1.problems.join('|'), /re-signing Contents\/Frameworks\/Electron Framework\.framework\/Versions\/A failed/);
  assert.equal(mid.state.app, 'APP0');
  assert.equal(mid.state.restored, 1);
  const lost = fakeIo({ entitlementsAfter: ['com.apple.security.cs.allow-jit'] });
  const r2 = replaceFfmpeg(lost.io, { replacement: [] });
  assert.equal(r2.outcome, 'rolled-back');
  assert.match(r2.problems.join('|'), /entitlements changed/);
  const stale = fakeIo({ libraryStaysOld: true });
  assert.match(replaceFfmpeg(stale.io, { replacement: [] }).problems.join('|'), /not the replacement after copying it/);
  const broken = fakeIo({ failSignAt: '', restoreThrows: true });
  const r3 = replaceFfmpeg(broken.io, { replacement: [] });
  assert.equal(r3.outcome, 'rollback-failed');
  assert.match(r3.problems.join('|'), /the rollback failed: disk full/);
  const wrong = fakeIo({ failSignAt: '', restoreWrong: true });
  assert.match(replaceFfmpeg(wrong.io, { replacement: [] }).problems.join('|'), /did not bring the copy back to its digest/);
});

test('ffmpeg replace: a bad replacement or a hardened app without the exception is refused before anything is touched', () => {
  const bad = fakeIo();
  const r = replaceFfmpeg(bad.io, { replacement: ['the replacement is not a Mach-O file'] });
  assert.equal(r.outcome, 'refused');
  assert.equal(bad.state.backedUp, false);
  assert.deepEqual(bad.state.signed, []);
  const hardened = fakeIo();
  hardened.io.facts = (rel) => facts(rel, { hardened: rel === '', entitlements: rel === '' ? ['com.apple.security.cs.allow-jit'] : [] });
  const r2 = replaceFfmpeg(hardened.io, { replacement: [] });
  assert.equal(r2.outcome, 'refused');
  assert.match(r2.problems.join('|'), /hardened runtime and library validation/);
  const same = fakeIo();
  same.io.replacementDigest = () => 'LIB0';
  assert.match(replaceFfmpeg(same.io, { replacement: [] }).problems.join('|'), /same file as the library/);
});

test('ffmpeg replace: the loaded library must be the replacement, from inside the copy that ran', () => {
  const root = '/tmp/sandbox/ro/Renaski.app';
  const at = `${root}/${FFMPEG_REL}`;
  const digest = (f: string) => (f === at ? 'NEW' : 'OLD');
  assert.deepEqual(loadedLibraryProblems([at, '/usr/lib/libSystem.B.dylib'], root, 'NEW', digest), []);
  assert.match(loadedLibraryProblems(['/usr/lib/libSystem.B.dylib'], root, 'NEW', digest).join('|'), /no process of the app has libffmpeg\.dylib mapped/);
  assert.match(loadedLibraryProblems([at], root, 'OTHER', digest).join('|'), /is NEW…, not the replacement OTHER…/);
  assert.match(loadedLibraryProblems(['/opt/elsewhere/libffmpeg.dylib'], root, 'NEW', digest).join('|'), /from outside the app copy/);
});

// --- the command itself, on a temporary folder (no app is signed here) ---------------------------------------------

const ROOT = path.resolve(__dirname, '..', '..');
const roots: string[] = [];
/** The system's temporary folders by real path, as the copy command sees them. */
const TEMP_ROOTS = [...new Set([fs.realpathSync(os.tmpdir()), fs.realpathSync('/tmp')])];
const inTemp = (p: string): boolean => TEMP_ROOTS.some((t) => p === t || p.startsWith(`${t}/`));
/** A folder that is certainly not in the temporary folder: the repository when it is not in it, else the home folder. */
const outsideTempRoot = (): string => {
  const root = fs.realpathSync(ROOT);
  if (!inTemp(root)) return root;
  const home = fs.realpathSync(os.homedir());
  assert.ok(!inTemp(home), 'no folder outside the temporary folder to test with');
  return home;
};
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', require.resolve('tsx'), path.join(ROOT, 'src', 'scripts', 'ffmpeg-replace.ts'), ...args], { encoding: 'utf8' });

test('ffmpeg replace command: an identity, a keychain, a Developer ID or a live flag is refused with exit 3 before anything is read', () => {
  for (const flag of ['--identity=Developer ID Application: X', '--keychain', '--team-id', '--developer-id', '--sign', '--upload', '--publish', '--live']) {
    const r = cli('replace', '--app', '/nonexistent', flag);
    assert.equal(r.status, 3, flag);
    assert.match(r.stderr, /Refused/);
    assert.doesNotMatch(r.stderr, /Developer ID Application: X/, 'the value is never printed');
  }
});

test('ffmpeg replace command: a link, an app outside the temporary folder, or an app with no copy record is refused', { skip: process.platform !== 'darwin' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-ffmpeg-test-'));
  roots.push(tmp);
  const fake = path.join(tmp, 'Renaski.app');
  fs.mkdirSync(path.join(fake, 'Contents', 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(fake, 'Contents', 'MacOS', 'Renaski'), 'not a program');
  const dylib = path.join(tmp, 'libffmpeg.dylib');
  fs.writeFileSync(dylib, 'not a library');
  // No copy record: it may be the original.
  const r1 = cli('replace', '--app', fake, '--replacement', dylib, '--arch', 'x64', '--ad-hoc');
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /no copy record/);
  // A link to the app.
  const link = path.join(tmp, 'Link.app');
  fs.symlinkSync(fake, link);
  assert.match(cli('replace', '--app', link, '--replacement', dylib, '--arch', 'x64', '--ad-hoc').stderr, /is or passes through a link/);
  // A replacement that is a link.
  const linkLib = path.join(tmp, 'link.dylib');
  fs.symlinkSync(dylib, linkLib);
  assert.match(cli('replace', '--app', fake, '--replacement', linkLib, '--arch', 'x64', '--ad-hoc').stderr, /not a regular file/);
  // Without --ad-hoc nothing runs.
  assert.match(cli('replace', '--app', fake, '--replacement', dylib, '--arch', 'x64').stderr, /--ad-hoc/);
  // A copy may only go to the temporary folder. The folder outside it must really be outside: a clone of the
  // repository can itself sit in the temporary folder, so the test picks the home folder then, never the policy.
  const outside = path.join(outsideTempRoot(), `renaski-not-a-temp-folder-copy-${process.pid}`);
  try {
    assert.match(cli('copy', '--from', fake, '--work', outside).stderr, /inside the temporary folder/);
    assert.equal(fs.existsSync(outside) && fs.readdirSync(outside).length > 0, false, 'nothing is copied outside the temporary folder');
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
  // A new folder inside the temporary folder is where a copy belongs: it is made, with its record.
  const inside = path.join(tmp, 'work');
  const ok = cli('copy', '--from', fake, '--work', inside);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(path.join(inside, 'Renaski.app')) && fs.existsSync(path.join(inside, 'replace-copy.json')));
  // And a copy may not land inside the app it copies, even in the temporary folder.
  assert.match(cli('copy', '--from', fake, '--work', path.join(fake, 'Contents', 'nested')).stderr, /contain each other/);
});

test('ffmpeg replace: the tool never signs deep, never takes an identity, never runs security', () => {
  for (const f of ['src/signing/ffmpeg-replace.ts', 'src/scripts/ffmpeg-replace.ts', 'src/scripts/ffmpeg-replace-qa.ts']) {
    const code = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
    assert.doesNotMatch(code, /spawnSync\(\s*'security'|execFileSync\(\s*'security'|'\/usr\/bin\/security'/, f);
    assert.doesNotMatch(code, /RENASKI_SIGN_IDENTITY|RENASKI_SIGN_TEAM_ID|LIVE_SIGNING_ENABLED/, f);
    assert.doesNotMatch(code, /'--deep',\s*'--sign'|'--sign',\s*'(?!-')/, f);
  }
});

test('ffmpeg replace: the library in the copy must be the replacement exactly as signed ad hoc', () => {
  const wrongSign = fakeIo();
  wrongSign.io.signedReplacementDigest = () => 'SOMETHING-ELSE';
  const r = replaceFfmpeg(wrongSign.io, { replacement: [] });
  assert.equal(r.outcome, 'rolled-back');
  assert.match(r.problems.join('|'), /not the replacement as signed ad hoc/);
});

test('ffmpeg replace: a library that had the hardened runtime is signed with it, so its flags stay as they were', () => {
  assert.deepEqual(resignArgs(FFMPEG_REL, '/x/lib', true), ['--force', '--sign', '-', '--options', 'runtime', '/x/lib']);
  assert.deepEqual(resignArgs(FFMPEG_REL, '/x/lib', false), ['--force', '--sign', '-', '/x/lib']);
  assert.deepEqual(unsafeSigningArgs(resignArgs(FFMPEG_REL, '/x/lib', true)), []);
  const hardened = fakeIo();
  const seen: string[][] = [];
  const sign = hardened.io.codesign;
  hardened.io.codesign = (args) => (seen.push(args), sign(args));
  let asked: boolean | null = null;
  hardened.io.signedReplacementDigest = (rt) => ((asked = rt), 'LIB1-signed');
  hardened.io.facts = (rel) => facts(rel, { hardened: true, entitlements: rel === '' || rel.endsWith('.app') ? [DISABLE_LIBRARY_VALIDATION] : [] });
  const r = replaceFfmpeg(hardened.io, { replacement: [] });
  assert.equal(r.outcome, 'replaced', r.problems.join('|'));
  assert.equal(asked, true, 'the scratch copy is signed with the same flags');
  assert.ok(seen[0]!.includes('runtime'), 'the library is signed with the hardened runtime');
});

// --- DR-F7-T2: the seal, the envelope and the verdict ---------------------------------------------------------------

test('ffmpeg replace (T2): a sound run proves the seal broke, keeps the envelope, and is a PASS', () => {
  const { io } = fakeIo({ hardened: true });
  const r = replaceFfmpeg(io, { replacement: [] });
  assert.equal(r.verdict, 'PASS', r.problems.join('|'));
  assert.equal(r.sealBrokenAfterReplacement, 'a sealed resource is missing or invalid');
  assert.ok(r.envelopeComparison?.ok);
  assert.deepEqual(r.envelopeComparison?.lostEntitlements, []);
  assert.deepEqual(r.envelopeComparison?.lostHardenedRuntime, []);
  assert.ok(r.envelopeBefore && r.envelopeAfter);
});

test('ffmpeg replace (T2): a copy that still verifies after the library was replaced fails, and is rolled back', () => {
  const { io, state } = fakeIo({ sealHolds: true });
  const r = replaceFfmpeg(io, { replacement: [] });
  assert.equal(r.verdict, 'FAIL');
  assert.equal(r.outcome, 'rolled-back');
  assert.match(r.problems.join('|'), /still verifies after the library was replaced/);
  assert.deepEqual(state.signed, [], 'nothing was re-signed');
});

test('ffmpeg replace (T2): every change the envelope does not allow fails the drill and rolls the copy back', () => {
  const run = (tamper: (e: import('./envelope').Envelope) => void, hardened = true) => {
    const f = fakeIo({ hardened, tamper });
    const r = replaceFfmpeg(f.io, { replacement: [] });
    assert.equal(r.verdict, 'FAIL');
    assert.equal(r.outcome, 'rolled-back');
    assert.equal(f.state.app, 'APP0');
    return r;
  };
  const piece = (e: import('./envelope').Envelope, p: string) => e.components.find((c) => c.path === p)!;
  // the wrong library: another file's content changed
  assert.match(run((e) => void (piece(e, FRAMEWORK_EXE).contentDigest = 'f'.repeat(64))).problems.join('|'), /Electron Framework: its content changed, and it is not in the replacement list/);
  assert.match(run((e) => void (e.resources['Contents/Info.plist'] = '0'.repeat(64))).problems.join('|'), /Info\.plist: its content changed/);
  // entitlements and the hardened runtime
  const lost = run((e) => void Object.assign(piece(e, ''), { entitlements: [], hardenedRuntime: false, flags: ['adhoc'], libraryValidation: 'not-enforced' }));
  assert.ok(lost.envelopeComparison?.lostEntitlements.some((l) => l.path === ''));
  assert.deepEqual(lost.envelopeComparison?.lostHardenedRuntime, ['']);
  // an inner signature missing; a signer that is not ad hoc
  assert.match(run((e) => void Object.assign(piece(e, HELPERS[0]!), { signed: false, signatureType: 'unsigned', cdhash: null, designatedRequirement: null, libraryValidation: 'unsigned' })).problems.join('|'), /an inner signature is missing/);
  assert.match(run((e) => void Object.assign(piece(e, ''), { signatureType: 'developer-id', teamId: 'AB********', teamIdSha256: teamIdDigest('AB12345678') })).problems.join('|'), /not ad hoc/);
  // a piece outside the re-signing list that was re-signed anyway
  assert.match(run((e) => void (piece(e, FRAMEWORK_EXE).cdhash = '1'.repeat(40))).problems.join('|'), /its signature changed, but it is not in the re-signing list/);
  // the architecture
  assert.match(run((e) => void (e.architectures = ['arm64'])).problems.join('|'), /architectures changed/);
  // an envelope that misses a field is never compared
  assert.match(run((e) => void delete (piece(e, '') as Partial<import('./envelope').EnvelopeComponent>).flags).problems.join('|'), /the envelope after: .*flags are missing/);
});

test('ffmpeg replace (T2): library validation the ad hoc library cannot meet is BLOCKED, any other refusal a FAIL', () => {
  const hardened = fakeIo();
  hardened.io.facts = (rel) => facts(rel, { hardened: rel === '', entitlements: rel === '' ? ['com.apple.security.cs.allow-jit'] : [] });
  assert.equal(replaceFfmpeg(hardened.io, { replacement: [] }).verdict, 'BLOCKED');
  const both = fakeIo();
  both.io.facts = hardened.io.facts;
  assert.equal(replaceFfmpeg(both.io, { replacement: ['the replacement is not a Mach-O file'] }).verdict, 'FAIL');
  assert.equal(replaceFfmpeg(fakeIo().io, { replacement: ['the replacement has no x86_64 code'] }).verdict, 'FAIL');
});

test('ffmpeg replace (T2): no spelling of a deep or identity signature gets through', () => {
  assert.match(unsafeSigningArgs(['--force', '--deep=yes', '--sign', '-', 'a']).join('|'), /--deep/);
  assert.match(unsafeSigningArgs(['-fs', 'Developer ID Application: X', 'a']).join('|'), /identity or keychain/);
  assert.match(unsafeSigningArgs(['--force', '--sign', '-', '--sign', 'X', 'a']).join('|'), /not ad hoc/);
  assert.match(unsafeSigningArgs(['--force', '--sign', '-', '-s', 'X', 'a']).join('|'), /identity or keychain/);
  assert.deepEqual(unsafeSigningArgs(['--force', '--sign', '-', '--options', 'runtime', 'a']), []);
});

test('ffmpeg replace command: the report and both envelopes are leak-checked before any of them is written', () => {
  const code = fs.readFileSync(path.join(ROOT, 'src', 'scripts', 'ffmpeg-replace.ts'), 'utf8');
  const at = (s: string): number => {
    const i = code.indexOf(s);
    assert.ok(i >= 0, `missing: ${s}`);
    return i;
  };
  const reportCheck = at("refuseLeaks('report', reportText, signer);\n  envelopeFile('before')");
  const envelopeCheck = at('refuseLeaks(`${which} envelope`');
  for (const write of ["envelopeFile('before');", "envelopeFile('after');", "fs.writeFileSync(out, reportText, { mode: 0o600 });\n  const cmp"]) {
    assert.ok(at(write) > reportCheck && at(write) > envelopeCheck, `${write} comes before the leak checks`);
  }
  // devid-sign: its report and envelope are checked before either is written.
  const devid = code.slice(at('function devidSignCommand'), at('function testCopySignIo'));
  assert.ok(devid.indexOf("refuseLeaks('report', reportText, signer)") < devid.indexOf('fs.writeFileSync(out, reportText'));
  assert.ok(devid.indexOf("refuseLeaks('envelope', envelopeText, signer)") < devid.indexOf('.envelope.json`, envelopeText'));
  // Every check carries the signer's own values (its SHA-1, full Team ID and name) besides the private terms.
  assert.match(code, /evidenceLeaks\(text, terms\(\), signerSecrets\(signer\)\)/);
  assert.match(code, /LeakRefusal \? LEAK_REFUSED_EXIT/);
});

// --- F7 Phase B: the Developer ID test copy (fakes only: no identity, no keychain, no codesign) ------------------------

const TEST_SIGNER: TestCopySigner = { kind: 'developer-id-test-copy', identity: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', teamId: 'QZ12345678', certificateName: 'Developer ID Application: Test Person (QZ12345678)', timestampUrl: 'http://timestamp.apple.com/ts01' };

test('ffmpeg replace, Developer ID test copy: re-signs inside out with the authorized identity and Apple timestamp, and holds the exact team', () => {
  const { io, state } = fakeIo({ devid: TEST_SIGNER });
  const r = replaceFfmpeg(io, { replacement: [] }, TEST_SIGNER);
  assert.equal(r.verdict, 'PASS', r.problems.join('|'));
  assert.deepEqual(state.signed, resignOrder(HELPERS));
  for (const args of state.args) {
    assert.equal(args[args.indexOf('--sign') + 1], TEST_SIGNER.identity);
    assert.ok(args.includes('--timestamp=http://timestamp.apple.com/ts01'));
    assert.ok(!args.some((a) => a.startsWith('--deep')));
  }
  // A timestamped signature is not reproducible: the library is held to the replacement's code, not to a signed digest.
  assert.equal(r.replacementSigned, null);
  assert.ok(r.envelopeComparison?.ok);
});

test('ffmpeg replace, Developer ID test copy: a baseline of another team, a re-signing by another team, or a team that only redacts alike is refused', () => {
  const other = replaceFfmpeg(fakeIo({ devid: TEST_SIGNER, baselineTeam: 'QZ87654321' }).io, { replacement: [] }, TEST_SIGNER);
  assert.equal(other.outcome, 'refused');
  assert.match(other.problems.join('|'), /the baseline: .* is signed by another team/);
  // QZ12345678 and QZ87654321 redact alike (QZ********): the full Team ID decides.
  const resigned = fakeIo({ devid: TEST_SIGNER, afterTeam: 'QZ87654321' });
  const r = replaceFfmpeg(resigned.io, { replacement: [] }, TEST_SIGNER);
  assert.equal(r.verdict, 'FAIL');
  assert.match(r.problems.join('|'), /after re-signing: .* is signed by another team/);
  assert.match(r.problems.join('|'), /re-signed by another signer than the expected Developer ID team/);
  assert.equal(resigned.state.app, 'APP0', 'rolled back');
});

test('ffmpeg replace, Developer ID test copy: a baseline that does not verify, lost entitlements, a lost runtime or a library of other code fail', () => {
  const broken = fakeIo({ devid: TEST_SIGNER, baselineBroken: true });
  const b = replaceFfmpeg(broken.io, { replacement: [] }, TEST_SIGNER);
  assert.equal(b.outcome, 'refused');
  assert.equal(broken.state.replaced, false);
  assert.deepEqual(broken.state.signed, []);
  const tamper = (f: (e: Envelope) => void) => replaceFfmpeg(fakeIo({ devid: TEST_SIGNER, tamper: f }).io, { replacement: [] }, TEST_SIGNER);
  const lostEnt = tamper((e) => void (e.components.find((c) => c.path === '')!.entitlements = []));
  assert.equal(lostEnt.verdict, 'FAIL');
  assert.ok(lostEnt.envelopeComparison?.lostEntitlements.some((l) => l.path === ''));
  const lostRt = tamper((e) => {
    const app = e.components.find((c) => c.path === '')!;
    app.hardenedRuntime = false;
    app.flags = [];
  });
  assert.deepEqual(lostRt.envelopeComparison?.lostHardenedRuntime, ['']);
  const wrongCode = fakeIo({ devid: TEST_SIGNER });
  wrongCode.io.replacementCodeDigest = () => 'code-other';
  assert.match(replaceFfmpeg(wrongCode.io, { replacement: [] }, TEST_SIGNER).problems.join('|'), /library's code in the copy is not the replacement's code/);
});

test('ffmpeg replace: ad hoc arguments are refused in a Developer ID run, and Developer ID arguments in an ad hoc run', () => {
  const lib = resignArgs(FFMPEG_REL, '/x', true, TEST_SIGNER);
  assert.deepEqual(resignArgProblems(lib, TEST_SIGNER), []);
  assert.ok(resignArgProblems(lib).length > 0, 'an identity in an ad hoc run');
  assert.ok(resignArgProblems(resignArgs(FFMPEG_REL, '/x', true), TEST_SIGNER).length > 0, 'ad hoc in a Developer ID run');
  assert.match(resignArgProblems([...lib.slice(0, -1), '--deep', '/x'], TEST_SIGNER).join('|'), /--deep/);
  assert.match(resignArgProblems(lib.map((a) => (a.startsWith('--timestamp') ? '--timestamp=none' : a)), TEST_SIGNER).join('|'), /timestamp/);
});
