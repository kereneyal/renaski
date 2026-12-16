/*
 * `npm run desktop:replace-ffmpeg -- copy --from <Renaski.app> --work <new folder under the temporary folder>`
 * `npm run desktop:replace-ffmpeg -- replace --app <work>/Renaski.app --replacement <libffmpeg.dylib> --arch arm64|x64 --ad-hoc [--ad-hoc-copy-confirmed] [--report <file>]`
 * `npm run desktop:replace-ffmpeg -- rollback --app <work>/Renaski.app`
 *
 * F7 Phase B, a Developer ID TEST COPY (src/signing/devid-test-copy.ts), with the owner's authorization only:
 * `npm run desktop:replace-ffmpeg -- devid-sign --app <work>/Renaski.app --f7-test-copy-identity <SHA-1> --f7-expect-team <TEAM> --f7-phase-b-authorized [--report <file>]`
 * `npm run desktop:replace-ffmpeg -- replace --app <work>/Renaski.app --replacement <libffmpeg.dylib> --arch arm64|x64 --f7-test-copy-identity <SHA-1> --f7-expect-team <TEAM> --f7-phase-b-authorized [--report <file>]`
 *
 * Replaces the LGPL FFmpeg library in a COPY of Renaski.app and re-signs it from the inside out
 * (src/signing/ffmpeg-replace.ts). By default it signs ad hoc only. With the three test-copy flags it signs and
 * re-signs one disposable copy with the Developer ID identity of that SHA-1, after resolving it from the keychain's
 * public listing and certificate (src/signing/devid-test-copy-io.ts: no key is read); notarizing, stapling, uploading,
 * publishing, tagging and release signing stay refused. It never runs `security` itself. `copy` makes the copy and its record; `replace` refuses anything but such a copy, keeps a backup, and
 * either finishes with every identifier, entitlement and flag kept or rolls the copy back to its digest; `rollback`
 * puts the backup back. The report holds digests and relative paths only.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readMachO } from '../packaging/macho-deps';
import { treeDigest } from '../release/digest';
import { closureProblems } from '../signing/closure';
import { closureInput, factsFor, walkApp } from '../signing/collect';
import { parseCodesignDetails } from '../signing/details';
import { AD_HOC, TEST_COPY_FLAGS, maskedSigner, phaseBForbiddenFlags, protectedTargetRefusals, resolveTestCopySigner, signTestCopy, signerSecrets, testCopyInputProblems, testCopySigningProblems, type Signer, type TestCopySigner } from '../signing/devid-test-copy';
import { readCertificates, readIdentityListing } from '../signing/devid-test-copy-io';
import { canonicalMachODigest, evidenceLeaks } from '../signing/envelope';
import { isBundleFolder, signingOrder } from '../signing/plan';
import { captureEnvelope } from '../signing/envelope-io';
import { FFMPEG_REL, FRAMEWORK_REL, inputRefusals, replaceFfmpeg, replacementProblems, resignArgProblems, resignArgs, unsafeSigningArgs, type ExpectedArch, type ReplaceIo } from '../signing/ffmpeg-replace';
import { LIVE_REFUSED_EXIT, liveRequests, refusalMessage } from '../signing/live-refusal';
import { loadPrivateTerms } from '../privacy/terms-source';

const COPY_RECORD = 'replace-copy.json';
const BACKUP = 'backup';
const APP_NAME = 'Renaski.app';
/** Names a signing identity or a keychain could hide behind: none is ever accepted here. */
const IDENTITY_FLAG = /identity|keychain|team|developer|cert/i;

class Refusal extends Error {}
/** The report or an envelope would hold something personal or secret: nothing is written. */
class LeakRefusal extends Error {}
const LEAK_REFUSED_EXIT = 6;

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const sha256 = (file: string): string => treeDigest(file);
/** The repository's own folder, by real path: never a target. */
const REPO_ROOT = fs.realpathSync(path.resolve(__dirname, '..', '..'));
const terms = (): string[] => loadPrivateTerms().terms;

