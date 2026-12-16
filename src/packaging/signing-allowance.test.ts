import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { termMatcher } from './private-terms';
import { describeGate, scanPackage, type PackageFile } from './scan';
import { approvedSigningCertificate, codeSignatureRanges, withoutApprovedCertificate } from './signing-allowance';
import { redactRunText, redactingIo } from '../release/rc-signing';
import type { ReleaseIo } from '../release/pipeline';
import { evidenceLeaks } from '../signing/envelope';

/*
 * DR-RC1: the approved Developer ID certificate inside a code signature is the only place a private term may stand
 * because of the signature. Every name, team and certificate here is invented and made by openssl in a temporary folder.
 */

const HOLDER = 'Synthetic Holder';
const OTHER = 'Another Person';
const TEAM = 'ABCDE12345';
const OPENSSL = spawnSync('openssl', ['version']).status === 0;
const skip = !OPENSSL && 'openssl is not available';

/** A CA and leaf certificates under it, DER-encoded, made by openssl. */
function certificates(): { holder: Buffer; other: Buffer; foreign: Buffer; holderSha1: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-signing-allowance-'));
  const ssl = (...args: string[]): void => {
    const r = spawnSync('openssl', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  const ca = (name: string, file: string): void => ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${file}.key`, '-out', `${file}.pem`, '-days', '30', '-subj', `/CN=${name}/OU=G2/O=Invented CA/C=US`);
  const leaf = (subject: string, issuer: string, file: string): Buffer => {
    ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${file}.key`, '-out', `${file}.csr`, '-subj', subject);
    ssl('x509', '-req', '-in', `${file}.csr`, '-CA', `${issuer}.pem`, '-CAkey', `${issuer}.key`, '-CAcreateserial', '-out', `${file}.pem`, '-days', '30');
    ssl('x509', '-in', `${file}.pem`, '-outform', 'DER', '-out', `${file}.der`);
    return fs.readFileSync(path.join(dir, `${file}.der`));
  };
  try {
    ca('Developer ID Certification Authority', 'apple');
    ca('Some Other Authority', 'elsewhere');
    const holder = leaf(`/UID=${TEAM}/CN=Developer ID Application: ${HOLDER} (${TEAM})/OU=${TEAM}/O=${HOLDER}/C=US`, 'apple', 'holder');
    const other = leaf(`/UID=ZZZZZ99999/CN=Developer ID Application: ${OTHER} (ZZZZZ99999)/OU=ZZZZZ99999/O=${OTHER}/C=US`, 'apple', 'other');
    const foreign = leaf(`/UID=${TEAM}/CN=Developer ID Application: ${HOLDER} (${TEAM})/OU=${TEAM}/O=${HOLDER}/C=US`, 'elsewhere', 'foreign');
    return { holder, other, foreign, holderSha1: createHash('sha1').update(holder).digest('hex').toUpperCase() };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A thin 64-bit Mach-O: header, one LC_CODE_SIGNATURE, a body, then the signature data. */
function macho(o: { body?: Buffer; signature?: Buffer } = {}): Buffer {
  const body = Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from('a body of code\0'), o.body ?? Buffer.alloc(0), Buffer.alloc(16)]);
  const signature = Buffer.concat([Buffer.from([0xfa, 0xde, 0x0c, 0xc0, 0, 0, 0, 0]), o.signature ?? Buffer.alloc(0), Buffer.alloc(8)]);
  const head = Buffer.alloc(32 + 16);
  head.writeUInt32LE(0xfeedfacf, 0);
  head.writeUInt32LE(0x0100000c, 4);
  head.writeUInt32LE(2, 12);
  head.writeUInt32LE(1, 16);
  head.writeUInt32LE(16, 20);
  head.writeUInt32LE(0x1d, 32);
  head.writeUInt32LE(16, 36);
  head.writeUInt32LE(head.length + body.length, 40);
  head.writeUInt32LE(signature.length, 44);
  return Buffer.concat([head, body, signature]);
}

/** A universal file of two thin slices. */
function universal(a: Buffer, b: Buffer): Buffer {
  const header = Buffer.alloc(8 + 2 * 20);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(2, 4);
  const offA = 4096;
  const offB = offA + a.length + 4096 - ((offA + a.length) % 4096);
  for (const [i, off, slice] of [[0, offA, a], [1, offB, b]] as const) {
    header.writeUInt32BE(off, 8 + i * 20 + 8);
    header.writeUInt32BE(slice.length, 8 + i * 20 + 12);
  }
  const out = Buffer.alloc(offB + b.length);
  header.copy(out, 0);
  a.copy(out, offA);
  b.copy(out, offB);
  return out;
}

const terms = (): ReturnType<typeof termMatcher> => termMatcher([HOLDER, OTHER]);
const at = (p: string, data: Buffer): PackageFile => ({ path: `Renaski.app/${p}`, data });
const EXE = 'Contents/MacOS/Renaski';

