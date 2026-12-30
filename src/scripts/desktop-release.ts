// `npm run desktop:release -- --dry-run`
// `npm run desktop:release -- --gates [--prepared <folder>]`
// `npm run desktop:release -- --artifact-set --out <new folder> --sources <lgpl:sources folder> --arch-run arm64=<run> --arch-run x64=<run>`
// `npm run desktop:release -- --artifact-set --check <candidate> --arch-run arm64=<run> --arch-run x64=<run>`
//   [--source <checkout of the release's commit>] (default: this checkout)
//   [--accepted-image <arch>=<stapled dmg> --acceptance-log <arch>=<Apple's notarization log>] per architecture, when the
//   image to publish is the notarized, stapled copy of the image the run measured (--check needs only the log).
//   --artifact-set  the release artifact set (both images and the LGPL corresponding source, one manifest), staged
//                   offline and checked, with the draft publication plan printed. It never uploads or publishes.
// `npm run desktop:release -- --engineering --source <clean checkout> --arch arm64|x64 --out <new folder> [--stop-after <step>]`
// `PRIVACY_GUARD_TERMS_FILE=<owner terms file> npm run desktop:release -- --prepare --source <clean checkout> --arch arm64|x64 --sources <lgpl:sources folder> --out <new folder>`
//   --prepare      (B2b) the offline half of a release: the unsigned build measured through the four pre-sign gates with the
//                  owner's terms, then stopped. Writes prepared-manifest.json and the ledger. Never signs or contacts Apple.
//   --gates --prepared <folder>  holds the four pre-sign gates only when the folder's manifest and ledger match this checkout.
//
// The release pipeline (ADR 1064, P3-M1b1), thirteen steps in one order
// (src/release/pipeline.ts). Three modes, and none of them contacts Apple, uses
// a Developer ID, uploads or publishes anything:
//
//   --dry-run      the whole sequence on a SYNTHETIC application built here with
//                  clang, signed with a test (ad hoc) identity, packed into a real
//                  disk image; the Apple steps are SIMULATED and say so. It proves
//                  the ordering, the prerequisites and the failure propagation.
//                  It is never a release: its ledger says dry-run for good.
//   --engineering  the real unsigned build, signed ad hoc with the hardened
//                  runtime, verified, driven in the isolated shell drill, packed
//                  into the disk image from the signed app, the image signed ad
//                  hoc. It stops there: the Apple steps refuse in this mode. Its
//                  ledger says engineering; it is never an approval.
//
// `PRIVACY_GUARD_TERMS_FILE=<owner terms file> npm run desktop:release -- --rc-signing --source <clean checkout> --arch arm64|x64 --sources <lgpl:sources folder> --out <new folder> --rc-identity <SHA-1> --rc-expect-team <Team ID> --rc-owner-authorized`
//   --rc-signing   (DR-RC1) the release run through step 9 and no further: the build and its pre-sign gates with the
//                  owner's terms, the application signed with the owner's Developer ID (by SHA-1, Team ID checked in
//                  full), verified, drilled, packed into the image, the image signed and verified. Needs all three
//                  --rc-* inputs; without them nothing is read from the keychain. Never notarizes, staples or uploads.
//
// Notarization, stapling, upload and publication are not available here, in any
// form: the adapters for the Apple steps exist and are tested on recorded outputs
// (src/release/release-adapters.ts), the RC signing run replaces them with
// refusals and its runner refuses Apple's tools, and every flag that asks for a
// live step (--sign, --release, --notarize, --upload …) is refused (exit 3).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTree } from '../packaging/tree';
import { approvedRightsLines } from '../packaging/rights-allowance';
import { scanPackage } from '../packaging/scan';
import { APP_PACKAGE_IN_APP, releaseChannelProblem } from '../packaging/app-manifest';
import { termMatcher } from '../packaging/private-terms';
import { ICON_PROVENANCE_PATH, iconRights } from '../brand/icon';
import { readIconState } from '../brand/icon-io';
import type { Identity } from '../packaging/identity';
import { ATTESTATIONS_FORMAT, attestationGates, attestationRecordProblems, parseAttestations, type AttestationRecord } from '../release/attestations';
import { finalGateReport, releaseReadinessProblems, subjectsFromRepository } from '../release/readiness';
import { AUTHORIZATION_FORMAT } from '../release/authorization';
import { treeDigest } from '../release/digest';
import type { Artifact } from '../release/model';
import { runRelease, STEPS, type ReleaseIo, type RunOptions } from '../release/pipeline';
import { closureProblems } from '../signing/closure';
import { closureInput, walkApp } from '../signing/collect';
import { makeFixtureApp } from '../signing/fixture';
import { verifyApp } from '../signing/run';
import { signApp } from '../signing/sign';
import { describeCommand } from '../signing/commands';
import { isBundleFolder, signingOrder } from '../signing/plan';
import { resolveTestCopySigner, signerSecrets, testCopyInputProblems } from '../signing/devid-test-copy';
import { readCertificates, readIdentityListing } from '../signing/devid-test-copy-io';
import { evidenceLeaks } from '../signing/envelope';
import { composeReleaseIo, releaseAdapters, type StepPaths, type TreeOps } from '../release/release-adapters';
import { rcSigningRunner } from '../release/local-runner';
import { RC_REFUSED, RC_SIGNING_FLAGS, RC_STOP_AFTER, rcModeProblems, rcSigningCommands, redactRunText, redactingIo } from '../release/rc-signing';
import { LIVE_REFUSED_EXIT, liveRequests, refusalMessage } from '../signing/live-refusal';
import { loadPrivateTerms } from '../privacy/terms-source';
import { PREPARED_FORMAT, PreparedManifestSchema, NO_ATTESTATIONS, preparedDigests, preparedEvidence, preparedFormatProblem } from '../release/prepare';
import {
  RELEASE_ARCHES,
  appleAcceptanceProblems,
  appleAcceptedRecord,
  artifactSetProblems,
  type AppleAcceptanceFacts,
  parseAcceptanceLog,
  type AppleAcceptedRecord,
  buildManifest,
  buildPublicationLedger,
  dmgName,
  expectedSources,
  imageOf,
  noticesName,
  publicationFiles,
  recordNames,
  sbomName,
  setSums,
  type CheckoutFacts,
  type ReleaseArch,
  type StagedFile,
} from '../release/artifact-set';
import { readTreeMachO } from '../packaging/architecture-io';
import { listCandidate, readRegular, readSources, stageSources, writeNew } from '../release/artifact-set-io';
import { draftPlan } from '../release/draft-publication';
import { parseLgplSources, sha256Hex, type LgplSources } from '../sbom/lgpl-sources';
import type { Digests, Ledger } from '../release/ledger';

const ROOT = path.resolve(__dirname, '..', '..');
const SYNTHETIC_TERMS = ['Zebrafinch Quillworth'];

/** The LGPL pins of a checkout, with their digest and the source files they call for (by name and SHA-256). */
function lgplOf(checkout: string): { pins: LgplSources; pinsSha256: string; files: { name: string; sha256: string }[] } {
  const bytes = fs.readFileSync(path.join(checkout, 'third-party', 'lgpl-sources.json'));
  const pins = parseLgplSources(bytes.toString('utf8'));
  // Only the pinned files (the archives and the signature): the record names carry the app version and are not pinned.
  return { pins, pinsSha256: sha256Hex(bytes), files: expectedSources(pins, '0').flatMap((e) => (e.pinned ? [{ name: e.name, sha256: e.pinned.sha256 }] : [])) };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const sh = (cmd: string, args: string[], env?: NodeJS.ProcessEnv): string => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...(env && { env }) });

/** Mounts a disk image read-only, runs `fn` on the mount point, detaches. */
function withMounted<T>(dmg: string, fn: (mount: string) => T): T {
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-release-mount-'));
  sh('hdiutil', ['attach', '-readonly', '-nobrowse', '-noverify', '-noautoopen', '-mountpoint', mount, dmg]);
  try {
    return fn(mount);
  } finally {
    sh('hdiutil', ['detach', mount]);
    fs.rmdirSync(mount);
  }
}

