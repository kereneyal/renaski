import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { after, describe, it, test } from 'node:test';
import { buildZip, crc32 } from '../resume/zip-write';
import { selectPayload } from './allowlist';
import { APP_MAIN, APP_PACKAGE_FIELDS, appPackageJson } from './app-manifest';
import { readTree } from './tree';
import { openArchive } from './archives';
import { termMatcher } from './private-terms';
import { APPROVED_MEDIA, cliOrEngine, contentFindings, findingApproved, forbiddenPath, printableRuns } from './rules';
import { checksumLines, describeGate, scanPackage, type PackageFile } from './scan';

/*
 * Every value below is synthetic. Credential-shaped strings are assembled at
 * run time so that this file itself never carries one (`npm run secrets:scan`
 * reads it), and the "private terms" are invented words.
 */

const SYNTHETIC_TERMS = ['Zebrafinch Quillworth', 'zq.synthetic@example.invalid'];
const fakeAnthropicKey = (): string => ['sk', 'ant', 'api03', 'Q7wErTy9UiOpAsDfGhJkLzXcVbNm1234'].join('-');
const fakePrivateKeyHeader = (): string => `-----BEGIN ${'PRIVATE'} KEY-----`;
const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const noTerms = termMatcher([]);
const terms = () => termMatcher(SYNTHETIC_TERMS);
const file = (path: string, text: string | Buffer): PackageFile => ({ path, data: Buffer.isBuffer(text) ? text : Buffer.from(text) });

// --- allowlist ---------------------------------------------------------------

test('allowlist: takes the app and leaves out tests, maps, tools, tutorial media and anything unnamed', () => {
  const pick = selectPayload([
    { path: 'dist/index.js', origin: 'build' },
    { path: 'dist/index.js.map', origin: 'build' },
    { path: 'dist/filter.test.js', origin: 'build' },
    { path: 'dist/location-corpus.json', origin: 'build' },
    { path: 'dist/tutorial-studio/voice-synth.js', origin: 'build' },
    { path: 'dist/packaging/scan.js', origin: 'build' },
    { path: 'dist/scripts/backup.js', origin: 'build' },
    { path: 'dist/scripts/resume-bench-once.js', origin: 'build' },
    { path: 'dist/resume/fonts/LiberationSans-Regular.ttf', origin: 'build' },
    { path: 'src/web/public/target.mjs', origin: 'git' },
    { path: 'src/web/public/help/tour.webm', origin: 'git' },
    { path: 'src/filter.ts', origin: 'git' },
    { path: 'prisma/migrations/0001_init/migration.sql', origin: 'git' },
    { path: 'prisma/schema.prisma', origin: 'git' },
    { path: '.env', origin: 'git' },
    { path: 'docs/adr/README.md', origin: 'git' },
    { path: 'package.json', origin: 'git' },
  ]);
  assert.deepEqual(pick.included, [
    'dist/index.js',
    'dist/resume/fonts/LiberationSans-Regular.ttf',
    'dist/scripts/backup.js',
    'package.json',
    'prisma/migrations/0001_init/migration.sql',
    'prisma/schema.prisma',
    'src/web/public/target.mjs',
  ]);
  assert.deepEqual(
    pick.excluded.map((e) => e.path).sort(),
    [
      'dist/filter.test.js',
      'dist/index.js.map',
      'dist/location-corpus.json',
      'dist/packaging/scan.js',
      'dist/scripts/resume-bench-once.js',
      'dist/tutorial-studio/voice-synth.js',
      'src/web/public/help/tour.webm',
    ],
  );
  assert.deepEqual(pick.wrongOrigin, []);
});

test('allowlist: a tracked file under dist/ or a built file elsewhere is the wrong origin, never included', () => {
  const pick = selectPayload([
    { path: 'dist/index.js', origin: 'git' },
    { path: 'src/web/public/x.mjs', origin: 'build' },
  ]);
  assert.deepEqual(pick.included, []);
  assert.deepEqual(pick.wrongOrigin, ['dist/index.js', 'src/web/public/x.mjs']);
});

// --- forbidden paths ---------------------------------------------------------