/** Refuses (exit 6) a text that would leak anything personal, secret or of the signer's identity; names kinds only. */
function refuseLeaks(what: string, text: string, signer: Signer): void {
  const leaks = evidenceLeaks(text, terms(), signerSecrets(signer));
  if (leaks.length > 0) throw new LeakRefusal(`the ${what} would hold ${leaks.join(', ')}: nothing was written`);
}

/** The signer the arguments ask for: ad hoc with `--ad-hoc`, or the Developer ID test copy with all three test-copy flags. */
function signerFromArgs(): Signer {
  const asksTestCopy = Object.values(TEST_COPY_FLAGS).some((f) => process.argv.includes(f));
  if (!asksTestCopy) return AD_HOC;
  if (process.argv.includes('--ad-hoc')) throw new Refusal('--ad-hoc and the Developer ID test copy exclude each other');
  const input = { identity: arg('f7-test-copy-identity'), expectTeam: arg('f7-expect-team'), authorized: process.argv.includes(TEST_COPY_FLAGS.authorized) };
  // The inputs are checked whole before the keychain's public listing is read at all.
  const inputProblems = testCopyInputProblems(input);
  if (inputProblems.length > 0) throw new Refusal(`refused:\n  ${inputProblems.join('\n  ')}`);
  const resolved = resolveTestCopySigner(input, readIdentityListing(), readCertificates(input.identity!.trim()));
  if (!resolved.signer) throw new Refusal(`refused:\n  ${resolved.problems.join('\n  ')}`);
  return resolved.signer;
}

/** The folders a copy may live in: the system's temporary folder, by its real path. */
function tempRoots(): string[] {
  return [...new Set([fs.realpathSync(os.tmpdir()), fs.realpathSync('/tmp')])];
}

/** Mount points other than the system's own volumes: a disk image mounted anywhere, a removable volume. */
function foreignMounts(): string[] {
  const r = spawnSync('mount', [], { encoding: 'utf8' });
  return (r.stdout ?? '')
    .split('\n')
    .map((l) => / on (.+?) \(/.exec(l)?.[1])
    .filter((m): m is string => Boolean(m) && m !== '/' && !m!.startsWith('/System/Volumes/') && m !== '/dev');
}

function linkedPath(p: string): boolean {
  return fs.lstatSync(p).isSymbolicLink() || fs.lstatSync(path.dirname(p)).isSymbolicLink();
}

/** The last line of a codesign message, with the app's path and any other absolute path taken out. */
function codesignMessage(stderr: string | null | undefined, appReal: string): string | undefined {
  const line = (stderr ?? '').trim().split('\n').pop();
  return line?.split(appReal).join('<app>').replace(/\/(Users|private|var|Volumes|home|tmp)\/[^\s:]*/g, '<path>');
}

function codesignInfo(target: string): ReturnType<typeof parseCodesignDetails> {
  const r = spawnSync('codesign', ['-dvv', target], { encoding: 'utf8' });
  return parseCodesignDetails(`${r.stderr ?? ''}\n${r.stdout ?? ''}`);
}

function copyCommand(): number {
  const from = arg('from');
  const work = arg('work');
  if (!from || !work) throw new Refusal('copy needs --from <Renaski.app> and --work <new folder>');
  const fromReal = fs.realpathSync(path.resolve(from));
  const workAbs = path.resolve(work);
  if (fs.existsSync(workAbs) && fs.readdirSync(workAbs).length > 0) throw new Refusal('--work must be a new or empty folder');
  fs.mkdirSync(workAbs, { recursive: true, mode: 0o700 });
  const workReal = fs.realpathSync(workAbs);
  if (!tempRoots().some((t) => workReal.startsWith(`${t}/`))) throw new Refusal('--work must be inside the temporary folder');
  if (workReal.startsWith(`${fromReal}/`) || fromReal.startsWith(`${workReal}/`)) throw new Refusal('the copy and the original may not contain each other');
  const copy = path.join(workReal, APP_NAME);
  const r = spawnSync('ditto', [fromReal, copy]);
  if (r.status !== 0) throw new Refusal('the copy could not be made');
  const record = { format: 'renaski-ffmpeg-copy/1', source: fromReal, sourceDigest: sha256(fromReal), copyDigest: sha256(copy) };
  if (record.sourceDigest !== record.copyDigest) throw new Refusal('the copy is not the same as the original');
  fs.writeFileSync(path.join(workReal, COPY_RECORD), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`copied: ${record.copyDigest}\n`);
  return 0;
}

interface CopyRecord {
  source: string;
  copyDigest: string;
  /** Set by `devid-sign`: the copy's digest once signed with the Developer ID test identity (the state a rollback returns to). */
  testCopySigned?: { digest: string };
}

function readRecord(appReal: string): CopyRecord | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(appReal), COPY_RECORD), 'utf8')) as CopyRecord;
  } catch {
    return null;
  }
}

