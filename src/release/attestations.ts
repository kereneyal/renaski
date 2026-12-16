import { z } from 'zod';
import { namesAFixture } from './authorization';
import { GATES, type Gate } from './model';

/*
 * The attestations of a release (ADR 1064, P3-M1b1, b2a): what only a person, a
 * lawyer or a review can establish, kept in `desktop/release-gates.json`. Only
 * ATTESTATION gates are in it; a machine gate there is refused, because a file a
 * person edits cannot say that a signature verified. An attestation is passed by
 * a line with who, when, on what evidence and ABOUT WHAT, and every attestation
 * gate has to be listed, so one cannot be deleted to pass. Pure.
 *
 * "About what" is the subject: the exact facts a review looked at (the bundle
 * identifier, the icon's digest, the Electron, PostgreSQL or OpenSSL version, the
 * Prisma engines that link the second OpenSSL, the final image's digest). A release holds each passed attestation to the facts as
 * they are now: a review of Electron 45.4.1 says nothing about 45.5.0, an
 * install test of one image says nothing about the next, and a review older
 * than its gate allows has gone stale. A pass dated in the future, a pass whose
 * reviewer or evidence names a fixture or a rehearsal, and a pass the repository
 * contradicts (a final identity that is still `local.`, icon rights beside the
 * stock icon) are refused. A rehearsal does not ask any of this; it is never a
 * release.
 */

export const ATTESTATIONS_FORMAT = 'renaski-release-attestations/3';

const Open = z.object({ id: z.string().regex(/^[a-z0-9-]+$/), status: z.literal('open') }).strict();
const Passed = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    status: z.literal('passed'),
    by: z.string().min(2),
    on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    evidence: z.string().min(10),
    subject: z.record(z.string(), z.string().min(1)),
  })
  .strict();
const Record = z.object({ format: z.literal(ATTESTATIONS_FORMAT), attestations: z.array(z.discriminatedUnion('status', [Open, Passed])).min(1) }).strict();

export type AttestationRecord = z.infer<typeof Record>;
type PassedAttestation = z.infer<typeof Passed>;

/** The facts an attestation can be about, as they are now. Unknown facts stay undefined, and an attestation about one cannot be checked. */
export interface ReleaseSubjects {
  bundleId?: string;
  iconSha256?: string;
  electronVersion?: string;
  /**
   * The Chromium inside that Electron, as the licence record binds it (`bindings.electron.chromium`, only while the
   * record's Electron is the pinned one). Not a subject of its own: `chromium-cve`'s evidence is held to it.
   */
  chromiumVersion?: string;
  postgresVersion?: string;
  /** The OpenSSL the PostgreSQL bundle ships as libraries of its own (EDB's build). The name predates the second copy and is kept. */
  opensslVersion?: string;
  /** SHA-256 of `libssl.3.dylib` as the npm package ships it, before any signing: the record's `sourceSha256` pin, stable for every build that stages the same package. */
  libsslSha256?: string;
  /** SHA-256 of `libcrypto.3.dylib` as the npm package ships it (the same kind of pin). */
  libcryptoSha256?: string;
  /** The canonical digest of `libssl.3.dylib` (its bytes without the code signature, src/sbom/macho-canonical.ts): the same at every stage whatever signature it carries. */
  libsslCanonicalSha256?: string;
  /** The canonical digest of `libcrypto.3.dylib` (the same kind of pin). */
  libcryptoCanonicalSha256?: string;
  /** SHA-256 of the EDB archive the PostgreSQL bundle comes from (the record's provenance). */
  postgresArchiveSha256?: string;
  /**
   * The LGPL libraries' corresponding source as `third-party/lgpl-sources.json` pins it, only while those pins are for
   * the pinned Electron. Not subjects of their own: a `legal-lgpl` pass's evidence is held to them.
   */
  ffmpegVersion?: string;
  ffmpegSourceSha256?: string;
  libiconvVersion?: string;
  libiconvSourceSha256?: string;
  /** The final, stapled image. */
  notarizedDmgSha256?: string;
}

