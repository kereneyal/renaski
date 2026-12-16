import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, test } from 'node:test';
import { deterministicGzip, parseLgplSources, sortEntries, writeTar, type LgplSources, type TarEntry } from '../sbom/lgpl-sources';
import { recordNames } from './artifact-set';

const V = '9.9.9';
const LGPL_MANIFEST_NAME = recordNames(V).lgplManifest;
import { ffmpegArchiveProblems, listCandidate, readRegular, readSources, StagingRefusal, stageSources, writeNew } from './artifact-set-io';

// Staging on disk: only regular files with the expected bytes are copied, unchanged, and never over another file.
// The archives here are small invented ones, with pins made to match them; the real ones are 18 MB and not in Git.

const roots: string[] = [];
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-artifact-set-'));
  roots.push(d);
  return d;
};
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const real = parseLgplSources(fs.readFileSync(path.resolve(__dirname, '..', '..', 'third-party', 'lgpl-sources.json'), 'utf8'));
const PREFIX = `ffmpeg-${real.ffmpeg.version}`;

function ffmpegArchive(extra: TarEntry[] = [], readme = 'FFmpeg as shipped. Renaski does not modify FFmpeg.\n'): Buffer {
  const entries: TarEntry[] = [
    { path: `${PREFIX}/COPYING.LGPLv2.1`, mode: 0o644, data: Buffer.from('LGPL') },
    { path: `${PREFIX}-electron-patches/.patches`, mode: 0o644, data: Buffer.from('a.patch\n') },
    { path: `${PREFIX}-electron-build/build/args/ffmpeg.gn`, mode: 0o644, data: Buffer.from('proprietary_codecs = false\n') },
    { path: `${PREFIX}-README.txt`, mode: 0o644, data: Buffer.from(readme) },
    ...extra,
  ];
  return deterministicGzip(zlib, writeTar(sortEntries(entries)));
}

/** A sources folder as `lgpl:sources` writes it, and pins that describe exactly it. */
function sourcesFolder(ff = ffmpegArchive()): { dir: string; pins: LgplSources } {
  const dir = tmp();
  const iconv = zlib.gzipSync(Buffer.from('libiconv source'));
  const sig = Buffer.from('a signature');
  const entries = 4; // the four entries ffmpegArchive() writes
  const pins: LgplSources = {
    ...real,
    ffmpeg: { ...real.ffmpeg, sourceArchive: { ...real.ffmpeg.sourceArchive, bytes: ff.length, entries, sha256: sha(ff), tarSha256: sha(zlib.gunzipSync(ff)) } },
    libiconv: { ...real.libiconv, sha256: sha(iconv), bytes: iconv.length, signatureSha256: sha(sig) },
  };
  fs.writeFileSync(path.join(dir, pins.ffmpeg.sourceArchive.file), ff);
  fs.writeFileSync(path.join(dir, 'libiconv-1.19.tar.gz'), iconv);
  fs.writeFileSync(path.join(dir, 'libiconv-1.19.tar.gz.sig'), sig);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ format: 'renaski-lgpl-sources-manifest/1', pins: 'third-party/lgpl-sources.json', archives: [
    { file: pins.ffmpeg.sourceArchive.file, sha256: pins.ffmpeg.sourceArchive.sha256, bytes: ff.length, tarSha256: pins.ffmpeg.sourceArchive.tarSha256 },
    { file: 'libiconv-1.19.tar.gz', sha256: pins.libiconv.sha256, bytes: iconv.length },
    { file: 'libiconv-1.19.tar.gz.sig', sha256: pins.libiconv.signatureSha256, bytes: sig.length },
  ] }));
  return { dir, pins };
}

test('staging: the verified sources are copied unchanged under their public names', () => {
  const { dir, pins } = sourcesFolder();
  const candidate = tmp();
  const staged = stageSources(dir, candidate, pins, V);
  assert.deepEqual(staged.map((s) => s.name).sort(), [LGPL_MANIFEST_NAME, pins.ffmpeg.sourceArchive.file, 'libiconv-1.19.tar.gz', 'libiconv-1.19.tar.gz.sig'].sort());
  for (const f of [pins.ffmpeg.sourceArchive.file, 'libiconv-1.19.tar.gz', 'libiconv-1.19.tar.gz.sig']) assert.ok(fs.readFileSync(path.join(candidate, f)).equals(fs.readFileSync(path.join(dir, f))), f);
  assert.ok(fs.readFileSync(path.join(candidate, LGPL_MANIFEST_NAME)).equals(fs.readFileSync(path.join(dir, 'manifest.json'))));
  // Staging twice into the same folder never overwrites.
  assert.throws(() => stageSources(dir, candidate, pins, V), /EEXIST/);
});