test('forbidden paths: environment, database, backups, keys, models, mail, documents, transcripts, git and agent state', () => {
  const refused = [
    '.env',
    'dist/.env.production',
    'db.json',
    'secrets.json',
    'postgres/PG_VERSION',
    'postgres/pg_wal/000000010000000000000001',
    'snapshots/2026-11-01.jcbk',
    'export.sql',
    'notes.log',
    'signing/developer-id.p12',
    'keys/server.pem',
    'models/qwen3-8b.gguf',
    'ollama/models/blobs/sha256-0123456789abcdef0123456789abcdef',
    'inbox/posting.eml',
    'resume.pdf',
    'letters/cover.docx',
    'interview.vtt',
    'src/.git/config',
    '.claude/settings.local.json',
    'applications.csv',
    '.privacy-terms',
    'dist/.DS_Store',
  ];
  for (const path of refused) assert.ok(forbiddenPath(path), `${path} should be refused`);
  for (const path of ['dist/index.js', 'prisma/migrations/0001_init/migration.sql', 'src/web/public/fonts/inter-latin.woff2', 'package.json']) {
    assert.equal(forbiddenPath(path), null, `${path} should pass`);
  }
});

test('forbidden paths: media ships only when approved by path and by hash', () => {
  assert.match(forbiddenPath('src/web/public/screen.png', 'ab')!, /not approved/);
  const [approvedPath, approvedHash] = [...APPROVED_MEDIA][0]!;
  assert.equal(forbiddenPath(approvedPath, approvedHash), null);
  assert.match(forbiddenPath(approvedPath, '0'.repeat(64))!, /changed since its approval/);
});

// --- content -----------------------------------------------------------------

test('content: credentials, a real database password and a developer home path are found, by line, without the value', () => {
  const text = [
    'const ok = 1;',
    `const key = "${fakeAnthropicKey()}";`,
    fakePrivateKeyHeader(),
    'const url = "postgresql://applypack:Xq9vL2mR7tN4pW8sK1zY6bH3@127.0.0.1:5434/postgres";',
    'const where = "/Users/synthdev/Projects/renaski/.env";',
    'const win = "C:\\\\Users\\\\synthdev\\\\AppData";',
  ].join('\n');
  const found = contentFindings(text);
  assert.deepEqual(
    found.map((f) => [f.line, f.rule]),
    [
      [2, 'credential: Anthropic key'],
      [3, 'credential: private key'],
      [4, 'database URL with a password'],
      [5, 'developer home path'],
      [6, 'developer home path'],
    ],
  );
});

test('content: examples, templates and CI runner paths are not findings', () => {
  const text = [
    'return `postgresql://${user}:${password}@127.0.0.1:${port}/postgres`;',
    'postgresql://jobhunter:jobhunter@localhost:5433/jobhunter',
    '/Users/runner/work/renaski/renaski/node_modules',
    '/home/runner/work/x',
    '/Users/me/Library/Application Support/Renaski',
    'C:\\Users\\Jane\\AppData\\Roaming\\Renaski',
    '~/Library/Application Support/Renaski',
  ].join('\n');
  assert.deepEqual(contentFindings(text), []);
});

test('content: a path inside a binary is found through its printable runs', () => {
  const binary = Buffer.concat([Buffer.from([0, 1, 2, 0xff]), Buffer.from('/Users/synthdev/build/engine.o'), Buffer.from([0, 0, 7])]);
  assert.match(printableRuns(binary), /\/Users\/synthdev\/build/);
  assert.equal(contentFindings(printableRuns(binary))[0]?.rule, 'developer home path');
});

// --- private terms -----------------------------------------------------------

test('private terms: matched as words, whatever the case or punctuation, and only whole', () => {
  const m = terms();
  assert.equal(m.size, 2);
  assert.deepEqual(m.linesWithTerms('nothing here\nby ZEBRAFINCH-quillworth, 2026\nZebrafinch alone\nQuillworths'), [2]);
  assert.deepEqual(m.linesWithTerms('mail zq.synthetic@example.invalid today'), [1]);
  assert.deepEqual(m.linesWithTerms('zebrafinchquillworth'), []);
});

test('private terms: the matcher drops short terms, and the same words under another key still match', () => {
  assert.equal(termMatcher([...SYNTHETIC_TERMS, 'ab']).size, 2, 'a term under three characters is dropped');
  const keyed = termMatcher(SYNTHETIC_TERMS, Buffer.alloc(32, 7));
  assert.deepEqual(keyed.linesWithTerms('x\nZebrafinch Quillworth'), [2]);
  assert.equal(noTerms.size, 0);
});

// --- archives ----------------------------------------------------------------
// The fixtures below are written the way the real tools write them (ustar
// checksums, asar's aligned pickle), so the strict readers accept them; each
// gap test then breaks one thing.

