// The Windows x64 build. Local and unsigned; it publishes and signs nothing.
//
//   npm run desktop:build:win -- --source <clean checkout> --out <new folder> --prerequisite <vc_redist.x64.exe> [--unpacked-only] [--synthetic-terms "<a>, <b>"]
//   npm run desktop:build:win -- --source <clean checkout> --out <new folder> --prerequisite <vc_redist.x64.exe> --internal-test   (a private installer for a manual test; never publishable)
//   npm run desktop:verify:win -- --app <win-unpacked folder> [--public-release] [--synthetic-terms "<a>, <b>"]
//
// The build stages the committed files and a Windows install of the locked
// dependencies, packs them with desktop/electron-builder.win.config.cjs, puts
// in the codec-free FFmpeg, and verifies the result. Only a verified app
// becomes an installer, and only on Windows. `--unpacked-only` stops before
// that and runs anywhere, to exercise everything but the installer.
//
// `--msvc-runtime` is the `x64\Microsoft.VC*.CRT` folder of a licensed Visual
// Studio. Without the licence on record (third-party/windows/record.json) it is refused.
//
// Two different questions, never mixed: "can this run" (every build) and "may
// this be published" (`--public-release`, which the open items of the record keep failing).
//
// Exit: 0 done; 1 the app was made but does not pass; 2 refused.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appPackageJson, buildChannel } from '../packaging/app-manifest';
import { Refusal, assertClean, git, stagePayload } from '../packaging/checkout';
import { npmPinOf, npmPinProblem } from '../packaging/npm-pin';
import { peVersionString, readPe } from '../packaging/pe';
import { pruneCli } from '../packaging/prisma-cli-prune-io';
import { termMatcher } from '../packaging/private-terms';
import { describeGate, scanPackage } from '../packaging/scan';
import { readTree } from '../packaging/tree';
import { pruneTypeScript } from '../packaging/typescript-prune-io';
import { WinPayloadError, appImportProblems, pruneWindowsPostgres } from '../packaging/win-postgres-io';
import { gnuLibraryProblems, installerRefusal, parseWindowsRecord, type WindowsRecord } from '../packaging/win-record';
import { INTERNAL_MARKER, MICROSOFT_RUNTIME_DLLS, installerMetadataArgs, internalManifest, prerequisiteDeliveryProblems, prerequisiteProblems, privacyPlan, type PrerequisiteFacts } from '../packaging/win-internal';
import { randomBytes } from 'node:crypto';
import { parseTerms } from '../privacy/guard';
import { loadPrivateTerms } from '../privacy/terms-source';
import { toCycloneDx } from '../sbom/cyclonedx';
import { loadThirdParty } from '../sbom/third-party-io';
import { WIN_NOTICES, WIN_PG, buildWindowsInventory } from '../sbom/win-inventory';
import { buildWindowsNotices } from '../sbom/win-notices';
import { readIconState } from '../brand/icon-io';
import { WindowsIconRecordSchema, windowsIconRightsProblems, windowsIconRightsSection } from '../brand/windows-icon-rights';

const say = (line: string): void => void process.stdout.write(`${line}\n`);
const sha256File = (file: string): string => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const REPO = path.resolve(__dirname, '..', '..');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

function run(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string {
  const r = spawnSync(file, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw new Refusal(`${path.basename(file)} did not run: ${r.error.message}`);
  if (r.status !== 0) throw new Refusal(`${path.basename(file)} ${args[0] ?? ''} failed (exit ${r.status}):\n${(r.stderr || r.stdout).trim().split('\n').slice(-15).join('\n')}`);
  return r.stdout;
}

/** npm through this Node: on Windows `npm` is a .cmd, which Node does not start without a shell. */
function npm(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): string {
  const cli = process.env.npm_execpath;
  if (!cli || !/npm-cli\.[cm]?js$/.test(cli)) throw new Refusal('run this through npm: npm run desktop:build:win -- …');
  return run(process.execPath, [cli, ...args], cwd, env);
}

/** Tries of one pinned download: a runner's network drops a large GitHub asset now and then (CI, 2026-12-24). */
const DOWNLOAD_TRIES = 4;
const DOWNLOAD_BACKOFF_MS = 5_000;

/** One pinned file, tried again on a network failure or a 5xx; a 4xx or a wrong digest is refused at once. */
async function download(url: string, file: string, sha256: string, what: string): Promise<void> {
  let last = '';
  for (let attempt = 1; attempt <= DOWNLOAD_TRIES; attempt++) {
    if (attempt > 1) {
      say(`${what}: ${last}; trying again (${attempt}/${DOWNLOAD_TRIES})`);
      await new Promise((done) => setTimeout(done, DOWNLOAD_BACKOFF_MS * (attempt - 1)));
    }
    let bytes: Buffer;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        if (res.status < 500) throw new Refusal(`${what} could not be downloaded (HTTP ${res.status})`);
        last = `HTTP ${res.status}`;
        continue;
      }
      bytes = Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (err instanceof Refusal) throw err;
      last = err instanceof Error ? err.message : String(err);
      continue;
    }
    fs.writeFileSync(file, bytes);
    if (sha256File(file) !== sha256) throw new Refusal(`${what} is not the pinned file`);
    return;
  }
  throw new Refusal(`${what} could not be downloaded after ${DOWNLOAD_TRIES} tries (${last})`);
}

