import { createHash } from 'node:crypto';
import { openArchive } from './archives';
import type { TermMatcher } from './private-terms';
import { approvedLineNumber, type ApprovedTermLine } from './rights-allowance';
import { withoutApprovedCertificate, type ApprovedSigningCertificate } from './signing-allowance';
import { contentFindings, findingApproved, forbiddenPath, printableRuns } from './rules';

/*
 * The package gate (ADR 1064), pure: a tree of files in, every finding and a
 * manifest out. Each file is checked by its path, then by its content — text
 * as text, a binary by its printable runs — then opened when it is an
 * archive, and every member goes through the same checks under
 * `outer!/inner`. The gate's verdict fails closed: no private terms, a
 * container it cannot open, a nesting too deep, all block.
 */

export interface PackageFile {
  /** Forward-slash path relative to the scanned root. */
  path: string;
  data: Buffer;
}

export interface Finding {
  path: string;
  /** 0 when the finding is about the whole file. */
  line: number;
  rule: string;
}

/** A link, as a tree holds it: its own path and the target it names, never followed here. */
export interface PackageLink {
  path: string;
  target: string;
}

export interface ManifestEntry {
  path: string;
  size: number;
  /** For a link, the hash of its target's text: a changed link is a changed entry. */
  sha256: string;
  kind: 'text' | 'binary' | 'archive' | 'link';
  /** Set on a link. */
  target?: string;
}

/**
 * A line holding a private term that is approved material at its exact place (rights-allowance.ts), kept and shown
 * as such: it is classified, never dropped. Every other line holding a term is a finding, and blocks.
 */
export interface ApprovedFinding extends Finding {
  /** The owner's rights notice at its place, or the approved Developer ID certificate inside a code signature (signing-allowance.ts). */
  classification: 'APPROVED_RIGHTS_NOTICE' | 'APPROVED_SIGNING_CERTIFICATE';
  why: string;
}

export type GateStatus = 'clean' | 'blocked' | 'not-performed';

/**
 * Whose terms the scan looked for. `synthetic` is CI's: it proves the gate
 * works, and it is never a release clearance, which needs `personal`, run on
 * the person's own machine (ADR 1064).
 */
export type TermSource = 'personal' | 'synthetic';

export interface GateResult {
  status: GateStatus;
  termSource: TermSource;
  /** Why the scan could not stand as a verdict; set only when `not-performed`. */
  reason?: string;
  /** Every finding that blocks (a private term on a line not approved at its place is one). */
  findings: Finding[];
  /** The lines with a private term that are approved material at their exact place: they do not block. */
  approved: ApprovedFinding[];
  manifest: ManifestEntry[];
}

/** Archives inside archives inside archives: deeper than this is refused rather than half-read. */
const MAX_DEPTH = 4;
/** A file larger than this is not read into memory; it blocks the gate as uninspectable. */
export const MAX_FILE_BYTES = 512 * 1024 * 1024;
const NESTED = '!/';

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const isBinary = (data: Buffer): boolean => data.subarray(0, 64 * 1024).includes(0);

function scanOne(file: PackageFile, depth: number, terms: TermMatcher, findings: Finding[], manifest: ManifestEntry[], allowed: readonly ApprovedTermLine[], approved: ApprovedFinding[], signing?: ApprovedSigningCertificate): void {
  const { path, data } = file;
  const hash = sha256(data);
  const forbidden = forbiddenPath(path.split(NESTED).at(-1)!, hash);
  if (forbidden) findings.push({ path, line: 0, rule: forbidden });

  const opened = openArchive(path, data);
  const binary = isBinary(data);
  manifest.push({ path, size: data.length, sha256: hash, kind: opened.kind === 'archive' ? 'archive' : binary ? 'binary' : 'text' });

  // An archive that opens is read through its members, and its own describing bytes (names,
  // comments, indexes) as text; archives.ts has already refused one with bytes it cannot place.
  const asText = opened.kind !== 'archive' && !binary;
  const text = opened.kind === 'archive' ? printableRuns(opened.structure) : binary ? printableRuns(data) : data.toString('utf8');
  for (const f of contentFindings(text)) if (!findingApproved(path, hash, f.rule)) findings.push({ path, line: asText ? f.line : 0, rule: f.rule });
  // A line is approved only as text, at the top of the tree (never inside an archive), at its exact place.
  const approvedAt = new Map<number, string>();
  if (asText && depth === 0) for (const a of allowed) {
    const n = approvedLineNumber(path, text, a);
    if (n !== null) approvedAt.set(n, a.why);
  }
  // The approved Developer ID certificate, only where it lies inside the file's own code signature, at the top of the
  // tree, set aside for the term check alone (signing-allowance.ts). Every other check reads the file as it is.
  let termText = text;
  if (signing && depth === 0 && binary && opened.kind !== 'archive') {
    const set = withoutApprovedCertificate(data, signing);
    if (set.copies > 0) {
      termText = printableRuns(set.data);
      if (terms.linesWithTerms(text).length > 0 && terms.linesWithTerms(termText).length === 0)
        approved.push({ path, line: 0, rule: 'private term', classification: 'APPROVED_SIGNING_CERTIFICATE', why: `the approved Developer ID certificate (${signing.sha1.slice(0, 6)}…), inside this file's code signature (${set.copies} cop${set.copies === 1 ? 'y' : 'ies'})` });
    }
  }
  for (const line of terms.linesWithTerms(termText)) {
    const why = approvedAt.get(line);
    if (why !== undefined) approved.push({ path, line, rule: 'private term', classification: 'APPROVED_RIGHTS_NOTICE', why });
    else findings.push({ path, line: asText ? line : 0, rule: 'private term' });
  }

  if (opened.kind === 'uninspectable') {
    findings.push({ path, line: 0, rule: `cannot inspect ${opened.format}: ${opened.reason}` });
    return;
  }
  if (opened.kind === 'not-archive') return;
  if (depth >= MAX_DEPTH) {
    findings.push({ path, line: 0, rule: 'archive nested too deep to inspect' });
    return;
  }
  for (const link of opened.links) findings.push({ path: `${path}${NESTED}${link}`, line: 0, rule: 'link inside an archive' });
  for (const entry of opened.entries) scanOne({ path: `${path}${NESTED}${entry.name}`, data: entry.data }, depth + 1, terms, findings, manifest, allowed, approved, signing);
}

