import assert from 'node:assert/strict';
import { UNSIGNED_MEMORY, allowedFor as allowedForPath } from './policy';
import { test } from 'node:test';
import { closureProblems } from './closure';
import { parseCodesignDetails, parseEntitlements } from './details';
import { allowedFor, entitlementProblems, FORBIDDEN_ALWAYS, NO_LIBRARY_VALIDATION } from './policy';
import { isBundleFolder, orderProblems, signingOrder } from './plan';
import { signatureProblems, type FileFacts } from './verify';
import type { MachOSlice } from '../packaging/macho-deps';

const ADHOC = `Identifier=test.fixture
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=301 flags=0x10002(adhoc,runtime) hashes=3+3 location=embedded
Signature=adhoc
TeamIdentifier=not set
`;
const RELEASE = `Identifier=io.example.renaski
CodeDirectory v=20500 size=301 flags=0x10000(runtime) hashes=3+3 location=embedded
Authority=Developer ID Application: Example Person (ABCDE12345)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=Nov 24, 2026 at 10:00:00
TeamIdentifier=ABCDE12345
`;

test('codesign details: an ad hoc runtime signature, a Developer ID one and an unsigned file are told apart', () => {
  const a = parseCodesignDetails(ADHOC);
  assert.deepEqual([a.signed, a.adhoc, a.hardenedRuntime, a.teamId, a.timestamp], [true, true, true, null, false]);
  const r = parseCodesignDetails(RELEASE);
  assert.deepEqual([r.signed, r.adhoc, r.hardenedRuntime, r.teamId, r.timestamp], [true, false, true, 'ABCDE12345', true]);
  assert.equal(r.authorities[0], 'Developer ID Application: Example Person (ABCDE12345)');
  assert.equal(parseCodesignDetails('x: code object is not signed at all').signed, false);
  assert.equal(parseCodesignDetails('garbage').signed, false);
});

test('entitlements: only keys granted true count, and a non-boolean value is still listed', () => {
  const plist = '<plist><dict><key>com.apple.security.cs.allow-jit</key><true/><key>a.b</key><false/><key>c.d</key><string>x</string></dict></plist>';
  assert.deepEqual(parseEntitlements(plist), ['a.b'].filter(() => false).concat(['c.d', 'com.apple.security.cs.allow-jit']).sort());
  assert.deepEqual(parseEntitlements(''), []);
});

test('entitlements: the DER dump newer codesign prints is read like the XML', () => {
  const dump = '[Dict]\n\t[Key] com.apple.security.cs.allow-jit\n\t[Value]\n\t\t[Bool] true\n\t[Key] a.b\n\t[Value]\n\t\t[Bool] false\n';
  assert.deepEqual(parseEntitlements(dump), ['com.apple.security.cs.allow-jit']);
});

test('policy: the main program and the renderer and GPU helpers may JIT, nothing else may, and the scaffold is explicit', () => {
  assert.deepEqual(allowedFor('Contents/MacOS/Renaski'), ['com.apple.security.cs.allow-jit']);
  assert.deepEqual(allowedFor(''), ['com.apple.security.cs.allow-jit']);
  assert.deepEqual(allowedFor('Contents/Frameworks/Renaski Helper (GPU).app/Contents/MacOS/Renaski Helper (GPU)'), ['com.apple.security.cs.allow-jit']);
  assert.deepEqual(allowedFor('Contents/Resources/app/node_modules/@embedded-postgres/darwin-arm64/native/bin/postgres'), []);
  assert.deepEqual(allowedFor('Contents/Frameworks/Renaski Helper (Plugin).app/Contents/MacOS/Renaski Helper (Plugin)'), []);
  assert.deepEqual(allowedFor('x', { scaffold: true }), [NO_LIBRARY_VALIDATION]);
});