/** What each attestation is about, and how long a pass holds before the review must be done again. */
export const ATTESTATION_SUBJECTS: Readonly<Record<string, { about: readonly (keyof ReleaseSubjects)[]; maxAgeDays: number }>> = {
  'identity-final': { about: ['bundleId'], maxAgeDays: 365 },
  'icon-rights': { about: ['iconSha256'], maxAgeDays: 365 },
  // FFmpeg ships inside Electron; libiconv inside the PostgreSQL bundle.
  'legal-lgpl': { about: ['electronVersion', 'postgresVersion'], maxAgeDays: 365 },
  'legal-edb': { about: ['postgresVersion', 'postgresArchiveSha256'], maxAgeDays: 365 },
  'chromium-cve': { about: ['electronVersion'], maxAgeDays: 30 },
  // Every OpenSSL library the package ships: its npm source digest and its canonical digest (the bytes without the signature),
  // with the PostgreSQL bundle they come from. The canonical digest is the one a re-sign cannot move, so it holds from the
  // staged package to the finished app. No Prisma engine ships (ADR 1071); a copy the review does not name is refused.
  'openssl-review': { about: ['opensslVersion', 'libsslSha256', 'libcryptoSha256', 'libsslCanonicalSha256', 'libcryptoCanonicalSha256', 'postgresVersion', 'postgresArchiveSha256'], maxAgeDays: 30 },
  'clean-user-install': { about: ['notarizedDmgSha256'], maxAgeDays: 30 },
  'keychain-real-isolation': { about: ['notarizedDmgSha256'], maxAgeDays: 30 },
  'legal-security-clearance': { about: ['notarizedDmgSha256'], maxAgeDays: 30 },
};

/** What a release checks an attestation against: the facts now, today, and what the repository's own readiness check says. */
export interface AttestationFacts {
  subjects: ReleaseSubjects;
  /** YYYY-MM-DD */
  today: string;
  /** `releaseReadinessProblems` of the same source: a pass it contradicts is refused. */
  readiness: readonly string[];
}

export const attestationGates = (gates: readonly Gate[] = GATES): Gate[] => gates.filter((g) => g.kind === 'attestation');

export function parseAttestations(text: string): AttestationRecord {
  return Record.parse(JSON.parse(text));
}

/** What is wrong with the record itself. */
export function attestationRecordProblems(record: AttestationRecord, gates: readonly Gate[] = GATES): string[] {
  const problems: string[] = [];
  const ids = record.attestations.map((a) => a.id);
  if (new Set(ids).size !== ids.length) problems.push('an attestation is listed twice');
  for (const a of record.attestations) {
    const gate = gates.find((g) => g.id === a.id);
    if (!gate) problems.push(`${a.id} is not a gate`);
    else if (gate.kind !== 'attestation') problems.push(`${a.id} is a machine gate: it is passed by the pipeline's own evidence and cannot be attested`);
  }
  for (const g of attestationGates(gates)) if (!ids.includes(g.id)) problems.push(`the attestation ${g.id} is missing from the record`);
  return problems;
}

export function attestationPassed(record: AttestationRecord, id: string): boolean {
  return record.attestations.some((a) => a.id === id && a.status === 'passed');
}

/** The review the `openssl-review` attestation cites: the CVE classification, the reachability and the runtime check. */
const OPENSSL_REVIEW_DOC = 'docs/desktop-release/openssl-review.md';

const dayNumber = (d: string): number => Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000);