function realIo(appReal: string, replacement: string, signer: Signer = AD_HOC): ReplaceIo {
  const work = path.dirname(appReal);
  const backup = path.join(work, BACKUP, APP_NAME);
  const abs = (rel: string): string => (rel === '' ? appReal : path.join(appReal, rel));
  return {
    abs,
    appDigest: () => sha256(appReal),
    fileDigest: (rel) => sha256(abs(rel)),
    replacementDigest: () => sha256(replacement),
    signedReplacementDigest: (libraryRuntime) => {
      const scratch = path.join(work, 'signed-replacement');
      fs.rmSync(scratch, { recursive: true, force: true });
      fs.mkdirSync(scratch, { mode: 0o700 });
      const file = path.join(scratch, 'libffmpeg.dylib');
      fs.copyFileSync(replacement, file);
      const args = resignArgs(FFMPEG_REL, file, libraryRuntime);
      const unsafe = unsafeSigningArgs(args);
      if (unsafe.length > 0) throw new Refusal(`refused to run codesign: ${unsafe.join(', ')}`);
      if (spawnSync('codesign', args).status !== 0) throw new Refusal('the replacement could not be signed ad hoc on a scratch copy');
      const d = sha256(file);
      fs.rmSync(scratch, { recursive: true, force: true });
      return d;
    },
    codeDigest: (rel) => canonicalMachODigest(fs.readFileSync(abs(rel))),
    replacementCodeDigest: () => canonicalMachODigest(fs.readFileSync(replacement)),
    facts: (rel) => factsFor(appReal, rel, rel === '' || rel === FRAMEWORK_REL || rel.endsWith('.app') ? 'bundle' : 'file'),
    helpers: () =>
      fs
        .readdirSync(path.join(appReal, 'Contents', 'Frameworks'))
        .filter((n) => n.endsWith('.app'))
        .map((n) => `Contents/Frameworks/${n}`),
    backup: () => {
      if (fs.existsSync(backup)) throw new Refusal('a backup is already there: roll back or start from a new copy');
      fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
      if (spawnSync('ditto', [appReal, backup]).status !== 0) throw new Refusal('the backup could not be made');
    },
    replaceLibrary: () => {
      const target = abs(FFMPEG_REL);
      const mode = fs.statSync(target).mode;
      fs.copyFileSync(replacement, target);
      fs.chmodSync(target, mode);
    },
    codesign: (args) => {
      const unsafe = resignArgProblems(args, signer);
      if (unsafe.length > 0) throw new Refusal(`refused to run codesign: ${unsafe.join(', ')}`);
      const r = spawnSync('codesign', args, { encoding: 'utf8' });
      return r.status === 0 ? { ok: true } : { ok: false, error: codesignMessage(r.stderr, appReal) };
    },
    verifyDeep: () => {
      const r = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appReal], { encoding: 'utf8' });
      return r.status === 0 ? { ok: true } : { ok: false, error: codesignMessage(r.stderr, appReal) };
    },
    closureProblems: () => {
      const input = closureInput(appReal, walkApp(appReal));
      return closureProblems(input.files, { exists: input.exists });
    },
    envelope: () => captureEnvelope(appReal),
    restore: () => {
      if (!fs.existsSync(backup)) throw new Refusal('there is no backup to restore');
      fs.rmSync(appReal, { recursive: true, force: true });
      if (spawnSync('ditto', [backup, appReal]).status !== 0) throw new Refusal('the backup could not be copied back');
    },
  };
}