const loadRecord = (root: string): WindowsRecord => parseWindowsRecord(fs.readFileSync(path.join(root, 'third-party', 'windows', 'record.json'), 'utf8'));

// --- verify ------------------------------------------------------------------

interface Verdict {
  /** It would not run, or carries what it must not: no installer is made. */
  problems: string[];
  /** It may not be published; an internal build is not held to these. */
  release: string[];
}

/** Reads the unpacked app and writes the SBOM and the report beside it, into `reports`. */
interface VerifyOptions {
  internalTest: boolean;
  /** The verified prerequisite is staged for the installer in this build. */
  prerequisiteStaged: boolean;
}

function verifyApp(app: string, root: string, reports: string, options: VerifyOptions): Verdict {
  const record = loadRecord(root);
  const thirdParty = loadThirdParty(root);
  const delivery = prerequisiteDeliveryProblems({
    record,
    installerScript: fs.readFileSync(path.join(root, 'desktop', 'nsis', 'installer.nsh'), 'utf8'),
    appFileNames: fs.readdirSync(app, { recursive: true, encoding: 'utf8' }),
    prerequisiteStaged: options.prerequisiteStaged,
  });
  // The three Microsoft DLLs may be absent only when every delivery rule holds; otherwise they are NOT USABLE.
  const provided = delivery.length === 0 ? new Set<string>(MICROSOFT_RUNTIME_DLLS) : new Set<string>();
  const problems = [...delivery, ...appImportProblems(app, WIN_PG, provided)];

  const ffmpeg = path.join(app, 'ffmpeg.dll');
  if (!fs.existsSync(ffmpeg) || sha256File(ffmpeg) !== record.ffmpeg.dllSha256 || readPe(fs.readFileSync(ffmpeg))?.machine !== 'x64') problems.push('ffmpeg.dll at the top of the app is not the pinned codec-free x64 build');
  const others = fs.readdirSync(app, { recursive: true, encoding: 'utf8' }).filter((f) => /(?:^|[\\/])(?:lib)?ffmpeg[^\\/]*\.dll$/i.test(f) && f !== 'ffmpeg.dll');
  if (others.length > 0) problems.push(`a second FFmpeg is in the app: ${others[0]}`);
  if (!fs.existsSync(path.join(app, WIN_NOTICES))) problems.push('the app carries no third-party notices');

  const inventory = buildWindowsInventory(app, { record, thirdParty: thirdParty.index });
  // What makes a package wrong in itself, whoever gets it; the rest of the blockers are about publishing.
  const always = new Set(['unclaimed-files', 'wrong-architecture', 'binary-unreadable', 'native-binary-in-package', 'license-denied', 'electron-unbound', 'asset-unbound']);
  const blockers = inventory.findings.filter((f) => f.level === 'blocker');
  for (const f of blockers.filter((b) => always.has(b.code))) problems.push(`${f.code} (${f.component}): ${f.message}`);
  const release = blockers.filter((b) => !always.has(b.code)).map((f) => `${f.code} (${f.component}): ${f.message}`);

  if (options.internalTest) {
    // Internal test only: no privacy scan, so the installer is marked and can never be published.
    release.push('the privacy scan was skipped: internal test only, not for public distribution');
  } else {
    const synthetic = arg('synthetic-terms');
    const tree = readTree(app);
    const gate = scanPackage(tree.files, termMatcher(synthetic !== undefined ? parseTerms(synthetic) : loadPrivateTerms().terms), tree.problems, synthetic !== undefined ? 'synthetic' : 'personal', tree.links);
    if (gate.status !== 'clean') problems.push(`the privacy gate did not pass:\n${describeGate(gate)}`);
    if (synthetic !== undefined) release.push('the privacy gate ran with synthetic terms, which clears nothing');
  }

  fs.mkdirSync(reports, { recursive: true });
  fs.writeFileSync(path.join(reports, 'sbom.cdx.json'), toCycloneDx(inventory));
  fs.writeFileSync(path.join(reports, 'report.json'), `${JSON.stringify({ marker: options.internalTest ? INTERNAL_MARKER : null, files: inventory.fileCount, components: inventory.components.length, problems, release, review: inventory.findings.filter((f) => f.level === 'review') }, null, 2)}\n`);
  say(`read ${inventory.fileCount} files, ${inventory.components.length} components; ${options.internalTest ? INTERNAL_MARKER : 'privacy gate checked'}; reports in ${reports}`);
  return { problems, release };
}

