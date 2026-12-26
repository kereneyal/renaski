import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  DISABLE_LIBRARY_VALIDATION_KEY,
  ENVELOPE_FORMAT,
  bundleDigest,
  canonicalMachODigest,
  compareEnvelopes,
  componentPath,
  envelopeProblems,
  flagNames,
  isSignatureResource,
  libraryValidationOf,
  redactRequirement,
  redactTeamId,
  evidenceLeaks,
  teamIdDigest,
  redactionLeaks,
  signatureTypeOf,
  type Envelope,
  type EnvelopeComponent,
} from './envelope';
import { captureEnvelope } from './envelope-io';
import { makeFixtureApp } from './fixture';
import { signApp } from './sign';

// DR-F7-T1: the signing envelope. Pure rules first, then (macOS only) a real capture of a small clang-built app.

/** A thin arm64 Mach-O: a __LINKEDIT segment, optionally a code signature after the body, padded as codesign pads it. */
function macho(body: Buffer, signature: Buffer | null): Buffer {
  const loadStart = 32;
  const seg = Buffer.alloc(72);
  seg.writeUInt32LE(0x19, 0);
  seg.writeUInt32LE(72, 4);
  seg.write('__LINKEDIT', 8, 'latin1');
  const bodyAt = 0x100;
  const sigAt = signature ? Math.ceil((bodyAt + body.length) / 16) * 16 : 0;
  const total = signature ? sigAt + signature.length : bodyAt + body.length;
  seg.writeBigUInt64LE(BigInt(total - bodyAt), 32); // vmsize
  seg.writeBigUInt64LE(BigInt(bodyAt), 40); // fileoff
  seg.writeBigUInt64LE(BigInt(total - bodyAt), 48); // filesize
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0xfeedfacf, 0);
  out.writeUInt32LE(0x0100000c, 4);
  out.writeUInt32LE(signature ? 2 : 1, 16);
  out.writeUInt32LE(signature ? 72 + 16 : 72, 20);
  seg.copy(out, loadStart);
  if (signature) {
    const cs = Buffer.alloc(16);
    cs.writeUInt32LE(0x1d, 0);
    cs.writeUInt32LE(16, 4);
    cs.writeUInt32LE(sigAt, 8);
    cs.writeUInt32LE(signature.length, 12);
    cs.copy(out, loadStart + 72);
    signature.copy(out, sigAt);
  }
  body.copy(out, bodyAt);
  return out;
}

function fat(slices: Buffer[]): Buffer {
  const align = 0x1000;
  const header = Buffer.alloc(8 + 20 * slices.length);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(slices.length, 4);
  let offset = align;
  const parts: Buffer[] = [];
  slices.forEach((s, i) => {
    header.writeUInt32BE(i === 0 ? 0x0100000c : 0x01000007, 8 + i * 20);
    header.writeUInt32BE(0, 12 + i * 20);
    header.writeUInt32BE(offset, 16 + i * 20);
    header.writeUInt32BE(s.length, 20 + i * 20);
    header.writeUInt32BE(12, 24 + i * 20);
    parts.push(s);
    offset += Math.ceil(s.length / align) * align;
  });
  const out = Buffer.alloc(offset);
  header.copy(out, 0);
  let at = align;
  for (const p of parts) {
    p.copy(out, at);
    at += Math.ceil(p.length / align) * align;
  }
  return out;
}

const body = Buffer.from('the code of the library, ending in a byte that is not zero!');

test('envelope: the content digest of a Mach-O file does not depend on its signature', () => {
  const unsigned = canonicalMachODigest(macho(body, null));
  const signedA = canonicalMachODigest(macho(body, Buffer.alloc(300, 0xaa)));
  const signedB = canonicalMachODigest(macho(body, Buffer.alloc(517, 0xbb)));
  assert.equal(signedA, signedB, 'two signatures of the same code');
  assert.equal(unsigned, signedA, 'the code unsigned');
  const other = Buffer.from(body);
  other.writeUInt8(other.readUInt8(3) ^ 1, 3);
  assert.notEqual(canonicalMachODigest(macho(other, Buffer.alloc(300, 0xaa))), signedA, 'one changed byte of code');
  // Universal: each slice on its own, by architecture.
  const u1 = canonicalMachODigest(fat([macho(body, Buffer.alloc(300, 1)), macho(other, Buffer.alloc(300, 2))]));
  const u2 = canonicalMachODigest(fat([macho(body, Buffer.alloc(4200, 3)), macho(other, null)]));
  assert.equal(u1, u2);
  assert.notEqual(canonicalMachODigest(fat([macho(other, null), macho(body, null)])), u1, 'the slices swapped between architectures');
  // Not Mach-O, or truncated: the bytes as they are, never an error.
  assert.match(canonicalMachODigest(Buffer.from('plain text')), /^[0-9a-f]{64}$/);
  assert.match(canonicalMachODigest(Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 9])), /^[0-9a-f]{64}$/);
});

