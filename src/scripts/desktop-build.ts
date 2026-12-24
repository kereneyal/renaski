// `npm run desktop:build -- --source <clean checkout> --out <new folder> --arch arm64|x64|both (--synthetic-terms "<a>, <b>" | personal terms) [--commit <sha>]`
//
// The local macOS build (ADR 1064, P1-4): one .app and one .dmg per
// architecture, made from a clean checkout and kept on this machine. Nothing is
// uploaded, notarized or distributed; the signing is ad hoc.
//
//   1. the checkout is verified clean (twice: before and after the builds)
//   2. per architecture: the production dependencies are installed from the
//      lockfile for that architecture; Postgres's library links are made — at
//      build time, so the app never writes into itself — and then the Prisma
//      CLI, its schema engine, what only they load and the query compilers of
//      other databases are removed (ADR 1069). No Prisma engine ships: the
//      client, generated and compiled by `npm run build`, talks to Postgres
//      through the pg driver adapter (ADR 1071)
//   3. the allowlisted files and those dependencies are staged into one folder,
//      with a package.json written field by field (packaging/app-manifest.ts)
//   4. electron-builder (asar off) packs the .app; its files are compared with
//      the staged ones, and any difference but the known ones stops the build
//   5. every Mach-O file and bundle is signed ad hoc
//   6. the privacy gate reads the whole .app: fail closed
//   7. only then the .dmg is made; it is mounted read-only, read again by the
//      gate, and its .app is compared with step 6's manifest, file by file
//
// The personal-term scan is local: terms come from PRIVACY_GUARD_TERMS /
// PRIVACY_GUARD_TERMS_FILE / .privacy-terms, as `npm run privacy:scan` reads
// them. --synthetic-terms stands in for them in QA runs, and the summary then
// says the result is not a release clearance.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { APP_PACKAGE_IN_APP, appPackageJson, buildChannel, releaseChannelProblem, type BuildChannel } from '../packaging/app-manifest';
import { architectureProblems, electronInstallEnv, requiredMachO, sliceFor, type Cpu } from '../packaging/architecture';
import { readTreeMachO, slicesOf } from '../packaging/architecture-io';
import { toCycloneDx } from '../sbom/cyclonedx';
import { buildInventory, opensslLibrariesUnder } from '../sbom/inventory';
import { opensslSourceProblems } from '../sbom/openssl-pins';
import { buildNotices } from '../sbom/notices';
import { lgplNoticeProblems } from '../sbom/lgpl-policy';
import { loadLgplSources, loadSourceArchives, loadThirdParty } from '../sbom/third-party-io';
import { codecFreeLibraryProblems, type LgplSources } from '../sbom/lgpl-sources';
import { signApp } from '../signing/sign';
import { identityProblems, type Identity } from '../packaging/identity';
import { readIconState } from '../brand/icon-io';
import { noticesCarryRights } from '../brand/rights-notice';
import { dedupeNativeBundle } from '../packaging/native-dedupe-io';
import { pruneNativeBundle } from '../packaging/native-prune-io';
import { pruneCli } from '../packaging/prisma-cli-prune-io';
import { pruneTypeScript } from '../packaging/typescript-prune-io';
import { npmPinOf, npmPinProblem } from '../packaging/npm-pin';
import { assertClean, git, Refusal, stagePayload } from '../packaging/checkout';
import { termMatcher } from '../packaging/private-terms';
import { approvedRightsLines, NOTICES_IN_APP as PACKAGED_NOTICES, type ApprovedTermLine } from '../packaging/rights-allowance';
import { approvedSigningCertificate, type ApprovedSigningCertificate } from '../packaging/signing-allowance';
import { describeGate, scanPackage, type GateResult, type ManifestEntry, type TermSource } from '../packaging/scan';
import { readTree } from '../packaging/tree';
import { parseTerms } from '../privacy/guard';
import { loadPrivateTerms } from '../privacy/terms-source';

const REFUSED = 2;

interface ArchPlan {
  /** npm's name for the CPU, and the electron-builder flag. */
  cpu: 'arm64' | 'x64';
  /** The Postgres package that carries this architecture's binaries (`local/postgres-setup.ts:PLATFORM_PACKAGES`). */
  postgres: string;
  /** electron-builder's folder for it under its output. */
  builderDir: 'mac-arm64' | 'mac';
}

const ARCHES: Record<'arm64' | 'x64', ArchPlan> = {
  arm64: { cpu: 'arm64', postgres: '@embedded-postgres/darwin-arm64', builderDir: 'mac-arm64' },
  x64: { cpu: 'x64', postgres: '@embedded-postgres/darwin-x64', builderDir: 'mac' },
};

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const say = (line: string): void => void process.stdout.write(`${new Date().toISOString().slice(11, 19)}  ${line}\n`);

/** An empty npm config of the build's own (a folder next to the output), so no registry login of the developer's is read; npm refuses the same file for both levels. */
let toolDir = '';
function npmConfigFile(level: 'user' | 'global'): string {
  const file = path.join(toolDir, `npmrc-${level}`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, '');
  return file;
}

/** `npm --version` of the npm on the PATH `run` uses, read before anything is written (no tool folder exists yet). */
function npmVersion(cwd: string): string {
  const result = spawnSync('npm', ['--version'], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '' } });
  if (result.error || result.status !== 0) throw new Refusal(`npm --version failed: ${String(result.error ?? result.stderr).trim().split('\n').at(-1)}`);
  return result.stdout;
}

/** Runs a program with a small environment of the build's own: no token, key or login from the terminal it was started in. */
function run(file: string, args: string[], cwd: string, extraEnv: Record<string, string> = {}, quiet = true): string {
  const result = spawnSync(file, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: process.env.HOME ?? '',
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      LANG: 'en_US.UTF-8',
      // The build's own tool settings, not the developer's: no npm login or registry override is read.
      npm_config_userconfig: npmConfigFile('user'),
      npm_config_globalconfig: npmConfigFile('global'),
      CHECKPOINT_DISABLE: '1',
      ...extraEnv,
    },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (!quiet) process.stderr.write(result.stdout ?? '');
    throw new Refusal(`${path.basename(file)} ${args[0] ?? ''} failed (exit ${result.status}):\n${(result.stderr || result.stdout || '').trim().split('\n').slice(-12).join('\n')}`);
  }
  return result.stdout;
}