function tell(v: Verdict, publicRelease: boolean): number {
  for (const p of v.problems) say(`NOT USABLE  ${p}`);
  for (const p of v.release) say(`NOT PUBLISHABLE  ${p}`);
  say(v.problems.length > 0 ? `verification FAILED: ${v.problems.length} problem(s)` : 'verification passed for internal use');
  if (publicRelease) say(v.release.length > 0 ? `public release BLOCKED: ${v.release.length} open` : 'no public-release item is open');
  return v.problems.length > 0 || (publicRelease && v.release.length > 0) ? 1 : 0;
}

// --- build -------------------------------------------------------------------

/**
 * Puts the GNU libraries built from source (desktop/scripts/build-gnu-dlls.sh) in place of EDB's copies. Only
 * the bytes record.json records go in: anything else, or a missing file, stops the build. The recorded digest is
 * never rewritten here; a new build that differs is a reviewed change to the record.
 */
function placeGnuLibraries(bin: string, from: string | undefined, record: WindowsRecord): void {
  if (!from) throw new Refusal('--gnu-libraries must name the folder of libiconv-2.dll and libintl-9.dll built from source (the "Windows GNU libraries from source" workflow)');
  const given = (record.gnuLibraries?.files ?? []).map((f) => f.name).filter((n) => fs.existsSync(path.join(from, n))).map((name) => ({ name, sha256: sha256File(path.join(from, name)) }));
  const problems = gnuLibraryProblems(record, given);
  if (problems.length > 0) throw new Refusal(`the GNU libraries are not the reviewed build: ${problems.join('; ')}`);
  for (const g of given) {
    if (!fs.existsSync(path.join(bin, g.name))) throw new Refusal(`${g.name} is not in the Postgres bundle, so there is nothing it replaces`);
    fs.copyFileSync(path.join(from, g.name), path.join(bin, g.name));
    if (sha256File(path.join(bin, g.name)) !== g.sha256) throw new Refusal(`${g.name} did not land as copied`);
    say(`${g.name}: the build from GNU source (${g.sha256.slice(0, 12)}…) in place of EDB's copy`);
  }
}

function install(source: string, work: string, record: WindowsRecord): string {
  const dir = path.join(work, 'install');
  fs.mkdirSync(dir, { recursive: true });
  for (const file of ['package.json', 'package-lock.json']) fs.writeFileSync(path.join(dir, file), git(source, ['show', `HEAD:${file}`]));
  say('installing the production dependencies for Windows x64 from the lockfile');
  npm(['ci', '--omit=dev', '--ignore-scripts', '--os=win32', '--cpu=x64', '--no-audit', '--no-fund'], dir);
  const pg = path.join(dir, 'node_modules', '@embedded-postgres', 'windows-x64');
  const version = fs.existsSync(pg) ? (JSON.parse(fs.readFileSync(path.join(pg, 'package.json'), 'utf8')) as { version: string }).version : 'missing';
  if (version !== record.postgres.version) throw new Refusal(`${record.postgres.package} is ${version}, the record is for ${record.postgres.version}`);
  placeGnuLibraries(path.join(pg, 'native', 'bin'), arg('gnu-libraries') ? path.resolve(arg('gnu-libraries')!) : undefined, record);
  const pruned = pruneWindowsPostgres(path.join(pg, 'native'), record);
  say(`Postgres: ${pruned.removed.length} files that cannot run or that nothing asks for removed (${(pruned.bytes / 1048576).toFixed(0)} MB)`);
  pruneCli(dir);
  pruneTypeScript(dir);
  return dir;
}

