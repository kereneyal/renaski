import { SigningRefusal, signingCommands } from './commands';
import { isDeveloperIdSigned } from './details';
import { compareEnvelopes, envelopeProblems, teamIdDigest, type Envelope } from './envelope';
import type { SigningUnit } from './plan';
import { DEFAULT_TIMESTAMP_URL } from './release';
import type { FileFacts } from './verify';

/*
 * The Developer ID test-copy mode of F7 Phase B (ADR 1064, legal-lgpl): signing a DISPOSABLE copy of Renaski.app with
 * a Developer ID, so that the LGPL replacement of FFmpeg can be drilled under a real team signature. It is not release
 * signing and cannot become it: release signing stays refused (`LIVE_SIGNING_ENABLED` is false), this mode is reached
 * only from `desktop:replace-ffmpeg` with three explicit inputs (the identity's SHA-1, the expected Team ID and the
 * Phase B authorization flag), and only for a copy that the tool itself made in the temporary folder. Notarizing,
 * stapling, uploading, publishing, tagging and attesting are refused here as everywhere.
 *
 * The identity is chosen by SHA-1 only, and must resolve to exactly one valid code-signing identity whose certificate
 * is a Developer ID Application one issued by Apple's Developer ID Certification Authority. The Team ID used is the
 * certificate's own (its subject OU); the caller's Team ID is only checked against it, in full. Signing is inside
 * out, with the hardened runtime, the policy's entitlements and Apple's secure timestamp; `--deep` never signs.
 *
 * Pure: `src/signing/devid-test-copy-io.ts` reads the keychain's public listing and certificates (never a key), and
 * `src/scripts/ffmpeg-replace.ts` runs `codesign`.
 */

/** The flags of the mode. None of them starts with a word `liveRequests` refuses, and each is required. */
export const TEST_COPY_FLAGS = {
  identity: '--f7-test-copy-identity',
  team: '--f7-expect-team',
  authorized: '--f7-phase-b-authorized',
} as const;

export const DEVELOPER_ID_CA = 'Developer ID Certification Authority';
const SHA1 = /^[0-9A-F]{40}$/;
const TEAM = /^[A-Z0-9]{10}$/;
const NAME = /^Developer ID Application: .+ \(([A-Z0-9]{10})\)$/;

export interface TestCopySigner {
  kind: 'developer-id-test-copy';
  /** The identity's SHA-1, upper case: the only way `codesign` is told which identity to use. */
  identity: string;
  /** The full Team ID, from the certificate. */
  teamId: string;
  /** The certificate's name, kept only to keep it out of evidence. */
  certificateName: string;
  timestampUrl: string;
}

export type Signer = { kind: 'adhoc' } | TestCopySigner;
export const AD_HOC: Signer = { kind: 'adhoc' };

/** A line of `security find-identity -v -p codesigning`: `  1) <SHA-1> "<name>"`. */
export interface ListedIdentity {
  sha1: string;
  name: string;
}

/** What the certificate with a given SHA-1 says about itself (read from the keychain's public certificate). */
export interface CertificateFacts {
  sha1: string;
  subjectCN: string | null;
  subjectOU: string | null;
  issuerCN: string | null;
  /** Inside its validity period now. */
  validNow: boolean;
}

/** The valid identities `security find-identity -v -p codesigning` lists. Anything not of that shape is ignored. */
export function parseIdentityListing(text: string): ListedIdentity[] {
  const out: ListedIdentity[] = [];
  for (const line of text.split('\n')) {
    if (/valid identities found/.test(line)) break;
    const m = /^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"(.*)"\s*$/.exec(line);
    if (m) out.push({ sha1: m[1]!.toUpperCase(), name: m[2]! });
  }
  return out;
}

export interface TestCopyInput {
  identity: string | undefined;
  expectTeam: string | undefined;
  authorized: boolean;
}

/**
 * The signer for the test copy, or why there is none. Nothing about the identity is printed in a problem: not its
 * name, not its SHA-1, not its Team ID.
 */
