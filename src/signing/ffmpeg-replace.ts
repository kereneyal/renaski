import type { MachOSlice } from '../packaging/macho-deps';
import { AD_HOC, compareResigned, testCopyBaselineProblems, testCopySigningProblems, type Signer } from './devid-test-copy';
import { envelopeProblems, type Envelope, type EnvelopeComparison } from './envelope';
import type { FileFacts } from './verify';

/*
 * Replacing the LGPL FFmpeg library in a local copy of Renaski.app (ADR 1064, legal-lgpl, F7 Phase A). The person's
 * right under the LGPL is to put a modified library in its place; this module says how that is done without breaking
 * the copy: on a COPY, the replacement held to the original's architecture, install name and dependency closure, then
 * re-signed ad hoc from the inside out (the library, the framework, each helper, the app), each signature keeping its
 * identifier, entitlements and runtime flags. `--deep` is never used to sign. By default the only signature it makes is
 * ad hoc (`--sign -`). F7 Phase B (src/signing/devid-test-copy.ts) re-signs a Developer ID test copy with the one
 * identity resolved and authorized there, with Apple's timestamp, and holds every piece to that exact team. It never
 * reads a keychain itself.
 *
 * The rules are pure; `replaceFfmpeg` runs them over an injected `ReplaceIo`, so a failure part way and a failed
 * rollback are tested without a disk. `src/scripts/ffmpeg-replace.ts` is the real I/O.
 */

export const FFMPEG_REL = 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib';
export const FRAMEWORK_REL = 'Contents/Frameworks/Electron Framework.framework/Versions/A';
export const BUNDLE_ID = 'io.github.kereneyal.renaski';
export const DISABLE_LIBRARY_VALIDATION = 'com.apple.security.cs.disable-library-validation';
const SYSTEM_PREFIXES = ['/usr/lib/', '/System/Library/'];

export type ExpectedArch = 'arm64' | 'x64';
const sliceArch = (a: ExpectedArch): 'arm64' | 'x86_64' => (a === 'x64' ? 'x86_64' : 'arm64');

// --- what is re-signed, and how ---------------------------------------------------------------------------------

/** The code to re-sign, innermost first: the library, the framework that seals it, every helper app, then the app. */
export function resignOrder(helpers: readonly string[]): string[] {
  const own = [...helpers].filter((h) => /^Contents\/Frameworks\/[^/]+ Helper(?: \([^)]+\))?\.app$/.test(h)).sort();
  return [FFMPEG_REL, FRAMEWORK_REL, ...own, ''];
}

/**
 * The `codesign` arguments that re-sign one piece ad hoc. A bundle or framework keeps its identifier, its entitlements
 * and its flags (the hardened runtime among them); a library has none of these to keep. Never `--deep`, never an identity.
 */
export function resignArgs(rel: string, abs: string, libraryRuntime = false, signer: Signer = AD_HOC): string[] {
  const sign = signer.kind === 'adhoc' ? ['--force', '--sign', '-'] : ['--force', '--sign', signer.identity, `--timestamp=${signer.timestampUrl}`];
  // A new library has no signature of its own to keep flags from: it gets the hardened runtime when the library it replaces had it.
  if (rel === FFMPEG_REL) return libraryRuntime ? [...sign, '--options', 'runtime', abs] : [...sign, abs];
  return [...sign, '--preserve-metadata=identifier,entitlements,flags', abs];
}

/** Why these re-signing arguments may not run for this signer: ad hoc only, or the authorized identity with Apple's timestamp. */
export function resignArgProblems(args: readonly string[], signer: Signer = AD_HOC): string[] {
  return signer.kind === 'adhoc' ? unsafeSigningArgs(args) : testCopySigningProblems(args, signer);
}