async function pack(source: string, work: string, installed: string, record: WindowsRecord): Promise<string> {
  const stage = path.join(work, 'stage');
  const selection = stagePayload({ checkout: source, install: installed }, stage);
  say(`staged ${selection.included.length} files`);
  fs.rmSync(path.join(stage, 'package-lock.json'), { force: true });
  // Always the release channel: the app that is validated honours no test override, like the one a person would get.
  const whole = appPackageJson(JSON.parse(git(source, ['show', 'HEAD:package.json'])) as Record<string, unknown>, buildChannel(true));
  const { dependencies: _d, overrides: _o, ...forBuilder } = whole;
  fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(forBuilder, null, 2)}\n`);
  const modules = path.join(work, 'node_modules-staged');
  fs.renameSync(path.join(stage, 'node_modules'), modules);

  const electron = path.join(work, 'electron');
  fs.mkdirSync(electron);
  const zip = path.join(work, 'electron.zip');
  await download(record.electron.url, zip, record.electron.zipSha256, `Electron ${record.electron.version}`);
  run('tar', ['-xf', zip, '-C', electron], work);
  const out = path.join(work, 'builder');
  say('electron-builder (unpacked app)');
  builder(source, ['--win', 'dir', '--x64', `--config.directories.app=${stage}`, `--config.directories.output=${out}`], work, electron, 'unpacked');
  const app = path.join(out, 'win-unpacked');
  if (!fs.existsSync(path.join(app, 'Renaski.exe'))) throw new Refusal('electron-builder made no win-unpacked/Renaski.exe');
  fs.rmSync(path.join(app, 'resources', 'default_app.asar'), { force: true });
  const inApp = path.join(app, 'resources', 'app');
  fs.cpSync(modules, path.join(inApp, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(inApp, 'package.json'), `${JSON.stringify(whole, null, 2)}\n`);

  // Electron's own zip has an FFmpeg with the proprietary codecs; its codec-free twin takes its place.
  const ffZip = path.join(work, 'ffmpeg.zip');
  await download(record.ffmpeg.url, ffZip, record.ffmpeg.zipSha256, 'the codec-free FFmpeg');
  const ffDir = path.join(work, 'ffmpeg');
  fs.mkdirSync(ffDir);
  run('tar', ['-xf', ffZip, '-C', ffDir, 'ffmpeg.dll'], work);
  if (!fs.existsSync(path.join(app, 'ffmpeg.dll'))) throw new Refusal('the app has no ffmpeg.dll to replace');
  fs.copyFileSync(path.join(ffDir, 'ffmpeg.dll'), path.join(app, 'ffmpeg.dll'));

  const licences = path.join(app, 'resources', 'licenses');
  fs.mkdirSync(licences, { recursive: true });
  for (const name of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) fs.renameSync(path.join(app, name), path.join(licences, name));
  const thirdParty = loadThirdParty(source);
  fs.writeFileSync(path.join(app, WIN_NOTICES), buildWindowsNotices(buildWindowsInventory(app, { record, thirdParty: thirdParty.index }), thirdParty.readText(app), windowsIconNotice(source)).text);
  return app;
}

/** The icon's rights section for the notices, or undefined (and the notices say so) when a record does not hold. */
function windowsIconNotice(source: string): string | undefined {
  const mac = readIconState(source);
  const read = (rel: string): Buffer => fs.readFileSync(path.join(source, rel));
  const record = WindowsIconRecordSchema.parse(JSON.parse(read('desktop/icon/windows-icon.json').toString('utf8')));
  const notice = path.join(source, record.rightsNotice.file);
  const problems = windowsIconRightsProblems(record, {
    ico: read(record.ico),
    icns: read(record.derivedFrom.icns),
    noticeText: fs.existsSync(notice) ? fs.readFileSync(notice, 'utf8') : null,
    approvedIcnsSha256: mac.rights?.boundTo ?? '',
  });
  if (!mac.rights || problems.length > 0) {
    say(`the Windows icon's rights notice does not hold: ${[...mac.rightsProblems, ...problems].join('; ')}`);
    return undefined;
  }
  return windowsIconRightsSection(record, mac.rights);
}