test('signing allowance: only the approved Developer ID certificate, by full SHA-1, issued by Apple\'s CA, for the approved team, is accepted', { skip }, () => {
  const c = certificates();
  const ok = approvedSigningCertificate(c.holder, { sha1: c.holderSha1, teamId: TEAM });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.cert!.sha1, c.holderSha1);
  assert.match(approvedSigningCertificate(c.holder, { sha1: createHash('sha1').update(c.other).digest('hex'), teamId: TEAM }).problems.join('|'), /SHA-1 differs/);
  assert.match(approvedSigningCertificate(c.holder, { sha1: c.holderSha1, teamId: 'ZZZZZ99999' }).problems.join('|'), /approved Team ID/);
  const foreignSha1 = createHash('sha1').update(c.foreign).digest('hex');
  assert.match(approvedSigningCertificate(c.foreign, { sha1: foreignSha1, teamId: TEAM }).problems.join('|'), /not issued by the Developer ID Certification Authority/);
  assert.match(approvedSigningCertificate(c.holder, { sha1: 'not-a-sha1', teamId: TEAM }).problems.join('|'), /not named by a SHA-1/);
  // Never key material or a container: only one DER certificate.
  // A key's header, assembled here so no key-shaped text is committed; no key material exists in this test.
  const label = ['PRIVATE', 'KEY'].join(' ');
  const pem = Buffer.from(`-----BEGIN ${label}-----\nMIIE\n-----END ${label}-----\n`);
  assert.match(approvedSigningCertificate(pem, { sha1: createHash('sha1').update(pem).digest('hex'), teamId: TEAM }).problems.join('|'), /not one DER-encoded certificate|key material/);
  const padded = Buffer.concat([c.holder, Buffer.from('extra')]);
  assert.ok(approvedSigningCertificate(padded, { sha1: createHash('sha1').update(padded).digest('hex'), teamId: TEAM }).problems.length > 0);
});

test('signing allowance: the code-signature ranges of thin and universal Mach-O files are found, and nothing for anything else', () => {
  const thin = macho({ signature: Buffer.from('SIG') });
  const r = codeSignatureRanges(thin);
  assert.equal(r.length, 1);
  assert.equal(thin.subarray(r[0]![0], r[0]![0] + 4).toString('hex'), 'fade0cc0');
  const fat = universal(thin, thin);
  const rf = codeSignatureRanges(fat);
  assert.equal(rf.length, 2);
  for (const [a] of rf) assert.equal(fat.subarray(a, a + 4).toString('hex'), 'fade0cc0');
  assert.deepEqual(codeSignatureRanges(Buffer.from('{"not":"mach-o"}')), []);
  assert.deepEqual(codeSignatureRanges(Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1, 2, 3])), []);
});

test('signing allowance: the approved identity inside a Mach-O code signature is allowed, and reported as approved, never as a name', { skip }, () => {
  const c = certificates();
  const cert = approvedSigningCertificate(c.holder, { sha1: c.holderSha1, teamId: TEAM }).cert!;
  const signed = macho({ signature: Buffer.concat([Buffer.from('cms'), c.holder, Buffer.from('apple chain')]) });
  // Without the allowance the holder's name in the certificate blocks, as it did in DR-RC1.
  assert.equal(scanPackage([at(EXE, signed)], terms()).status, 'blocked');
  const r = scanPackage([at(EXE, signed), at('Contents/Frameworks/libx.dylib', universal(signed, signed))], terms(), [], 'personal', [], [], cert);
  assert.equal(r.status, 'clean', describeGate(r));
  assert.deepEqual(r.approved.map((a) => a.classification), ['APPROVED_SIGNING_CERTIFICATE', 'APPROVED_SIGNING_CERTIFICATE']);
  assert.match(r.approved.find((a) => a.path.endsWith('libx.dylib'))!.why, /2 copies/);
  assert.match(r.approved.find((a) => a.path.endsWith(EXE))!.why, /1 copy/);
  // The report names the certificate by the start of its digest, never the holder.
  assert.doesNotMatch(describeGate(r), new RegExp(HOLDER));
  assert.ok(r.approved.every((a) => !a.why.includes(HOLDER) && !a.why.includes(c.holderSha1)));
});