const sha256File = (file: string): string => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** The terms the gate looks for, and the lines of approved material where one may stand (packaging/rights-allowance.ts). */
interface Terms {
  terms: string[];
  source: TermSource;
  allowed: readonly ApprovedTermLine[];
  /** The approved Developer ID certificate, set aside only inside code signatures (packaging/signing-allowance.ts). Only `--package-app` takes one. */
  signing?: ApprovedSigningCertificate;
}

/**
 * Where the terms for this run come from, and whose they are. `root`: the checkout whose icon record says which
 * rights notice is approved; when none verifies, no line is allowed.
 */
function termSource(root: string): Terms {
  const allowed = approvedRightsLines(readIconState(root).rights);
  const synthetic = arg('synthetic-terms');
  if (synthetic !== undefined) return { terms: parseTerms(synthetic), source: 'synthetic', allowed };
  return { terms: loadPrivateTerms().terms, source: 'personal', allowed };
}

// --- 2. per-architecture install -------------------------------------------

function installDependencies(source: string, arch: ArchPlan, work: string): string {
  const dir = path.join(work, 'install');
  fs.mkdirSync(dir, { recursive: true });
  // The tracked files, as committed — never the working copy.
  for (const file of ['package.json', 'package-lock.json']) fs.writeFileSync(path.join(dir, file), git(source, ['show', `HEAD:${file}`]));
  const cache = path.join(work, 'cache');
  const env = { XDG_CACHE_HOME: cache };

  say(`${arch.cpu}: installing production dependencies from the lockfile`);
  // No install script runs: the three that matter are done below, by name, for this architecture.
  run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--os=darwin', `--cpu=${arch.cpu}`, '--no-audit', '--no-fund'], dir, env);

  // Postgres's library links are made now, so the packaged app never has to write into itself (ADR 1064, B3).
  const pgDir = path.join(dir, 'node_modules', ...arch.postgres.split('/'));
  if (!fs.existsSync(pgDir)) throw new Refusal(`${arch.postgres} was not installed`);
  run(process.execPath, ['scripts/hydrate-symlinks.js'], pgDir, env);
  // The package ships each library under several names as separate copies of the same bytes. What nothing asks for is
  // removed and the other names become links, after the bytes are shown identical and the bundle shown to still load.
  const dedupe = dedupeNativeBundle(path.join(pgDir, 'native'));
  say(`${arch.cpu}: Postgres libraries: ${dedupe.groups} groups of identical copies, ${dedupe.removed.length} names nobody asks for removed, ${dedupe.linked.length} turned into links, ${((dedupe.bytesBefore - dedupe.bytesAfter) / 1048576).toFixed(0)} MB less (${dedupe.asked} names asked for, all still resolve)`);

  // Extension modules that cannot load on any machine (they ask for an interpreter in EDB's installer folder, or a library the package never held) go with their extensions.
  const pruned = pruneNativeBundle(path.join(pgDir, 'native'));
  say(`${arch.cpu}: Postgres: ${pruned.libs.length} modules that cannot load and ${pruned.extensionFiles.length} files of their extensions removed (${(pruned.bytes / 1048576).toFixed(1)} MB); no unresolved dependency is left`);

  // Prisma 7 (ADR 1071): no engine to fetch and no client to generate here. The client was generated into
  // src/generated/prisma from the tracked schema and compiled into dist/ with the app (the build step below); it talks
  // to Postgres through @prisma/adapter-pg and loads PostgreSQL's WebAssembly query compiler from @prisma/client.
  // The desktop app migrates with its own runner (ADR 1068): the CLI, its schema engine and what only they load leave
  // the install now, against the expected list, with the query compilers of the other databases, and nothing of them
  // may be left (ADR 1069).
  const cli = pruneCli(dir);
  say(`${arch.cpu}: Prisma CLI: ${cli.removed.length} packages only the CLI loads removed, and ${cli.compilers.length} query compilers for other databases (${(cli.bytes / 1048576).toFixed(1)} MB; prisma, @prisma/engines with the schema engine, …); ${cli.kept} packages stay, no Prisma engine among them`);

  // The TypeScript compiler arrives as @prisma/client's optional peer, with a native tsc for this CPU; nothing the app
  // runs loads it. It leaves the install by the rule the stage and the gate refuse it with (rules.ts:typeScriptToolchain).
  const ts = pruneTypeScript(dir);
  say(`${arch.cpu}: TypeScript compiler: ${ts.removed.length} paths removed (${(ts.bytes / 1048576).toFixed(1)} MB; ${ts.removed.map((r) => r.replace(/^node_modules\//, '')).join(', ') || 'none installed'})`);
  return dir;
}

// --- 3. staging --------------------------------------------------------------

/** The staged payload in two folders: everything but the dependencies (electron-builder packs it), and the dependencies (copied in whole afterwards, so no tool rewrites or drops a file of them). */
interface Staged {
  code: string;
  modules: string;
  /** The package.json the app ships, whole. The copy inside `code` has no dependency list, so electron-builder does not go looking for them. */
  packageJson: string;
}

function stageApp(source: string, install: string, work: string, channel: BuildChannel): Staged {
  const stage = path.join(work, 'stage');
  const selection = stagePayload({ checkout: source, install }, stage);
  // The app needs neither the lockfile (nothing installs from it) nor the repository's package.json (replaced below).
  fs.rmSync(path.join(stage, 'package-lock.json'), { force: true });
  const rootPackage = JSON.parse(git(source, ['show', 'HEAD:package.json'])) as Record<string, unknown>;
  const whole = appPackageJson(rootPackage, channel);
  const packageJson = path.join(work, 'app-package.json');
  fs.writeFileSync(packageJson, `${JSON.stringify(whole, null, 2)}\n`);
  const { dependencies: _dependencies, overrides: _overrides, ...forBuilder } = whole;
  fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(forBuilder, null, 2)}\n`);
  const modules = path.join(work, 'stage-node_modules');
  fs.renameSync(path.join(stage, 'node_modules'), modules);
  say(`staged ${selection.included.length} files and links (${selection.excluded.length} left out by the allowlist's exceptions)`);
  return { code: stage, modules, packageJson };
}

// --- 4. electron-builder -----------------------------------------------------