/** The one-time token of this build, which desktop/win-build-guard.cjs asks for. */
const BUILD_TOKEN = randomBytes(32).toString('hex');

/** Where this build stands, for the configuration's guard: `installer` is written only after verification passed. */
function writeProof(work: string, stage: 'unpacked' | 'installer'): string {
  const file = path.join(work, 'win-build-proof.json');
  fs.writeFileSync(file, JSON.stringify({ format: 'renaski-win-build/1', stage, token: BUILD_TOKEN }), { mode: 0o600 });
  return file;
}

function builder(source: string, args: string[], work: string, electronDist: string, stage: 'unpacked' | 'installer'): void {
  const desktop = path.join(source, 'desktop');
  const proof = writeProof(work, stage);
  run(process.execPath, [path.join(desktop, 'node_modules', 'electron-builder', 'cli.js'), '--projectDir', desktop, '--config', path.join(desktop, 'electron-builder.win.config.cjs'), ...args, '--publish', 'never'], desktop, {
    RENASKI_ELECTRON_DIST: electronDist,
    RENASKI_WIN_BUILD_PROOF: proof,
    RENASKI_WIN_BUILD_TOKEN: BUILD_TOKEN,
    ELECTRON_BUILDER_CACHE: path.join(work, 'builder-cache'),
    // No certificate is looked for: nothing here is signed, and no vendor's signature is replaced.
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    CSC_LINK: '',
    WIN_CSC_LINK: '',
  });
}

/** The verified prerequisite's facts: its bytes, FileVersion and Authenticode, read on Windows. Refuses a missing file. */
function prerequisiteFacts(file: string): PrerequisiteFacts {
  if (!fs.existsSync(file)) throw new Refusal(`--prerequisite ${file} does not exist`);
  const data = fs.readFileSync(file);
  const r = spawnSync('pwsh', ['-NoProfile', '-Command', '$s = Get-AuthenticodeSignature -LiteralPath $env:RENASKI_PREREQ; [pscustomobject]@{ status = [string]$s.Status; subject = $s.SignerCertificate.Subject } | ConvertTo-Json -Compress'], { encoding: 'utf8', env: { ...process.env, RENASKI_PREREQ: file } });
  if (r.error || r.status !== 0) throw new Refusal('the Authenticode check of the prerequisite did not run');
  const sig = JSON.parse(r.stdout.trim()) as { status: string; subject: string | null };
  return { sha256: createHash('sha256').update(data).digest('hex'), fileVersion: peVersionString(data, 'FileVersion'), authenticodeStatus: sig.status, subject: sig.subject ?? null };
}

/** Puts the verified prerequisite where the installer script reads it; returns the undo, which leaves the checkout as it was. */
function stagePrerequisite(source: string, file: string): () => void {
  const build = path.join(source, 'desktop', 'build');
  const existed = fs.existsSync(build);
  const dir = path.join(build, 'prerequisites');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, path.join(dir, 'vc_redist.x64.exe'));
  return () => fs.rmSync(existed ? dir : build, { recursive: true, force: true });
}