test('policy: an entitlement outside the policy, a forbidden one and the library-validation switch are problems', () => {
  const pg = 'Contents/Resources/app/node_modules/@embedded-postgres/darwin-arm64/native/bin/postgres';
  assert.deepEqual(entitlementProblems(pg, []), []);
  assert.equal(entitlementProblems(pg, ['com.apple.security.cs.allow-jit']).length, 1);
  assert.match(entitlementProblems('Contents/MacOS/Renaski', [FORBIDDEN_ALWAYS[0]!])[0]!, /forbidden/);
  assert.match(entitlementProblems('Contents/MacOS/Renaski', [NO_LIBRARY_VALIDATION])[0]!, /library validation off/);
  assert.deepEqual(entitlementProblems('Contents/MacOS/Renaski', [NO_LIBRARY_VALIDATION], { scaffold: true }), []);
});

test('signing order: files before the bundles around them, deepest first, the app last, the same every time', () => {
  const files = ['Contents/MacOS/Renaski', 'Contents/Frameworks/E.framework/Versions/A/E', 'Contents/Frameworks/H.app/Contents/MacOS/H', 'Contents/Resources/app/lib/x.dylib'];
  const bundles = ['Contents/Frameworks/E.framework', 'Contents/Frameworks/H.app'];
  const a = signingOrder(files, bundles);
  const b = signingOrder([...files].reverse(), [...bundles].reverse());
  assert.deepEqual(a, b);
  assert.deepEqual(a.at(-1), { path: '', kind: 'bundle' });
  assert.deepEqual(orderProblems(a), []);
  assert.ok(orderProblems([{ path: '', kind: 'bundle' }, { path: 'Contents/MacOS/Renaski', kind: 'file' }]).length > 0);
  assert.equal(isBundleFolder('Renaski Helper.app'), true);
  assert.equal(isBundleFolder('native'), false);
});

const slice = (deps: string[], rpaths: string[], installName: string | null = null): MachOSlice => ({ arch: 'arm64', installName, dependencies: deps.map((name) => ({ name, kind: 'load' as const })), rpaths });

test('closure: a dependency must be in the bundle through the run paths, or in a system folder; nothing else', () => {
  const have = new Set(['Contents/Resources/app/native/lib/libz.1.dylib', 'Contents/Frameworks/E.framework/Versions/A/E']);
  const exists = (p: string) => have.has(p);
  const ok: [string, MachOSlice][] = [
    ['Contents/Resources/app/native/bin/postgres', slice(['@rpath/libz.1.dylib', '/usr/lib/libSystem.B.dylib', '/System/Library/Frameworks/LDAP.framework/LDAP'], ['@loader_path/../lib'])],
    ['Contents/Frameworks/H.app/Contents/MacOS/H', slice(['@executable_path/../../../E.framework/Versions/A/E'], [])],
  ];
  assert.deepEqual(closureProblems(ok.map(([path, s]) => ({ path, slices: [s] })), { exists }), []);
  const bad = closureProblems([
    { path: 'Contents/Resources/app/native/bin/a', slices: [slice(['/usr/local/lib/libfoo.dylib'], [])] },
    { path: 'Contents/Resources/app/native/bin/b', slices: [slice(['@rpath/libgone.1.dylib'], ['@loader_path/../lib'])] },
    { path: 'Contents/Resources/app/native/bin/c', slices: [slice(['/opt/homebrew/lib/libx.dylib'], [])] },
  ], { exists });
  assert.equal(bad.length, 3);
  assert.deepEqual(closureProblems([{ path: 'Contents/Resources/app/native/bin/b', slices: [slice(['@rpath/libgone.1.dylib'], ['@loader_path/../lib'])] }], { exists, tolerated: new Set(['libgone.1.dylib']) }), []);
});

const ok = (path: string, kind: 'file' | 'bundle', text: string, ent: string[] = []): FileFacts => ({ path, kind, verified: true, info: parseCodesignDetails(text), entitlements: ent });