function pack(source: string, arch: ArchPlan, staged: Staged, work: string): string {
  const desktop = path.join(source, 'desktop');
  const out = path.join(work, 'builder');
  const env: Record<string, string> = {};
  // The Electron the installer put here is used only when its own binary carries this build's architecture (the x64 fix): the
  // process's architecture says nothing about the download. Any other is fetched by electron-builder for the flag it was given.
  const electronBinary = path.join(desktop, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
  const localSlices = fs.existsSync(electronBinary) ? slicesOf(electronBinary) : null;
  if (localSlices?.includes(sliceFor(arch.cpu))) env.RENASKI_ELECTRON_DIST = path.join(desktop, 'node_modules', 'electron', 'dist');
  say(`${arch.cpu}: electron-builder (asar off)`);
  run(
    path.join(desktop, 'node_modules', '.bin', 'electron-builder'),
    ['--projectDir', desktop, '--config', path.join(desktop, 'electron-builder.config.cjs'), '--mac', 'dir', `--${arch.cpu}`, `--config.directories.app=${staged.code}`, `--config.directories.output=${out}`, '--publish', 'never'],
    desktop,
    { ...env, ELECTRON_BUILDER_CACHE: path.join(work, 'builder-cache'), CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    false,
  );
  const app = path.join(out, arch.builderDir, 'Renaski.app');
  if (!fs.existsSync(app)) throw new Refusal(`electron-builder made no ${arch.builderDir}/Renaski.app`);
  const icon = readIconState(source);
  const built = path.join(app, 'Contents', 'Resources', 'icon.icns');
  const builtSha = fs.existsSync(built) ? createHash('sha256').update(fs.readFileSync(built)).digest('hex') : '';
  if (!icon.approvedSha256 || builtSha !== icon.approvedSha256) throw new Refusal(`${arch.cpu}: the app's icon.icns (${builtSha.slice(0, 12) || 'missing'}) is not Renaski's approved icon (${icon.approvedSha256?.slice(0, 12) ?? icon.problems.join('; ')})`);
  say(`${arch.cpu}: icon ${builtSha.slice(0, 12)}… is the approved one`);
  // Electron's own welcome app, which it would fall back to; ours is the only app in this one.
  fs.rmSync(path.join(app, 'Contents', 'Resources', 'default_app.asar'), { force: true });
  const inApp = path.join(app, 'Contents', 'Resources', 'app');
  // The dependencies go in as they are (`ditto` keeps links, modes and signatures), and the package.json as the build wrote it.
  execFileSync('ditto', [staged.modules, path.join(inApp, 'node_modules')]);
  fs.copyFileSync(staged.packageJson, path.join(inApp, 'package.json'));
  installCodecFreeFfmpeg(source, arch.cpu, work, app);
  removeDuplicateLicences(app);
  return app;
}

const FFMPEG_IN_APP = ['Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Libraries', 'libffmpeg.dylib'];

/**
 * The owner's codec decision (2026-12-14): the package carries Electron's codec-free FFmpeg, not the Chromium build
 * with H.264 and AAC that Electron's framework comes with. The pinned asset of the pinned Electron replaces it before
 * anything is signed: the zip and the library are held to their pins, and the library to `codecFreeLibraryProblems`.
 */
function installCodecFreeFfmpeg(source: string, cpu: Cpu, work: string, app: string): void {
  const pins = loadLgplSources(source, loadThirdParty(source).index);
  const asset = pins.ffmpeg.codecFreeBinary[cpu];
  const dir = path.join(work, 'codec-free-ffmpeg');
  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, path.basename(new URL(asset.url).pathname));
  run('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--output', zip, asset.url], dir);
  if (sha256File(zip) !== asset.zipSha256) throw new Refusal(`${cpu}: the codec-free FFmpeg zip is not the pinned one`);
  run('unzip', ['-q', '-o', zip, 'libffmpeg.dylib', '-d', path.join(dir, 'x')], dir);
  const lib = path.join(dir, 'x', 'libffmpeg.dylib');
  if (!fs.lstatSync(lib).isFile() || sha256File(lib) !== asset.dylibSha256) throw new Refusal(`${cpu}: the codec-free libffmpeg.dylib is not the pinned one`);
  const target = path.join(app, ...FFMPEG_IN_APP);
  if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) throw new Refusal(`${cpu}: the app holds no libffmpeg.dylib to replace`);
  fs.copyFileSync(lib, target);
  const facts = requireCodecFreeFfmpeg(app, pins, cpu);
  const record = { format: 'renaski-ffmpeg/1', arch: cpu, electron: pins.ffmpeg.electron.version, ffmpegVersion: pins.ffmpeg.version, ffmpegCommit: pins.ffmpeg.commit, asset: asset.url, zipSha256: asset.zipSha256, sha256: facts.sha256, loads: facts.loads };
  fs.writeFileSync(path.join(work, 'ffmpeg.json'), `${JSON.stringify(record, null, 2)}\n`);
  say(`${cpu}: libffmpeg.dylib is Electron ${pins.ffmpeg.electron.version}'s codec-free build (${facts.sha256.slice(0, 12)}…): no H.264, HEVC or AAC; LGPL 2.1 or later`);
}