/** Whether an argument list would sign anything other than ad hoc, sign deeply, or touch a keychain. */
export function unsafeSigningArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  if (args.some((a) => /^--deep(=|$)/.test(a))) out.push('signing with --deep');
  const i = args.indexOf('--sign');
  if (i < 0 || args[i + 1] !== '-' || args.filter((a) => a === '--sign').length > 1) out.push('a signature that is not ad hoc');
  // `-s X`, `--sign=X`, a short cluster such as `-fs X`, or a keychain: an identity could come in any of them.
  if (args.some((a) => /^--sign=|^-s$|^-[A-Za-z]*s[A-Za-z]*$|keychain/i.test(a) && a !== '-')) out.push('an identity or keychain argument');
  return out;
}

// --- the inputs ---------------------------------------------------------------------------------------------------

export interface InputFacts {
  /** The real path of the app given. */
  appReal: string;
  /** The real path of the temporary folder copies must live in. */
  tempRoot: string;
  /** Whether the path given (or any folder above it) is a link. */
  linked: boolean;
  /** The mounted volumes (`/Volumes/...`) the path lies on, if any. */
  onMountedVolume: boolean;
  /** The copy record next to the app (written by `copy`), or null. */
  copyRecord: { source: string } | null;
  /** The app's own signature. */
  appSignature: { identifier: string | null; teamId: string | null; adhoc: boolean };
  /** The architecture of the app's main program. */
  appArch: string[];
  expectedArch: ExpectedArch;
  adHocCopyConfirmed: boolean;
}

/** Every reason to refuse before anything is touched. Empty means the copy may be worked on. */
export function inputRefusals(f: InputFacts): string[] {
  const out: string[] = [];
  if (f.linked) out.push('the app path is or passes through a link');
  if (f.onMountedVolume) out.push('the app is on a mounted disk image or volume: copy it out first');
  if (!f.appReal.startsWith(`${f.tempRoot}/`)) out.push('the app is outside the temporary QA folder: only a copy made there may be changed');
  if (!f.copyRecord) out.push('the app has no copy record beside it: it was not made by `copy`, so it may be the original');
  else if (f.copyRecord.source === f.appReal) out.push('the copy record names this same app as its source: it is the original');
  if (f.appSignature.identifier !== BUNDLE_ID) out.push(`the app's identifier is ${f.appSignature.identifier ?? 'none'}, not ${BUNDLE_ID}`);
  if (!f.appArch.includes(sliceArch(f.expectedArch))) out.push(`the app is ${f.appArch.join('+') || 'no known architecture'}, not ${f.expectedArch}`);
  if (f.appSignature.teamId && !f.appSignature.adhoc && !f.adHocCopyConfirmed) out.push(`the app is signed by Team ${f.appSignature.teamId}: replacing a library ends that signature for this copy; pass --ad-hoc-copy-confirmed to go on`);
  return out;
}

/** The replacement must be a Mach-O library of the right architecture, with the original's install name and no dependency the original does not have, other than the system's. */
export function replacementProblems(original: readonly MachOSlice[] | null, replacement: readonly MachOSlice[] | null, expectedArch: ExpectedArch): string[] {
  if (!replacement) return ['the replacement is not a Mach-O file'];
  if (!original) return ['the library in the app is not a Mach-O file'];
  const out: string[] = [];
  const want = sliceArch(expectedArch);
  const slice = replacement.find((s) => s.arch === want);
  const orig = original.find((s) => s.arch === want);
  if (!slice) return [`the replacement has no ${want} code (it has ${replacement.map((s) => s.arch).join(', ')})`];
  if (!orig) return [`the library in the app has no ${want} code`];
  if (slice.installName !== orig.installName) out.push(`the replacement's install name is ${slice.installName ?? 'none'}, the library's is ${orig.installName ?? 'none'}`);
  const allowed = new Set(orig.dependencies.map((d) => d.name));
  for (const d of slice.dependencies) {
    if (d.name === slice.installName) continue;
    if (!allowed.has(d.name) && !SYSTEM_PREFIXES.some((p) => d.name.startsWith(p))) out.push(`the replacement needs ${d.name}, which the library in the app does not`);
  }
  return out;
}

/**
 * Whether the copy's signatures can be kept as they are once the library is ad hoc. Library validation is enforced by
 * a running program: the app and each helper app that loads the framework. One with the hardened runtime and no
 * exception from library validation will refuse an ad hoc library; keeping its entitlements and flags then makes the
 * app fail to start, and changing them is not this tool's to decide. A framework's or a library's own flags do not
 * decide what a process loads.
 */