function replaceCommand(): number {
  const appArg = arg('app');
  const replacementArg = arg('replacement');
  const archArg = arg('arch');
  const signer = signerFromArgs();
  if (!appArg || !replacementArg || (archArg !== 'arm64' && archArg !== 'x64') || (signer.kind === 'adhoc' && !process.argv.includes('--ad-hoc'))) {
    throw new Refusal('replace needs --app <copy> --replacement <libffmpeg.dylib> --arch arm64|x64 --ad-hoc (or the three Developer ID test-copy flags)');
  }
  const appAbs = path.resolve(appArg);
  const replacement = path.resolve(replacementArg);
  if (!fs.lstatSync(replacement).isFile()) throw new Refusal('the replacement is not a regular file (a link, a folder or a device)');
  const appReal = fs.realpathSync(appAbs);
  const info = codesignInfo(appReal);
  const main = readMachO(fs.readFileSync(path.join(appReal, 'Contents', 'MacOS', 'Renaski')));
  const refusals = inputRefusals({
    appReal,
    tempRoot: tempRoots().find((t) => appReal.startsWith(`${t}/`)) ?? tempRoots()[0]!,
    linked: linkedPath(appAbs),
    onMountedVolume: appReal.startsWith('/Volumes/') || foreignMounts().some((m) => appReal === m || appReal.startsWith(`${m}/`)),
    copyRecord: readRecord(appReal),
    appSignature: { identifier: info.identifier, teamId: info.teamId, adhoc: info.adhoc },
    appArch: (main ?? []).map((s) => s.arch),
    expectedArch: archArg as ExpectedArch,
    // A Developer ID test copy is re-signed by its own team: replaceFfmpeg holds every piece to that team instead.
    adHocCopyConfirmed: signer.kind !== 'adhoc' || process.argv.includes('--ad-hoc-copy-confirmed'),
  });
  refusals.push(...protectedTargetRefusals(appReal, REPO_ROOT));
  if (refusals.length > 0) throw new Refusal(`refused:\n  ${refusals.join('\n  ')}`);
  const checks = { replacement: replacementProblems(readMachO(fs.readFileSync(path.join(appReal, FFMPEG_REL))), readMachO(fs.readFileSync(replacement)), archArg as ExpectedArch) };
  const report = { signer: maskedSigner(signer), ...replaceFfmpeg(realIo(appReal, replacement, signer), checks, signer) };
  const out = arg('report') ?? path.join(path.dirname(appReal), 'replace-report.json');
  // The report and its two envelopes (DR-F7-T1) are each checked before anything is written: a personal path, a
  // certificate's name, a full Team ID, a credential or key, a private term or the signer's identity stops all three
  // (exit 6), named by kind only.
  const envelopeText = (e: unknown): string | null => (e ? `${JSON.stringify(e, null, 2)}\n` : null);
  const texts = { before: envelopeText(report.envelopeBefore), after: envelopeText(report.envelopeAfter) };
  for (const which of ['before', 'after'] as const) if (texts[which]) refuseLeaks(`${which} envelope`, texts[which]!, signer);
  const envelopeFile = (which: 'before' | 'after'): void => {
    const text = texts[which];
    if (text) fs.writeFileSync(`${out.replace(/\.json$/, '')}.envelope-${which}.json`, text, { mode: 0o600 });
  };
  const envelopeRef = (which: 'before' | 'after'): { file: string; sha256: string } | null =>
    texts[which] ? { file: path.basename(`${out.replace(/\.json$/, '')}.envelope-${which}.json`), sha256: createHash('sha256').update(texts[which]!).digest('hex') } : null;
  const reportText = `${JSON.stringify({ format: 'renaski-ffmpeg-replace/2', ...report, envelopeBefore: envelopeRef('before'), envelopeAfter: envelopeRef('after') }, null, 2)}\n`;
  refuseLeaks('report', reportText, signer);
  envelopeFile('before');
  envelopeFile('after');
  fs.writeFileSync(out, reportText, { mode: 0o600 });
  const cmp = report.envelopeComparison;
  process.stdout.write(
    `${report.verdict} (${report.outcome})${report.problems.length ? `:\n  ${report.problems.join('\n  ')}` : ''}\n  app ${report.appBefore.slice(0, 12)}… → ${report.appAfter?.slice(0, 12) ?? '(unchanged)'}…\n  library ${report.libraryBefore.slice(0, 12)}… → ${report.libraryAfter?.slice(0, 12) ?? '(unchanged)'}…\n` +
      `  seal after the replacement, before re-signing: ${report.sealBrokenAfterReplacement ? `broken (${report.sealBrokenAfterReplacement})` : 'not reached'}\n` +
      (cmp ? `  envelope: ${cmp.changedSignatures.length} signature(s) changed, ${cmp.changedContent.length} content change(s), ${cmp.lostEntitlements.length} lost entitlement set(s), ${cmp.lostHardenedRuntime.length} lost hardened runtime(s)\n` : ''),
  );
  return report.verdict === 'PASS' ? 0 : report.outcome === 'rollback-failed' ? 4 : report.verdict === 'BLOCKED' ? 5 : 1;
}