/** Reads the app's libffmpeg.dylib and refuses it unless it is the pinned codec-free build for this architecture. */
function requireCodecFreeFfmpeg(app: string, pins: LgplSources, cpu: Cpu): { sha256: string; loads: string[] } {
  const lib = path.join(app, ...FFMPEG_IN_APP);
  if (!fs.lstatSync(lib, { throwIfNoEntry: false })?.isFile()) throw new Refusal(`${cpu}: the app holds no regular libffmpeg.dylib`);
  const tool = (file: string, args: string[]): string => execFileSync(file, [...args, lib], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const loads = tool('otool', ['-L']).split('\n').slice(1).map((l) => l.trim().split(' (')[0]!).filter(Boolean);
  const bytes = fs.readFileSync(lib);
  const strings = (bytes.toString('latin1').match(/[\x20-\x7e]{6,}/g) ?? []).join('\n');
  const facts = { sha256: createHash('sha256').update(bytes).digest('hex'), exported: tool('nm', ['-gU']), allSymbols: tool('nm', ['-a']), loads, strings };
  const problems = codecFreeLibraryProblems(pins, cpu, facts);
  if (problems.length > 0) throw new Refusal(`${cpu}: libffmpeg.dylib is not the codec-free build the notices describe: ${problems.join('; ')}`);
  return { sha256: facts.sha256, loads };
}

/**
 * Electron's Intel build also puts its licence files at the top of Resources, beside the copies under licenses/.
 * A copy the licenses/ folder already holds, byte for byte, is removed, so the notices name each text once.
 */
function removeDuplicateLicences(app: string): void {
  const resources = path.join(app, 'Contents', 'Resources');
  for (const name of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) {
    const top = path.join(resources, name);
    const kept = path.join(resources, 'licenses', name);
    if (fs.existsSync(top) && fs.existsSync(kept) && fs.readFileSync(top).equals(fs.readFileSync(kept))) fs.rmSync(top);
  }
}

/** Every file's hash and every link's target under a folder, by path: hashed one file at a time, never held. */
function hashTree(root: string, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (dir: string, rel: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) out.set(`${prefix}${name}`, `link:${fs.readlinkSync(full)}`);
      else if (entry.isDirectory()) visit(full, name);
      else if (entry.isFile()) out.set(`${prefix}${name}`, sha256File(full));
    }
  };
  visit(root, '');
  return out;
}

/** The staged files and what the .app holds of them: electron-builder may not drop, add or change a file of the payload. */
function comparePacked(staged: Staged, app: string): void {
  const a = new Map([...hashTree(staged.code), ...hashTree(staged.modules, 'node_modules/')]);
  a.set('package.json', sha256File(staged.packageJson));
  const b = hashTree(path.join(app, 'Contents', 'Resources', 'app'));
  const missing = [...a.keys()].filter((p) => !b.has(p));
  const added = [...b.keys()].filter((p) => !a.has(p));
  const changed = [...a.keys()].filter((p) => b.has(p) && a.get(p) !== b.get(p));
  if (missing.length + added.length + changed.length > 0) {
    throw new Refusal(
      `electron-builder changed the payload: ${missing.length} missing (e.g. ${missing[0] ?? '-'}), ${added.length} added (e.g. ${added[0] ?? '-'}), ${changed.length} changed (e.g. ${changed[0] ?? '-'})`,
    );
  }
  say(`the .app's app folder equals the staged payload (${a.size} entries)`);
}

// --- 5. ad-hoc signing -------------------------------------------------------

const MACHO_MAGICS = new Set([0xfeedfacf, 0xfeedface, 0xcffaedfe, 0xcefaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca]);

function isMachO(file: string): boolean {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(8);
    if (fs.readSync(fd, head, 0, 8, 0) < 8) return false;
    const magic = head.readUInt32BE(0);
    if (!MACHO_MAGICS.has(magic)) return false;
    // A fat file and a Java class file share 0xcafebabe; a fat file counts few architectures.
    return magic !== 0xcafebabe && magic !== 0xbebafeca ? true : head.readUInt32BE(4) < 16;
  } finally {
    fs.closeSync(fd);
  }
}

/** Ad-hoc signs every Mach-O file, then every bundle, deepest first. For local testing only: it is no identity, and notarization needs a Developer ID (P3). */
function signAdHoc(app: string, hardened: boolean): { files: number; bundles: number } {
  // `--hardened`: the local half of the signing work (P3-M1a): the hardened runtime and the policy's entitlements, in the plan's order; `disable-library-validation` stays on as local scaffolding only (see signing-architecture.md).
  if (hardened) return signApp(app, { hardened: true, scaffold: true });
  const machos: string[] = [];
  const bundles: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (/\.(framework|app|xpc)$/.test(entry.name)) bundles.push(full);
        visit(full);
      } else if (entry.isFile() && isMachO(full)) machos.push(full);
    }
  };
  visit(app);
  bundles.push(app);
  const sign = (target: string): void => void execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', target], { stdio: ['ignore', 'ignore', 'pipe'] });
  // Deepest first: a framework's own binary cannot be signed until the code nested beside it is.
  for (const file of machos.sort((x, y) => y.split(path.sep).length - x.split(path.sep).length)) sign(file);
  for (const bundle of bundles.sort((x, y) => y.split(path.sep).length - x.split(path.sep).length)) sign(bundle);
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: ['ignore', 'ignore', 'pipe'] });
  return { files: machos.length, bundles: bundles.length };
}

// --- 6/7. the gate, the disk image, and the comparison -----------------------

function gate(dir: string, allow: { path: string; target: string }[], terms: Terms): GateResult {
  const tree = readTree(dir, allow);
  return scanPackage(tree.files, termMatcher(terms.terms), tree.problems, terms.source, tree.links, terms.allowed, terms.signing);
}

function requireClean(result: GateResult, what: string): void {
  if (result.status !== 'clean') throw new Refusal(`the privacy gate did not pass on ${what}:\n${describeGate(result)}`);
  say(`privacy gate on ${what}: ${result.termSource === 'synthetic' ? 'clean against SYNTHETIC terms (not a release clearance)' : 'clean'}, ${result.manifest.length} entries`);
}

function entryMap(manifest: readonly ManifestEntry[], prefix: string): Map<string, string> {
  return new Map(manifest.filter((e) => e.path.startsWith(prefix)).map((e) => [e.path.slice(prefix.length), `${e.kind}:${e.sha256}:${e.size}`]));
}

/** A release candidate's packed app must say `release` itself (packaging/app-manifest.ts); any other build is left as it is. */
function requireReleaseChannel(app: string, releaseCandidate: boolean): void {
  if (!releaseCandidate) return;
  const problem = releaseChannelProblem(JSON.parse(fs.readFileSync(path.join(app, APP_PACKAGE_IN_APP), 'utf8')));
  if (problem) throw new Refusal(`a release candidate is a release-channel app: ${problem}`);
}

/** The channel the app was packed for, as its own package.json says: `release` only when it says so exactly. */
function channelOf(app: string): BuildChannel {
  const file = path.join(app, APP_PACKAGE_IN_APP);
  return fs.existsSync(file) && releaseChannelProblem(JSON.parse(fs.readFileSync(file, 'utf8'))) === null ? 'release' : 'local-qa';
}