export function libraryValidationProblems(facts: readonly FileFacts[]): string[] {
  const isProgram = (p: string): boolean => p === '' || p.endsWith('.app');
  return facts
    .filter((f) => isProgram(f.path) && f.info.hardenedRuntime && !f.entitlements.includes(DISABLE_LIBRARY_VALIDATION))
    .map((f) => `${f.path || 'the app'} runs with the hardened runtime and library validation: it will refuse an ad hoc library, and its entitlements cannot be kept as they are`);
}

/** What a re-signing may not change: the identifier, the entitlements and the hardened runtime of every piece. */
export function signatureChanges(before: readonly FileFacts[], after: readonly FileFacts[]): string[] {
  const out: string[] = [];
  for (const b of before) {
    const a = after.find((x) => x.path === b.path);
    const name = b.path || 'the app';
    if (!a) {
      out.push(`${name} is missing after re-signing`);
      continue;
    }
    // An ad hoc library's identifier is made from its own UUID (libffmpeg-<uuid>): a different library has another one by
    // nature. It is reported, not compared; every other piece must keep its identifier.
    if (b.path !== FFMPEG_REL && a.info.identifier !== b.info.identifier) out.push(`${name}: the identifier changed from ${b.info.identifier} to ${a.info.identifier}`);
    if (a.entitlements.join(',') !== b.entitlements.join(',')) out.push(`${name}: the entitlements changed (${b.entitlements.join(', ') || 'none'} → ${a.entitlements.join(', ') || 'none'})`);
    if (a.info.hardenedRuntime !== b.info.hardenedRuntime) out.push(`${name}: the hardened runtime changed`);
    if (!a.verified) out.push(`${name} does not verify after re-signing: ${a.verifyError ?? 'unknown'}`);
  }
  return out;
}

// --- running it -----------------------------------------------------------------------------------------------------

export interface ReplaceIo {
  /** The absolute path of a piece of the copy ('' is the app). */
  abs(rel: string): string;
  /** The digest of the whole app folder (release/digest.ts:treeDigest). */
  appDigest(): string;
  fileDigest(rel: string): string;
  replacementDigest(): string;
  /**
   * The digest the replacement has once signed with exactly the arguments the library is signed with here, on a
   * scratch copy. Ad hoc signing of the same bytes gives the same bytes, so this is what the library in the copy must be.
   */
  signedReplacementDigest(libraryRuntime: boolean): string;
  /** The digest of a Mach-O piece's code without its signature (envelope.ts canonicalMachODigest). */
  codeDigest(rel: string): string;
  /** The same digest of the replacement file. */
  replacementCodeDigest(): string;
  /** Signature facts of one piece ('' is the app). */
  facts(rel: string): FileFacts;
  helpers(): string[];
  /** Copies the whole app aside, for the rollback. */
  backup(): void;
  /** Puts the replacement's bytes over the library. */
  replaceLibrary(): void;
  /** Runs `codesign` with these arguments; refuses (throws) anything `resignArgProblems` refuses for the run's signer. */
  codesign(args: string[]): { ok: boolean; error?: string };
  verifyDeep(): { ok: boolean; error?: string };
  closureProblems(): string[];
  /** Puts the backup back in place of the app. */
  restore(): void;
  /** The copy's signing envelope (src/signing/envelope.ts): every signed piece, its flags, entitlements and content. */
  envelope(): Envelope;
}

export type DrillVerdict = 'PASS' | 'FAIL' | 'BLOCKED';