const ENT = (keys: readonly string[]): string => `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${keys.map((k) => `<key>${k}</key><true/>`).join('')}</dict></plist>`;

/** F7 Phase B: signs a fresh, untouched copy made by `copy` with the authorized Developer ID test identity. */
function devidSignCommand(): number {
  const signer = signerFromArgs();
  if (signer.kind === 'adhoc') throw new Refusal(`devid-sign needs ${Object.values(TEST_COPY_FLAGS).join(', ')}`);
  const appArg = arg('app');
  if (!appArg) throw new Refusal('devid-sign needs --app <work>/Renaski.app');
  const appAbs = path.resolve(appArg);
  const appReal = fs.realpathSync(appAbs);
  const refusals: string[] = [];
  if (linkedPath(appAbs)) refusals.push('the app path is or passes through a link');
  if (appReal.startsWith('/Volumes/') || foreignMounts().some((m) => appReal === m || appReal.startsWith(`${m}/`))) refusals.push('the app is on a mounted disk image or volume');
  if (!tempRoots().some((t) => appReal.startsWith(`${t}/`))) refusals.push('the app is outside the temporary folder: only a copy made there may be signed');
  refusals.push(...protectedTargetRefusals(appReal, REPO_ROOT));
  const record = readRecord(appReal);
  if (!record) refusals.push('the app has no copy record beside it: it was not made by `copy`, so it may be the original');
  else {
    if (record.source === appReal) refusals.push('the copy record names this same app as its source: it is the original');
    if (record.testCopySigned) refusals.push('this copy was already signed for the test: make a new copy');
    else if (sha256(appReal) !== record.copyDigest) refusals.push('the copy changed since it was made: make a new copy');
  }
  if (refusals.length > 0) throw new Refusal(`refused:\n  ${refusals.join('\n  ')}`);
  const report = { format: 'renaski-f7-devid-test-copy-sign/1', ...signTestCopy(testCopySignIo(appReal, signer), signer) };
  const out = arg('report') ?? path.join(path.dirname(appReal), 'devid-sign-report.json');
  const envelopeText = report.envelopeAfter ? `${JSON.stringify(report.envelopeAfter, null, 2)}\n` : null;
  const reportText = `${JSON.stringify({ ...report, envelopeAfter: envelopeText ? { file: path.basename(`${out.replace(/\.json$/, '')}.envelope.json`), sha256: createHash('sha256').update(envelopeText).digest('hex') } : null }, null, 2)}\n`;
  if (envelopeText) refuseLeaks('envelope', envelopeText, signer);
  refuseLeaks('report', reportText, signer);
  if (envelopeText) fs.writeFileSync(`${out.replace(/\.json$/, '')}.envelope.json`, envelopeText, { mode: 0o600 });
  fs.writeFileSync(out, reportText, { mode: 0o600 });
  if (report.verdict === 'PASS' && record) fs.writeFileSync(path.join(path.dirname(appReal), COPY_RECORD), `${JSON.stringify({ ...record, testCopySigned: { digest: report.appAfter } }, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${report.verdict} (${report.signer})${report.problems.length ? `:\n  ${report.problems.join('\n  ')}` : ''}\n  ${report.order.length} pieces signed inside out; app ${report.appBefore.slice(0, 12)}… → ${report.appAfter?.slice(0, 12) ?? '(unchanged)'}…\n`);
  return report.verdict === 'PASS' ? 0 : 1;
}