async function build(): Promise<number> {
  const source = fs.realpathSync(path.resolve(arg('source') ?? REPO));
  const out = path.resolve(arg('out') ?? '');
  if (!arg('out') || fs.existsSync(out)) throw new Refusal('--out must name a folder that does not exist yet');
  if (!path.relative(source, out).startsWith('..')) throw new Refusal('--out must be outside the checkout');
  const unpackedOnly = flag('unpacked-only');
  const head = assertClean(source, arg('commit'), { requireBuild: false });
  const record = loadRecord(source);
  const refusal = installerRefusal(record, { unpackedOnly, syntheticTerms: arg('synthetic-terms') !== undefined, platform: process.platform, arch: process.arch, msvcRuntime: arg('msvc-runtime'), prerequisite: arg('prerequisite') });
  if (refusal) throw new Refusal(refusal);
  const pin = npmPinProblem(npmPinOf(JSON.parse(git(source, ['show', 'HEAD:package.json'])) as { packageManager?: unknown }), npm(['--version'], source));
  if (pin) throw new Refusal(pin);
  if (arg('msvc-runtime') !== undefined) throw new Refusal("--msvc-runtime is refused: the local DLL route is closed; the installer runs Microsoft's own installer as a prerequisite");
  const internalTest = flag('internal-test');
  const plan = privacyPlan({ internalTest, synthetic: arg('synthetic-terms') !== undefined });
  if ('refuse' in plan) throw new Refusal(plan.refuse);
  const prereqPath = arg('prerequisite') ? path.resolve(arg('prerequisite')!) : undefined;
  const prereqFacts = prereqPath ? prerequisiteFacts(prereqPath) : undefined;
  if (prereqFacts) {
    const bad = prerequisiteProblems(record, prereqFacts);
    if (bad.length > 0) throw new Refusal(`the prerequisite is not the verified Microsoft file:\n  ${bad.join('\n  ')}`);
  }

  const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'renaski-win-build-'));
  let unstage: (() => void) | undefined;
  try {
    if (prereqPath) unstage = stagePrerequisite(source, prereqPath);
    say(`building ${head} in ${work}`);
    npm(['run', 'build'], source);
    npm(['run', 'build'], path.join(source, 'desktop'));
    const installed = install(source, work, record);
    const app = await pack(source, work, installed, record);
    const kept = path.join(out, 'win-unpacked');
    fs.mkdirSync(out, { recursive: true });
    fs.cpSync(app, kept, { recursive: true });
    const verdict = verifyApp(kept, source, path.join(out, 'reports'), { internalTest, prerequisiteStaged: prereqPath !== undefined });
    const code = tell(verdict, false);
    if (code !== 0 || unpackedOnly) {
      say(unpackedOnly ? `unpacked app: ${kept} (no installer was made)` : 'no installer was made');
      return code;
    }
    say('electron-builder (NSIS installer, unsigned)');
    const productName = (JSON.parse(fs.readFileSync(path.join(source, 'desktop', 'identity.json'), 'utf8')) as { productName: string }).productName;
    const appVersion = (JSON.parse(git(source, ['show', 'HEAD:package.json'])) as { version: string }).version;
    builder(source, ['--win', 'nsis', '--x64', '--prepackaged', kept, ...installerMetadataArgs(productName, appVersion), `--config.directories.output=${path.join(work, 'nsis')}`], work, path.join(work, 'electron'), 'installer');
    const made = fs.readdirSync(path.join(work, 'nsis')).filter((n) => n.endsWith('.exe'));
    if (made.length !== 1) throw new Refusal(`electron-builder made ${made.length} installers`);
    const name = internalTest ? `INTERNAL-TEST-ONLY_${made[0]}` : made[0]!;
    const file = path.join(out, name);
    fs.copyFileSync(path.join(work, 'nsis', made[0]!), file);
    const sha = sha256File(file);
    fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${sha}  ${name}\n`);
    if (internalTest) {
      fs.writeFileSync(path.join(out, 'INTERNAL-TEST-MANIFEST.json'), `${JSON.stringify(internalManifest({ commit: head, installer: name, installerSha256: sha, prerequisite: prereqFacts!, recordVersion: record.msvcRuntime.source.version }), null, 2)}\n`);
      say(`${INTERNAL_MARKER}\ninstaller: ${file}\nsha256 ${sha}`);
    } else {
      say(`installer, internal and unsigned: ${file}\nsha256 ${sha}`);
    }
    return 0;
  } finally {
    unstage?.();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  if (process.argv[2] === 'verify') {
    const app = arg('app');
    if (!app || !fs.existsSync(app)) throw new Refusal('--app must name an unpacked Renaski folder');
    const reports = path.resolve(arg('reports') ?? `${path.resolve(app)}-reports`);
    return tell(verifyApp(path.resolve(app), REPO, reports, { internalTest: false, prerequisiteStaged: false }), flag('public-release'));
  }
  return build();
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    const expected = err instanceof Refusal || err instanceof WinPayloadError;
    process.stderr.write(`\n${expected ? 'Refused' : 'Failed'}: ${err instanceof Error ? (expected ? err.message : err.stack) : String(err)}\n`);
    process.exit(2);
  },
);