/** Reads the synthetic privacy gate over a folder: clean, or not. */
function privacyClean(dir: string): boolean {
  const tree = readTree(dir, []);
  const result = scanPackage(tree.files, termMatcher(SYNTHETIC_TERMS), tree.problems, 'synthetic', tree.links);
  return result.status === 'clean';
}

interface Disk {
  /** Where each artifact is, when it exists. */
  paths: Partial<Record<Artifact, string>>;
}

function digestOf(disk: Disk, a: Artifact): string | undefined {
  const p = disk.paths[a];
  return p && fs.existsSync(p) ? treeDigest(p) : undefined;
}

const AUTH_BY = 'a dry run (no owner)';
const SIMULATED = 'SIMULATED: no request was made to Apple';
const DRY_COMMIT = '0'.repeat(40);
const DRY_TEAM = 'XXXXXXXXXX';

/** The nonces this process has spent: a run's authorizations never outlive it, because a dry run has none that matter. */
function memoryAuthorizations(): ReleaseIo['authorizations'] {
  const used = new Set<string>();
  return { used: () => used, consume: (n) => void used.add(n) };
}

/** The dry run's disk-backed environment: a synthetic app, a real disk image, simulated Apple. */
function dryRunIo(work: string): { io: ReleaseIo; disk: Disk } {
  const disk: Disk = { paths: {} };
  const unsigned = path.join(work, 'unsigned');
  fs.mkdirSync(unsigned);
  const io: ReleaseIo = {
    evidenceSource: 'simulated',
    readiness: () => [],
    authorizations: memoryAuthorizations(),
    reverifySigned: () => ({ problems: ['a dry run is never re-verified for approval'] }),
    reverifyNotarized: () => ({ problems: ['a dry run is never re-verified for approval'] }),
    now: () => new Date().toISOString(),
    digest: (a) => digestOf(disk, a),
    verifySource: () => ({ commit: DRY_COMMIT, clean: true }),
    build: () => {
      disk.paths['unsigned-app'] = makeFixtureApp(unsigned, 'Renaski.app');
      // The pipeline signs in place: the signed app is the same folder, later.
      disk.paths['signed-app'] = path.join(work, 'signed', 'Renaski.app');
    },
    validatePayload: () => {
      const collected = walkApp(disk.paths['unsigned-app']!);
      const input = closureInput(disk.paths['unsigned-app']!, collected);
      return { closureProblems: closureProblems(input.files, { exists: input.exists }), sbomProblems: [] };
    },
    privacyLocal: () => ({ termSource: 'synthetic', clean: privacyClean(unsigned) }),
    signApp: () => {
      fs.mkdirSync(path.dirname(disk.paths['signed-app']!), { recursive: true });
      execFileSync('ditto', [disk.paths['unsigned-app']!, disk.paths['signed-app']!]);
      signApp(disk.paths['signed-app']!, { hardened: true, scaffold: true });
    },
    verifySigned: () => ({ problems: verifyApp(disk.paths['signed-app']!, { mode: 'adhoc', scaffold: true, arch: process.arch === 'arm64' ? 'arm64' : 'x64' }).problems }),
    qaSigned: () => {
      const out = sh(path.join(disk.paths['signed-app']!, 'Contents', 'MacOS', 'Renaski'), []).trim();
      return { ok: out === '7', detail: `the synthetic program answered ${out}` };
    },
    makeDmg: () => {
      const root = path.join(work, 'dmg-root');
      fs.mkdirSync(root);
      execFileSync('ditto', [disk.paths['signed-app']!, path.join(root, 'Renaski.app')]);
      const dmg = path.join(work, 'Renaski-dry-run.dmg');
      sh('hdiutil', ['create', '-quiet', '-volname', 'Renaski', '-srcfolder', root, '-ov', '-format', 'UDZO', dmg]);
      disk.paths.dmg = dmg;
      return { packedAppSha256: withMounted(dmg, (m) => treeDigest(path.join(m, 'Renaski.app'))) };
    },
    signDmg: () => {
      const signed = path.join(work, 'Renaski-dry-run.signed.dmg');
      fs.copyFileSync(disk.paths.dmg!, signed);
      sh('codesign', ['--force', '--sign', '-', '--timestamp=none', signed]);
      disk.paths['signed-dmg'] = signed;
      const v = spawnSync('codesign', ['--verify', '--strict', signed], { encoding: 'utf8' });
      return { problems: v.status === 0 ? [] : [(v.stderr || 'does not verify').trim()] };
    },
    notarize: (digest) => ({ accepted: true, submittedSha256: digest, detail: SIMULATED }),
    staple: () => {
      const stapled = path.join(work, 'Renaski-dry-run.stapled.dmg');
      fs.copyFileSync(disk.paths['signed-dmg']!, stapled);
      fs.appendFileSync(stapled, Buffer.from('SIMULATED-TICKET'));
      disk.paths['notarized-dmg'] = stapled;
      return { valid: true, detail: SIMULATED };
    },
    gatekeeper: () => ({ accepted: true, detail: `${SIMULATED}; an ad hoc test image would be refused by the real Gatekeeper` }),
    finalPrivacy: () => ({ termSource: 'synthetic', clean: privacyClean(path.join(work, 'signed')) }),
  };
  return { io, disk };
}

function reportOf(mode: string, result: ReturnType<typeof runRelease>): string {
  const lines = [`${mode.toUpperCase()}: ${result.verdict}`];
  for (const s of STEPS) lines.push(`  ${String(s.n).padStart(2)}. ${s.id.padEnd(16)} ${result.completed.includes(s.id) ? 'done' : result.failed?.step === s.id ? 'FAILED' : 'not run'}`);
  if (result.failed) lines.push(`  failure: ${result.failed.why}`);
  return lines.join('\n');
}

function openAttestations(): AttestationRecord {
  // A dry run asks nothing of the real record: it rehearses the ordering with every attestation passed, which no release has.
  return { format: ATTESTATIONS_FORMAT, attestations: attestationGates().map((g) => ({ id: g.id, status: 'passed' as const, by: AUTH_BY, on: new Date().toISOString().slice(0, 10), evidence: 'synthetic rehearsal: no person attested this', subject: {} })) };
}

function mainDryRun(): number {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-release-dryrun-'));
  const { io } = dryRunIo(work);
  const options: RunOptions = {
    mode: 'dry-run',
    commit: DRY_COMMIT,
    termSource: 'synthetic',
    identityKind: 'test',
    teamId: DRY_TEAM,
    record: openAttestations(),
    // A synthetic authorization, made for this one image by the rehearsal itself: it is not an owner's, and its evidence is labelled simulated.
    notarizationAuthorization: (sha: string) => {
      const now = Date.now();
      const at = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
      return { format: AUTHORIZATION_FORMAT, purpose: 'synthetic-test', dmgSha256: sha, commit: DRY_COMMIT, teamId: DRY_TEAM, service: 'apple-notary-service', approvedBy: AUTH_BY, approvedAt: at(now - 60_000), expiresAt: at(now + 3_600_000), nonce: '0'.repeat(32), submissions: 1 };
    },
  };
  const result = runRelease(io, options);
  fs.writeFileSync(path.join(work, 'release-ledger.json'), `${JSON.stringify(result.ledger, null, 2)}\n`);
  process.stdout.write(`${reportOf('dry run', result)}\n  ledger: ${path.join(work, 'release-ledger.json')} (mode dry-run, synthetic terms, test identity)\n`);
  process.stdout.write('\nTHIS WAS A DRY RUN ON SYNTHETIC ARTIFACTS. It is not a verified release, and nothing it produced can be approved.\n');
  fs.rmSync(path.join(work, 'dmg-root'), { recursive: true, force: true });
  return result.failed ? 1 : result.approval ? 4 : 0;
}

