import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { dataDigest } from './bundle-digest';
import { THIRD_PARTY_PREFIX, electronBound, engineCommit, entryFor, parseThirdPartyIndex, postgresBundleBound, prismaEnginesBound } from './third-party';
import { loadLgplSources, loadSourceArchives, loadThirdParty } from './third-party-io';

const repo = path.resolve(__dirname, '..', '..');
const temps: string[] = [];
after(() => {
  for (const t of temps) fs.rmSync(t, { recursive: true, force: true });
});

test('third-party record: every text is the one whose hash is recorded, and every entry says where it came from', () => {
  const { index } = loadThirdParty(repo);
  assert.ok(index.components.length >= 16);
  for (const e of index.components) {
    assert.match(e.source, /^https:\/\//, e.id);
    assert.ok(e.sourceRef.length > 10, e.id);
    assert.deepEqual(Object.keys(e.fileSha256).sort(), [...e.files].sort(), e.id);
  }
});

test('third-party record: what is derived or unknown is said so, and an unresolved version carries its evidence', () => {
  const { index } = loadThirdParty(repo);
  const by = (id: string) => entryFor(index, id)!;
  assert.equal(by('openssl').resolution, 'exact');
  assert.equal(by('libxml2').resolution, 'derived');
  // The macOS 16.16 bundle carries no libintl; the one record is the Windows build from GNU source.
  assert.deepEqual(index.components.filter((e) => e.id === 'libintl').map((e) => e.version), ['1.0']);
  assert.ok(entryFor(index, 'libintl', '1.0')!.correspondingSource.length > 0, 'libintl is LGPL: its source has to be named');
  assert.equal(entryFor(index, 'libiconv', '1.19.1')!.resolution, 'exact');
  assert.equal(by('postgresql').version, '16.16');
  assert.equal(by('libedit').resolution, 'derived');
  assert.equal(by('libuuid').resolution, 'unresolved');
  assert.ok(by('libuuid').textStable, 'an unresolved component is usable only with evidence that its text does not vary');
  for (const id of ['libiconv', 'ffmpeg']) assert.ok(by(id).correspondingSource.length > 0, `${id} is LGPL: its source has to be named`);
});

test('third-party record: a text changed by hand stops the load', () => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-tp-'));
  temps.push(copy);
  fs.cpSync(path.join(repo, 'third-party'), path.join(copy, 'third-party'), { recursive: true });
  fs.appendFileSync(path.join(copy, 'third-party', 'licenses', 'openssl.txt'), 'x');
  assert.throws(() => loadThirdParty(copy), /openssl\.txt does not match/);
});

test('third-party record: the Postgres bundle is bound by its package and the digest of its data files; Electron by its version', () => {
  const { index } = loadThirdParty(repo);
  const digest = index.bindings.postgresBundle.dataDigest.sha256;
  assert.ok(postgresBundleBound(index, '@embedded-postgres/darwin-arm64', '16.16.0-beta.19', digest));
  assert.ok(postgresBundleBound(index, '@embedded-postgres/darwin-x64', '16.16.0-beta.19', digest));
  assert.ok(!postgresBundleBound(index, '@embedded-postgres/darwin-arm64', '16.14.0-beta.17', digest), 'another release of the package is not this record');
  assert.ok(!postgresBundleBound(index, '@embedded-postgres/darwin-arm64', '16.16.0-beta.19', '0'.repeat(64)));
  const pruned = index.bindings.postgresBundle.prunedDataDigest;
  assert.notEqual(pruned.sha256, digest, 'the shipped bundle lacks files the npm package has');
  assert.equal(pruned.files, index.bindings.postgresBundle.dataDigest.files - pruned.removedFiles);
  assert.ok(postgresBundleBound(index, '@embedded-postgres/darwin-x64', '16.16.0-beta.19', pruned.sha256));
  assert.ok(electronBound(index, '45.6.1'));
  assert.ok(!electronBound(index, '45.5.0'), 'the record moved with the pin: the previous Electron is not it');
  assert.ok(!electronBound(index, '46.0.0'));
});