/**
 * Every finding in the tree, and the manifest of every file it holds, nested
 * members included. With no private terms the result is `not-performed`: the
 * other checks still run and still report, but nothing is called clean.
 * `allowed`: the lines of approved material where a private term may stand (rights-allowance.ts); none by default.
 * `signing`: the approved Developer ID certificate, set aside only inside Mach-O code signatures (signing-allowance.ts); none by default.
 */
export function scanPackage(
  files: readonly PackageFile[],
  terms: TermMatcher,
  unreadable: readonly Finding[] = [],
  termSource: TermSource = 'personal',
  links: readonly PackageLink[] = [],
  allowed: readonly ApprovedTermLine[] = [],
  signing?: ApprovedSigningCertificate,
): GateResult {
  const findings: Finding[] = [...unreadable];
  const approved: ApprovedFinding[] = [];
  const manifest: ManifestEntry[] = [];
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) scanOne(file, 0, terms, findings, manifest, allowed, approved, signing);
  for (const link of links) {
    // A link's own name is a path like any other; where it points is read at the target's path.
    const forbidden = forbiddenPath(link.path);
    if (forbidden) findings.push({ path: link.path, line: 0, rule: forbidden });
    manifest.push({ path: link.path, size: 0, sha256: sha256(Buffer.from(link.target, 'utf8')), kind: 'link', target: link.target });
  }
  manifest.sort((a, b) => a.path.localeCompare(b.path));
  if (findings.length > 0) return { status: 'blocked', termSource, findings, approved, manifest };
  if (terms.size === 0) return { status: 'not-performed', termSource, reason: 'no private terms were given, so personal data was not looked for', findings, approved, manifest };
  return { status: 'clean', termSource, findings, approved, manifest };
}

/** `sha256  path` lines for the files at the top of the tree, as `shasum -a 256 -c` reads them. */
export function checksumLines(manifest: readonly ManifestEntry[]): string {
  return manifest
    .filter((e) => !e.path.includes(NESTED) && e.kind !== 'link')
    .map((e) => `${e.sha256}  ${e.path}\n`)
    .join('');
}

/** The verdict as the person reads it: counts, then each finding by path and rule, never a matched value. */
export function describeGate(result: GateResult): string {
  const verdict = gateVerdict(result);
  if (result.approved.length === 0) return verdict;
  const rights = result.approved.filter((f) => f.classification === 'APPROVED_RIGHTS_NOTICE');
  const signing = result.approved.filter((f) => f.classification === 'APPROVED_SIGNING_CERTIFICATE');
  return [
    verdict,
    ...(rights.length > 0 ? [`  ${rights.length} line(s) with a private term approved as the owner's rights notice at its exact place:`, ...rights.map((f) => `    ${f.path}:${f.line}  ${f.classification}`)] : []),
    ...(signing.length > 0 ? [`  ${signing.length} file(s) whose only private term is the approved Developer ID certificate inside their code signature (${signing[0]!.why.match(/\(([0-9A-F]{6})…\)/)?.[1] ?? '?'}…)`] : []),
  ].join('\n');
}

function gateVerdict(result: GateResult): string {
  const files = result.manifest.length;
  if (result.status === 'clean' && result.termSource === 'synthetic') {
    return `Package gate: clean against SYNTHETIC terms only. ${files} files inspected, nested members included. This is not a release clearance: the personal-data scan runs on your own machine.`;
  }
  if (result.status === 'clean') return `Package gate: clean. ${files} files inspected, nested members included.`;
  const head =
    result.status === 'not-performed'
      ? `Package gate NOT PASSED: ${result.reason}. ${files} files inspected.`
      : `Package gate BLOCKED: ${result.findings.length} finding(s) in ${files} files.`;
  return [head, ...result.findings.map((f) => `  ${f.path}${f.line > 0 ? `:${f.line}` : ''}  ${f.rule}`)].join('\n');
}