export interface ReplaceReport {
  outcome: 'replaced' | 'refused' | 'rolled-back' | 'rollback-failed';
  /**
   * PASS: replaced and re-signed with nothing changed that was not allowed. BLOCKED: refused only because the copy's
   * programs enforce library validation, which an ad hoc library cannot meet (the Developer ID question of F7).
   * FAIL: anything else.
   */
  verdict: DrillVerdict;
  problems: string[];
  /** Why `codesign --verify --deep --strict` refused the copy once the library was replaced and before re-signing. */
  sealBrokenAfterReplacement: string | null;
  envelopeBefore: Envelope | null;
  envelopeAfter: Envelope | null;
  envelopeComparison: EnvelopeComparison | null;
  appBefore: string;
  appAfter: string | null;
  libraryBefore: string;
  libraryAfter: string | null;
  replacement: string;
  /** The replacement once signed ad hoc: the digest the library in the copy, and the file the app maps, must have. */
  replacementSigned: string | null;
  order: string[];
  signaturesBefore: { path: string; identifier: string | null; hardenedRuntime: boolean; entitlements: readonly string[] }[];
  signaturesAfter: { path: string; identifier: string | null; hardenedRuntime: boolean; entitlements: readonly string[] }[];
}

const summary = (f: FileFacts) => ({ path: f.path, identifier: f.info.identifier, hardenedRuntime: f.info.hardenedRuntime, entitlements: f.entitlements });