/** The real unsigned build, signed ad hoc. Stops where Apple would come in. */
function mainEngineering(): number {
  const sourceArg = arg('source');
  const outArg = arg('out');
  const archArg = arg('arch');
  if (!sourceArg || !outArg || (archArg !== 'arm64' && archArg !== 'x64')) {
    process.stderr.write('Usage: npm run desktop:release -- --engineering --source <clean checkout> --arch arm64|x64 --out <new folder> [--stop-after <step>]\n');
    return 2;
  }
  const arch = archArg;
  const source = fs.realpathSync(path.resolve(sourceArg));
  const out = path.resolve(outArg);
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Error('--out must be a new or empty folder');
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim();
  const disk: Disk = { paths: {} };
  const buildOut = path.join(out, 'build');
  const pkgOut = path.join(out, 'package');
  const signedApp = path.join(out, 'signed', 'Renaski.app');
  const appOf = (): string => path.join(buildOut, arch, 'builder', arch === 'x64' ? 'mac' : 'mac-arm64', 'Renaski.app');
  const tsx = (script: string, args: string[]): void => void execFileSync(path.join(ROOT, 'node_modules', '.bin', 'tsx'), [path.join(source, 'src', 'scripts', script), ...args], { cwd: source, stdio: ['ignore', 'inherit', 'inherit'] });
  const io: ReleaseIo = {
    evidenceSource: 'measured',
    readiness: () => ['an engineering run is not a release candidate'],
    authorizations: memoryAuthorizations(),
    reverifySigned: () => ({ problems: ['an engineering run is never re-verified for approval'] }),
    reverifyNotarized: () => ({ problems: ['an engineering run is never re-verified for approval'] }),
    now: () => new Date().toISOString(),
    digest: (a) => digestOf(disk, a),
    verifySource: () => ({ commit: head, clean: execFileSync('git', ['status', '--porcelain'], { cwd: source, encoding: 'utf8' }).trim() === '' }),
    build: () => {
      tsx('desktop-build.ts', ['--source', source, '--out', buildOut, '--arch', arch, '--unsigned-app', '--synthetic-terms', SYNTHETIC_TERMS.join(', ')]);
      disk.paths['unsigned-app'] = appOf();
    },
    validatePayload: () => {
      const collected = walkApp(appOf());
      const input = closureInput(appOf(), collected);
      const report = JSON.parse(fs.readFileSync(path.join(buildOut, arch, 'sbom', 'sbom-report.json'), 'utf8')) as { findings: { level: string; code: string; component: string }[] };
      // The stock icon is the one standing blocker; it is the icon-rights gate's business, and an engineering run does not pass it.
      const blockers = report.findings.filter((f) => f.level === 'blocker' && f.code !== 'stock-icon').map((f) => `${f.code} on ${f.component}`);
      return { closureProblems: closureProblems(input.files, { exists: input.exists }), sbomProblems: blockers };
    },
    privacyLocal: () => ({ termSource: 'synthetic', clean: JSON.parse(fs.readFileSync(path.join(buildOut, 'build-summary.json'), 'utf8')).built.length > 0 }),
    signApp: () => {
      // A copy is signed: the unsigned application stays as it was checked, so its evidence still describes it.
      fs.mkdirSync(path.dirname(signedApp), { recursive: true });
      execFileSync('ditto', [appOf(), signedApp]);
      signApp(signedApp, { hardened: true, scaffold: true });
      disk.paths['signed-app'] = signedApp;
    },
    verifySigned: () => ({ problems: verifyApp(signedApp, { mode: 'adhoc', scaffold: true, arch }).problems }),
    qaSigned: () => {
      const r = spawnSync('node', [path.join(source, 'desktop', 'scripts', 'shell-drill.mjs')], { cwd: path.join(source, 'desktop'), env: { ...process.env, RENASKI_DRILL_APP: signedApp, RENASKI_DRILL_ARCH: arch }, encoding: 'utf8', timeout: 25 * 60_000 });
      fs.writeFileSync(path.join(out, 'signed-app-drill.log'), `${r.stdout}\n${r.stderr}`);
      return { ok: r.status === 0, detail: r.status === 0 ? 'the shell drill held on the signed app' : `the shell drill failed (exit ${r.status}); see signed-app-drill.log` };
    },
    makeDmg: () => {
      tsx('desktop-build.ts', ['--package-app', signedApp, '--arch', arch, '--out', pkgOut, '--synthetic-terms', SYNTHETIC_TERMS.join(', ')]);
      const summary = JSON.parse(fs.readFileSync(path.join(pkgOut, 'package-summary.json'), 'utf8')) as { dmg: string };
      disk.paths.dmg = summary.dmg;
      return { packedAppSha256: withMounted(summary.dmg, (m) => treeDigest(path.join(m, 'Renaski.app'))) };
    },
    signDmg: () => {
      // Beside, not in, the package folder: the folder holds exactly the image whose checksum the build wrote.
      const signed = path.join(out, 'signed-dmg', path.basename(disk.paths.dmg!));
      fs.mkdirSync(path.dirname(signed), { recursive: true });
      fs.copyFileSync(disk.paths.dmg!, signed);
      sh('codesign', ['--force', '--sign', '-', '--timestamp=none', signed]);
      disk.paths['signed-dmg'] = signed;
      const v = spawnSync('codesign', ['--verify', '--strict', signed], { encoding: 'utf8' });
      return { problems: v.status === 0 ? [] : [(v.stderr || 'does not verify').trim()] };
    },
    notarize: () => { throw new Error('an engineering run never contacts Apple'); },
    staple: () => { throw new Error('an engineering run never contacts Apple'); },
    gatekeeper: () => { throw new Error('an engineering run never contacts Apple'); },
    finalPrivacy: () => { throw new Error('an engineering run has no final artifact'); },
  };
  const result = runRelease(io, { mode: 'engineering', commit: head, termSource: 'synthetic', identityKind: 'adhoc', record: openAttestations(), stopAfter: arg('stop-after') ?? 'sign-dmg' });
  fs.writeFileSync(path.join(out, 'release-ledger.json'), `${JSON.stringify(result.ledger, null, 2)}\n`);
  process.stdout.write(`${reportOf('engineering run', result)}\n  ledger: ${path.join(out, 'release-ledger.json')}\n  signed image: ${disk.paths['signed-dmg'] ?? '(not made)'}\n`);
  process.stdout.write('\nTHIS WAS AN ENGINEERING RUN (ad hoc signatures, synthetic privacy terms). It is not a release and cannot be approved.\n');
  return result.failed ? 1 : 0;
}

/** The owner's terms, checked before anything is built. Never printed, never copied: only counts leave this function. */
function ownerTerms(run: string): string[] {
  const termsFile = process.env.PRIVACY_GUARD_TERMS_FILE;
  if (!termsFile) throw new Error(`${run} needs PRIVACY_GUARD_TERMS_FILE, the owner terms file; nothing was built`);
  if (process.env.PRIVACY_GUARD_TERMS) throw new Error(`PRIVACY_GUARD_TERMS is also set: ${run} takes its terms from the file alone; nothing was built`);
  const termsStat = fs.statSync(termsFile);
  if (!termsStat.isFile() || termsStat.size === 0) throw new Error('the owner terms file is missing or empty; nothing was built');
  if ((termsStat.mode & 0o777) !== 0o600) throw new Error('the owner terms file must be mode 600; nothing was built');
  if ((fs.statSync(path.dirname(termsFile)).mode & 0o777) !== 0o700) throw new Error('the folder of the owner terms file must be mode 700; nothing was built');
  const { terms } = loadPrivateTerms({ PRIVACY_GUARD_TERMS_FILE: termsFile });
  if (terms.length === 0) throw new Error('the owner terms file holds no usable term; nothing was built');
  process.stdout.write(`owner privacy terms: ${terms.length} loaded from the file (kept in memory, never printed or copied)\n`);
  return terms;
}