test('envelope: flags, library validation, signature type and the resources a signature writes', () => {
  assert.deepEqual(flagNames(0x20002), ['adhoc', 'linker-signed']);
  assert.deepEqual(flagNames(0x10000), ['runtime']);
  assert.deepEqual(flagNames(0x12000 | 0x40000000), ['0x40000000', 'library-validation', 'runtime']);
  assert.deepEqual(flagNames(null), []);
  assert.equal(libraryValidationOf(true, ['runtime'], []), 'enforced');
  assert.equal(libraryValidationOf(true, ['library-validation'], []), 'enforced');
  assert.equal(libraryValidationOf(true, ['runtime'], [DISABLE_LIBRARY_VALIDATION_KEY]), 'disabled-by-entitlement');
  assert.equal(libraryValidationOf(true, ['adhoc'], []), 'not-enforced');
  assert.equal(libraryValidationOf(false, [], []), 'unsigned');
  assert.equal(signatureTypeOf(true, true, []), 'adhoc');
  assert.equal(signatureTypeOf(true, false, ['Developer ID Application: Someone (AB12345678)', 'Developer ID Certification Authority']), 'developer-id');
  assert.equal(signatureTypeOf(true, false, ['Apple Development: Someone (AB12345678)']), 'other');
  assert.equal(signatureTypeOf(false, false, []), 'unsigned');
  assert.ok(isSignatureResource('Contents/_CodeSignature/CodeResources'));
  assert.ok(isSignatureResource('Contents/Frameworks/X.framework/Versions/A/_CodeSignature/CodeResources'));
  assert.ok(!isSignatureResource('Contents/Resources/app/package.json'));
  assert.equal(componentPath('Contents/Frameworks/Electron Framework.framework/Versions/A'), 'Contents/Frameworks/Electron Framework.framework');
  const files = new Map([['B/x', 'd1'], ['B/_CodeSignature/CodeResources', 'sig'], ['C/y', 'd2']]);
  assert.equal(bundleDigest('B', files), bundleDigest('B', new Map([['B/x', 'd1'], ['B/_CodeSignature/CodeResources', 'other']])), 'the seal is not content');
  assert.notEqual(bundleDigest('B', files), bundleDigest('B', new Map([['B/x', 'd9']])));
});

test('envelope: Team IDs, certificate names and hashes never reach the written envelope', () => {
  assert.equal(redactTeamId('AB12345678'), 'AB********');
  assert.equal(redactTeamId(null), null);
  const dr = 'identifier "io.github.kereneyal.renaski" and anchor apple generic and certificate leaf[subject.CN] = "Developer ID Application: Some Person (AB12345678)" and certificate leaf[subject.OU] = AB12345678';
  const r = redactRequirement(dr)!;
  assert.doesNotMatch(r, /AB12345678|Some Person/);
  assert.match(r, /subject\.OU\] = <team>/);
  assert.equal(redactRequirement('cdhash H"0123456789abcdef0123456789abcdef01234567"'), 'cdhash H"<hash>"');
  assert.deepEqual(redactionLeaks(JSON.stringify({ teamId: 'AB********', designatedRequirement: r })), []);
  assert.match(redactionLeaks('{"teamId": "AB12345678"}').join('|'), /unredacted Team ID/);
  assert.match(redactionLeaks('/Users/someone/Desktop/Renaski.app').join('|'), /absolute path/);
  assert.match(redactionLeaks('/private/tmp/x').join('|'), /absolute path/);
  assert.match(redactionLeaks('Authority=Developer ID Application: X').join('|'), /raw codesign line/);
  assert.match(redactionLeaks('"Developer ID Application: Some Person (AB12345678)"').join('|'), /holder's name/);
  assert.match(redactionLeaks('certificate leaf[subject.OU] = AB12345678').join('|'), /Team ID in a requirement/);
});

