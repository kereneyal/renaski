import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { openArchive } from '../packaging/archives';
import { contentFindings } from '../packaging/rules';
import type { LgplSources } from '../sbom/lgpl-sources';
import { expectedSources, lgplManifestProblems, type CandidateFile, type ExpectedArtifact, type StagedFile } from './artifact-set';

/*
 * The disk half of the release artifact set: reading a candidate folder as it is (links, folders and devices are
 * listed, never followed), and copying files into it only when they are regular files whose bytes are the ones
 * expected. Local files only: nothing here reaches a network or starts a program.
 */

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export class StagingRefusal extends Error {}

/** Every entry of the folder, by lstat. A folder inside it is listed as one, and its contents are not read. */
export function listCandidate(dir: string): CandidateFile[] {
  return fs.readdirSync(dir).sort().map((name): CandidateFile => {
    const st = fs.lstatSync(path.join(dir, name));
    if (st.isSymbolicLink()) return { name, kind: 'symlink', bytes: 0 };
    if (st.isDirectory()) return { name, kind: 'dir', bytes: 0 };
    if (!st.isFile()) return { name, kind: 'other', bytes: 0 };
    return { name, kind: 'file', bytes: st.size, sha256: sha256(readRegular(path.join(dir, name))) };
  });
}

/** The bytes of a regular file, refusing a link, a FIFO or a device, also one swapped in between the check and the read. */
export function readRegular(file: string): Buffer {
  const st = fs.lstatSync(file);
  if (!st.isFile()) throw new StagingRefusal(`${path.basename(file)} is not a regular file`);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const now = fs.fstatSync(fd);
    if (!now.isFile() || now.ino !== st.ino || now.dev !== st.dev) throw new StagingRefusal(`${path.basename(file)} changed while it was read`);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Copies bytes into the candidate under a public name: never over an existing file, and read back after writing. */
export function writeNew(candidate: string, name: string, bytes: Buffer): StagedFile {
  if (name.includes('/') || name.includes('\\') || name.startsWith('.')) throw new StagingRefusal(`${JSON.stringify(name)} is not a public file name`);
  const dest = path.join(candidate, name);
  fs.writeFileSync(dest, bytes, { flag: 'wx', mode: 0o644 });
  const back = readRegular(dest);
  if (!back.equals(bytes)) throw new StagingRefusal(`${name} did not read back as written`);
  return { name, bytes: back.length, sha256: sha256(back) };
}

/**
 * What the FFmpeg source archive must be beyond its pinned digest: a gzip of a tar with exactly the pinned number of
 * entries, every one a plain file under the archive's own prefixes, no link, no absolute or climbing path; and the
 * one entry Renaski writes (the README) carries no credential and no local path. The upstream tree itself is held by
 * its git tree hash and the archive digest, and is published as upstream wrote it.
 */
export function ffmpegArchiveProblems(gz: Buffer, pins: LgplSources): string[] {
  const outer = openArchive('source.tar.gz', gz);
  if (outer.kind !== 'archive' || outer.entries.length !== 1) return ['the FFmpeg source archive is not one gzip stream'];
  const tar = openArchive('source.tar', outer.entries[0]!.data);
  if (tar.kind !== 'archive') return [`the FFmpeg source archive does not hold a readable tar (${tar.kind === 'uninspectable' ? tar.reason : 'not an archive'})`];
  const out: string[] = [];
  const prefix = `ffmpeg-${pins.ffmpeg.version}`;
  if (tar.entries.length !== pins.ffmpeg.sourceArchive.entries) out.push(`the FFmpeg source archive holds ${tar.entries.length} entries, pinned ${pins.ffmpeg.sourceArchive.entries}`);
  if (tar.links.length > 0) out.push(`the FFmpeg source archive holds ${tar.links.length} link(s)`);
  for (const e of tar.entries) {
    if (e.name.startsWith('/') || e.name.split('/').includes('..')) out.push(`the FFmpeg source archive holds the path ${e.name}`);
    else if (!(e.name.startsWith(`${prefix}/`) || e.name.startsWith(`${prefix}-electron-patches/`) || e.name.startsWith(`${prefix}-electron-build/`) || e.name === `${prefix}-README.txt`)) out.push(`the FFmpeg source archive holds ${e.name}, outside its prefixes`);
  }
  const readme = tar.entries.find((e) => e.name === `${prefix}-README.txt`);
  if (!readme) out.push('the FFmpeg source archive has no README');
  else for (const f of contentFindings(readme.data.toString('utf8'))) out.push(`the FFmpeg source README has a finding: ${f.rule}`);
  return out;
}

/** What a source archive may inflate to; past it, it is refused rather than partly read. */
const MAX_TAR_BYTES = 1024 * 1024 * 1024;

/**
 * The pinned digest and size of an upstream file; for a `.tar.gz`, that it is one gzip stream; and for the FFmpeg
 * archive, the digest of the tar inside it (the reproducibility anchor the pins record as `tarSha256`).
 */
function pinnedProblems(e: ExpectedArtifact, bytes: Buffer, pins: LgplSources): string[] {
  const out: string[] = [];
  if (e.pinned && sha256(bytes) !== e.pinned.sha256) out.push(`${e.name} is not the pinned file`);
  if (e.pinned?.bytes !== undefined && bytes.length !== e.pinned.bytes) out.push(`${e.name} is ${bytes.length} bytes, pinned ${e.pinned.bytes}`);
  if (e.name.endsWith('.tar.gz')) {
    let tar: Buffer | undefined;
    try {
      tar = gunzipSync(bytes, { maxOutputLength: MAX_TAR_BYTES });
    } catch {
      out.push(`${e.name} is not a gzip stream`);
    }
    if (tar && e.name === pins.ffmpeg.sourceArchive.file && sha256(tar) !== pins.ffmpeg.sourceArchive.tarSha256) out.push(`the tar inside ${e.name} is not the pinned tar`);
  }
  return out;
}

/** The source files of a `lgpl:sources` folder, read and held to the pins; nothing is copied. Refused as a whole on any problem. */
export function readSources(sourcesDir: string, pins: LgplSources, version: string): { file: ExpectedArtifact; bytes: Buffer }[] {
  const problems: string[] = [];
  const read: { file: ExpectedArtifact; bytes: Buffer }[] = [];
  for (const e of expectedSources(pins, version)) {
    const from = e.role === 'lgpl-sources-manifest' ? 'manifest.json' : e.name;
    let bytes: Buffer;
    try {
      bytes = readRegular(path.join(sourcesDir, from));
    } catch (err) {
      problems.push(err instanceof StagingRefusal ? err.message : `${from} is missing from the sources folder`);
      continue;
    }
    problems.push(...pinnedProblems(e, bytes, pins));
    if (e.role === 'lgpl-sources-manifest') problems.push(...lgplManifestProblems(bytes.toString('utf8'), pins));
    if (e.name === pins.ffmpeg.sourceArchive.file && problems.length === 0) problems.push(...ffmpegArchiveProblems(bytes, pins));
    read.push({ file: e, bytes });
  }
  if (problems.length > 0) throw new StagingRefusal(`the LGPL sources are not the pinned ones:\n  ${problems.join('\n  ')}`);
  return read;
}

/** Copies the verified sources into the candidate under their public names, unchanged. */
export function stageSources(sourcesDir: string, candidate: string, pins: LgplSources, version: string): StagedFile[] {
  return readSources(sourcesDir, pins, version).map(({ file, bytes }) => writeNew(candidate, file.name, bytes));
}