test('staging: a missing, changed or linked source refuses the whole set, and nothing is copied', () => {
  const missing = sourcesFolder();
  fs.rmSync(path.join(missing.dir, 'libiconv-1.19.tar.gz'));
  const c1 = tmp();
  assert.throws(() => stageSources(missing.dir, c1, missing.pins, V), /libiconv-1\.19\.tar\.gz is missing from the sources folder|not a regular file/);
  assert.deepEqual(fs.readdirSync(c1), []);
  const changed = sourcesFolder();
  fs.appendFileSync(path.join(changed.dir, 'libiconv-1.19.tar.gz.sig'), 'x');
  assert.throws(() => readSources(changed.dir, changed.pins, V), /libiconv-1\.19\.tar\.gz\.sig is not the pinned file/);
  const linked = sourcesFolder();
  const target = path.join(tmp(), 'elsewhere.tar.gz');
  fs.renameSync(path.join(linked.dir, 'libiconv-1.19.tar.gz'), target);
  fs.symlinkSync(target, path.join(linked.dir, 'libiconv-1.19.tar.gz'));
  assert.throws(() => readSources(linked.dir, linked.pins, V), /libiconv-1\.19\.tar\.gz is not a regular file/);
  // Sources of another version: the archive name the pins call for is not there.
  const other = sourcesFolder();
  assert.throws(() => readSources(other.dir, { ...other.pins, ffmpeg: { ...other.pins.ffmpeg, sourceArchive: { ...other.pins.ffmpeg.sourceArchive, file: 'ffmpeg-git-2027-01-01-0000000000-electron-v46.0.0-source.tar.gz' } } }, V), /is missing from the sources folder/);
});

test('staging: an FFmpeg archive with a path outside its prefixes, a climbing path, the wrong entry count or a local path in the README is refused', () => {
  const { pins } = sourcesFolder();
  const check = (gz: Buffer, entries: number) => ffmpegArchiveProblems(gz, { ...pins, ffmpeg: { ...pins.ffmpeg, sourceArchive: { ...pins.ffmpeg.sourceArchive, entries } } }).join('|');
  assert.equal(check(ffmpegArchive(), 4), '');
  assert.match(check(ffmpegArchive([{ path: 'build/out/libffmpeg.dylib', mode: 0o755, data: Buffer.from('x') }]), 5), /holds build\/out\/libffmpeg\.dylib, outside its prefixes/);
  assert.match(check(ffmpegArchive(), 5), /holds 4 entries, pinned 5/);
  assert.match(check(ffmpegArchive([], 'built in /Users/quillworth/src/ffmpeg\n'), 4), /README has a finding: developer home path/);
  assert.match(check(zlib.gzipSync(Buffer.from('not a tar')), 4), /does not hold a readable tar/);
  // writeTar refuses a climbing path itself; a hand-made one is refused by the check.
  assert.throws(() => writeTar([{ path: `${PREFIX}/../../etc/x`, mode: 0o644, data: Buffer.from('x') }]), /refused path/);
});

test('staging: the candidate is listed by lstat, and links, folders and FIFOs are never read as files', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  fs.symlinkSync(path.join(dir, 'a.txt'), path.join(dir, 'link.txt'));
  fs.mkdirSync(path.join(dir, 'nested'));
  execFileSync('mkfifo', [path.join(dir, 'pipe')]);
  const kinds = Object.fromEntries(listCandidate(dir).map((f) => [f.name, f.kind]));
  assert.deepEqual(kinds, { 'a.txt': 'file', 'link.txt': 'symlink', nested: 'dir', pipe: 'other' });
  assert.equal(listCandidate(dir).find((f) => f.name === 'a.txt')!.sha256, sha(Buffer.from('a')));
  assert.throws(() => readRegular(path.join(dir, 'link.txt')), StagingRefusal);
  assert.throws(() => readRegular(path.join(dir, 'pipe')), StagingRefusal);
  // A public name with a path, a hidden name, or one that exists already is refused.
  assert.throws(() => writeNew(dir, '../out.txt', Buffer.from('x')), /not a public file name/);
  assert.throws(() => writeNew(dir, '.env', Buffer.from('x')), /not a public file name/);
  assert.throws(() => writeNew(dir, 'a.txt', Buffer.from('x')), /EEXIST/);
});

test('staging: the tar inside the FFmpeg archive must be the pinned tar, and a non-gzip archive is refused', () => {
  const tarPin = sourcesFolder();
  const pins = { ...tarPin.pins, ffmpeg: { ...tarPin.pins.ffmpeg, sourceArchive: { ...tarPin.pins.ffmpeg.sourceArchive, tarSha256: '0'.repeat(64) } } };
  assert.throws(() => readSources(tarPin.dir, pins, V), /the tar inside ffmpeg-.*-source\.tar\.gz is not the pinned tar/);
  const notGzip = sourcesFolder();
  const raw = Buffer.from('not a gzip stream at all');
  fs.writeFileSync(path.join(notGzip.dir, 'libiconv-1.19.tar.gz'), raw);
  const p2 = { ...notGzip.pins, libiconv: { ...notGzip.pins.libiconv, sha256: sha(raw), bytes: raw.length } };
  assert.throws(() => readSources(notGzip.dir, p2, V), /libiconv-1\.19\.tar\.gz is not a gzip stream/);
});