function tar(entries: { name: string; data: Buffer; type?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const { name, data, type = '0' } of entries) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100);
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write(type, 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    header.fill(0x20, 148, 156);
    let sum = 0;
    for (const b of header) sum += b;
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

function asar(files: Record<string, Buffer>): Buffer {
  let offset = 0;
  const tree: Record<string, unknown> = {};
  for (const [name, data] of Object.entries(files)) {
    tree[name] = { size: data.length, offset: String(offset) };
    offset += data.length;
  }
  const json = Buffer.from(JSON.stringify({ files: tree }));
  const padded = Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(16);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(8 + padded, 4);
  header.writeUInt32LE(4 + padded, 8);
  header.writeUInt32LE(json.length, 12);
  return Buffer.concat([header, json, Buffer.alloc(padded - json.length), ...Object.values(files)]);
}

/** One deflated zip entry; `hidden` rides after the deflate stream inside the entry's declared size. */
function deflatedZip(name: string, data: Buffer, hidden = Buffer.alloc(0)): Buffer {
  const nameBytes = Buffer.from(name);
  const compressed = Buffer.concat([deflateRawSync(data), hidden]);
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  const localLength = 30 + nameBytes.length + compressed.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(46 + nameBytes.length, 12);
  eocd.writeUInt32LE(localLength, 16);
  return Buffer.concat([local, nameBytes, compressed, central, nameBytes, eocd]);
}

/** A zip whose end record carries a comment. */
function withComment(zip: Buffer, comment: string): Buffer {
  const out = Buffer.concat([zip, Buffer.from(comment)]);
  out.writeUInt16LE(Buffer.byteLength(comment), zip.length - 2);
  return out;
}

test('archives: zip (stored and deflated), gzip, tar and asar are opened; links inside them are named', () => {
  const zipOpened = openArchive('x.zip', buildZip([{ name: 'a/readme.txt', data: Buffer.from('hello') }]));
  assert.ok(zipOpened.kind === 'archive' && zipOpened.entries[0]!.data.toString() === 'hello');
  const deflated = openArchive('d.zip', deflatedZip('a.txt', Buffer.from('hello hello hello hello')));
  assert.ok(deflated.kind === 'archive' && deflated.entries[0]!.data.toString() === 'hello hello hello hello');
  const gz = openArchive('x.tgz', gzipSync(tar([{ name: 'n.txt', data: Buffer.from('hi') }])));
  assert.ok(gz.kind === 'archive' && gz.entries[0]!.name === 'x.tar');
  const twoMembers = openArchive('m.gz', Buffer.concat([gzipSync(Buffer.from('ab')), gzipSync(Buffer.from('cd'))]));
  assert.ok(twoMembers.kind === 'archive' && twoMembers.entries[0]!.data.toString() === 'abcd');
  const t = openArchive('x.tar', tar([{ name: 'n.txt', data: Buffer.from('hi') }, { name: 'link', data: Buffer.alloc(0), type: '2' }]));
  assert.ok(t.kind === 'archive', t.kind === 'uninspectable' ? t.reason : '');
  assert.deepEqual(t.entries.map((e) => e.name), ['n.txt']);
  assert.deepEqual(t.links, ['link']);
  const a = openArchive('app.asar', asar({ 'main.js': Buffer.from('x'), 'b.txt': Buffer.from('yy') }));
  assert.ok(a.kind === 'archive', a.kind === 'uninspectable' ? a.reason : '');
  assert.deepEqual(a.entries.map((e) => [e.name, e.data.toString()]), [['main.js', 'x'], ['b.txt', 'yy']]);
  assert.equal(openArchive('main.js', Buffer.from('console.log(1)')).kind, 'not-archive');
  // Source that names the markers (this gate's own code) is not a container.
  assert.equal(openArchive('archives.js', Buffer.from("const m = 'NullsoftInst'; const k = 'koly'; const z = 'PK';")).kind, 'not-archive');
});

test('archives: what the gate cannot open is uninspectable, never passed over', () => {
  const dmg = Buffer.concat([Buffer.alloc(1024), Buffer.from('koly'), Buffer.alloc(508)]);
  const cases: [string, Buffer][] = [
    ['x.7z', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4])],
    ['x.bin', dmg],
    ['Renaski-Setup.exe', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64), Buffer.from([0xef, 0xbe, 0xad, 0xde]), Buffer.from('NullsoftInst'), Buffer.alloc(16)])],
    ['Renaski.dmg', Buffer.from('whatever')],
    ['x.lz4', Buffer.from([0x04, 0x22, 0x4d, 0x18, 1, 2])],
    ['broken.zip', Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40)])],
    ['broken.asar', Buffer.from([1, 2, 3])],
    ['broken.gz', Buffer.from([0x1f, 0x8b, 9, 9, 9])],
    ['named.zip', Buffer.from('not a zip at all')],
  ];
  for (const [name, bytes] of cases) assert.equal(openArchive(name, bytes).kind, 'uninspectable', name);
});