test('third-party record: no Prisma engine ships since Prisma 7, so no engine and no OpenSSL inside one is recorded; a record with the binding still parses and binds exactly (ADR 1071)', () => {
  const { index } = loadThirdParty(repo);
  assert.equal(index.bindings.prismaEngines, undefined);
  assert.equal(entryFor(index, 'openssl-in-prisma-engines'), undefined);
  assert.ok(!prismaEnginesBound(index, '7.1.1-3.c2990dca591cba766e3b7ef5d9e8a84796e47ab7', true), 'no binding, nothing bound: an engine found in a package gets no text and stops the build');
  assert.ok(!fs.existsSync(path.join(repo, 'third-party', 'licenses', 'openssl-3.4.1.txt')), 'the text went with the record');
  // The binding itself still works, for a record that keeps one.
  const raw = JSON.parse(fs.readFileSync(path.join(repo, 'third-party', 'licenses', 'index.json'), 'utf8'));
  const enginesVersion = '7.1.1-3.c2990dca591cba766e3b7ef5d9e8a84796e47ab7';
  raw.bindings.prismaEngines = {
    enginesVersion,
    prismaVersion: '6.19.3',
    opensslSrc: { crate: 'openssl-src', version: '300.4.2+3.4.1', sha256: 'a'.repeat(64), source: 'https://static.crates.io/crates/openssl-src/x.crate' },
    upstreamSha256: { 'darwin-arm64/libquery_engine.dylib.node': 'b'.repeat(64) },
    components: ['openssl-in-prisma-engines'],
    evidence: 'an invented record for the test',
  };
  const kept = parseThirdPartyIndex(JSON.stringify(raw));
  assert.equal(engineCommit(enginesVersion), 'c2990dca591cba766e3b7ef5d9e8a84796e47ab7');
  assert.ok(prismaEnginesBound(kept, enginesVersion, true));
  assert.ok(!prismaEnginesBound(kept, enginesVersion, false), 'an engine that does not carry the commit is not this record');
  assert.ok(!prismaEnginesBound(kept, '7.2.0-1.0123456789abcdef0123456789abcdef01234567', true));
  assert.ok(!prismaEnginesBound(kept, null, true));
});

test('third-party record: the texts are read through their prefix, and the package is read as it is', () => {
  const { readText } = loadThirdParty(repo);
  const read = readText('/nonexistent-root');
  assert.match(read(`${THIRD_PARTY_PREFIX}postgresql.txt`) ?? '', /PostgreSQL/);
  assert.equal(read('Contents/missing.txt'), null);
});

test('bundle digest: Mach-O files are left out, so signing does not change it, and any other file changing does', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-bd-'));
  temps.push(dir);
  const fat = Buffer.alloc(28);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(1, 4);
  fat.writeUInt32BE(0x0100000c, 8);
  fs.mkdirSync(path.join(dir, 'share'));
  fs.writeFileSync(path.join(dir, 'share', 'a.txt'), 'data');
  fs.writeFileSync(path.join(dir, 'bin'), fat);
  const before = dataDigest(dir);
  assert.equal(before.files, 1);
  fs.appendFileSync(path.join(dir, 'bin'), 'a signature');
  assert.deepEqual(dataDigest(dir), before);
  fs.writeFileSync(path.join(dir, 'share', 'a.txt'), 'other');
  assert.notEqual(dataDigest(dir).sha256, before.sha256);
});

test('third-party record: the LGPL source pins load only when they agree with the Electron pin and the licence record', () => {
  const repo = path.resolve(__dirname, '..', '..');
  const pins = loadLgplSources(repo, loadThirdParty(repo).index);
  assert.equal(pins.libiconv.version, '1.19');
  const index = loadThirdParty(repo).index;
  const moved = { ...index, bindings: { ...index.bindings, electron: { ...index.bindings.electron, version: '45.5.0' } } };
  assert.throws(() => loadLgplSources(repo, moved), /does not agree with the other records:[\s\S]*licence record for Electron 45\.5\.0/);
});

test('third-party record: the notices name the archives of the pins and this repository\'s releases page', () => {
  const repo = path.resolve(__dirname, '..', '..');
  const pins = loadLgplSources(repo, loadThirdParty(repo).index);
  const s = loadSourceArchives(repo, pins);
  assert.equal(s.releasesUrl, 'https://github.com/kereneyal/renaski/releases');
  assert.deepEqual(s.archives.map((a) => a.file), [pins.ffmpeg.sourceArchive.file, 'libiconv-1.19.tar.gz', 'libiconv-1.19.tar.gz.sig']);
});