/** Everything that keeps a passed attestation from counting for a release now. Empty only when it is about exactly the facts as they are, current, a person's, and uncontradicted. */
export function passedAttestationProblems(a: PassedAttestation, facts: AttestationFacts): string[] {
  const rule = ATTESTATION_SUBJECTS[a.id];
  if (!rule) return [`${a.id} has no subject rule: it cannot be checked`];
  const problems: string[] = [];
  const on = dayNumber(a.on);
  const today = dayNumber(facts.today);
  if (Number.isNaN(on) || Number.isNaN(today)) problems.push('it has an impossible date');
  else {
    if (on > today) problems.push('it is dated in the future');
    else if (today - on > rule.maxAgeDays) problems.push(`it is ${today - on} days old; this review holds for ${rule.maxAgeDays}`);
  }
  if (namesAFixture(a.by) || namesAFixture(a.evidence)) problems.push('it names a fixture, a simulation or a rehearsal: a release needs a real review');
  const keys = Object.keys(a.subject).sort();
  const want = [...rule.about].sort();
  if (keys.join(',') !== want.join(',')) problems.push(`it must say exactly what it is about (${want.join(', ')}), and says ${keys.join(', ') || 'nothing'}`);
  for (const k of rule.about) {
    const now = facts.subjects[k];
    const said = a.subject[k];
    if (now === undefined) problems.push(`${k} is not known for this build, so it cannot be checked`);
    else if (said !== undefined && said !== now) problems.push(`it is about ${k} ${said}, and the build has ${now}: it is stale`);
  }
  if (a.id === 'legal-edb') {
    // An owner's risk acceptance (2026-12-08), never an EDB approval or a legal opinion: the evidence must say so, and must not claim EDB's permission.
    if (!/Owner Risk Acceptance/.test(a.evidence)) problems.push('it is not recorded as an Owner Risk Acceptance');
    if (!/no written (?:approval|permission) from EDB/i.test(a.evidence)) problems.push('it does not say that no written approval from EDB was received');
    if (!/no legal opinion/i.test(a.evidence)) problems.push('it does not say that no legal opinion was received');
    if (/\bEDB (?:approved|has approved|permitted|has permitted|granted)\b/i.test(a.evidence)) problems.push('it claims EDB approved the distribution');
    if (!/commercial/i.test(a.evidence)) problems.push('it does not say that a commercial distribution needs a new decision');
  }
  if (a.id === 'openssl-review') {
    if (!a.evidence.includes(OPENSSL_REVIEW_DOC)) problems.push(`it does not cite its review, ${OPENSSL_REVIEW_DOC}`);
    if (!/\b[0-9a-f]{40}\b/.test(a.evidence)) problems.push('it does not name the commit it reviewed');
    if (!/loopback/i.test(a.evidence) || !/ssl = off/.test(a.evidence) || !/pg_stat_ssl = false/.test(a.evidence)) problems.push('it does not carry the runtime evidence: loopback only, ssl = off, pg_stat_ssl = false');
  }
  if (a.id === 'identity-final') {
    if (a.subject.bundleId?.startsWith('local.')) problems.push('it calls a local-QA identifier final');
    if (facts.readiness.some((p) => p.startsWith('identity:'))) problems.push('the identity record contradicts it');
  }
  if (a.id === 'icon-rights' && facts.readiness.some((p) => p.startsWith('icon:'))) problems.push('the icon record contradicts it');
  if (a.id === 'chromium-cve') problems.push(...chromiumEvidenceProblems(a, facts));
  if (a.id === 'legal-lgpl') problems.push(...lgplEvidenceProblems(a, facts));
  return problems;
}

/** The review a `chromium-cve` pass must name: the triage of the pinned Electron's Chromium. */
export const CHROMIUM_REVIEW_DOC = 'chromium-cve-review.md';

const named = (text: string, re: RegExp): string[] => [...text.matchAll(re)].map((m) => m[1]!);

/**
 * A Chromium review's evidence must agree with what it is about and with the build: it names the Electron of its
 * subject and no other, the Chromium the licence record binds to that Electron and no other, and the review it rests
 * on. A pass whose own words describe another build does not hold, whatever its subject says.
 */