function makeDmg(app: string, work: string, version: string, arch: ArchPlan): string {
  const root = path.join(work, 'dmg-root');
  fs.mkdirSync(root, { recursive: true });
  // `ditto` keeps the links, modes and signatures of the .app as they are.
  execFileSync('ditto', [app, path.join(root, 'Renaski.app')]);
  fs.symlinkSync('/Applications', path.join(root, 'Applications'));
  // A local build's image says so in its name; a release-channel app's does not.
  const file = path.join(work, `Renaski-${version}-${arch.cpu}${channelOf(app) === 'release' ? '' : '-local'}.dmg`);
  execFileSync('hdiutil', ['create', '-volname', 'Renaski', '-srcfolder', root, '-fs', 'HFS+', '-format', 'UDZO', '-ov', file], { stdio: ['ignore', 'ignore', 'pipe'] });
  fs.rmSync(root, { recursive: true });
  return file;
}

/** Mounts the image read-only, has the gate read what is on it, and compares its .app with the one the gate read before. */
function verifyDmg(dmg: string, work: string, appManifest: readonly ManifestEntry[], terms: Terms): GateResult {
  const mount = path.join(work, 'mount');
  fs.mkdirSync(mount);
  execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', mount, dmg], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const names = fs.readdirSync(mount).sort();
    // Exactly the app and the link to /Applications: Finder layout files, backgrounds and anything else are not expected.
    if (names.join('|') !== 'Applications|Renaski.app') throw new Refusal(`the disk image holds ${names.join(', ')}, not just Renaski.app and Applications`);
    const result = gate(mount, [{ path: 'Applications', target: '/Applications' }], terms);
    requireClean(result, 'the mounted disk image');
    const before = entryMap(appManifest, 'Renaski.app/');
    const after = entryMap(result.manifest, 'Renaski.app/');
    const different = [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p));
    if (different.length > 0) throw new Refusal(`the disk image's app differs from the scanned one in ${different.length} entries, e.g. ${different[0]}`);
    say(`the disk image's app equals the scanned one (${before.size} entries)`);
    return result;
  } finally {
    execFileSync('hdiutil', ['detach', mount], { stdio: ['ignore', 'ignore', 'ignore'] });
  }
}

/** The SBOM, the third-party notices and the report of the finished .app, beside the artifacts (never inside the app, never uploaded). A file no component owns stops the build. */
const NOTICES_IN_APP = PACKAGED_NOTICES;

/** Puts the third-party notices into the app, before it is signed (the package must carry them), and refuses an app that cannot. */
function embedNotices(app: string, source: string, cpu: 'arm64' | 'x64', releaseCandidate: boolean): void {
  const thirdParty = loadThirdParty(source);
  const icon = readIconState(source);
  const lgplPins = loadLgplSources(source, thirdParty.index);
  const sources = loadSourceArchives(source, lgplPins);
  const inventory = buildInventory(app, { arch: cpu, thirdParty: thirdParty.index, approvedIconSha256: icon.approvedSha256, iconRights: icon.rights, lgplSources: lgplPins });
  if (inventory.unclaimed.length > 0) throw new Refusal(`${inventory.unclaimed.length} file(s) in the ${cpu} app belong to no component of the SBOM, e.g. ${inventory.unclaimed[0]}`);
  // The notices say the FFmpeg is the codec-free build: held to that before they are written.
  requireCodecFreeFfmpeg(app, lgplPins, cpu);
  const notices = buildNotices(inventory, thirdParty.readText(app), icon.rights, sources);
  if (icon.rights && !noticesCarryRights(notices.text, icon.rights)) throw new Refusal(`${cpu}: the packaged notices do not carry the owner's rights notice for the icon`);
  // The LGPL libraries: none that was not reviewed, each with its source, its text and its pinned version, and notices that say so for this build.
  const lgpl = inventory.findings.filter((f) => f.level === 'blocker' && f.code.startsWith('lgpl-'));
  if (lgpl.length > 0) throw new Refusal(`${cpu}: ${lgpl.map((f) => `${f.component}: ${f.message}`).join('; ')}`);
  const lgplNotice = lgplNoticeProblems(notices.text, inventory.components, inventory.components.find((c) => c.ref.startsWith('native:electron@'))?.version, sources);
  if (lgplNotice.length > 0) throw new Refusal(`${cpu}: the packaged notices do not hold the LGPL obligations: ${lgplNotice.join('; ')}`);
  if (releaseCandidate && notices.missing.length > 0) throw new Refusal(`a release candidate needs every licence text: missing for ${notices.missing.slice(0, 4).join(', ')}${notices.missing.length > 4 ? ' and more' : ''}`);
  fs.mkdirSync(path.dirname(path.join(app, NOTICES_IN_APP)), { recursive: true });
  fs.writeFileSync(path.join(app, NOTICES_IN_APP), notices.text);
  say(`${cpu}: third-party notices written into the app (${notices.missing.length} text(s) still missing, ${notices.reconstructed.length} written from the standard MIT text)`);
}