test('archives: bytes no member or record claims make the archive uninspectable', () => {
  const zip = buildZip([{ name: 'a.txt', data: Buffer.from('alpha') }, { name: 'b.txt', data: Buffer.from('beta') }]);
  const flipped = Buffer.from(zip);
  flipped[35] = flipped[35]! ^ 0xff; // the first entry's first data byte (30-byte header + 'a.txt')
  const encrypted = Buffer.from(zip);
  encrypted.writeUInt16LE(1, zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 8);
  const gz = gzipSync(Buffer.from('payload'));
  const tarball = tar([{ name: 'n.txt', data: Buffer.from('hi') }]);
  const badPadding = Buffer.from(tarball);
  badPadding[512 + 2] = 0x41; // inside the member's padding
  const badChecksum = Buffer.from(tarball);
  badChecksum[0] = 0x6d; // the name changes; the stored checksum does not
  const archive = asar({ 'main.js': Buffer.from('x') });
  const cases: [string, Buffer, RegExp][] = [
    ['zip with data appended', Buffer.concat([zip, Buffer.from('APPENDED')]), /after the end/],
    ['zip after another file', Buffer.concat([Buffer.from('\x89PNG....fake image bytes'), zip]), /cannot open/],
    ['zip with an entry changed', flipped, /checksum/],
    ['zip with an encrypted entry', encrypted, /encrypted/],
    ['zip with bytes hidden after a deflate stream', deflatedZip('a.txt', Buffer.from('hello hello hello'), Buffer.from('HIDDEN')), /after a compressed stream/],
    ['gzip with data appended', Buffer.concat([gz, Buffer.from('APPENDED')]), /after the compressed stream/],
    ['gzip with a bad checksum', (() => { const b = Buffer.from(gz); b[b.length - 8] = b[b.length - 8]! ^ 0xff; return b; })(), /checksum/],
    ['tar with data after its end marker', Buffer.concat([tarball, Buffer.from('APPENDED')]), /after the end-of-archive/],
    ['tar with non-zero padding', badPadding, /padding/],
    ['tar with a bad header checksum', badChecksum, /checksum/],
    ['asar with data appended', Buffer.concat([archive, Buffer.from('APPENDED')]), /after the last file/],
  ];
  for (const [what, bytes, reason] of cases) {
    const name = what.startsWith('zip') ? 'x.zip' : what.startsWith('gzip') ? 'x.gz' : what.startsWith('tar') ? 'x.tar' : 'x.asar';
    const opened = openArchive(name, bytes);
    assert.equal(opened.kind, 'uninspectable', what);
    if (opened.kind === 'uninspectable') assert.match(opened.reason, reason, what);
  }
});

test('archives: a zip comment, a gzip file name and an asar index are read as text by the gate', () => {
  const zip = withComment(buildZip([{ name: 'a.txt', data: Buffer.from('ok') }]), 'by Zebrafinch Quillworth');
  const gzName = gzipSync(Buffer.from('ok'));
  // A gzip whose stored file name is the term: FNAME flag, then the name, then the same deflate stream.
  const named = Buffer.concat([gzName.subarray(0, 3), Buffer.from([0x08]), gzName.subarray(4, 10), Buffer.from('Zebrafinch-Quillworth.txt\0'), gzName.subarray(10)]);
  const index = asar({ 'Zebrafinch Quillworth.txt': Buffer.from('ok') });
  for (const [path, data] of [['a.zip', zip], ['a.gz', named], ['a.asar', index]] as const) {
    assert.equal(openArchive(path, data).kind, 'archive', path);
    const result = scanPackage([file(path, data)], terms());
    assert.equal(result.status, 'blocked', path);
    assert.ok(result.findings.some((f) => f.path === path && f.rule === 'private term'), path);
  }
});

// --- the gate ----------------------------------------------------------------

const cleanPayload = (): PackageFile[] => [
  file('package.json', '{"name":"renaski","version":"0.0.0"}'),
  file('dist/index.js', 'console.log("synthetic");\n'),
  file('prisma/migrations/0001_init/migration.sql', 'CREATE TABLE "job" ("id" SERIAL PRIMARY KEY);\n'),
  file('src/web/public/vendor/bundle.zip', buildZip([{ name: 'lib.js', data: Buffer.from('export const x = 1;') }])),
];

test('gate: a clean synthetic payload passes only when terms were given, and synthetic terms say so', () => {
  const withTerms = scanPackage(cleanPayload(), terms());
  assert.equal(withTerms.status, 'clean', describeGate(withTerms));
  assert.equal(withTerms.manifest.length, 5, 'the zip member is in the manifest');
  const withoutTerms = scanPackage(cleanPayload(), noTerms);
  assert.equal(withoutTerms.status, 'not-performed');
  assert.match(describeGate(withoutTerms), /NOT PASSED/);
  const synthetic = scanPackage(cleanPayload(), terms(), [], 'synthetic');
  assert.equal(synthetic.status, 'clean');
  assert.match(describeGate(synthetic), /SYNTHETIC terms only.*not a release clearance/);
});