function testCopySignIo(appReal: string, signer: TestCopySigner): Parameters<typeof signTestCopy>[0] {
  const walked = walkApp(appReal);
  const units = signingOrder(walked.machO.map((m) => m.path), walked.bundles.filter((b) => isBundleFolder(path.basename(b))));
  const kind = new Map(units.map((u) => [u.path, u.kind]));
  const abs = (rel: string): string => (rel === '' ? appReal : path.join(appReal, rel));
  return {
    units: () => units,
    run: (args, rel, entitlements) => {
      const unsafe = testCopySigningProblems(args, signer);
      if (unsafe.length > 0) throw new Refusal(`refused to run codesign: ${unsafe.join(', ')}`);
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-f7-entitlements-'));
      try {
        const extra: string[] = [];
        if (entitlements.length > 0) {
          const file = path.join(work, 'entitlements.plist');
          fs.writeFileSync(file, ENT(entitlements));
          extra.push('--entitlements', file);
        }
        const r = spawnSync('codesign', [...args, ...extra, abs(rel)], { encoding: 'utf8' });
        return r.status === 0 ? { ok: true } : { ok: false, error: codesignMessage(r.stderr, appReal) };
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
    },
    facts: (rel) => factsFor(appReal, rel, kind.get(rel) ?? (rel === '' ? 'bundle' : 'file')),
    verifyDeep: () => {
      const r = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appReal], { encoding: 'utf8' });
      return r.status === 0 ? { ok: true } : { ok: false, error: codesignMessage(r.stderr, appReal) };
    },
    envelope: () => captureEnvelope(appReal),
    appDigest: () => sha256(appReal),
  };
}

function rollbackCommand(): number {
  const appArg = arg('app');
  if (!appArg) throw new Refusal('rollback needs --app <copy>');
  const appReal = fs.realpathSync(path.resolve(appArg));
  const record = readRecord(appReal);
  if (!record) throw new Refusal('the app has no copy record: it is not a copy this tool made');
  realIo(appReal, appReal).restore();
  const back = sha256(appReal);
  if (back !== (record.testCopySigned?.digest ?? record.copyDigest)) {
    process.stderr.write('ROLLBACK FAILED: the copy is not back to the digest it had when it was made\n');
    return 4;
  }
  process.stdout.write(`rolled back: ${back}\n`);
  return 0;
}

try {
  const argv = process.argv.slice(2);
  // A live request (an identity, a keychain, a Developer ID, an upload) is refused before anything is read.
  // The two test-copy flags that name an identity and a team are the only such flags taken, exactly as written.
  const testCopyFlag = (a: string): boolean => a === TEST_COPY_FLAGS.identity || a === TEST_COPY_FLAGS.team;
  const asked = [...liveRequests(argv), ...argv.filter((a) => a.startsWith('-') && IDENTITY_FLAG.test(a) && !/^--ad-hoc-copy-confirmed$/.test(a) && !testCopyFlag(a)), ...phaseBForbiddenFlags(argv)];
  if (asked.length > 0) {
    // Only the flags' names are printed, never a value that came with them (an identity's name, a path).
    process.stderr.write(refusalMessage(asked.map((a) => a.split('=')[0]!)));
    process.exit(LIVE_REFUSED_EXIT);
  }
  if (process.platform !== 'darwin') throw new Refusal('the replacement runs on macOS');
  const cmd = argv[0];
  process.exit(cmd === 'copy' ? copyCommand() : cmd === 'devid-sign' ? devidSignCommand() : cmd === 'replace' ? replaceCommand() : cmd === 'rollback' ? rollbackCommand() : (process.stderr.write('Usage: desktop:replace-ffmpeg -- copy | devid-sign | replace | rollback (see the file header)\n'), 2));
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(err instanceof LeakRefusal ? LEAK_REFUSED_EXIT : err instanceof Refusal ? 2 : 1);
}