/** Step 3 of a run with the owner's terms: the native closure and the SBOM's blockers. */
function payloadProblems(buildOut: string, arch: ReleaseArch, app: string): { closureProblems: string[]; sbomProblems: string[] } {
  // A distributable app is a release-channel app, said by its own package.json: never local-qa, never left to a default.
  const channel = releaseChannelProblem(JSON.parse(fs.readFileSync(path.join(app, APP_PACKAGE_IN_APP), 'utf8')));
  const collected = walkApp(app);
  const input = closureInput(app, collected);
  const report = JSON.parse(fs.readFileSync(path.join(buildOut, arch, 'sbom', 'sbom-report.json'), 'utf8')) as { findings: { level: string; code: string; component: string }[] };
  // The stock icon is the icon-rights gate's business: a run does not pass it, and does not hide it.
  const blockers = report.findings.filter((f) => f.level === 'blocker' && f.code !== 'stock-icon').map((f) => `${f.code} on ${f.component}`);
  return { closureProblems: [...(channel ? [channel] : []), ...closureProblems(input.files, { exists: input.exists })], sbomProblems: blockers };
}

/** Step 4: an independent scan of the unsigned application, with the owner's terms, here and now: the build's own gate is not the evidence. */
function ownerPrivacy(app: string, terms: readonly string[], source: string): { termSource: 'personal'; clean: boolean } {
  const tree = readTree(app, []);
  // The owner's rights notice is approved only at its exact places, and only while the checkout's record verifies.
  const result = scanPackage(tree.files, termMatcher([...terms]), tree.problems, 'personal', tree.links, approvedRightsLines(readIconState(source).rights));
  const rules = [...new Set(result.findings.map((f) => f.rule))].sort();
  if (result.approved.length > 0) process.stdout.write(`privacy scan: ${result.approved.length} line(s) of the owner's approved rights notice at their exact places (${[...new Set(result.approved.map((f) => f.path))].sort().join(', ')})\n`);
  process.stdout.write(`privacy scan of the unsigned app: ${result.status === 'clean' ? 'clean' : `${result.findings.length} finding(s), rules ${rules.join(', ') || 'none named'} (paths and matched text not printed)`}\n`);
  return { termSource: 'personal', clean: result.status === 'clean' };
}

/**
 * `--prepare` (B2b): the unsigned build measured through the four pre-sign gates with the owner's own privacy terms, and
 * stopped there. Never signs, images or contacts Apple. Writes a manifest (what was built, from which commit and tree)
 * and the ledger into the new folder; `--gates --prepared <folder>` reads them back.
 */