/** Why the inputs alone are not enough: checked before the keychain is read at all. */
export function testCopyInputProblems(input: TestCopyInput, flags: Readonly<Record<keyof typeof TEST_COPY_FLAGS, string>> = TEST_COPY_FLAGS): string[] {
  const problems: string[] = [];
  if (!input.authorized) problems.push(`${flags.authorized} is missing: a Developer ID signature needs the owner's explicit authorization`);
  const identity = input.identity?.trim().toUpperCase() ?? '';
  const expectTeam = input.expectTeam?.trim() ?? '';
  if (identity === '') problems.push(`${flags.identity} is missing: the identity is chosen by its SHA-1, nothing else`);
  else if (!SHA1.test(identity)) problems.push(`${flags.identity} is not a SHA-1 (40 hexadecimal digits)`);
  if (expectTeam === '') problems.push(`${flags.team} is missing`);
  else if (!TEAM.test(expectTeam)) problems.push(`${flags.team} is not ten capital letters or digits`);
  return problems;
}

export function resolveTestCopySigner(input: TestCopyInput, listing: readonly ListedIdentity[], certificates: readonly CertificateFacts[], flags: Readonly<Record<keyof typeof TEST_COPY_FLAGS, string>> = TEST_COPY_FLAGS): { signer?: TestCopySigner; problems: string[] } {
  const inputProblems = testCopyInputProblems(input, flags);
  if (inputProblems.length > 0) return { problems: inputProblems };
  const identity = input.identity!.trim().toUpperCase();
  const expectTeam = input.expectTeam!.trim();
  const problems: string[] = [];

  const listed = listing.filter((l) => l.sha1.toUpperCase() === identity);
  if (listed.length === 0) return { problems: ['no valid code-signing identity has that SHA-1'] };
  if (listed.length > 1) return { problems: ['that SHA-1 names more than one listed identity: it is ambiguous'] };
  const name = listed[0]!.name;
  const named = NAME.exec(name);
  if (!named) return { problems: ['the identity with that SHA-1 is not a Developer ID Application identity'] };

  const certs = certificates.filter((c) => c.sha1.toUpperCase() === identity);
  if (certs.length === 0) return { problems: ['the certificate of that identity could not be read: its Team ID cannot be verified'] };
  if (certs.length > 1 && new Set(certs.map((c) => `${c.subjectCN}|${c.subjectOU}|${c.issuerCN}`)).size > 1) return { problems: ['that SHA-1 names certificates that differ: it is ambiguous'] };
  const cert = certs[0]!;
  if (cert.subjectCN !== name) problems.push("the certificate's name does not match the identity's name");
  if (!cert.subjectCN?.startsWith('Developer ID Application: ')) problems.push('the certificate is not a Developer ID Application certificate');
  if (cert.issuerCN !== DEVELOPER_ID_CA) problems.push(`the certificate was not issued by the ${DEVELOPER_ID_CA}`);
  if (!cert.validNow) problems.push('the certificate is not valid now');
  const teamId = cert.subjectOU ?? '';
  if (!TEAM.test(teamId)) problems.push('the certificate carries no Team ID');
  else {
    if (named[1] !== teamId) problems.push("the identity's name names another team than its certificate");
    // The full Team IDs are compared: a Team ID that only looks alike (same first or last characters) is another team.
    if (teamId !== expectTeam) problems.push(`the certificate's Team ID is not the one ${flags.team} expects`);
  }
  if (problems.length > 0) return { problems };
  return { signer: { kind: 'developer-id-test-copy', identity, teamId, certificateName: name, timestampUrl: DEFAULT_TIMESTAMP_URL }, problems: [] };
}

/** The values a run with this signer must never write into evidence (see `evidenceLeaks`). */
export function signerSecrets(signer: Signer): string[] {
  return signer.kind === 'adhoc' ? [] : [signer.identity, signer.teamId, signer.certificateName];
}

/** The identity as a log may show it: the first six digits of its SHA-1. */
export function maskedSigner(signer: Signer): string {
  return signer.kind === 'adhoc' ? 'ad hoc' : `Developer ID test copy, identity ${signer.identity.slice(0, 6)}…`;
}