const D = (s: string): string => s.repeat(64).slice(0, 64);
const piece = (p: string, over: Partial<EnvelopeComponent> = {}): EnvelopeComponent => ({
  path: p,
  kind: p === '' || p.endsWith('.app') || p.endsWith('.framework') ? 'bundle' : 'file',
  signed: true,
  signatureType: 'adhoc',
  identifier: p || 'io.example.app',
  teamId: null,
  teamIdSha256: null,
  flags: ['adhoc', 'runtime'],
  hardenedRuntime: true,
  entitlements: p === '' ? ['com.apple.security.cs.allow-jit'] : [],
  libraryValidation: 'enforced',
  architectures: p === '' || p.endsWith('.app') || p.endsWith('.framework') ? [] : ['arm64'],
  designatedRequirement: 'cdhash H"<hash>"',
  cdhash: `${p.length}`.padStart(40, 'a'),
  contentDigest: D(p.length ? p[p.length - 1]!.charCodeAt(0).toString(16).slice(-1) : 'f'),
  ...over,
});
const LIB = 'Contents/Frameworks/F.framework/Versions/A/Libraries/lib.dylib';
const FW = 'Contents/Frameworks/F.framework';
const OTHER = 'Contents/Frameworks/other.dylib';

function envelope(components: EnvelopeComponent[] = [piece(LIB), piece(OTHER), piece(FW), piece('')]): Envelope {
  return { format: ENVELOPE_FORMAT, app: 'Renaski.app', bundleId: 'io.example.app', architectures: ['arm64'], verify: { strictDeep: true, error: null }, signingOrder: components.map((c) => c.path), components, resources: { 'Contents/Info.plist': D('1') } };
}
const allow = { replaced: [LIB], resigned: [LIB, `${FW}/Versions/A`, ''], expectAdhoc: true };
/** After: the library replaced (content and signature), the framework and the app re-signed; nothing else. */
const afterOk = (): Envelope =>
  envelope([piece(LIB, { contentDigest: D('9'), cdhash: 'b'.repeat(40), identifier: 'lib-new' }), piece(OTHER), piece(FW, { cdhash: 'c'.repeat(40), contentDigest: D('8') }), piece('', { cdhash: 'd'.repeat(40), contentDigest: D('7') })]);

test('envelope: every field is required, Team IDs redacted, components in the signing order', () => {
  assert.deepEqual(envelopeProblems(envelope()), []);
  assert.match(envelopeProblems({ ...envelope(), bundleId: '' }).join('|'), /bundleId is missing/);
  assert.match(envelopeProblems({ ...envelope(), app: '/Users/x/Renaski.app' }).join('|'), /bundle folder name/);
  const missing = envelope();
  delete (missing.components[0] as Partial<EnvelopeComponent>).entitlements;
  assert.match(envelopeProblems(missing).join('|'), /entitlements are missing/);
  assert.match(envelopeProblems(envelope([piece(LIB, { teamId: 'AB12345678' }), piece('')])).join('|'), /teamId is missing or not redacted/);
  assert.match(envelopeProblems(envelope([piece(LIB, { cdhash: null }), piece('')])).join('|'), /cdhash is missing/);
  assert.match(envelopeProblems({ ...envelope(), signingOrder: ['', LIB] }).join('|'), /does not end with the app|not in the signing order/);
  assert.match(envelopeProblems(null).join('|'), /not an object/);
  assert.match(envelopeProblems({ ...envelope(), components: [] }).join('|'), /components are missing/);
});

test('envelope compare: a sound replacement changes only the library, and the signatures of what was re-signed', () => {
  const r = compareEnvelopes(envelope(), afterOk(), allow);
  assert.deepEqual(r.problems, []);
  assert.ok(r.ok);
  assert.deepEqual(r.changedContent.sort(), ['', FW, LIB].sort());
  assert.deepEqual(r.changedSignatures.sort(), ['', FW, LIB].sort());
});