/** Replaces the library and re-signs, or leaves the copy exactly as it was. The report says which, with every digest. */
export function replaceFfmpeg(io: ReplaceIo, checks: { replacement: string[] }, signer: Signer = AD_HOC): ReplaceReport {
  const order = resignOrder(io.helpers());
  const before = order.map((rel) => io.facts(rel));
  const report: ReplaceReport = {
    outcome: 'refused',
    verdict: 'FAIL',
    problems: [],
    sealBrokenAfterReplacement: null,
    envelopeBefore: null,
    envelopeAfter: null,
    envelopeComparison: null,
    appBefore: io.appDigest(),
    appAfter: null,
    libraryBefore: io.fileDigest(FFMPEG_REL),
    libraryAfter: null,
    replacement: io.replacementDigest(),
    replacementSigned: null,
    order,
    signaturesBefore: before.map(summary),
    signaturesAfter: [],
  };
  // Library validation refuses an ad hoc library; a Developer ID test copy is re-signed by the same team, which it accepts.
  const validation = signer.kind === 'adhoc' ? libraryValidationProblems(before) : [];
  const refuse = [...checks.replacement, ...validation];
  // A Developer ID test copy must be wholly that team's before anything is done to it.
  if (signer.kind !== 'adhoc') refuse.push(...testCopyBaselineProblems(before, signer).map((p) => `the baseline: ${p}`));
  if (report.replacement === report.libraryBefore) refuse.push('the replacement is the same file as the library in the app');
  if (refuse.length > 0) return { ...report, verdict: refuse.length === validation.length ? 'BLOCKED' : 'FAIL', problems: refuse };
  // The baseline must verify before it is trusted as the state before the replacement: nothing is changed otherwise.
  const baseline = io.verifyDeep();
  if (!baseline.ok) return { ...report, problems: [`the baseline does not verify (codesign --verify --deep --strict): ${baseline.error ?? 'unknown'}`] };
  const envelopeBefore = io.envelope();
  const shape = envelopeProblems(envelopeBefore);
  if (shape.length > 0) return { ...report, problems: shape.map((p) => `the envelope before: ${p}`) };
  if (!envelopeBefore.verify.strictDeep) return { ...report, problems: [`the baseline envelope does not verify: ${envelopeBefore.verify.error ?? 'unknown'}`] };
  report.envelopeBefore = envelopeBefore;

  const libraryRuntime = before.find((f) => f.path === FFMPEG_REL)?.info.hardenedRuntime ?? false;
  // Ad hoc signing of the same bytes gives the same bytes; a timestamped Developer ID signature does not, so there the code is compared without its signature.
  report.replacementSigned = signer.kind === 'adhoc' ? io.signedReplacementDigest(libraryRuntime) : null;
  io.backup();
  const fail = (why: string[]): ReplaceReport => {
    try {
      io.restore();
      const back = io.appDigest();
      if (back !== report.appBefore) return { ...report, outcome: 'rollback-failed', verdict: 'FAIL', problems: [...why, 'the rollback did not bring the copy back to its digest'] };
      return { ...report, outcome: 'rolled-back', verdict: 'FAIL', problems: why };
    } catch (err) {
      return { ...report, outcome: 'rollback-failed', verdict: 'FAIL', problems: [...why, `the rollback failed: ${err instanceof Error ? err.message : String(err)}`] };
    }
  };
  try {
    io.replaceLibrary();
    if (io.fileDigest(FFMPEG_REL) !== report.replacement) return fail(['the library in the copy is not the replacement after copying it']);
    // The replaced library must have broken the seal: a copy that still verifies was not sealed over that library.
    const sealed = io.verifyDeep();
    if (sealed.ok) return fail(['the copy still verifies after the library was replaced: no signature sealed the library']);
    report.sealBrokenAfterReplacement = sealed.error ?? 'refused';
    for (const rel of order) {
      const args = resignArgs(rel, io.abs(rel), libraryRuntime, signer);
      const unsafe = resignArgProblems(args, signer);
      if (unsafe.length > 0) return fail(unsafe);
      const r = io.codesign(args);
      if (!r.ok) return fail([`re-signing ${rel || 'the app'} failed: ${r.error ?? 'unknown'}`]);
    }
    const after = order.map((rel) => io.facts(rel));
    report.signaturesAfter = after.map(summary);
    const problems = [...signatureChanges(before, after)];
    const deep = io.verifyDeep();
    if (!deep.ok) problems.push(`codesign --verify --deep --strict refuses the copy: ${deep.error ?? 'unknown'}`);
    problems.push(...io.closureProblems());
    if (signer.kind === 'adhoc') {
      if (io.fileDigest(FFMPEG_REL) !== report.replacementSigned) problems.push('the library in the copy is not the replacement as signed ad hoc');
    } else {
      if (io.codeDigest(FFMPEG_REL) !== io.replacementCodeDigest()) problems.push("the library's code in the copy is not the replacement's code");
      problems.push(...testCopyBaselineProblems(after, signer).map((p) => `after re-signing: ${p}`));
    }
    // Everything else must be as it was: the envelope after, held to the one before, allows only the library's content and the re-signed pieces' signatures.
    const envelopeAfter = io.envelope();
    report.envelopeAfter = envelopeAfter;
    problems.push(...envelopeProblems(envelopeAfter).map((p) => `the envelope after: ${p}`));
    if (problems.every((p) => !p.startsWith('the envelope after: '))) {
      report.envelopeComparison = compareResigned(envelopeBefore, envelopeAfter, FFMPEG_REL, order, signer);
      problems.push(...report.envelopeComparison.problems.map((p) => `envelope: ${p}`));
    }
    if (problems.length > 0) return fail(problems);
    return { ...report, outcome: 'replaced', verdict: 'PASS', appAfter: io.appDigest(), libraryAfter: io.fileDigest(FFMPEG_REL) };
  } catch (err) {
    return fail([`stopped: ${err instanceof Error ? err.message : String(err)}`]);
  }
}

// --- proving what was loaded ----------------------------------------------------------------------------------------

/**
 * Whether the running app mapped the replacement: `lsof -Fn` lines of its processes name a `libffmpeg.dylib` inside the
 * app copy that ran, and that file's digest is the replacement's. A library mapped from anywhere else is a problem.
 */
export function loadedLibraryProblems(lsofNames: readonly string[], appRoot: string, expected: string, digestOf: (file: string) => string | null): string[] {
  const mapped = [...new Set(lsofNames.filter((n) => n.endsWith('/libffmpeg.dylib')))];
  if (mapped.length === 0) return ['no process of the app has libffmpeg.dylib mapped'];
  const out: string[] = [];
  for (const m of mapped) {
    if (!m.startsWith(`${appRoot}/`)) out.push('a process mapped a libffmpeg.dylib from outside the app copy');
    else {
      const d = digestOf(m);
      if (d !== expected) out.push(`the libffmpeg.dylib the app mapped is ${d?.slice(0, 12) ?? 'unreadable'}…, not the replacement ${expected.slice(0, 12)}…`);
    }
  }
  return out;
}