// --- the arguments --------------------------------------------------------------------------------------------------

/**
 * Whether an argument list would sign with anything but this signer's identity and Apple's timestamp, sign deeply,
 * or name a keychain. Empty means it may run.
 */
export function testCopySigningProblems(args: readonly string[], signer: TestCopySigner): string[] {
  const out: string[] = [];
  if (args.some((a) => /^--deep(=|$)/.test(a))) out.push('signing with --deep');
  const signs = args.filter((a) => a === '--sign').length;
  const i = args.indexOf('--sign');
  if (signs !== 1 || args[i + 1] !== signer.identity) out.push('a signature by another identity than the one authorized');
  if (args.some((a) => /^--sign=|^-s$|^-[A-Za-z]*s[A-Za-z]*$|keychain/i.test(a))) out.push('an identity or keychain argument outside --sign');
  const stamps = args.filter((a) => a.startsWith('--timestamp'));
  if (stamps.length !== 1 || stamps[0] !== `--timestamp=${signer.timestampUrl}`) out.push("a signature without Apple's secure timestamp");
  return out;
}

// --- the first signing of the copy ------------------------------------------------------------------------------------

export interface TestCopySignIo {
  /** The copy's pieces in signing order (src/signing/plan.ts). */
  units(): SigningUnit[];
  /** Runs `codesign` with these arguments, the piece's entitlements and the piece as target. */
  run(args: string[], rel: string, entitlements: readonly string[]): { ok: boolean; error?: string };
  facts(rel: string): FileFacts;
  verifyDeep(): { ok: boolean; error?: string };
  envelope(): Envelope;
  appDigest(): string;
}

export interface TestCopySignReport {
  verdict: 'PASS' | 'FAIL';
  problems: string[];
  signer: string;
  order: string[];
  appBefore: string;
  appAfter: string | null;
  envelopeAfter: Envelope | null;
}

/**
 * Signs the copy with the Developer ID, inside out, as a release would be signed (the commands come from
 * src/signing/commands.ts with the release configuration: the policy's entitlements, the hardened runtime, Apple's
 * timestamp, no library-validation exception), then holds the result: it must verify, and every piece must be a
 * Developer ID signature of this team, timestamped, with the hardened runtime and exactly the policy's entitlements.
 */
export function signTestCopy(io: TestCopySignIo, signer: TestCopySigner): TestCopySignReport {
  const units = io.units();
  const report: TestCopySignReport = { verdict: 'FAIL', problems: [], signer: maskedSigner(signer), order: units.map((u) => u.path), appBefore: io.appDigest(), appAfter: null, envelopeAfter: null };
  if (isDeveloperIdSigned(io.facts('').info)) return { ...report, problems: ['the copy is already signed with a Developer ID: make a new copy'] };
  let commands;
  try {
    commands = signingCommands(units, { hardened: true, release: { identity: signer.identity, teamId: signer.teamId, timestampUrl: signer.timestampUrl } });
  } catch (err) {
    return { ...report, problems: [err instanceof SigningRefusal ? err.message : `the commands could not be made: ${String(err)}`] };
  }
  // Every command is checked before the first one runs.
  const unsafe = commands.flatMap((c) => testCopySigningProblems(c.args, signer).map((p) => `${c.path || 'the app'}: ${p}`));
  if (unsafe.length > 0) return { ...report, problems: unsafe };
  for (const c of commands) {
    const r = io.run(c.args, c.path, c.entitlements);
    if (!r.ok) return { ...report, problems: [`signing ${c.path || 'the app'} failed: ${r.error ?? 'unknown'}`] };
  }
  const problems: string[] = [];
  const deep = io.verifyDeep();
  if (!deep.ok) problems.push(`codesign --verify --deep --strict refuses the signed copy: ${deep.error ?? 'unknown'}`);
  problems.push(...testCopyBaselineProblems(units.map((u) => io.facts(u.path)), signer));
  const envelope = io.envelope();
  const shape = envelopeProblems(envelope);
  problems.push(...shape.map((p) => `the envelope: ${p}`));
  if (shape.length === 0) {
    const want = teamIdDigest(signer.teamId);
    const expected = new Map(commands.map((c) => [c.path, [...c.entitlements].sort()]));
    for (const c of envelope.components) {
      const n = c.path || 'the app';
      if (c.signatureType !== 'developer-id' || c.teamIdSha256 !== want) problems.push(`${n} is not signed by the expected Developer ID team`);
      if (!c.hardenedRuntime) problems.push(`${n} has no hardened runtime`);
      const ents = expected.get(c.path);
      if (ents && ents.join(',') !== c.entitlements.join(',')) problems.push(`${n}: the entitlements are not the policy's (${c.entitlements.join(', ') || 'none'})`);
      if (c.libraryValidation === 'disabled-by-entitlement') problems.push(`${n}: library validation is disabled`);
    }
    if (!envelope.verify.strictDeep) problems.push(`the envelope does not verify: ${envelope.verify.error ?? 'unknown'}`);
  }
  return { ...report, verdict: problems.length === 0 ? 'PASS' : 'FAIL', problems, appAfter: io.appDigest(), envelopeAfter: envelope };
}

