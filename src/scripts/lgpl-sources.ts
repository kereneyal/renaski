/*
 * `npm run lgpl:sources -- --out <new folder>`: writes the corresponding source
 * of the LGPL libraries the package ships (FFmpeg as Chromium builds it, with
 * the Electron patches and build arguments, and GNU libiconv 1.19), each held to
 * its pin in third-party/lgpl-sources.json. The archives go to the folder given,
 * never into Git. Network and disk only here; the rules are in src/sbom/lgpl-sources.ts.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  archiveFileName,
  archiveProblems,
  argProblems,
  deterministicGzip,
  parseLgplSources,
  pinProblems,
  sha256Hex,
  sha256Sums,
  sortEntries,
  writeTar,
  type TarEntry,
} from '../sbom/lgpl-sources';

class Refusal extends Error {}

const root = path.resolve(__dirname, '..', '..');
const pinsPath = path.join(root, 'third-party', 'lgpl-sources.json');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function fetchBytes(url: string): Promise<Buffer> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 300_000);
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: 'follow' });
    if (!res.ok) throw new Refusal(`${url} answered ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

function git(args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; input?: Buffer } = {}): Buffer {
  return execFileSync('git', args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, input: opts.input, maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
}

async function main(): Promise<number> {
  const outArg = arg('out');
  if (!outArg) {
    process.stderr.write('Usage: npm run lgpl:sources -- --out <new folder>\n');
    return 2;
  }
  const out = path.resolve(outArg);
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Refusal('--out must be a new or empty folder');
  fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-lgpl-'));
  const pins = parseLgplSources(fs.readFileSync(pinsPath, 'utf8'));
  const e = pins.ffmpeg.electron;

  // 1. Chromium's FFmpeg at the pinned commit; its tree is held to the pinned tree.
  const repo = path.join(work, 'ffmpeg.git');
  git(['init', '-q', '--bare', repo]);
  git(['--git-dir', repo, 'fetch', '-q', '--depth', '1', pins.ffmpeg.repository, pins.ffmpeg.commit]);
  const tree = git(['--git-dir', repo, 'rev-parse', 'FETCH_HEAD^{tree}']).toString().trim();
  if (tree !== pins.ffmpeg.treeSha1) throw new Refusal(`the FFmpeg tree is ${tree}, pinned ${pins.ffmpeg.treeSha1}`);
  say(`FFmpeg ${pins.ffmpeg.commit.slice(0, 12)}: tree ${tree.slice(0, 12)} as pinned`);

  // 2. Electron's patches, the order file and the build files, from the pinned tag.
  const order = (await fetchBytes(e.rawBase + e.patchesOrder)).toString('utf8');
  if (sha256Hex(order) !== e.patchesOrderSha256) throw new Refusal(`${e.patchesOrder} is not the pinned file`);
  const patchFiles: { name: string; sha256: string; bytes: Buffer }[] = [];
  for (const p of e.patches) {
    const bytes = await fetchBytes(e.rawBase + p.name);
    patchFiles.push({ name: p.name, sha256: sha256Hex(bytes), bytes });
  }
  const buildFiles: { name: string; sha256: string; bytes: Buffer }[] = [];
  for (const b of e.buildFiles) {
    const bytes = await fetchBytes(e.rawBase + b.name);
    buildFiles.push({ name: b.name, sha256: sha256Hex(bytes), bytes });
  }
  const problems = pinProblems(pins, { patchesOrder: order, patches: patchFiles, buildFiles });
  const argsFile = buildFiles.find((b) => b.name === 'build/args/ffmpeg.gn');
  if (argsFile) problems.push(...argProblems(pins, argsFile.bytes.toString('utf8')));
  if (problems.length > 0) throw new Refusal(`the Electron pins do not hold:\n  ${problems.join('\n  ')}`);
  say(`Electron ${e.version}: ${patchFiles.length} patches and ${buildFiles.length} build files as pinned`);

  // 3. The patches must apply, in order, to the pinned tree (on a scratch index: nothing is written to the checkout).
  const index = path.join(work, 'index');
  const idxEnv = { GIT_INDEX_FILE: index };
  git(['--git-dir', repo, 'read-tree', pins.ffmpeg.commit], { env: idxEnv });
  for (const p of patchFiles) {
    const file = path.join(work, path.basename(p.name));
    fs.writeFileSync(file, p.bytes);
    try {
      git(['--git-dir', repo, 'apply', '--cached', file], { env: idxEnv });
    } catch {
      throw new Refusal(`${p.name} does not apply to the pinned FFmpeg tree, in the pinned order`);
    }
  }
  say(`the ${patchFiles.length} patches apply in order to the tree`);

  // 4. The tree as files, in path order. Symlinks and submodules are refused: the archive must hold only plain files.
  const listing = git(['--git-dir', repo, 'ls-tree', '-r', '-z', '--full-tree', pins.ffmpeg.commit]).toString('latin1').split('\0').filter(Boolean);
  const entries: TarEntry[] = [];
  const prefix = `ffmpeg-${pins.ffmpeg.version}`;
  for (const line of listing) {
    const m = /^(\d{6}) (blob|commit|tree) ([0-9a-f]{40})\t(.+)$/.exec(line);
    if (!m) throw new Refusal(`unreadable tree line: ${line.slice(0, 80)}`);
    const [, mode, kind, sha, name] = m as unknown as [string, string, string, string, string];
    if (kind !== 'blob') throw new Refusal(`${name} is a ${kind}, not a file`);
    if (mode === '120000') throw new Refusal(`${name} is a symbolic link`);
    const data = git(['--git-dir', repo, 'cat-file', 'blob', sha]);
    entries.push({ path: `${prefix}/${Buffer.from(name, 'latin1').toString('utf8')}`, mode: mode === '100755' ? 0o755 : 0o644, data });
  }
  for (const p of patchFiles) entries.push({ path: `${prefix}-electron-patches/${path.basename(p.name)}`, mode: 0o644, data: p.bytes });
  entries.push({ path: `${prefix}-electron-patches/.patches`, mode: 0o644, data: Buffer.from(order) });
  for (const b of buildFiles) entries.push({ path: `${prefix}-electron-build/${b.name}`, mode: 0o644, data: b.bytes });
  const readme = [
    `FFmpeg ${pins.ffmpeg.version} as shipped in Renaski Desktop (corresponding source, LGPL-2.1-or-later).`,
    `Repository: ${pins.ffmpeg.repository}`,
    `Commit: ${pins.ffmpeg.commit} (tree ${pins.ffmpeg.treeSha1}), taken by Chromium ${pins.ffmpeg.chromium}.`,
    `Electron ${e.version} applies the patches in ${prefix}-electron-patches/.patches, in order, to this tree, and builds with the arguments in ${prefix}-electron-build/build/args/ffmpeg.gn.`,
    `Renaski does not modify FFmpeg. The package carries Electron ${e.version}'s codec-free build of this commit: the library Electron publishes as ffmpeg-v${e.version}-darwin-<arch>.zip, built with the arguments above (proprietary_codecs = false, ffmpeg_branding = "Chromium"). It has no H.264, HEVC or AAC decoder, encoder or parser.`,
    'To rebuild the library: apply the patches in order with git apply, then build the ffmpeg target with the arguments above (gn, Chromium toolchain).',
    '',
  ].join('\n');
  entries.push({ path: `${prefix}-README.txt`, mode: 0o644, data: Buffer.from(readme) });
  const tar = writeTar(sortEntries(entries));
  const ffFile = archiveFileName(pins);
  const ffGz = deterministicGzip(zlib, tar);
  // The archive must be the one the pins record, byte for byte: what is offered as the source is what was reviewed.
  const archive = archiveProblems(pins, { file: ffFile, bytes: ffGz.length, entries: entries.length, sha256: sha256Hex(ffGz), tarSha256: sha256Hex(tar) });
  if (archive.length > 0) throw new Refusal(`the FFmpeg source archive is not the pinned one:\n  ${archive.join('\n  ')}`);
  fs.writeFileSync(path.join(out, ffFile), ffGz);
  say(`${ffFile}: ${entries.length} entries, ${ffGz.length} bytes, tar sha256 ${sha256Hex(tar).slice(0, 12)}`);

  // 5. libiconv 1.19: the tarball and its signature, each held to its pin. The signature is checked by digest only: no GPG key is pinned here.
  const iconvBytes = await fetchBytes(pins.libiconv.url);
  if (iconvBytes.length !== pins.libiconv.bytes || sha256Hex(iconvBytes) !== pins.libiconv.sha256) throw new Refusal(`${pins.libiconv.url} is not the pinned archive`);
  const sigBytes = await fetchBytes(pins.libiconv.signatureUrl);
  if (sha256Hex(sigBytes) !== pins.libiconv.signatureSha256) throw new Refusal(`${pins.libiconv.signatureUrl} is not the pinned signature`);
  const iconvName = path.basename(new URL(pins.libiconv.url).pathname);
  fs.writeFileSync(path.join(out, iconvName), iconvBytes);
  fs.writeFileSync(path.join(out, `${iconvName}.sig`), sigBytes);
  say(`${iconvName}: as pinned (${iconvBytes.length} bytes)`);

  // 6. The manifest and the checksum file, for the archives written here.
  const records = [
    { file: ffFile, sha256: sha256Hex(ffGz), bytes: ffGz.length, tarSha256: sha256Hex(tar) },
    { file: iconvName, sha256: pins.libiconv.sha256, bytes: iconvBytes.length },
    { file: `${iconvName}.sig`, sha256: pins.libiconv.signatureSha256, bytes: sigBytes.length },
  ];
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify({ format: 'renaski-lgpl-sources-manifest/1', pins: 'third-party/lgpl-sources.json', archives: records }, null, 2)}\n`);
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), sha256Sums(records));
  fs.rmSync(work, { recursive: true, force: true });
  process.stdout.write(`\nWritten to ${out}\n`);
  return 0;
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(`Refused: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(err instanceof Refusal ? 3 : 1);
  });