test('envelope compare: each forbidden change is named', () => {
  const at = (mutate: (e: Envelope) => void): string => {
    const a = afterOk();
    mutate(a);
    return compareEnvelopes(envelope(), a, allow).problems.join('|');
  };
  const c = (e: Envelope, p: string): EnvelopeComponent => e.components.find((x) => x.path === p)!;
  // entitlements and the hardened runtime: named, and listed
  const lost = afterOk();
  Object.assign(c(lost, ''), { entitlements: [], hardenedRuntime: false, flags: ['adhoc'] });
  const r = compareEnvelopes(envelope(), lost, allow);
  assert.deepEqual(r.lostEntitlements, [{ path: '', entitlements: ['com.apple.security.cs.allow-jit'] }]);
  assert.deepEqual(r.lostHardenedRuntime, ['']);
  assert.match(r.problems.join('|'), /the app lost entitlements: com\.apple\.security\.cs\.allow-jit/);
  assert.match(r.problems.join('|'), /the app lost the hardened runtime/);
  assert.match(at((e) => void c(e, '').entitlements.push(DISABLE_LIBRARY_VALIDATION_KEY)), /gained entitlements/);
  assert.match(at((e) => void Object.assign(c(e, OTHER), { contentDigest: D('5') })), /other\.dylib: its content changed, and it is not in the replacement list/);
  assert.match(at((e) => void Object.assign(c(e, OTHER), { cdhash: 'e'.repeat(40) })), /other\.dylib: its signature changed, but it is not in the re-signing list/);
  assert.match(at((e) => void Object.assign(c(e, FW), { signed: false, signatureType: 'unsigned', cdhash: null })), /F\.framework was signed and is not any more: an inner signature is missing/);
  assert.match(at((e) => void Object.assign(c(e, ''), { signatureType: 'developer-id', teamId: 'AB********', teamIdSha256: teamIdDigest('AB12345678') })), /the app was re-signed with a signature that is not ad hoc/);
  assert.match(at((e) => void (e.bundleId = 'io.example.other')), /bundle identifier changed/);
  assert.match(at((e) => void (e.architectures = ['x86_64'])), /app's architectures changed/);
  assert.match(at((e) => void Object.assign(c(e, OTHER), { architectures: ['arm64', 'x86_64'] })), /other\.dylib: the architectures changed/);
  assert.match(at((e) => void Object.assign(c(e, FW), { identifier: 'x' })), /F\.framework: the identifier changed/);
  assert.match(at((e) => void Object.assign(c(e, FW), { flags: ['adhoc', 'runtime', 'kill'] })), /F\.framework: the flags changed/);
  assert.match(at((e) => void Object.assign(c(e, ''), { designatedRequirement: 'identifier "x"' })), /the designated requirement changed/);
  assert.match(at((e) => void Object.assign(c(e, ''), { libraryValidation: 'disabled-by-entitlement' })), /library validation changed/);
  assert.match(at((e) => void (e.resources['Contents/Info.plist'] = D('2'))), /Info\.plist: its content changed/);
  assert.match(at((e) => void (e.resources['Contents/new.txt'] = D('3'))), /new\.txt appeared afterwards/);
  assert.match(at((e) => void (e.components = e.components.filter((x) => x.path !== OTHER))), /other\.dylib is missing afterwards/);
  assert.match(at((e) => void (e.verify = { strictDeep: false, error: 'a sealed resource is missing or invalid' })), /refuses the app afterwards/);
  // The replacement and re-signing lists may only name pieces of the app.
  assert.match(compareEnvelopes(envelope(), afterOk(), { ...allow, replaced: ['Contents/Frameworks/elsewhere.dylib'] }).problems.join('|'), /elsewhere\.dylib is in the replacement list but is not a piece of the app/);
});

// --- on macOS: a real app, a real re-signing, and what --deep --sign does to it -----------------------------------

const ROOT = path.resolve(__dirname, '..', '..');
const work = process.platform === 'darwin' ? fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-envelope-test-')) : '';
after(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

test('envelope (macOS): inside-out re-signing keeps the envelope; codesign --force --deep --sign - loses the entitlements and the hardened runtime', { skip: process.platform !== 'darwin' || spawnSync('clang', ['--version']).status !== 0 }, () => {
  const app = makeFixtureApp(work, 'Renaski.app');
  signApp(app, { hardened: true, entitlementsFor: (rel) => (rel === '' || rel === 'Contents/MacOS/Renaski' ? ['com.apple.security.cs.allow-jit'] : []) });
  const before = captureEnvelope(app);
  assert.deepEqual(envelopeProblems(before), []);
  assert.deepEqual(redactionLeaks(JSON.stringify(before)), [], 'nothing personal in the envelope');
  assert.equal(before.verify.strictDeep, true);
  const main = before.components.find((c) => c.path === '')!;
  assert.deepEqual(main.entitlements, ['com.apple.security.cs.allow-jit']);
  assert.equal(main.hardenedRuntime, true);
  assert.equal(before.components.find((c) => c.path === 'Contents/Frameworks/libx.dylib')!.libraryValidation, 'enforced');

  // Inside out, ad hoc, keeping identifier, entitlements and flags: the envelope stays as it was.
  const lib = path.join(app, 'Contents/Frameworks/libx.dylib');
  execFileSync('codesign', ['--force', '--sign', '-', '--options', 'runtime', lib]);
  execFileSync('codesign', ['--force', '--sign', '-', '--preserve-metadata=identifier,entitlements,flags', app]);
  const kept = compareEnvelopes(before, captureEnvelope(app), { replaced: [], resigned: ['Contents/Frameworks/libx.dylib', ''], expectAdhoc: true });
  assert.deepEqual(kept.problems, []);

  // The old notices' instruction: every entitlement and the hardened runtime are gone.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app]);
  const deep = compareEnvelopes(before, captureEnvelope(app), { replaced: [], resigned: ['Contents/Frameworks/libx.dylib', ''], expectAdhoc: true });
  assert.equal(deep.ok, false);
  assert.ok(deep.lostEntitlements.some((l) => l.path === '' && l.entitlements.includes('com.apple.security.cs.allow-jit')), 'the app lost allow-jit');
  assert.ok(deep.lostHardenedRuntime.includes(''), 'the app lost the hardened runtime');
  assert.ok(deep.lostHardenedRuntime.includes('Contents/Frameworks/libx.dylib'), 'the library lost the hardened runtime');
});

test('signing:envelope command: an identity, a keychain or a live flag is refused with exit 3 before anything is read', () => {
  const TSX = require.resolve('tsx');
  for (const flag of ['--identity', '--keychain', '--team-id', '--developer-id', '--sign', '--execute']) {
    const r = spawnSync(process.execPath, ['--import', TSX, 'src/scripts/signing-envelope.ts', 'capture', flag, 'X', '--app', '/nonexistent', '--out', '/nonexistent.json'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 3, `${flag}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /\bX\b/, 'the value is never printed');
  }
});

test('envelope: the capture and the command only read: no signing, no identity, no keychain, no security', () => {
  for (const f of ['src/signing/envelope.ts', 'src/signing/envelope-io.ts', 'src/scripts/signing-envelope.ts']) {
    const code = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
    assert.doesNotMatch(code, /'--sign'|'-s'|'--force'|'--remove-signature'/, `${f} signs`);
    assert.doesNotMatch(code, /spawnSync\(\s*'security'|execFileSync\(\s*'security'|'\/usr\/bin\/security'/, `${f} runs security`);
    assert.doesNotMatch(code, /RENASKI_SIGN_IDENTITY|RENASKI_SIGN_TEAM_ID|RENASKI_SIGN_KEYCHAIN|LIVE_SIGNING_ENABLED/, f);
  }
});

test('evidence leaks: a report holding a key, a certificate, a token, an Apple password, a secret variable or a private term is refused, named by kind only', () => {
  // Every sentinel is assembled here at run time: none is a real credential, and none appears whole in this file.
  const dash = '-----';
  const sentinels: Record<string, string> = {
    'a credential (private key)': `${dash}BEGIN ${'PRIVATE'} KEY${dash}\nMIIB${'x'.repeat(20)}`,
    'a certificate or key block': `${dash}BEGIN ${'CERTIFICATE'}${dash}\nMIIC`,
    'a credential (GitHub token)': `gh${'p'}_${[...'k3Vq9ZtR7mWx2LpN8sYb4HcJ6fDg1EaU5oKi'].join('')}`,
    'an app-specific password shape': ['qwer', 'tyui', 'opas', 'dfgh'].join('-'),
    'a secret variable with a value': `NOTARY_${'PASSWORD'}=${'z'.repeat(8)}`,
    'private term #2': 'built by Zorblaxine Quuxwell',
  };
  const terms = ['nothing-matches-this', 'Zorblaxine'];
  const clean = JSON.stringify({ format: 'renaski-ffmpeg-replace/2', verdict: 'PASS', problems: [], sealBrokenAfterReplacement: 'In subcomponent: <app>/Contents/Frameworks/Electron Framework.framework', appBefore: 'a'.repeat(64), entitlements: ['com.apple.security.cs.allow-jit'] }, null, 2);
  assert.deepEqual(evidenceLeaks(clean, terms), []);
  for (const [kind, value] of Object.entries(sentinels)) {
    const leaks = evidenceLeaks(JSON.stringify({ ...JSON.parse(clean), problems: [`stopped: ${value}`] }), terms);
    assert.ok(leaks.includes(kind), `${kind}: got ${leaks.join(', ')}`);
    // Diagnostics name the kind, never the value (a private term only by its number).
    for (const l of leaks) assert.ok(!l.includes(value) && !/Zorblaxine/i.test(l), `${kind}: the diagnostic repeats the value`);
  }
  // Everything redactionLeaks refuses is still refused.
  assert.match(evidenceLeaks('{"error": "/var/folders/ab/T/x/Renaski.app"}', []).join('|'), /absolute path/);
  assert.match(evidenceLeaks('{"teamId": "AB12345678"}', []).join('|'), /unredacted Team ID/);
});