/** Every piece must be a timestamped Developer ID signature of exactly this team (the full Team ID is compared). */
export function testCopyBaselineProblems(facts: readonly FileFacts[], signer: TestCopySigner): string[] {
  const out: string[] = [];
  for (const f of facts) {
    const n = f.path || 'the app';
    if (!isDeveloperIdSigned(f.info)) out.push(`${n} is not signed with a Developer ID`);
    else if (f.info.teamId !== signer.teamId) out.push(`${n} is signed by another team`);
    if (f.info.signed && !f.info.adhoc && !f.info.timestamp) out.push(`${n} has no secure timestamp`);
  }
  return out;
}

/** What the replacement's re-signing must hold the envelope to: ad hoc, or this exact team. */
function resignAllowance(signer: Signer): { expectAdhoc: boolean; expectTeamIdSha256?: string } {
  return signer.kind === 'adhoc' ? { expectAdhoc: true } : { expectAdhoc: false, expectTeamIdSha256: teamIdDigest(signer.teamId)! };
}

// --- what this mode never does ----------------------------------------------------------------------------------------

/**
 * Flags no F7 command takes, beyond the live requests `liveRequests` already refuses (notarize, staple, upload,
 * publish, release, sign, developer-id …): a tag, an attestation, a GitHub release, a notarization profile or an
 * Apple credential, and anything that would move key material.
 */
export function phaseBForbiddenFlags(argv: readonly string[]): string[] {
  return argv.filter((a) => a.startsWith('-') && /^-+(tag|attest|gh-release|github-release|keychain-profile|apple-id|app-password|password|p12|pfx|export-key|private-key|notary)/i.test(a)).map((a) => a.split('=')[0]!);
}

/**
 * Folder names that hold preserved evidence or protected work: a copy is never made in, and nothing is signed under,
 * any of them.
 */
const PROTECTED_NAME = /^(Renaski-(Desktop-)?DR-|Renaski-LGPL-Sources|Renaski-Developer-ID-CSR|Renaski-QS-|.*QS-Production)/i;

/** Why a path may not be a disposable F7 copy (beyond the temporary-folder and copy-record rules). */
export function protectedTargetRefusals(appReal: string, repoRoot: string): string[] {
  const out: string[] = [];
  if (appReal.split('/').some((part) => PROTECTED_NAME.test(part))) out.push('the app is in a folder of preserved evidence or protected work');
  if (appReal === repoRoot || appReal.startsWith(`${repoRoot}/`)) out.push('the app is inside the repository');
  return out;
}

/** The comparison of a replacement re-signed with this signer, held to the envelope before (used by replaceFfmpeg). */
export function compareResigned(before: Envelope, after: Envelope, replaced: string, resigned: readonly string[], signer: Signer) {
  return compareEnvelopes(before, after, { replaced: [replaced], resigned, ...resignAllowance(signer) });
}