/** The SBOM, the third-party notices and the report of the finished .app, beside the artifacts (never uploaded). A file no component owns stops the build; a release candidate also stops on any blocker. */
function writeSbom(app: string, source: string, cpu: 'arm64' | 'x64', dir: string, releaseCandidate: boolean): { components: number; blockers: number; review: number } {
  const thirdParty = loadThirdParty(source);
  const icon = readIconState(source);
  const lgplPins = loadLgplSources(source, thirdParty.index);
  const sources = loadSourceArchives(source, lgplPins);
  const inventory = buildInventory(app, { arch: cpu, thirdParty: thirdParty.index, approvedIconSha256: icon.approvedSha256, iconRights: icon.rights, lgplSources: lgplPins });
  if (inventory.unclaimed.length > 0) throw new Refusal(`${inventory.unclaimed.length} file(s) in the ${cpu} app belong to no component of the SBOM, e.g. ${inventory.unclaimed[0]}`);
  const notices = buildNotices(inventory, thirdParty.readText(app), icon.rights, sources);
  if (icon.rights && !noticesCarryRights(notices.text, icon.rights)) throw new Refusal(`${cpu}: the SBOM's notices do not carry the owner's rights notice for the icon`);
  const blockers = inventory.findings.filter((f) => f.level === 'blocker');
  if (releaseCandidate && blockers.length > 0) throw new Refusal(`a release candidate has no blocker: ${blockers.length} stand, e.g. ${blockers[0]!.code} on ${blockers[0]!.component}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'sbom.cdx.json'), toCycloneDx(inventory));
  fs.writeFileSync(path.join(dir, 'third-party-licenses.txt'), notices.text);
  const review = inventory.findings.filter((f) => f.level === 'review').length;
  fs.writeFileSync(path.join(dir, 'sbom-report.json'), `${JSON.stringify({ arch: cpu, files: inventory.fileCount, components: inventory.components.length, noticesMissing: notices.missing, noticesReconstructed: notices.reconstructed, findings: inventory.findings }, null, 2)}\n`);
  say(`${cpu}: SBOM of ${inventory.components.length} components (${blockers.length} blocker(s), ${review} to review: see sbom/sbom-report.json)`);
  return { components: inventory.components.length, blockers: blockers.length, review };
}

interface Built {
  arch: string;
  app: string;
  dmg: string;
  dmgSha256: string;
  dmgBytes: number;
  appBytes: number;
  entries: number;
  signed: { files: number; bundles: number };
  termSource: TermSource;
  sbom: { components: number; blockers: number; review: number };
}

function dirBytes(dir: string): number {
  return Number(execFileSync('du', ['-sk', dir], { encoding: 'utf8' }).split('\t')[0]) * 1024;
}

interface BuiltUnsigned {
  arch: string;
  app: string;
  appBytes: number;
  entries: number;
  termSource: TermSource;
  sbom: { components: number; blockers: number; review: number };
}

/**
 * The OpenSSL libraries of the staged npm package, before any signing, are the
 * files the record pins: the source digest is checked here, the canonical digest
 * on every inventory afterwards (src/sbom/openssl-pins.ts). Refuses otherwise.
 */
function requireOpensslSource(modules: string, checkout: string): void {
  const pins = loadThirdParty(checkout).index.bindings.postgresBundle.payloadLibraries;
  if (!pins) throw new Refusal('the licence record pins no OpenSSL libraries (bindings.postgresBundle.payloadLibraries)');
  const folder = path.join(modules, '@embedded-postgres');
  if (!fs.existsSync(folder)) throw new Refusal('the staged dependencies hold no @embedded-postgres package');
  const problems = opensslSourceProblems(pins, opensslLibrariesUnder(folder));
  if (problems.length > 0) throw new Refusal(`the staged OpenSSL libraries are not the npm originals: ${problems.join('; ')}`);
  say('the staged OpenSSL libraries are the npm originals the record pins');
}

/** The unsigned application only (P3-M1b1): staged, packed, noticed, read by the privacy gate and the SBOM. Not signed, no disk image: those are later steps of `desktop:release`, in that order. */
/**
 * The packed app must be the architecture it was asked for, before anything is made from it: every Mach-O file carries that
 * CPU's slice, the executable and Electron's framework among them. The result is written beside the build (requested and observed).
 */
function assertArchitecture(app: string, cpu: Cpu, work: string): void {
  const files = readTreeMachO(app);
  const [executable, framework] = requiredMachO('Renaski');
  const problems = architectureProblems(files, cpu, [executable, framework]);
  const observed = { executable: slicesOf(path.join(app, executable)), electronFramework: slicesOf(path.join(app, framework)) };
  fs.writeFileSync(path.join(work, 'architecture.json'), `${JSON.stringify({ requested: cpu, slice: sliceFor(cpu), observed, filesChecked: files.length, machoFiles: files.filter((f) => f.slices !== null).length, problems }, null, 2)}\n`);
  if (problems.length > 0) throw new Refusal(`${cpu}: the packed app is not ${cpu} (${problems.length} problem(s)): ${problems.slice(0, 4).join('; ')}`);
  say(`${cpu}: architecture checked (${files.filter((f) => f.slices !== null).length} Mach-O files carry ${sliceFor(cpu)})`);
}

function buildUnsigned(source: string, out: string, arch: ArchPlan, terms: Terms, releaseCandidate: boolean): BuiltUnsigned {
  const work = path.join(out, arch.cpu);
  fs.mkdirSync(work, { recursive: true });
  const install = installDependencies(source, arch, work);
  const staged = stageApp(source, install, work, buildChannel(releaseCandidate));
  requireOpensslSource(staged.modules, source);
  const app = pack(source, arch, staged, work);
  assertArchitecture(app, arch.cpu, work);
  comparePacked(staged, app);
  requireReleaseChannel(app, releaseCandidate);
  embedNotices(app, source, arch.cpu, releaseCandidate);
  const holder = path.join(work, 'scan');
  fs.mkdirSync(holder);
  execFileSync('ditto', [app, path.join(holder, 'Renaski.app')]);
  const scanned = gate(holder, [], terms);
  requireClean(scanned, `${arch.cpu} unsigned Renaski.app`);
  fs.writeFileSync(path.join(work, 'manifest-app-unsigned.json'), `${JSON.stringify({ format: 'renaski-package-manifest/1', arch: arch.cpu, termSource: scanned.termSource, entries: scanned.manifest }, null, 2)}\n`);
  fs.rmSync(holder, { recursive: true });
  const sbom = writeSbom(app, source, arch.cpu, path.join(work, 'sbom'), releaseCandidate);
  return { arch: arch.cpu, app, appBytes: dirBytes(app), entries: scanned.manifest.length, termSource: scanned.termSource, sbom };
}

/** The disk image from an application that is already signed (P3-M1b1): the gate reads the signed app, the image is made from it, mounted read-only, read again and compared with it. */
function packageSigned(signedApp: string, out: string, arch: ArchPlan, terms: Terms): Built {
  const work = path.join(out, arch.cpu);
  fs.mkdirSync(work, { recursive: true });
  const version = (JSON.parse(fs.readFileSync(path.join(signedApp, 'Contents', 'Resources', 'app', 'package.json'), 'utf8')) as { version: string }).version;
  const holder = path.join(work, 'scan');
  fs.mkdirSync(holder);
  execFileSync('ditto', [signedApp, path.join(holder, 'Renaski.app')]);
  const scanned = gate(holder, [], terms);
  requireClean(scanned, `${arch.cpu} signed Renaski.app`);
  fs.writeFileSync(path.join(work, 'manifest-app.json'), `${JSON.stringify({ format: 'renaski-package-manifest/1', arch: arch.cpu, termSource: scanned.termSource, entries: scanned.manifest }, null, 2)}\n`);
  fs.rmSync(holder, { recursive: true });
  const dmg = makeDmg(signedApp, work, version, arch);
  const mounted = verifyDmg(dmg, work, scanned.manifest, terms);
  fs.writeFileSync(path.join(work, 'manifest-dmg.json'), `${JSON.stringify({ format: 'renaski-package-manifest/1', arch: arch.cpu, termSource: mounted.termSource, entries: mounted.manifest }, null, 2)}\n`);
  const dmgSha256 = sha256File(dmg);
  fs.writeFileSync(path.join(work, 'SHA256SUMS'), `${dmgSha256}  ${path.basename(dmg)}\n`);
  return { arch: arch.cpu, app: signedApp, dmg, dmgSha256, dmgBytes: fs.statSync(dmg).size, appBytes: dirBytes(signedApp), entries: scanned.manifest.length, signed: { files: 0, bundles: 0 }, termSource: scanned.termSource, sbom: { components: 0, blockers: 0, review: 0 } };
}

function buildOne(source: string, out: string, arch: ArchPlan, version: string, terms: Terms, releaseCandidate: boolean): Built {
  const work = path.join(out, arch.cpu);
  fs.mkdirSync(work, { recursive: true });
  const install = installDependencies(source, arch, work);
  const staged = stageApp(source, install, work, buildChannel(releaseCandidate));
  requireOpensslSource(staged.modules, source);
  const app = pack(source, arch, staged, work);
  assertArchitecture(app, arch.cpu, work);
  comparePacked(staged, app);
  requireReleaseChannel(app, releaseCandidate);
  embedNotices(app, source, arch.cpu, releaseCandidate);
  const signed = signAdHoc(app, process.argv.includes('--hardened'));
  say(`${arch.cpu}: signed ad hoc (${signed.files} native files, ${signed.bundles} bundles)`);

  // The gate reads the .app by its own name, so its paths are the ones the disk image's will carry.
  const holder = path.join(work, 'scan');
  fs.mkdirSync(holder);
  execFileSync('ditto', [app, path.join(holder, 'Renaski.app')]);
  const scanned = gate(holder, [], terms);
  requireClean(scanned, `${arch.cpu} Renaski.app`);
  fs.writeFileSync(path.join(work, 'manifest-app.json'), `${JSON.stringify({ format: 'renaski-package-manifest/1', arch: arch.cpu, termSource: scanned.termSource, entries: scanned.manifest }, null, 2)}\n`);
  fs.rmSync(holder, { recursive: true });
  const sbom = writeSbom(app, source, arch.cpu, path.join(work, 'sbom'), releaseCandidate);

  const dmg = makeDmg(app, work, version, arch);
  const mounted = verifyDmg(dmg, work, scanned.manifest, terms);
  fs.writeFileSync(path.join(work, 'manifest-dmg.json'), `${JSON.stringify({ format: 'renaski-package-manifest/1', arch: arch.cpu, termSource: mounted.termSource, entries: mounted.manifest }, null, 2)}\n`);
  const dmgSha256 = sha256File(dmg);
  fs.writeFileSync(path.join(work, 'SHA256SUMS'), `${dmgSha256}  ${path.basename(dmg)}\n`);
  return { arch: arch.cpu, app, dmg, dmgSha256, dmgBytes: fs.statSync(dmg).size, appBytes: dirBytes(app), entries: scanned.manifest.length, signed, termSource: scanned.termSource, sbom };
}

/** The identity record is sound; a release candidate also needs it final. (The other release gates are lifecycle stages of `desktop:release`, not preconditions of a build.) */
function checkIdentity(source: string, releaseCandidate: boolean): void {
  const identity = JSON.parse(fs.readFileSync(path.join(source, 'desktop', 'identity.json'), 'utf8')) as Identity;
  const problems = identityProblems(identity, { release: releaseCandidate });
  if (problems.length > 0) throw new Refusal(`identity: ${problems.join('; ')}`);
  say(`identity ${identity.appId} (${identity.status})`);
}

/** `--package-app <signed Renaski.app> --arch <a> --out <new folder>`: the disk image from an application that is already signed. */
function mainPackage(): number {
  const appArg = arg('package-app');
  const outArg = arg('out');
  const archArg = arg('arch');
  if (!appArg || !outArg || (archArg !== 'arm64' && archArg !== 'x64')) {
    process.stderr.write('Usage: npm run desktop:build -- --package-app <signed Renaski.app> --arch arm64|x64 --out <new folder> (--synthetic-terms "<a>, <b>" | personal terms) [--approved-signing-certificate <DER> --approved-signing-sha1 <SHA-1> --approved-signing-team <Team ID>]\n');
    return REFUSED;
  }
  const out = path.resolve(outArg);
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Refusal('--out must be a new or empty folder');
  // The signed app names no checkout: the rights notice approved is the one of the checkout this tool runs from.
  const terms = termSource(path.resolve(__dirname, '..', '..'));
  if (terms.terms.length === 0) throw new Refusal('no private terms: give --synthetic-terms for a QA run, or set PRIVACY_GUARD_TERMS / PRIVACY_GUARD_TERMS_FILE / .privacy-terms for the real scan');
  // A Developer ID signed app (DR-RC1): the approved certificate, given with the identity's SHA-1 and Team ID, all three or none.
  const certArg = arg('approved-signing-certificate');
  const sha1Arg = arg('approved-signing-sha1');
  const teamArg = arg('approved-signing-team');
  const given = [certArg, sha1Arg, teamArg].filter((v) => v !== undefined).length;
  if (given !== 0 && given !== 3) throw new Refusal('--approved-signing-certificate, --approved-signing-sha1 and --approved-signing-team are given together or not at all');
  if (given === 3) {
    const approved = approvedSigningCertificate(fs.readFileSync(path.resolve(certArg!)), { sha1: sha1Arg!, teamId: teamArg! });
    if (!approved.cert) throw new Refusal(`the approved signing certificate is refused: ${approved.problems.join('; ')}`);
    terms.signing = approved.cert;
    say(`approved Developer ID certificate ${approved.cert.sha1.slice(0, 6)}…: set aside only inside Mach-O code signatures`);
  }
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  toolDir = path.join(out, 'tool');
  fs.mkdirSync(toolDir);
  const b = packageSigned(fs.realpathSync(path.resolve(appArg)), out, ARCHES[archArg], terms);
  fs.writeFileSync(path.join(out, 'package-summary.json'), `${JSON.stringify({ stage: 'dmg-from-signed-app', arch: b.arch, dmg: b.dmg, dmgSha256: b.dmgSha256, dmgBytes: b.dmgBytes, termSource: b.termSource }, null, 2)}\n`);
  process.stdout.write(`\n${b.arch}: dmg ${b.dmg} (${(b.dmgBytes / 1048576).toFixed(0)} MB)\n  sha256 ${b.dmgSha256}\n`);
  if (terms.source === 'synthetic') process.stdout.write('\nThe privacy gate ran against SYNTHETIC terms: this is not a release clearance.\n');
  return 0;
}

function main(): number {
  if (process.platform !== 'darwin') throw new Refusal('the macOS build runs on macOS');
  if (arg('package-app') !== undefined) return mainPackage();
  const sourceArg = arg('source');
  const outArg = arg('out');
  const archArg = arg('arch') ?? 'both';
  if (!sourceArg || !outArg || !['arm64', 'x64', 'both'].includes(archArg)) {
    process.stderr.write('Usage: npm run desktop:build -- --source <clean checkout> --out <new folder> --arch arm64|x64|both [--synthetic-terms "<a>, <b>"] [--commit <sha>] [--release-candidate] [--hardened | --unsigned-app]\n');
    return REFUSED;
  }
  const source = fs.realpathSync(path.resolve(sourceArg));
  const out = path.resolve(outArg);
  if (out === source || out.startsWith(`${source}${path.sep}`)) throw new Refusal('--out must be outside the checkout');
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Refusal('--out must be a new or empty folder');
  checkIdentity(source, process.argv.includes('--release-candidate'));
  const terms = termSource(source);
  if (terms.terms.length === 0) throw new Refusal('no private terms: give --synthetic-terms for a QA run, or set PRIVACY_GUARD_TERMS / PRIVACY_GUARD_TERMS_FILE / .privacy-terms for the real scan');

  // The checkout must be clean before anything is built from it, and again afterwards.
  const head = assertClean(source, arg('commit'), { requireBuild: false });
  // Which packages `npm ci --omit=dev` keeps depends on npm's version: the build installs with the one package.json pins, and no other (packaging/npm-pin.ts).
  const npm = npmVersion(source);
  const npmProblem = npmPinProblem(npmPinOf(JSON.parse(git(source, ['show', 'HEAD:package.json'])) as { packageManager?: unknown }), npm);
  if (npmProblem) throw new Refusal(npmProblem);
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  toolDir = path.join(out, 'tool');
  fs.mkdirSync(toolDir);
  say(`building ${head.slice(0, 8)} with npm ${npm.trim()}`);
  // A packaged app carries no commit of the repository it was built from (scripts/build-info.cjs).
  run('npm', ['run', 'build'], source, { RENASKI_BUILD_OMIT_COMMIT: '1' });
  const desktop = path.join(source, 'desktop');
  run('npm', ['ci', '--no-audit', '--no-fund'], desktop);
  // Electron's package fetches its binary (checked against the checksums it carries) the first time it is asked, not at install.
  // The architecture is named, never inherited: under Rosetta an x64 Node would otherwise fetch the arm64 build (the x64 fix).
  const requested: Cpu[] = archArg === 'both' ? ['arm64', 'x64'] : [archArg as Cpu];
  for (const cpu of requested) {
    fs.rmSync(path.join(desktop, 'node_modules', 'electron', 'dist'), { recursive: true, force: true });
    run(process.execPath, [path.join('node_modules', 'electron', 'install.js')], desktop, electronInstallEnv(cpu));
  }
  run('npm', ['run', 'build'], desktop);
  assertClean(source, head);

  const version = (JSON.parse(git(source, ['show', 'HEAD:package.json'])) as { version: string }).version;
  if (process.argv.includes('--unsigned-app')) {
    if (process.argv.includes('--hardened')) throw new Refusal('--unsigned-app signs nothing: --hardened belongs to the signing step');
    const unsigned: BuiltUnsigned[] = [];
    for (const name of archArg === 'both' ? (['arm64', 'x64'] as const) : [archArg as 'arm64' | 'x64']) unsigned.push(buildUnsigned(source, out, ARCHES[name], terms, process.argv.includes('--release-candidate')));
    fs.writeFileSync(path.join(out, 'build-summary.json'), `${JSON.stringify({ commit: head, version, channel: buildChannel(process.argv.includes('--release-candidate')), stage: 'unsigned-app', built: unsigned }, null, 2)}\n`);
    for (const b of unsigned) process.stdout.write(`\n${b.arch}: unsigned ${b.app}\n  app ${(b.appBytes / 1048576).toFixed(0)} MB, ${b.entries} entries\n`);
    if (terms.source === 'synthetic') process.stdout.write('\nThe privacy gate ran against SYNTHETIC terms: this is not a release clearance.\n');
    return 0;
  }
  const built: Built[] = [];
  for (const name of archArg === 'both' ? (['arm64', 'x64'] as const) : [archArg as 'arm64' | 'x64']) built.push(buildOne(source, out, ARCHES[name], version, terms, process.argv.includes('--release-candidate')));

  fs.writeFileSync(path.join(out, 'build-summary.json'), `${JSON.stringify({ commit: head, version, channel: buildChannel(process.argv.includes('--release-candidate')), built }, null, 2)}\n`);
  for (const b of built) {
    process.stdout.write(`\n${b.arch}: ${b.app}\n  app ${(b.appBytes / 1048576).toFixed(0)} MB, ${b.entries} entries; dmg ${b.dmg} (${(b.dmgBytes / 1048576).toFixed(0)} MB)\n  sha256 ${b.dmgSha256}\n`);
  }
  if (terms.source === 'synthetic') process.stdout.write('\nThe privacy gate ran against SYNTHETIC terms: this is not a release clearance. Run it with your own terms before anything leaves this machine.\n');
  return 0;
}

try {
  process.exit(main());
} catch (err) {
  process.stderr.write(`Build refused: ${err instanceof Refusal ? err.message : err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(REFUSED);
}