test('verify (engineering): a sound ad hoc package passes, and every kind of fault is named', () => {
  const sound = [ok('Contents/Resources/x.dylib', 'file', ADHOC), ok('Contents/MacOS/Renaski', 'file', ADHOC, ['com.apple.security.cs.allow-jit']), ok('', 'bundle', ADHOC)];
  assert.deepEqual(signatureProblems(sound, { mode: 'adhoc' }), []);
  const broken = signatureProblems([{ ...sound[0]!, verified: false, verifyError: 'a sealed resource is missing' }], { mode: 'adhoc' });
  assert.match(broken[0]!, /does not verify/);
  assert.match(signatureProblems([ok('a.dylib', 'file', 'code object is not signed at all')], { mode: 'adhoc' }).join(' '), /not signed/);
  assert.match(signatureProblems([ok('a.dylib', 'file', ADHOC.replace('0x10002(adhoc,runtime)', '0x2(adhoc)'))], { mode: 'adhoc' }).join(' '), /hardened runtime is not enabled/);
  assert.match(signatureProblems([ok('Contents/Resources/x.dylib', 'file', ADHOC, ['com.apple.security.cs.allow-jit'])], { mode: 'adhoc' }).join(' '), /not in the policy/);
});

test('verify (release): ad hoc, a missing Team ID, mixed Team IDs, no timestamp and the scaffold all fail; one Developer ID team passes', () => {
  const good = [ok('a.dylib', 'file', RELEASE), ok('', 'bundle', RELEASE)];
  assert.deepEqual(signatureProblems(good, { mode: 'release', team: 'ABCDE12345' }), []);
  assert.match(signatureProblems([ok('a', 'file', ADHOC)], { mode: 'release', team: 'ABCDE12345' }).join(' '), /ad hoc signature in a release/);
  assert.match(signatureProblems([ok('a', 'file', RELEASE.replace('ABCDE12345\n', 'not set\n'))], { mode: 'release', team: 'ABCDE12345' }).join(' '), /no Team ID/);
  assert.match(signatureProblems([ok('a', 'file', RELEASE), ok('b', 'file', RELEASE.replaceAll('ABCDE12345', 'ZZZZZ99999'))], { mode: 'release', team: 'ABCDE12345' }).join(' '), /more than one Team ID/);
  assert.match(signatureProblems([ok('a', 'file', RELEASE.replace('Timestamp=Nov 24, 2026 at 10:00:00\n', ''))], { mode: 'release', team: 'ABCDE12345' }).join(' '), /no secure timestamp/);
  assert.match(signatureProblems(good, { mode: 'release', team: 'ABCDE12345', scaffold: true }).join(' '), /scaffold/);
  assert.match(signatureProblems(good, { mode: 'release' }).join(' '), /explicit Team ID/);
});

test('closure: a framework finds its sibling through the main program\'s run paths, a helper library does not', () => {
  const exists = (rel: string): boolean => rel === 'Contents/Frameworks/Mantle.framework/Mantle';
  const main = { path: 'Contents/MacOS/Renaski', slices: [slice([], ['@executable_path/../Frameworks'])] };
  const dep = (p: string) => ({ path: p, slices: [slice(['@rpath/Mantle.framework/Mantle'], [])] });
  assert.deepEqual(closureProblems([main, dep('Contents/Frameworks/Squirrel.framework/Versions/A/Squirrel')], { exists }), []);
  assert.equal(closureProblems([main, dep('Contents/Resources/app/lib/x.dylib')], { exists }).length, 1);
});

test('policy: nothing is granted allow-unsigned-executable-memory', () => {
  for (const rel of ['', 'Contents/MacOS/Renaski', 'Contents/Frameworks/Renaski Helper (GPU).app', 'Contents/Resources/app/x/postgres']) assert.equal(allowedForPath(rel).includes(UNSIGNED_MEMORY), false, rel);
});