test('gate: a private term three archives deep blocks, named by its nested path and never quoted', () => {
  const inner = buildZip([{ name: 'notes/today.txt', data: Buffer.from('call Zebrafinch Quillworth tomorrow') }]);
  const tgz = gzipSync(tar([{ name: 'inner.zip', data: inner }]));
  const result = scanPackage([...cleanPayload(), file('resources/app.asar', asar({ 'data.tgz': tgz }))], terms());
  assert.equal(result.status, 'blocked');
  assert.deepEqual(
    result.findings.map((f) => [f.path, f.line, f.rule]),
    [['resources/app.asar!/data.tgz!/data.tar!/inner.zip!/notes/today.txt', 1, 'private term']],
  );
  const report = describeGate(result);
  assert.ok(!/zebrafinch|quillworth/i.test(report), 'the report never prints the term');
});

test('gate: planted secrets, user data and an uninspectable artifact each block, and the report never prints a value', () => {
  const key = fakeAnthropicKey();
  const planted: PackageFile[] = [
    file('dist/config.js', `export const k = "${key}";`),
    file('db.json', '{"port":5434,"user":"applypack","password":"synthetic-not-real-password-value"}'),
    file('snapshots/2026-11-01.jcbk', Buffer.from([1, 2, 3])),
    file('dist/build-info.js', 'export const root = "/Users/synthdev/renaski";'),
    file('release/Renaski.dmg', Buffer.from('opaque')),
    file('src/web/public/help/tour.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
  ];
  const result = scanPackage([...cleanPayload(), ...planted], terms());
  assert.equal(result.status, 'blocked');
  const blockedPaths = new Set(result.findings.map((f) => f.path));
  for (const p of planted) assert.ok(blockedPaths.has(p.path), `${p.path} should be blocked`);
  assert.ok(!describeGate(result).includes(key));
});

test('gate: findings handed in by the walk (a link, an unreadable file) block too', () => {
  const result = scanPackage(cleanPayload(), terms(), [{ path: 'dist/link', line: 0, rule: 'symbolic link (not followed)' }]);
  assert.equal(result.status, 'blocked');
});

test('gate: nesting deeper than the gate reads is refused', () => {
  let data: Buffer = Buffer.from("deep");
  for (let i = 0; i < 6; i++) data = buildZip([{ name: `level${i}.zip`, data }]);
  const result = scanPackage([file('deep.zip', data)], terms());
  assert.equal(result.status, 'blocked');
  assert.ok(result.findings.some((f) => f.rule === 'archive nested too deep to inspect'));
});

test('gate: checksums list the top-level files only, as shasum reads them', () => {
  const payload = cleanPayload();
  const lines = checksumLines(scanPackage(payload, terms()).manifest).trim().split('\n');
  assert.equal(lines.length, payload.length);
  assert.ok(lines.includes(`${sha(payload[1]!.data)}  dist/index.js`));
});

// --- the packaged app’s package.json, links and the installed dependencies -----------------------

test('app package.json: the fields the app needs, the channel, and nothing that could run on an end user’s machine', () => {
  const source = {
    name: 'renaski',
    version: '2.63.12',
    description: 'd',
    license: 'MIT',
    author: 'someone',
    repository: { type: 'git', url: 'https://github.com/example/renaski.git' },
    dependencies: { zod: '^4.0.0', prisma: '^6.1.0', '@prisma/client': '^6.1.0' },
    overrides: { effect: '^3.22.1' },
    scripts: { postinstall: 'node scripts/prisma.cjs generate', start: 'x' },
    devDependencies: { typescript: '^7.0.2' },
    allowScripts: { esbuild: true },
    engines: { node: '>=22' },
    private: true,
  };
  const out = appPackageJson(source, 'local-qa');
  assert.deepEqual(Object.keys(out).sort(), [...APP_PACKAGE_FIELDS].sort());
  assert.equal(out.main, APP_MAIN);
  assert.deepEqual(out.renaskiDesktop, { channel: 'local-qa' });
  assert.deepEqual(out.dependencies, { zod: '^4.0.0', '@prisma/client': '^6.1.0' }, 'the Prisma CLI is not listed: the payload does not carry it (ADR 1069)');
  for (const field of ['scripts', 'devDependencies', 'allowScripts', 'engines', 'private']) assert.ok(!(field in out), field);
  assert.deepEqual(appPackageJson(source, 'release').renaskiDesktop, { channel: 'release' });
  assert.throws(() => appPackageJson({ name: 'renaski' }, 'release'), /no "version"/);
});

test('allowlist: installed dependencies and the compiled shell come from their own origins, and only dependencies may carry links', () => {
  const pick = selectPayload([
    { path: 'node_modules/zod/index.js', origin: 'install' },
    { path: 'node_modules/.bin/tsc', origin: 'install', link: '../typescript/bin/tsc' },
    { path: 'node_modules/.package-lock.json', origin: 'install' },
    { path: 'node_modules/@embedded-postgres/darwin-arm64/native/lib/libz.dylib', origin: 'install', link: 'libz.1.dylib' },
    { path: 'desktop/dist/desktop/src/main.js', origin: 'build' },
    { path: 'desktop/dist/desktop/src/main.js.map', origin: 'build' },
    { path: 'desktop/node_modules/electron/index.js', origin: 'build' },
    { path: 'node_modules/leaked.js', origin: 'git' },
    { path: 'dist/index.js', origin: 'build', link: '../elsewhere' },
    { path: 'dist/desktop-shell/policy.js', origin: 'build' },
  ]);
  assert.deepEqual(pick.included, ['desktop/dist/desktop/src/main.js', 'node_modules/@embedded-postgres/darwin-arm64/native/lib/libz.dylib', 'node_modules/zod/index.js']);
  assert.equal(pick.includedLinks.get('node_modules/@embedded-postgres/darwin-arm64/native/lib/libz.dylib'), 'libz.1.dylib');
  assert.deepEqual(pick.wrongOrigin.sort(), ['dist/index.js', 'node_modules/leaked.js']);
});

test('rules: SQL ships as Prisma migrations and as the bundled Postgres’s own scripts, and nowhere else', () => {
  const pg = 'Renaski.app/Contents/Resources/app/node_modules/@embedded-postgres/darwin-arm64/native/share/postgresql';
  assert.equal(forbiddenPath(`${pg}/system_views.sql`), null);
  assert.equal(forbiddenPath(`${pg}/extension/adminpack--1.0.sql`), null);
  assert.match(forbiddenPath(`${pg}/extension/nested/dump.sql`)!, /SQL outside/);
  assert.match(forbiddenPath('Renaski.app/Contents/Resources/app/node_modules/other/native/share/postgresql/dump.sql')!, /SQL outside/);
  assert.match(forbiddenPath('Renaski.app/Contents/Resources/app/export.sql')!, /SQL outside/);
  assert.equal(forbiddenPath('Renaski.app/Contents/Resources/app/prisma/migrations/0001_init/migration.sql'), null);
});

test('allowlist: documentation and type declarations of installed packages stay out; their licences stay in', () => {
  const pick = selectPayload([
    { path: 'node_modules/dotenv/README.md', origin: 'install' },
    { path: 'node_modules/dotenv/README-es.md', origin: 'install' },
    { path: 'node_modules/dotenv/CHANGELOG.md', origin: 'install' },
    { path: 'node_modules/dotenv/LICENSE', origin: 'install' },
    { path: 'node_modules/dotenv/lib/main.js', origin: 'install' },
    { path: 'node_modules/docx/node_modules/@types/node/fs.d.ts', origin: 'install' },
    { path: 'node_modules/@embedded-postgres/darwin-arm64/LICENSE.md', origin: 'install' },
    { path: 'node_modules/readdirp/README.md', origin: 'install' },
  ]);
  assert.deepEqual(pick.included, ['node_modules/@embedded-postgres/darwin-arm64/LICENSE.md', 'node_modules/dotenv/LICENSE', 'node_modules/dotenv/lib/main.js']);
});

test('rules: an excused finding is excused for that file at that hash, for that rule, and for nothing else', () => {
  const header = `${'-'.repeat(5)}BEGIN PRIVATE KEY${'-'.repeat(5)}`;
  const text = `if (s.indexOf("${header}") !== 0) throw 1;`;
  const hash = 'ab2f57a9db99e8d48451a8d0a8adf75379381f65b0e3e28ba6c02aa5bb3ee5fa';
  assert.equal(findingApproved('node_modules/jose/dist/webapi/key/import.js', hash, 'credential: private key'), true);
  assert.equal(findingApproved('Renaski.app/Contents/Resources/app/node_modules/jose/dist/webapi/key/import.js', hash, 'credential: private key'), true);
  assert.equal(findingApproved('node_modules/jose/dist/webapi/key/import.js', '0'.repeat(64), 'credential: private key'), false, 'a changed file is read again');
  assert.equal(findingApproved('node_modules/other/import.js', hash, 'credential: private key'), false);
  assert.equal(findingApproved('node_modules/jose/dist/webapi/key/import.js', hash, 'developer home path'), false);
  // And the gate honours it only where the hash fits: the same text elsewhere is a finding.
  assert.equal(scanPackage([file('node_modules/jose/dist/webapi/key/import.js', text)], terms()).status, 'blocked');
});

test('allowlist: a publisher’s stray files in an installed package stay out, the package itself stays in', () => {
  const pick = selectPayload([
    { path: 'node_modules/thread-stream/index.js', origin: 'install' },
    { path: 'node_modules/thread-stream/.claude/settings.local.json', origin: 'install' },
    { path: 'node_modules/@anthropic-ai/sdk/.github/logo.svg', origin: 'install' },
    { path: 'node_modules/@anthropic-ai/sdk/index.js', origin: 'install' },
    { path: 'node_modules/pino-pretty/demo.png', origin: 'install' },
  ]);
  assert.deepEqual(pick.included, ['node_modules/@anthropic-ai/sdk/index.js', 'node_modules/thread-stream/index.js']);
  assert.equal(pick.excluded.length, 3);
});

test('rules: the Prisma CLI, every Prisma engine and the query compilers of other databases are refused in a payload, wherever they sit (ADR 1069, ADR 1071)', () => {
  const app = 'Contents/Resources/app/';
  for (const p of [
    'node_modules/prisma/build/index.js',
    'node_modules/prisma/package.json',
    `${app}node_modules/prisma/libquery_engine-darwin-arm64.dylib.node`,
    'node_modules/@prisma/engines/schema-engine-darwin-arm64',
    'node_modules/@prisma/engines/package.json',
    'node_modules/@prisma/fetch-engine/dist/index.js',
    'node_modules/.prisma/client/schema-engine-darwin',
    `${app}node_modules/some-package/node_modules/prisma/index.js`,
    'native/bin/migration-engine-darwin',
    'node_modules/x/introspection-engine',
    'node_modules/x/prisma-fmt.exe',
    'node_modules/x/schema-engine',
    // Prisma 7 (ADR 1071): no query engine either, and no Prisma 6 generated-client folder.
    `${app}node_modules/.prisma/client/libquery_engine-darwin-arm64.dylib.node`,
    'node_modules/.prisma/client/index.js',
    'node_modules/x/libquery_engine-darwin.dylib.node',
    'node_modules/x/query_engine-windows.dll.node',
    'node_modules/@prisma/client/runtime/query_engine_bg.postgresql.wasm-base64.js',
    'node_modules/@prisma/engines-version/package.json',
    'node_modules/@prisma/dev/dist/index.js',
    'node_modules/@prisma/studio-core/package.json',
    'node_modules/@prisma/client/runtime/query_compiler_fast_bg.sqlserver.wasm-base64.js',
    'node_modules/@prisma/client/runtime/query_compiler_small_bg.mysql.js',
    'node_modules/@prisma/client/runtime/query_compiler_fast_bg.cockroachdb.mjs',
  ]) {
    assert.ok(cliOrEngine(p), p);
    assert.match(forbiddenPath(p) ?? '', /ADR 1069|ADR 1071/, p);
  }
  for (const p of [
    'node_modules/@prisma/client/runtime/client.js',
    'node_modules/@prisma/client/runtime/query_compiler_fast_bg.postgresql.js',
    'node_modules/@prisma/client/runtime/query_compiler_fast_bg.postgresql.wasm-base64.js',
    'node_modules/@prisma/adapter-pg/dist/index.js',
    'node_modules/@prisma/driver-adapter-utils/dist/index.js',
    'dist/generated/prisma/client.js',
    'node_modules/prisma-adjacent/index.js',
    'node_modules/@prisma/client/package.json',
    'dist/prisma-cli.js',
    'dist/scripts/backup.js',
    'prisma/schema.prisma',
  ]) assert.equal(cliOrEngine(p), null, p);
  // The gate blocks it in a finished package, and the stage refuses it rather than leaving it out quietly.
  assert.equal(scanPackage([file('Contents/Resources/app/node_modules/@prisma/engines/schema-engine-darwin-arm64', 'x')], terms()).status, 'blocked');
  assert.deepEqual(selectPayload([{ path: 'node_modules/prisma/build/index.js', origin: 'install' }]).excluded, []);
});

test('rules: approved media is found by the repository path at the end of the payload path, and a URL is not a home folder', () => {
  const [approved, hash] = [...APPROVED_MEDIA][0]!;
  assert.equal(forbiddenPath(`Renaski.app/Contents/Resources/app/${approved}`, hash), null);
  assert.match(forbiddenPath(`Renaski.app/Contents/Resources/app/${approved}`, '0'.repeat(64))!, /changed since its approval/);
  assert.match(forbiddenPath(`Renaski.app/Contents/Resources/app/other/${approved.split('/').at(-1)}`, hash)!, /not approved/);
  assert.deepEqual(contentFindings('see https://www.example.invalid/home/privacy/ and https://x.invalid/Users/guide'), []);
  assert.equal(contentFindings('file:///Users/synthdev/x')[0]?.rule, 'developer home path');
  assert.equal(contentFindings('at "/home/synthdev/work"')[0]?.rule, 'developer home path');
});

describe('a tree with links', { skip: process.platform === 'win32' && 'symbolic links need privileges on Windows' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'renaski-tree-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;
  /** A tree under a fresh root: files by path, links by path → target. */
  function tree(files: Record<string, string>, links: Record<string, string>): string {
    const root = path.join(dir, `t${++n}`);
    mkdirSync(root, { recursive: true });
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), text);
    }
    for (const [rel, target] of Object.entries(links)) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      symlinkSync(target, path.join(root, rel));
    }
    return root;
  }

  it('lets a relative link that stays inside the tree through, records it, and reads its target at the target’s own path', () => {
    const root = tree(
      { 'lib/libz.1.dylib': 'synthetic', 'Frameworks/F.framework/Versions/A/F': 'x' },
      { 'lib/libz.dylib': 'libz.1.dylib', 'Frameworks/F.framework/Versions/Current': 'A', 'Frameworks/F.framework/F': 'Versions/Current/F' },
    );
    const read = readTree(root);
    assert.deepEqual(read.problems, []);
    assert.deepEqual(
      read.links.map((l) => [l.path, l.target]).sort(),
      [['Frameworks/F.framework/F', 'Versions/Current/F'], ['Frameworks/F.framework/Versions/Current', 'A'], ['lib/libz.dylib', 'libz.1.dylib']],
    );
    const result = scanPackage(read.files, terms(), read.problems, 'synthetic', read.links);
    assert.equal(result.status, 'clean', describeGate(result));
    assert.ok(result.manifest.some((e) => e.kind === 'link' && e.path === 'lib/libz.dylib' && e.target === 'libz.1.dylib'));
    assert.ok(!checksumLines(result.manifest).includes('libz.dylib'), 'a link has no checksum line');
  });

  it('refuses an absolute link, a link out of the tree, a link to nothing, and a link chain that ends outside', () => {
    const outside = path.join(dir, `outside-${n + 1}`);
    writeFileSync(outside, 'synthetic');
    const root = tree({ 'a.txt': 'x' }, { abs: '/etc/hosts', up: `../outside-${n + 1}`, gone: 'missing.txt', hop: 'second', second: `../outside-${n + 1}` });
    const rules = readTree(root).problems.map((p) => [p.path, p.rule]).sort();
    assert.deepEqual(rules, [
      ['abs', 'link with an absolute target'],
      ['gone', 'link to nothing'],
      ['hop', 'link that leaves the scanned folder'],
      ['second', 'link that leaves the scanned folder'],
      ['up', 'link that leaves the scanned folder'],
    ]);
  });

  it('allows the one absolute link a disk image carries, matched whole, and no other', () => {
    const root = tree({ 'App.app/x': 'y' }, { Applications: '/Applications', Elsewhere: '/Applications' });
    const problems = readTree(root, [{ path: 'Applications', target: '/Applications' }]).problems;
    assert.deepEqual(problems.map((p) => p.path), ['Elsewhere']);
  });

  it('a link named like something forbidden is a finding of its own', () => {
    const root = tree({ 'real.txt': 'x' }, { '.env': 'real.txt' });
    const read = readTree(root);
    const result = scanPackage(read.files, terms(), read.problems, 'synthetic', read.links);
    assert.equal(result.status, 'blocked');
    assert.ok(result.findings.some((f) => f.path === '.env'));
  });
});

test('allowlist: the ISC notice for the compiled icons travels with the app', () => {
  const pick = selectPayload([
    { path: 'src/web/LICENSE-lucide.txt', origin: 'git' },
    { path: 'src/web/icons.tsx', origin: 'git' },
  ]);
  assert.deepEqual(pick.included, ['src/web/LICENSE-lucide.txt']);
});

test('allowlist: the Postgres wrapper package ships its code and not its README artwork', () => {
  const pick = selectPayload([
    { path: 'node_modules/embedded-postgres/dist/index.js', origin: 'install' },
    { path: 'node_modules/embedded-postgres/docs/images/embedded-postgres-header.svg', origin: 'install' },
  ]);
  assert.deepEqual(pick.included, ['node_modules/embedded-postgres/dist/index.js']);
});