test('signing allowance: the same name in an unrelated file or anywhere outside the certificate in the signature still blocks', { skip }, () => {
  const c = certificates();
  const cert = approvedSigningCertificate(c.holder, { sha1: c.holderSha1, teamId: TEAM }).cert!;
  const scan = (files: PackageFile[]) => scanPackage(files, terms(), [], 'personal', [], [], cert);
  const signed = macho({ signature: c.holder });
  const blocked: [string, PackageFile[]][] = [
    ['a configuration file', [at(EXE, signed), at('Contents/Resources/app/config.json', Buffer.from(`{"author": "${HOLDER}"}`))]],
    ['a log', [at(EXE, signed), at('Contents/Resources/app/logs/run.log', Buffer.from(`started by ${HOLDER}\n`))]],
    ['a packaged document', [at(EXE, signed), at('Contents/Resources/README.md', Buffer.from(`# Notes\n\n${HOLDER}\n`))]],
    ['a database', [at(EXE, signed), at('Contents/Resources/app/data.db', Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.from(HOLDER)]))]],
    ['the same Mach-O, outside its signature', [at(EXE, macho({ body: Buffer.from(`\0${HOLDER}\0`), signature: c.holder }))]],
    ['the signature, outside the certificate', [at(EXE, macho({ signature: Buffer.concat([c.holder, Buffer.from(`\0${HOLDER}\0`)]) }))]],
    ['the certificate outside any code signature', [at(EXE, macho({ body: c.holder }))]],
    ['the certificate in a file that is not Mach-O', [at('Contents/Resources/app/blob.bin', Buffer.concat([Buffer.from([0, 1, 2]), c.holder]))]],
    ['the certificate in a resource beside a signed program', [at(EXE, signed), at('Contents/Resources/holder.cer', c.holder)]],
  ];
  for (const [why, files] of blocked) {
    const r = scan(files);
    assert.equal(r.status, 'blocked', why);
    assert.ok(r.findings.some((f) => f.rule === 'private term'), why);
  }
});

test('signing allowance: another person\'s name, another identity\'s certificate, or no approved certificate still blocks', { skip }, () => {
  const c = certificates();
  const cert = approvedSigningCertificate(c.holder, { sha1: c.holderSha1, teamId: TEAM }).cert!;
  // Another identity's certificate in the signature is not approved, whoever it names.
  assert.equal(scanPackage([at(EXE, macho({ signature: c.other }))], terms(), [], 'personal', [], [], cert).status, 'blocked');
  // Another personal name beside the approved certificate, even inside the signature, blocks.
  assert.equal(scanPackage([at(EXE, macho({ signature: Buffer.concat([c.holder, Buffer.from(`\0${OTHER}\0`)]) }))], terms(), [], 'personal', [], [], cert).status, 'blocked');
  assert.equal(scanPackage([at(EXE, macho({ signature: c.holder })), at('Contents/Resources/x.txt', Buffer.from(`${OTHER}\n`))], terms(), [], 'personal', [], [], cert).status, 'blocked');
  // A certificate with the same subject, issued by another authority, is another certificate.
  assert.equal(scanPackage([at(EXE, macho({ signature: c.foreign }))], terms(), [], 'personal', [], [], cert).status, 'blocked');
  // Fail closed: no approved certificate, or no terms at all.
  assert.equal(scanPackage([at(EXE, macho({ signature: c.holder }))], terms()).status, 'blocked');
  assert.equal(scanPackage([at(EXE, macho({ signature: c.holder }))], termMatcher([]), [], 'personal', [], [], cert).status, 'not-performed');
  // Only exact bytes inside a range are set aside: one byte changed is not the certificate.
  const changed = Buffer.from(c.holder);
  changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
  assert.equal(withoutApprovedCertificate(macho({ signature: changed }), cert).copies, 0);
});

test('failed-run evidence: paths are redacted before the ledger is made, and what is kept carries no path, identity or key', () => {
  const roots = { out: '/Users/someone/Desktop/RC/arm64', source: '/private/tmp/x/src', home: '/Users/someone' };
  const raw = `Command failed: /Users/someone/node_modules/.bin/tsx /private/tmp/x/src/src/scripts/desktop-build.ts --package-app /Users/someone/Desktop/RC/arm64/signed/Renaski.app --out /Users/someone/Desktop/RC/arm64/package\nBuild refused: the privacy gate did not pass on arm64 signed Renaski.app in /var/folders/ab/T/x and /Volumes/Renaski/Renaski.app`;
  const kept = redactRunText(raw, roots);
  assert.match(kept, /--package-app <out>\/signed\/Renaski\.app --out <out>\/package/);
  assert.match(kept, /<source>\/src\/scripts\/desktop-build\.ts/);
  assert.match(kept, /~\/node_modules/);
  assert.match(kept, /Build refused: the privacy gate did not pass/);
  assert.deepEqual(evidenceLeaks(kept, [HOLDER], ['ABCDEF0123456789ABCDEF0123456789ABCDEF01', TEAM]), []);
  // The io wrapper keeps the failure and its meaning, with only the words redacted; values and non-functions pass through.
  const io = { now: () => 'now', makeDmg: () => { throw new Error(raw); }, authorizations: { used: () => new Set<string>(), consume: () => undefined } } as unknown as ReleaseIo;
  const wrapped = redactingIo(io, (t) => redactRunText(t, roots));
  assert.equal(wrapped.now(), 'now');
  assert.throws(() => wrapped.makeDmg(), (e: Error) => !/\/Users\/|\/private\//.test(e.message) && /privacy gate did not pass/.test(e.message));
  assert.equal(wrapped.authorizations, io.authorizations);
});