function chromiumEvidenceProblems(a: PassedAttestation, facts: AttestationFacts): string[] {
  const problems: string[] = [];
  const electron = a.subject.electronVersion;
  const electrons = named(a.evidence, /\bElectron v?(\d+\.\d+\.\d+)\b/g);
  if (electron !== undefined && !electrons.includes(electron)) problems.push(`its evidence does not name Electron ${electron}, the version it is about`);
  for (const v of new Set(electrons)) if (v !== electron) problems.push(`its evidence names Electron ${v}, and it is about ${electron ?? 'nothing'}: it contradicts itself`);
  const chromium = facts.subjects.chromiumVersion;
  const chromiums = named(a.evidence, /\bChromium (\d+\.\d+\.\d+\.\d+)\b/g);
  if (chromium === undefined) problems.push('the Chromium of this build is not known, so the review cannot be checked against it');
  else {
    if (!chromiums.includes(chromium)) problems.push(`its evidence does not name Chromium ${chromium}, the one this build carries`);
    for (const v of new Set(chromiums)) if (v !== chromium) problems.push(`its evidence names Chromium ${v}, and this build carries ${chromium}: it contradicts the build`);
  }
  if (!a.evidence.includes(CHROMIUM_REVIEW_DOC)) problems.push(`its evidence does not name the review (${CHROMIUM_REVIEW_DOC})`);
  return problems;
}

/**
 * A `legal-lgpl` pass must be about the libraries that ship and the source on offer for them: it names the Electron of
 * its subject and no other, the FFmpeg and libiconv versions the pins hold and no others, both source archives by
 * their SHA-256, and the commit it reviewed. What the review concluded is the reviewer's; this only binds it.
 */
function lgplEvidenceProblems(a: PassedAttestation, facts: AttestationFacts): string[] {
  const problems: string[] = [];
  const s = facts.subjects;
  const electron = a.subject.electronVersion;
  const electrons = named(a.evidence, /\bElectron v?(\d+\.\d+\.\d+)\b/g);
  if (electron !== undefined && !electrons.includes(electron)) problems.push(`its evidence does not name Electron ${electron}, the version it is about`);
  for (const v of new Set(electrons)) if (v !== electron) problems.push(`its evidence names Electron ${v}, and it is about ${electron ?? 'nothing'}: it contradicts itself`);
  const pinned: [string, string | undefined, RegExp][] = [
    ['FFmpeg', s.ffmpegVersion, /\bFFmpeg (git-[0-9a-z-]+|\d+(?:\.\d+)+)\b/g],
    ['libiconv', s.libiconvVersion, /\blibiconv (\d+(?:\.\d+)+)\b/g],
  ];
  for (const [name, want, re] of pinned) {
    if (want === undefined) {
      problems.push(`the ${name} of this build is not known, so the review cannot be checked against it`);
      continue;
    }
    const said = named(a.evidence, re);
    if (!said.includes(want)) problems.push(`its evidence does not name ${name} ${want}, the one this build carries`);
    for (const v of new Set(said)) if (v !== want) problems.push(`its evidence names ${name} ${v}, and this build carries ${want}: it contradicts the build`);
  }
  for (const [name, digest] of [['FFmpeg source archive', s.ffmpegSourceSha256], ['libiconv source archive', s.libiconvSourceSha256]] as const) {
    if (digest === undefined) problems.push(`the ${name} of this build is not known, so the review cannot be checked against it`);
    else if (!a.evidence.includes(digest)) problems.push(`its evidence does not name the ${name} by its SHA-256 (${digest.slice(0, 12)}…)`);
  }
  if (!/\b[0-9a-f]{40}\b/.test(a.evidence)) problems.push('it does not name the commit it reviewed');
  return problems;
}

/** Whether an attestation holds. A rehearsal (no facts) asks only that it is passed; a release (`facts` given) holds it to what it is about. */
export function attestationState(record: AttestationRecord, id: string, facts?: AttestationFacts): { passed: boolean; why?: string } {
  const a = record.attestations.find((x) => x.id === id);
  if (!a || a.status !== 'passed') return { passed: false, why: 'the attestation is open' };
  if (!facts) return { passed: true };
  const problems = passedAttestationProblems(a, facts);
  return problems.length === 0 ? { passed: true } : { passed: false, why: `the attestation does not hold: ${problems[0]}` };
}