function mainPrepare(): number {
  const sourceArg = arg('source');
  const outArg = arg('out');
  const archArg = arg('arch');
  const sourcesArg = arg('sources');
  if (!sourceArg || !outArg || !sourcesArg || (archArg !== 'arm64' && archArg !== 'x64')) {
    process.stderr.write('Usage: PRIVACY_GUARD_TERMS_FILE=<owner terms file> npm run desktop:release -- --prepare --source <clean checkout> --arch arm64|x64 --sources <lgpl:sources folder> --out <new folder>\n');
    return 2;
  }
  const arch = archArg;
  const source = fs.realpathSync(path.resolve(sourceArg));
  // The LGPL corresponding source the release will publish beside the image: checked against the checkout's pins
  // before anything is built, so a preparation never exists without it (release/artifact-set.ts).
  const lgpl = lgplOf(source);
  readSources(path.resolve(sourcesArg), lgpl.pins, (JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')) as { version: string }).version);
  process.stdout.write(`LGPL sources: ${lgpl.files.length} files as pinned\n`);
  const out = path.resolve(outArg);
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Error('--out must be a new or empty folder');

  const terms = ownerTerms('a prepare run');

  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: source, encoding: 'utf8' }).trim();
  const buildOut = path.join(out, 'build');
  const appOf = (): string => path.join(buildOut, arch, 'builder', arch === 'x64' ? 'mac' : 'mac-arm64', 'Renaski.app');
  const tsx = (script: string, args: string[]): void => void execFileSync(path.join(ROOT, 'node_modules', '.bin', 'tsx'), [path.join(source, 'src', 'scripts', script), ...args], { cwd: source, stdio: ['ignore', 'inherit', 'inherit'] });
  const refuse = (what: string): never => {
    throw new Error(`${what}: a prepare run never signs, images or contacts Apple`);
  };
  const disk: Disk = { paths: {} };
  const io: ReleaseIo = {
    evidenceSource: 'measured',
    readiness: () => ['a prepare run is not a release candidate'],
    authorizations: memoryAuthorizations(),
    reverifySigned: () => ({ problems: ['a prepare run never signs'] }),
    reverifyNotarized: () => ({ problems: ['a prepare run never signs'] }),
    now: () => new Date().toISOString(),
    digest: (a) => digestOf(disk, a),
    verifySource: () => ({ commit: head, clean: execFileSync('git', ['status', '--porcelain'], { cwd: source, encoding: 'utf8' }).trim() === '' }),
    // No --synthetic-terms: the build reads the owner's terms itself (desktop-build.ts:termSource) and refuses without them.
    build: () => {
      // A release candidate: the release channel, the final identity, every licence text, no SBOM blocker (desktop-build).
      tsx('desktop-build.ts', ['--source', source, '--out', buildOut, '--arch', arch, '--unsigned-app', '--release-candidate']);
      disk.paths['unsigned-app'] = appOf();
    },
    validatePayload: () => payloadProblems(buildOut, arch, appOf()),
    privacyLocal: () => ownerPrivacy(appOf(), terms, source),
    signApp: () => refuse('signing'),
    verifySigned: () => refuse('signing'),
    qaSigned: () => refuse('a signed application'),
    makeDmg: () => refuse('imaging'),
    signDmg: () => refuse('signing'),
    notarize: () => refuse('notarization'),
    staple: () => refuse('stapling'),
    gatekeeper: () => refuse('Gatekeeper'),
    finalPrivacy: () => refuse('the final image'),
  };
  const result = runRelease(io, { mode: 'prepare', commit: head, termSource: 'personal', identityKind: 'none', record: NO_ATTESTATIONS, stopAfter: 'privacy-local' });
  fs.writeFileSync(path.join(out, 'release-ledger.json'), `${JSON.stringify(result.ledger, null, 2)}\n`);
  process.stdout.write(`${reportOf('prepare run', result)}\n  ledger: ${path.join(out, 'release-ledger.json')}\n`);
  if (result.failed) {
    process.stdout.write('\nNO MANIFEST WRITTEN: the prepare run did not finish its four gates.\n');
    return 1;
  }
  const app = appOf();
  const iconState = readIconState(source);
  const desktopPackage = JSON.parse(fs.readFileSync(path.join(source, 'desktop', 'package.json'), 'utf8')) as { devDependencies?: Record<string, string> };
  const rootPackage = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')) as { version: string };
  const manifest = PreparedManifestSchema.parse({
    format: PREPARED_FORMAT,
    commit: head,
    tree,
    arch,
    appPath: path.relative(out, app),
    appSha256: treeDigest(app),
    payloadSha256: treeDigest(path.join(app, 'Contents', 'Resources')),
    sbomSha256: treeDigest(path.join(buildOut, arch, 'sbom', 'sbom-report.json')),
    identitySha256: treeDigest(path.join(source, 'desktop', 'identity.json')),
    iconSha256: iconState.approvedSha256 ?? null,
    components: { app: rootPackage.version, electron: desktopPackage.devDependencies?.electron ?? 'not declared' },
    lgplSources: { pinsSha256: lgpl.pinsSha256, files: lgpl.files },
  });
  fs.writeFileSync(path.join(out, 'prepared-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`\nPREPARED (not signed): ${path.join(out, 'prepared-manifest.json')}\n  app sha256 ${manifest.appSha256}\n  commit ${head}\n`);
  process.stdout.write('\nTHIS IS AN OFFLINE PREPARATION. It is not signed, not imaged, not notarized and not a release.\n');
  return 0;
}

const ENT_PLIST = (keys: readonly string[]): string => `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${keys.map((k) => `<key>${k}</key><true/>`).join('')}</dict></plist>`;

/**
 * `--rc-signing` (DR-RC1): the release pipeline in release mode, from a clean checkout, through step 9 and no further:
 * the build with the owner's terms and its four pre-sign gates, then the application signed with the owner's Developer
 * ID (chosen by SHA-1, its Team ID checked in full against the certificate), verified as a release, run in the shell
 * drill, packed into the disk image (which must hold exactly that signed application), and the image signed and
 * verified. Notarization, stapling and the final checks are refused (src/release/rc-signing.ts). Nothing leaves the
 * machine but the secure timestamp codesign asks Apple's timestamp service for.
 */
function mainRcSigning(): number {
  const F = RC_SIGNING_FLAGS;
  const usage = `Usage: PRIVACY_GUARD_TERMS_FILE=<owner terms file> npm run desktop:release -- ${F.mode} --source <clean checkout> --arch arm64|x64 --sources <lgpl:sources folder> --out <new folder> ${F.identity} <SHA-1> ${F.team} <Team ID> ${F.authorized}\n`;
  const modeProblems = rcModeProblems(process.argv.slice(2));
  if (modeProblems.length > 0) {
    process.stderr.write(`${modeProblems.map((p) => `refused: ${p}`).join('\n')}\n${usage}`);
    return 2;
  }
  const sourceArg = arg('source');
  const outArg = arg('out');
  const archArg = arg('arch');
  const sourcesArg = arg('sources');
  if (!sourceArg || !outArg || !sourcesArg || (archArg !== 'arm64' && archArg !== 'x64')) {
    process.stderr.write(usage);
    return 2;
  }
  // The owner's explicit inputs, checked before the keychain is read at all.
  const labels = { identity: F.identity, team: F.team, authorized: F.authorized };
  const input = { identity: arg('rc-identity'), expectTeam: arg('rc-expect-team'), authorized: process.argv.includes(F.authorized) };
  const inputProblems = testCopyInputProblems(input, labels);
  if (inputProblems.length > 0) {
    process.stderr.write(`${inputProblems.map((p) => `refused: ${p}`).join('\n')}\nNothing was read from the keychain, built or signed.\n`);
    return 2;
  }
  const arch = archArg;
  const source = fs.realpathSync(path.resolve(sourceArg));
  const lgpl = lgplOf(source);
  readSources(path.resolve(sourcesArg), lgpl.pins, (JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')) as { version: string }).version);
  process.stdout.write(`LGPL sources: ${lgpl.files.length} files as pinned\n`);
  const out = path.resolve(outArg);
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) throw new Error('--out must be a new or empty folder');
  const terms = ownerTerms('an RC signing run');

  // The identity: by SHA-1, exactly one valid Developer ID Application identity, Apple's CA, the full Team ID expected.
  const sha1 = input.identity!.trim().toUpperCase();
  const resolved = resolveTestCopySigner(input, readIdentityListing(), readCertificates(sha1), labels);
  if (!resolved.signer) {
    process.stderr.write(`${resolved.problems.map((p) => `refused: ${p}`).join('\n')}\nNothing was built or signed.\n`);
    return 2;
  }
  const signer = resolved.signer;
  const secrets = signerSecrets(signer);
  const masked = `Developer ID Application, identity ${signer.identity.slice(0, 6)}…, Team ${signer.teamId.slice(0, 2)}…${signer.teamId.slice(-2)}`;
  process.stdout.write(`signing identity: ${masked} (resolved from the keychain's public listing; no key read)\n`);

  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: source, encoding: 'utf8' }).trim();
  const buildOut = path.join(out, 'build');
  const pkgOut = path.join(out, 'package');
  const appOf = (): string => path.join(buildOut, arch, 'builder', arch === 'x64' ? 'mac' : 'mac-arm64', 'Renaski.app');
  const tsx = (script: string, args: string[]): void => void execFileSync(path.join(ROOT, 'node_modules', '.bin', 'tsx'), [path.join(source, 'src', 'scripts', script), ...args], { cwd: source, stdio: ['ignore', 'inherit', 'inherit'] });
  const disk: Disk = { paths: {} };
  const paths: StepPaths = { signedApp: path.join(out, 'signed', 'Renaski.app'), dmg: '', signedDmg: '', notarizedDmg: path.join(out, 'never-notarized') };
  const ops: TreeOps = {
    digest: (a) => digestOf(disk, a),
    copy: (from, to) => {
      if (from !== 'dmg' || to !== 'signed-dmg') throw new Error(`an RC signing run copies only the image to be signed, not ${from} to ${to}`);
      fs.mkdirSync(path.dirname(paths.signedDmg), { recursive: true });
      fs.copyFileSync(disk.paths.dmg!, paths.signedDmg);
      disk.paths['signed-dmg'] = paths.signedDmg;
    },
    signTree: (app, run) => {
      // A copy is signed: the unsigned application stays as it was checked, so its evidence still describes it.
      fs.mkdirSync(path.dirname(app), { recursive: true });
      execFileSync('ditto', [appOf(), app]);
      const walked = walkApp(app);
      const order = signingOrder(walked.machO.map((m) => m.path), walked.bundles.filter((b) => isBundleFolder(path.basename(b))));
      const config = { identity: signer.identity, teamId: signer.teamId, timestampUrl: signer.timestampUrl };
      const commands = rcSigningCommands(order, config);
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-rc-sign-'));
      try {
        for (const c of commands) {
          const args = [...c.args];
          if (c.entitlements.length > 0) {
            const file = path.join(work, `${c.path.replace(/[^A-Za-z0-9]+/g, '_') || 'app'}.plist`);
            fs.writeFileSync(file, ENT_PLIST(c.entitlements));
            args.push('--entitlements', file);
          }
          process.stdout.write(`  ${describeCommand(c, config)}\n`);
          run([...args, c.path === '' ? app : path.join(app, c.path)]);
        }
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
      disk.paths['signed-app'] = app;
    },
    verifyTree: (app, team, a) => verifyApp(app, { mode: 'release', team, arch: a }).problems,
    withMountedApp: (dmg, fn) => withMounted(dmg, (m) => fn(path.join(m, 'Renaski.app'))),
  };
  const adapted = releaseAdapters({ runner: rcSigningRunner(signer.identity), config: { identity: signer.identity, teamId: signer.teamId, timestampUrl: signer.timestampUrl, notaryProfile: '', arch }, paths, ops });
  const read = (...p: string[]): string => fs.readFileSync(path.join(source, ...p), 'utf8');
  const icon = readIconState(source);
  const readiness = (): string[] =>
    releaseReadinessProblems({ identity: JSON.parse(read('desktop', 'identity.json')) as Identity, iconRightsEstablished: iconRights(read(ICON_PROVENANCE_PATH)).established, stockIcon: icon.approvedSha256 === undefined, termSource: 'personal' });
  const rcIo = composeReleaseIo(
    {
      now: () => new Date().toISOString(),
      digest: (a) => digestOf(disk, a),
      verifySource: () => ({ commit: head, clean: execFileSync('git', ['status', '--porcelain'], { cwd: source, encoding: 'utf8' }).trim() === '' }),
      // No --synthetic-terms: the build reads the owner's terms itself and refuses without them.
      build: () => {
        // A release candidate: the release channel, the final identity, every licence text, no SBOM blocker (desktop-build).
        tsx('desktop-build.ts', ['--source', source, '--out', buildOut, '--arch', arch, '--unsigned-app', '--release-candidate']);
        disk.paths['unsigned-app'] = appOf();
      },
      validatePayload: () => payloadProblems(buildOut, arch, appOf()),
      privacyLocal: () => ownerPrivacy(appOf(), terms, source),
      qaSigned: () => {
        const r = spawnSync('node', [path.join(source, 'desktop', 'scripts', 'shell-drill.mjs')], { cwd: path.join(source, 'desktop'), env: { ...process.env, RENASKI_DRILL_APP: paths.signedApp, RENASKI_DRILL_ARCH: arch }, encoding: 'utf8', timeout: 25 * 60_000 });
        fs.writeFileSync(path.join(out, 'signed-app-drill.log'), `${r.stdout}\n${r.stderr}`);
        return { ok: r.status === 0, detail: r.status === 0 ? 'the shell drill held on the Developer ID signed app' : `the shell drill failed (exit ${r.status}); see signed-app-drill.log` };
      },
      // The image is made from the signed application on disk (the owner's terms scan it); the engine refuses an image holding any other.
      makeDmg: () => {
        // The approved certificate is the one in the signed application's own signature, and it must be the identity the
        // run resolved (by SHA-1): the gate then sets aside exactly those bytes, inside code signatures only.
        const certDir = path.join(out, 'signing-certificate');
        fs.mkdirSync(certDir, { recursive: true, mode: 0o700 });
        execFileSync('codesign', ['-d', `--extract-certificates=${path.join(certDir, 'codesign')}`, paths.signedApp], { stdio: ['ignore', 'ignore', 'pipe'] });
        const leaf = path.join(certDir, 'codesign0');
        if (createHash('sha1').update(fs.readFileSync(leaf)).digest('hex').toUpperCase() !== signer.identity) throw new Error("the signed application's certificate is not the authorized identity");
        for (const f of fs.readdirSync(certDir)) if (f !== 'codesign0') fs.rmSync(path.join(certDir, f));
        tsx('desktop-build.ts', ['--package-app', paths.signedApp, '--arch', arch, '--out', pkgOut, '--approved-signing-certificate', leaf, '--approved-signing-sha1', signer.identity, '--approved-signing-team', signer.teamId]);
        const summary = JSON.parse(fs.readFileSync(path.join(pkgOut, 'package-summary.json'), 'utf8')) as { dmg: string };
        disk.paths.dmg = summary.dmg;
        paths.dmg = summary.dmg;
        paths.signedDmg = path.join(out, 'signed-dmg', path.basename(summary.dmg));
        return { packedAppSha256: withMounted(summary.dmg, (m) => treeDigest(path.join(m, 'Renaski.app'))) };
      },
      readiness,
      authorizations: memoryAuthorizations(),
      finalPrivacy: RC_REFUSED.finalPrivacy,
    },
    { ...adapted, ...RC_REFUSED },
    'measured',
  );
  // A failure's words go into the ledger: the run's folders are named, never their place on this machine.
  const io = redactingIo(rcIo, (t) => redactRunText(t, { out, source, home: os.homedir() }));
  const record = parseAttestations(read('desktop', 'release-gates.json'));
  const subjects = subjectsFromRepository({ identity: read('desktop', 'identity.json'), desktopPackage: read('desktop', 'package.json'), licenseIndex: read('third-party', 'licenses', 'index.json'), lgplSources: read('third-party', 'lgpl-sources.json'), ...(icon.approvedSha256 && { approvedIconSha256: icon.approvedSha256 }) });
  const result = runRelease(io, { mode: 'release', commit: head, termSource: 'personal', identityKind: 'developer-id', teamId: signer.teamId, record, attestationFacts: { subjects, today: new Date().toISOString().slice(0, 10), readiness: readiness() }, stopAfter: RC_STOP_AFTER });
  const ledgerText = `${JSON.stringify(result.ledger, null, 2)}\n`;
  const summary = {
    format: 'renaski-rc-signing/1',
    commit: head,
    tree,
    arch,
    identity: masked,
    completed: result.completed,
    ...(result.failed && { failed: result.failed }),
    digests: Object.fromEntries((['unsigned-app', 'signed-app', 'dmg', 'signed-dmg'] as const).flatMap((a) => (disk.paths[a] ? [[a, digestOf(disk, a)]] : []))),
    notarized: false,
  };
  const summaryText = `${JSON.stringify(summary, null, 2)}\n`;
  // Nothing written may carry the identity's SHA-1, the full Team ID, the certificate holder's name, a key or a private term.
  const leaks = evidenceLeaks(`${ledgerText}\n${summaryText}`, terms, secrets);
  if (leaks.length > 0) {
    process.stderr.write(`refused to write the evidence: it would carry ${leaks.join(', ')}\n`);
    return 1;
  }
  fs.writeFileSync(path.join(out, 'release-ledger.json'), ledgerText);
  fs.writeFileSync(path.join(out, 'rc-signing.json'), summaryText);
  process.stdout.write(`${reportOf('RC signing run', result)}\n  ledger: ${path.join(out, 'release-ledger.json')}\n  signed image: ${disk.paths['signed-dmg'] ?? '(not made)'}\n`);
  process.stdout.write('\nTHIS IS A RELEASE CANDIDATE SIGNING RUN: signed with a Developer ID, not notarized, not stapled, not uploaded and not approved.\n');
  return result.failed || result.completed.at(-1) !== RC_STOP_AFTER ? 1 : 0;
}

/** The checkout's facts a release set is held to. */
function checkoutFacts(checkout: string = ROOT): CheckoutFacts {
  const git = (...a: string[]): string => execFileSync('git', a, { cwd: checkout, encoding: 'utf8' }).trim();
  const read = (...p: string[]): string => fs.readFileSync(path.join(checkout, ...p), 'utf8');
  const electron = (JSON.parse(read('desktop', 'package.json')) as { devDependencies?: Record<string, string> }).devDependencies?.electron ?? 'not declared';
  const bound = (JSON.parse(read('third-party', 'licenses', 'index.json')) as { bindings: { electron: { version: string; chromium: string } } }).bindings.electron;
  return {
    commit: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    version: (JSON.parse(read('package.json')) as { version: string }).version,
    electron,
    chromium: bound.version === electron ? bound.chromium : 'not bound',
    lgplPinsSha256: lgplOf(checkout).pinsSha256,
  };
}

/** `--arch-run arm64=<run folder>` (repeatable): the folder of a desktop:release run of that architecture. */
function archPaths(flag: string): Partial<Record<ReleaseArch, string>> {
  const out: Partial<Record<ReleaseArch, string>> = {};
  process.argv.forEach((a, i) => {
    if (a !== `--${flag}`) return;
    const m = /^(arm64|x64)=(.+)$/.exec(process.argv[i + 1] ?? '');
    if (!m) throw new Error(`--${flag} takes arm64=<path> or x64=<path>`);
    if (out[m[1] as ReleaseArch]) throw new Error(`--${flag} ${m[1]} is given twice`);
    out[m[1] as ReleaseArch] = path.resolve(m[2]!);
  });
  return out;
}
const archRuns = (): Partial<Record<ReleaseArch, string>> => archPaths('arch-run');

/** The image in a run folder whose digest its ledger measured (notarized in a release, signed in a rehearsal or an RC run), or null. */
function findMeasuredImage(run: string, ledger: Ledger): string | null {
  const want = imageOf(ledger);
  const images = ['notarized-dmg', 'signed-dmg'].flatMap((d) => (fs.existsSync(path.join(run, d)) ? fs.readdirSync(path.join(run, d)).filter((n) => n.endsWith('.dmg')).map((n) => path.join(run, d, n)) : []));
  return images.find((f) => sha256Hex(readRegular(f)) === want) ?? null;
}

function measuredImage(run: string, ledger: Ledger, arch: ReleaseArch): string {
  const image = findMeasuredImage(run, ledger);
  if (!image) throw new Error(`the ${arch} run has no image whose digest its ledger measured`);
  return image;
}

/** The code-directory hash codesign reports for a signed file, or null. Stapling a ticket leaves it unchanged. */
function codeDirectoryHash(file: string): string | null {
  const r = spawnSync('codesign', ['-dvvv', file], { encoding: 'utf8' });
  return r.status === 0 ? (/^CDHash=([0-9a-f]{40,64})$/m.exec(r.stderr)?.[1] ?? null) : null;
}

/**
 * Reads, without changing anything, what ties a stapled image to the signed image its run measured (artifact-set.ts
 * judges it). `signed` is that signed image, or, when it was stapled in place and is gone, the digest its run ledger
 * measured: then the signed image's code directory is the one Apple's log lists for the file it judged, and the stapled
 * app's own code directory is read so it can be held to the app Apple's log lists.
 */
function readAcceptance(stapled: string, signed: { file: string } | { ledgerDigest: string }, logFile: string): AppleAcceptanceFacts {
  const logBytes = readRegular(logFile);
  const log = parseAcceptanceLog(logBytes);
  const gk = spawnSync('spctl', ['-a', '-t', 'open', '--context', 'context:primary-signature', '-v', stapled], { encoding: 'utf8' });
  const common = {
    stapledSha256: sha256Hex(readRegular(stapled)),
    stapledCodeDirectoryHash: codeDirectoryHash(stapled),
    log,
    logSha256: sha256Hex(logBytes),
    stapleValidates: spawnSync('xcrun', ['stapler', 'validate', stapled], { encoding: 'utf8' }).status === 0,
    gatekeeperNotarized: gk.status === 0 && /^source=Notarized Developer ID$/m.test(gk.stderr),
  };
  if ('file' in signed) return { ...common, signedFrom: 'file', signedSha256: sha256Hex(readRegular(signed.file)), signedCodeDirectoryHash: codeDirectoryHash(signed.file) };
  return {
    ...common,
    signedFrom: 'apple-log',
    signedSha256: signed.ledgerDigest,
    signedCodeDirectoryHash: log?.dmgCodeDirectoryHash ?? null,
    stapledAppCodeDirectoryHash: withMounted(stapled, (m) => codeDirectoryHash(path.join(m, 'Renaski.app'))),
  };
}

/** The signed image of a run for the acceptance check: the file when it is still there, else the digest its ledger measured. */
function signedOf(run: string, ledger: Ledger): { file: string } | { ledgerDigest: string } {
  const file = findMeasuredImage(run, ledger);
  if (file) return { file };
  const ledgerDigest = imageOf(ledger);
  if (!ledgerDigest) throw new Error('the run ledger measured no image');
  return { ledgerDigest };
}

const runLedger = (run: string): Ledger => JSON.parse(readRegular(path.join(run, 'release-ledger.json')).toString('utf8')) as Ledger;

/**
 * `--artifact-set`: the release artifact set (release/artifact-set.ts), offline. With --out and --sources it stages
 * a new candidate folder (the verified LGPL sources copied unchanged, and per architecture the image its run ledger
 * measured, the notices read back from inside that image, and its SBOM), seals it (manifest, publication ledger,
 * SHA256SUMS) and checks it; with --check it checks a candidate. Then it prints the draft publication plan. It never
 * uploads or publishes: no flag here can, and every flag that asks to is refused with exit 3 before this runs.
 */
function mainArtifactSet(): number {
  const runs = archRuns();
  const acceptedImages = archPaths('accepted-image');
  const acceptanceLogs = archPaths('acceptance-log');
  const accepted: Partial<Record<ReleaseArch, AppleAcceptedRecord>> = {};
  const checkArg = arg('check');
  const outArg = arg('out');
  const sourcesArg = arg('sources');
  if (!checkArg && !(outArg && sourcesArg)) {
    process.stderr.write('Usage: npm run desktop:release -- --artifact-set --out <new folder> --sources <lgpl:sources folder> --arch-run arm64=<run> --arch-run x64=<run>\n       npm run desktop:release -- --artifact-set --check <candidate> --arch-run arm64=<run> --arch-run x64=<run>\n');
    return 2;
  }
  // --source: the checkout the release was built from (a frozen candidate's commit), when this tool is of a later one.
  const source = arg('source') ? path.resolve(arg('source')!) : ROOT;
  if (source !== ROOT && execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: source, encoding: 'utf8' }).trim() !== '') throw new Error('--source must be a clean checkout');
  const checkout = checkoutFacts(source);
  const { pins } = lgplOf(source);
  const R = recordNames(checkout.version);
  let candidate: string;
  if (outArg && sourcesArg) {
    if (process.platform !== 'darwin') throw new Error('staging reads the notices from inside each disk image, which needs macOS');
    candidate = path.resolve(outArg);
    if (fs.existsSync(candidate) && fs.readdirSync(candidate).length > 0) throw new Error('--out must be a new or empty folder');
    // Each image to stage, decided before anything is written: the measured one, or its stapled copy on Apple's acceptance of exactly it.
    const chosen: Partial<Record<ReleaseArch, string>> = {};
    for (const arch of RELEASE_ARCHES) {
      if (Boolean(acceptedImages[arch]) !== Boolean(acceptanceLogs[arch])) throw new Error(`--accepted-image and --acceptance-log go together, for ${arch}`);
      if (!runs[arch]) continue;
      const ledger = runLedger(runs[arch]!);
      if (!acceptedImages[arch]) {
        chosen[arch] = measuredImage(runs[arch]!, ledger, arch);
        continue;
      }
      // The signed image may have been stapled in place: then Apple's log, not the file, carries its code directory.
      const facts = readAcceptance(acceptedImages[arch]!, signedOf(runs[arch]!, ledger), acceptanceLogs[arch]!);
      const refused = appleAcceptanceProblems(arch, facts, imageOf(ledger), dmgName(checkout.version, arch));
      if (refused.length > 0) throw new Error(`the ${arch} stapled image is refused: ${refused.join('; ')}`);
      accepted[arch] = appleAcceptedRecord(facts);
      chosen[arch] = acceptedImages[arch]!;
    }
    fs.mkdirSync(candidate, { recursive: true, mode: 0o755 });
    const staged: StagedFile[] = stageSources(path.resolve(sourcesArg), candidate, pins, checkout.version);
    for (const arch of RELEASE_ARCHES) {
      const run = runs[arch];
      if (!run) continue; // the check names the missing architecture
      const image = chosen[arch]!;
      const bytes = readRegular(image);
      const { notices, archs } = withMounted(image, (m) => ({
        notices: readRegular(path.join(m, 'Renaski.app', 'Contents', 'Resources', 'licenses', 'THIRD_PARTY_NOTICES.txt')),
        archs: sh('lipo', ['-archs', path.join(m, 'Renaski.app', 'Contents', 'MacOS', 'Renaski')]).trim(),
      }));
      if (archs !== (arch === 'x64' ? 'x86_64' : 'arm64')) throw new Error(`the image given as ${arch} carries ${archs}`);
      staged.push(writeNew(candidate, dmgName(checkout.version, arch), bytes));
      staged.push(writeNew(candidate, noticesName(checkout.version, arch), notices));
      staged.push(writeNew(candidate, sbomName(checkout.version, arch), readRegular(path.join(run, 'build', arch, 'sbom', 'sbom.cdx.json'))));
    }
    const ledgers = RELEASE_ARCHES.flatMap((arch) => (runs[arch] ? [{ arch, ledger: runLedger(runs[arch]!), ...(accepted[arch] && { appleAccepted: accepted[arch] }) }] : []));
    const modes = new Set(ledgers.map((l) => l.ledger.mode));
    const mode = modes.size === 1 ? [...modes][0]! : 'engineering';
    const manifest = buildManifest({ checkout, pins, mode, staged, runs: ledgers });
    const manifestFile = writeNew(candidate, R.manifest, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
    const ledgerFile = writeNew(candidate, R.ledger, Buffer.from(`${JSON.stringify(buildPublicationLedger(manifest, new Date().toISOString()), null, 2)}\n`));
    writeNew(candidate, R.sums, Buffer.from(setSums([...manifest.artifacts.map((a) => ({ name: a.name, bytes: a.bytes, sha256: a.sha256 })), manifestFile, ledgerFile])));
    process.stdout.write(`staged and sealed ${staged.length} file(s) (paths not printed)\n`);
  } else candidate = path.resolve(checkArg!);

  const listing = listCandidate(candidate);
  const text = (n: string): string => (listing.some((f) => f.name === n && f.kind === 'file') ? readRegular(path.join(candidate, n)).toString('utf8') : '');
  const verdict = artifactSetProblems({
    manifestText: text(R.manifest),
    ledgerText: text(R.ledger),
    sumsText: text(R.sums),
    listing,
    pins,
    checkout,
    runs: Object.fromEntries(RELEASE_ARCHES.flatMap((a) => (runs[a] ? [[a, runLedger(runs[a]!)]] : []))),
    notices: Object.fromEntries(RELEASE_ARCHES.flatMap((a) => (listing.some((f) => f.name === noticesName(checkout.version, a)) ? [[a, text(noticesName(checkout.version, a))]] : []))),
    lgplManifestText: listing.some((f) => f.name === R.lgplManifest) ? text(R.lgplManifest) : undefined,
    // Each image of the candidate mounted read-only and its app's Mach-O files read (macOS only; elsewhere the check fails).
    architecture: Object.fromEntries(
      RELEASE_ARCHES.flatMap((a) => (process.platform === 'darwin' && listing.some((f) => f.name === dmgName(checkout.version, a) && f.kind === 'file') ? [[a, withMounted(path.join(candidate, dmgName(checkout.version, a)), (m) => readTreeMachO(path.join(m, 'Renaski.app')))]] : [])),
    ),
    // Each stapled image of the candidate read again against its run's signed image and Apple's log.
    acceptance: Object.fromEntries(
      RELEASE_ARCHES.flatMap((a) => {
        const img = path.join(candidate, dmgName(checkout.version, a));
        return runs[a] && acceptanceLogs[a] && listing.some((f) => f.name === dmgName(checkout.version, a) && f.kind === 'file') ? [[a, readAcceptance(img, signedOf(runs[a]!, runLedger(runs[a]!)), acceptanceLogs[a]!)]] : [];
      }),
    ),
  });
  const lines = [`Release artifact set of commit ${checkout.commit.slice(0, 12)}, version ${checkout.version}:`];
  if (verdict.problems.length > 0) lines.push('', `INCOMPLETE OR NOT EXACT (${verdict.problems.length}):`, ...verdict.problems.map((p) => `  - ${p}`));
  else lines.push(`  complete and exact: ${verdict.manifest!.artifacts.length} files, manifest sha256 ${verdict.manifestSha256}`);
  if (verdict.notPublishable.length > 0) lines.push('', 'Not publishable:', ...verdict.notPublishable.map((p) => `  - ${p}`));
  const files = verdict.manifest ? publicationFiles(verdict.manifest, listing) : [];
  lines.push('', 'Draft publication plan (nothing is uploaded or published by this command):', ...draftPlan({ tag: `v${checkout.version}`, title: `Renaski ${checkout.version}`, files, complete: verdict.problems.length === 0, publishable: verdict.notPublishable.length === 0 }).map((l) => `  ${l}`));
  lines.push('', 'This set is not a legal review: legal-lgpl is held by the owner\'s attestation in desktop/release-gates.json (see --gates), and the set must be published whole, beside the images, for as long as they are offered.');
  process.stdout.write(`${lines.join('\n')}\n`);
  return verdict.problems.length === 0 ? 0 : 1;
}

/** `--gates`: every release gate as a release would judge it today, from the repository's own records. Reads files only; exit 1 while any gate does not hold. */
function mainGates(): number {
  const read = (...p: string[]): string => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
  const record = parseAttestations(read('desktop', 'release-gates.json'));
  const recordProblems = attestationRecordProblems(record);
  const identity = JSON.parse(read('desktop', 'identity.json')) as Identity;
  const icon = readIconState(ROOT);

  // The prepared evidence (B2b): read against THIS checkout and the application on disk. Any problem refuses the ledger
  // altogether, so none of the four pre-sign gates can hold on evidence that does not match.
  const preparedDir = arg('prepared');
  const preparedLines: string[] = [];
  let ledger: Ledger | undefined;
  let current: Digests = {};
  if (preparedDir) {
    const dir = path.resolve(preparedDir);
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'prepared-manifest.json'), 'utf8'));
    const formatProblem = preparedFormatProblem(raw);
    const parsed = PreparedManifestSchema.safeParse(raw);
    if (formatProblem || !parsed.success) {
      preparedLines.push(formatProblem ?? `the prepared manifest is not well formed (format ${PREPARED_FORMAT})`);
    } else {
      const manifest = parsed.data;
      const appFile = path.join(dir, manifest.appPath);
      const onDisk = fs.existsSync(appFile) ? treeDigest(appFile) : '';
      const ledgerFile = JSON.parse(fs.readFileSync(path.join(dir, 'release-ledger.json'), 'utf8')) as Ledger;
      const { pinsSha256, files } = lgplOf(ROOT);
      const evidence = preparedEvidence({ manifest, ledger: ledgerFile, head: { commit: head, tree }, appOnDiskSha256: onDisk, lgplNow: { pinsSha256, files } });
      preparedLines.push(...evidence.problems);
      if (evidence.usable) {
        ledger = evidence.usable;
        current = preparedDigests(manifest);
        preparedLines.push(`prepared evidence accepted: ${ledger.entries.length} entries from commit ${head.slice(0, 12)} (owner terms, measured, unsigned)`);
      }
    }
  }
  const readiness = releaseReadinessProblems({
    identity,
    iconRightsEstablished: iconRights(read(ICON_PROVENANCE_PATH)).established,
    // A build uses the recorded icon and refuses any other (desktop-build.ts); without an approved one it would carry the stock icon.
    stockIcon: icon.approvedSha256 === undefined,
    // The readiness of a release reads the terms the evidence was measured with: the owner's, once a prepared ledger holds.
    termSource: ledger ? 'personal' : 'synthetic',
  });
  const subjects = subjectsFromRepository({ identity: read('desktop', 'identity.json'), desktopPackage: read('desktop', 'package.json'), licenseIndex: read('third-party', 'licenses', 'index.json'), lgplSources: read('third-party', 'lgpl-sources.json'), ...(icon.approvedSha256 && { approvedIconSha256: icon.approvedSha256 }) });
  const { rows, holding } = finalGateReport({ record, facts: { subjects, today: new Date().toISOString().slice(0, 10), readiness }, ...(ledger && { ledger }), current });
  const lines = ['Release gates, as a release would judge them now (no release has run; nothing is marked passed here):', ''];
  for (const r of rows) lines.push(`  ${r.holds ? 'HOLDS  ' : 'NOT YET'}  ${r.stage.padEnd(17)} ${r.kind.padEnd(11)} ${r.id.padEnd(25)} ${r.why ?? ''}`);
  lines.push('', `Facts the attestations are about: ${Object.entries(subjects).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'} ${subjects.iconSha256 ? '' : ' (no approved icon, so iconSha256 is unknown)'}`);
  if (preparedDir) lines.push('Prepared evidence:', ...(preparedLines.length > 0 ? preparedLines.map((p) => `  - ${p}`) : ['  - none']));
  if (readiness.length > 0) lines.push('Readiness:', ...readiness.map((p) => `  - ${p}`));
  if (recordProblems.length > 0) lines.push('The attestation record itself:', ...recordProblems.map((p) => `  - ${p}`));
  lines.push('', `${holding} of ${rows.length} gates hold. ${holding === rows.length && recordProblems.length === 0 && readiness.length === 0 ? 'Every gate holds.' : 'HOLD: this is not releasable.'}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return holding === rows.length && recordProblems.length === 0 && readiness.length === 0 ? 0 : 1;
}

try {
  // Every live request (ADR 1064, B2a: src/signing/live-refusal.ts) is refused with exit 3, whatever else is on the command line.
  const asked = liveRequests(process.argv.slice(2));
  if (asked.length > 0) {
    process.stderr.write(refusalMessage(asked));
    process.exit(LIVE_REFUSED_EXIT);
  }
  // The gate report reads files only, so it runs anywhere (CI included); the pipeline itself is macOS's.
  // The RC signing mode is matched before any other, so that no other mode's flag can ride along with it (rcModeProblems refuses them).
  if (process.argv.includes(RC_SIGNING_FLAGS.mode)) {
    if (process.platform !== 'darwin') throw new Error('RC signing runs on macOS');
    process.exit(mainRcSigning());
  }
  if (process.argv.includes('--gates')) process.exit(mainGates());
  if (process.argv.includes('--artifact-set')) process.exit(mainArtifactSet());
  if (process.platform !== 'darwin') throw new Error('the release pipeline runs on macOS');
  if (process.argv.includes('--prepare')) process.exit(mainPrepare());
  if (process.argv.includes('--engineering')) process.exit(mainEngineering());
  if (process.argv.includes('--dry-run') || process.argv.length <= 2) process.exit(mainDryRun());
  process.stderr.write('Usage: npm run desktop:release -- --dry-run | --gates | --engineering … | --prepare … | --artifact-set … | --rc-signing … (see the header of src/scripts/desktop-release.ts)\nNotarization, stapling and upload are not available in this phase.\n');
  process.exit(2);
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}
