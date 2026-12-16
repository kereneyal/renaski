import type { AttestationFacts, AttestationRecord } from './attestations';
import { authorizationProblems } from './authorization';
import { append, gateState, identityKindOf, ledgerHash, ledgerProblems, newLedger, type Digests, type EvidenceSource, type IdentityKind, type Ledger, type NewEntry, type RunMode, type TermSource } from './ledger';
import { GATES, STAGES, type Artifact, type Gate, type Stage } from './model';

/*
 * The release pipeline (ADR 1064, P3-M1b1): thirteen steps, in one order, each
 * refusing to start unless the one before it is recorded, every gate of the
 * stages before its own holds, and the artifact it works on is still the one the
 * evidence was about. Nothing here touches a disk, a certificate or Apple: the
 * work arrives through `ReleaseIo`, so the same engine runs the dry run on
 * synthetic artifacts, an engineering run with ad hoc signatures and a release.
 * A step that fails stops the run and every later step is blocked. The DMG is made
 * from the application that was signed, verified and QA'd, never before it; no
 * step may sign with a different kind of identity than the one before; and
 * nothing is approved unless every gate holds, strictly, on artifacts that have
 * not changed since they were checked.
 */

export interface StepDef {
  n: number;
  id: string;
  what: string;
  /** Every gate of the stages before this one must hold before the step starts. */
  after: Stage;
}

export const STEPS: readonly StepDef[] = [
  { n: 1, id: 'verify-source', what: 'verify the exact source commit and a clean checkout', after: 'pre-build' },
  { n: 2, id: 'build', what: 'build and stage the application', after: 'pre-sign' },
  { n: 3, id: 'validate-payload', what: 'validate the native payload, the SBOM, the licences and the identity', after: 'pre-sign' },
  { n: 4, id: 'privacy-local', what: 'run the local privacy checks on the unsigned payload', after: 'pre-sign' },
  { n: 5, id: 'sign', what: 'sign every nested binary and bundle, leaf first', after: 'post-sign' },
  { n: 6, id: 'verify-signed', what: 'verify the signatures and the hardened runtime', after: 'post-sign' },
  { n: 7, id: 'qa-signed', what: 'run the signed application in an isolated QA environment', after: 'post-sign' },
  { n: 8, id: 'make-dmg', what: 'create the disk image from the signed application', after: 'post-sign' },
  { n: 9, id: 'sign-dmg', what: 'sign and verify the disk image', after: 'post-sign' },
  { n: 10, id: 'notarize', what: 'submit for notarization, after explicit authorization', after: 'post-notarization' },
  { n: 11, id: 'staple', what: 'staple and validate the accepted artifact', after: 'post-notarization' },
  { n: 12, id: 'final-checks', what: 'final privacy, integrity and Gatekeeper checks', after: 'post-notarization' },
  { n: 13, id: 'authorize', what: 'authorize distribution, only if every required gate passes', after: 'pre-distribution' },
];

/** The gates a step records evidence for, once its work has run and passed. */
export interface ReleaseIo {
  /** Where this environment's evidence comes from: only `measured` can satisfy a release. */
  evidenceSource: EvidenceSource;
  now(): string;
  /** What stands between this source tree and a release in what a person decides: the identity record, the icon, the privacy terms. */
  readiness(): string[];
  /** Authorizations already spent; spending one is recorded before the submission it allows. */
  authorizations: { used(): ReadonlySet<string>; consume(nonce: string, dmgSha256: string): void };
  /** The signed application and the stapled image verified again, from the artifacts on disk, for an approval. */
  reverifySigned(): { problems: string[] };
  reverifyNotarized(): { problems: string[] };
  /** The digest of the artifact as it is on disk now; undefined if it does not exist yet. */
  digest(artifact: Artifact): string | undefined;
  verifySource(): { commit: string; clean: boolean };
  build(): void;
  validatePayload(): { closureProblems: string[]; sbomProblems: string[] };
  privacyLocal(): { termSource: TermSource; clean: boolean };
  /** Signs the application in place with the kind of identity named. */
  signApp(kind: IdentityKind): void;
  verifySigned(): { problems: string[] };
  qaSigned(): { ok: boolean; detail: string };
  /** Makes the image from the application on disk; says which application digest it packed. */
  makeDmg(): { packedAppSha256: string };
  signDmg(kind: IdentityKind): { problems: string[] };
  /** Submits exactly the image with this digest. */
  notarize(dmgSha256: string): { accepted: boolean; submittedSha256: string; detail: string };
  staple(): { valid: boolean; detail: string };
  gatekeeper(): { accepted: boolean; detail: string };
  finalPrivacy(): { termSource: TermSource; clean: boolean };
}

export interface RunOptions {
  mode: RunMode;
  commit: string;
  termSource: TermSource;
  /** The kind of identity the signing steps use. A release is Developer ID and nothing else. */
  identityKind: IdentityKind;
  /** The kind the image is signed with; defaults to the same, and any difference is refused. */
  dmgIdentityKind?: IdentityKind;
  record: AttestationRecord;
  /** The owner's written authorization (see authorization.ts), or a function that reads it for this image. Nothing is assumed when it is absent. */
  notarizationAuthorization?: unknown;
  /** The Team ID the package is signed with: an authorization must name the same one. */
  teamId?: string;
  /** The people a release names as approvers of a notarization submission; none named means none can approve. */
  approvers?: readonly string[];
  /** What a release holds each passed attestation to (the facts as they are now, today, the readiness check). */
  attestationFacts?: AttestationFacts;
  /** Stop after this step (to run the sequence in parts, or to show a failure). */
  stopAfter?: string;
}

export interface RunResult {
  ledger: Ledger;
  /** Steps that ran and passed. */
  completed: string[];
  /** The step that failed or refused to start, and why. */
  failed?: { step: string; why: string };
  /** Steps never started because an earlier one failed. */
  blocked: string[];
  /** A release approval: only ever present for a strict release run with every gate held. Never for a dry run. */
  approval?: { dmgSha256: string; ledgerHash: string };
  /** The same facts in words. */
  verdict: string;
}

class Stop extends Error {}

const strictOf = (mode: RunMode): boolean => mode === 'release';

export function runRelease(io: ReleaseIo, options: RunOptions): RunResult {
  let ledger: Ledger = newLedger({ mode: options.mode, commit: options.commit, termSource: options.termSource });
  const completed: string[] = [];
  const log = (step: string, e: Omit<NewEntry, 'at' | 'step' | 'source'>): void => {
    ledger = append(ledger, { at: io.now(), step, source: io.evidenceSource, ...e });
  };
  const current = (): Digests => {
    const d: Digests = {};
    for (const a of ['unsigned-app', 'signed-app', 'dmg', 'signed-dmg', 'notarized-dmg'] as const satisfies readonly Artifact[]) {
      const v = io.digest(a);
      if (v) d[a] = v;
    }
    return d;
  };
  // The three artifacts that move through the pipeline live in one place on disk; what each step leaves is recorded under its own name.
  const held = new Map<Artifact, string>();
  const digestNow = (a: Artifact): string => {
    const v = io.digest(a);
    if (!v) throw new Stop(`the ${a} does not exist`);
    return v;
  };
  const must = (artifact: Artifact, why: string): string => {
    const was = held.get(artifact);
    if (!was) throw new Stop(`${why}: the ${artifact} was never recorded`);
    const now = io.digest(artifact);
    if (now !== was) throw new Stop(`${why}: the ${artifact} changed after it was checked (recorded ${was.slice(0, 12)}, now ${now?.slice(0, 12) ?? 'missing'}); the approval it carried is void`);
    return was;
  };
  const gatesHold = (before: Stage): void => {
    // A prepare run measures the machine gates and stops before anything is signed. The attestations (legal, security, QA)
    // are what a release must hold, not what the build waits on: --gates and a release check them (B2b).
    if (options.mode === 'prepare') return;
    const limit = STAGES.indexOf(before);
    const need = GATES.filter((g) => STAGES.indexOf(g.stage) < limit);
    const bad: string[] = [];
    for (const g of need) {
      const s = gateState(g, { record: options.record, ledger, current: current(), strict: strictOf(options.mode), ...(options.attestationFacts && { facts: options.attestationFacts }) });
      if (!s.passed) bad.push(`${g.id} (${s.why ?? 'not passed'})`);
    }
    if (bad.length > 0) throw new Stop(`the gates before this step do not hold: ${bad.slice(0, 3).join('; ')}${bad.length > 3 ? ` and ${bad.length - 3} more` : ''}`);
  };
  const signingKind = (asked: IdentityKind, label: string): void => {
    const have = identityKindOf(ledger);
    if (strictOf(options.mode) && asked !== 'developer-id') throw new Stop(`${label}: a release is signed with a Developer ID, not ${asked}`);
    if (have === 'developer-id' && asked === 'adhoc') throw new Stop(`${label}: no ad hoc signature after a Developer ID signature`);
    if (have !== 'none' && have !== asked) throw new Stop(`${label}: ${asked} after ${have}; a package is never re-signed with another kind of identity`);
  };

  const run = (def: StepDef, body: () => void): boolean => {
    if (completed.length !== def.n - 1) {
      throw new Stop(`step ${def.n} (${def.id}) cannot start: step ${def.n - 1} has not completed`);
    }
    gatesHold(def.after);
    body();
    completed.push(def.id);
    return options.stopAfter === def.id;
  };
  const fail = (step: string, why: string): RunResult => {
    log(step, { ok: false, detail: why });
    const blocked = STEPS.map((s) => s.id).filter((id) => !completed.includes(id) && id !== step);
    return { ledger, completed, failed: { step, why }, blocked, verdict: `STOPPED at ${step}: ${why}. ${blocked.length} later step(s) were not started. This is not a release.` };
  };

  const [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13] = STEPS as readonly [StepDef, StepDef, StepDef, StepDef, StepDef, StepDef, StepDef, StepDef, StepDef, StepDef, StepDef, StepDef, StepDef];
  let current_step = s1.id;
  try {
    const stop = (def: StepDef, body: () => void): boolean => {
      current_step = def.id;
      return run(def, body);
    };

    if (stop(s1, () => {
      const v = io.verifySource();
      if (!v.clean) throw new Stop('the checkout is not clean');
      if (v.commit !== options.commit) throw new Stop(`the checkout is at ${v.commit}, not the commit this run is for (${options.commit})`);
      log(s1.id, { ok: true, detail: `commit ${v.commit}, clean` });
    })) return done();
    if (stop(s2, () => {
      if (strictOf(options.mode)) {
        const blockers = io.readiness();
        if (blockers.length > 0) throw new Stop(`the product is not ready to be a release: ${blockers[0]}`);
      }
      io.build();
      const d = digestNow('unsigned-app');
      held.set('unsigned-app', d);
      log(s2.id, { gate: 'build-integrity', artifact: 'unsigned-app', sha256: d, ok: true, detail: `built from ${options.commit}` });
    })) return done();
    if (stop(s3, () => {
      const d = must('unsigned-app', 'validation');
      const p = io.validatePayload();
      if (p.closureProblems.length > 0) throw new Stop(`the native payload does not close: ${p.closureProblems[0]}`);
      if (p.sbomProblems.length > 0) throw new Stop(`the SBOM has a problem: ${p.sbomProblems[0]}`);
      log(s3.id, { gate: 'native-closure', artifact: 'unsigned-app', sha256: d, ok: true, detail: 'no unresolved dependency' });
      log(s3.id, { gate: 'sbom-licenses', artifact: 'unsigned-app', sha256: d, ok: true, detail: 'no SBOM blocker' });
    })) return done();
    if (stop(s4, () => {
      const d = must('unsigned-app', 'the privacy check');
      const r = io.privacyLocal();
      if (!r.clean) throw new Stop('the privacy scan found something');
      if (r.termSource !== options.termSource) throw new Stop(`the scan used ${r.termSource} terms, the run says ${options.termSource}`);
      log(s4.id, { gate: 'privacy-local', artifact: 'unsigned-app', sha256: d, ok: true, detail: `clean against ${r.termSource} terms` });
    })) return done();
    if (stop(s5, () => {
      const before = must('unsigned-app', 'signing');
      signingKind(options.identityKind, 'the application');
      io.signApp(options.identityKind);
      const after = digestNow('signed-app');
      if (after === before) throw new Stop('signing did not change the application: the wrong build was signed');
      held.set('signed-app', after);
      log(s5.id, { ok: true, detail: `signed as ${options.identityKind}`, artifact: 'signed-app', sha256: after, identity: options.identityKind });
    })) return done();
    if (stop(s6, () => {
      const d = must('signed-app', 'verification');
      const v = io.verifySigned();
      if (v.problems.length > 0) throw new Stop(`the signature check found ${v.problems.length} problem(s): ${v.problems[0]}`);
      log(s6.id, { gate: 'signing-verified', artifact: 'signed-app', sha256: d, ok: true, detail: 'every file signed and verified' });
    })) return done();
    if (stop(s7, () => {
      const d = must('signed-app', 'the QA of the signed app');
      const q = io.qaSigned();
      if (!q.ok) throw new Stop(`the signed application failed its QA: ${q.detail}`);
      must('signed-app', 'the QA changed the signed app');
      log(s7.id, { gate: 'signed-app-qa', artifact: 'signed-app', sha256: d, ok: true, detail: q.detail });
    })) return done();
    if (stop(s8, () => {
      const app = must('signed-app', 'the disk image');
      for (const g of ['signing-verified', 'signed-app-qa']) {
        const gate = GATES.find((x) => x.id === g)!;
        const st = gateState(gate, { record: options.record, ledger, current: current(), strict: strictOf(options.mode), ...(options.attestationFacts && { facts: options.attestationFacts }) });
        if (!st.passed) throw new Stop(`the disk image is not made before ${g} holds (${st.why ?? 'not passed'})`);
      }
      const made = io.makeDmg();
      if (made.packedAppSha256 !== app) throw new Stop('the image holds an application other than the one that was signed and checked');
      const d = digestNow('dmg');
      held.set('dmg', d);
      log(s8.id, { gate: 'dmg-from-signed-app', artifact: 'dmg', sha256: d, ok: true, detail: `packed the signed application ${app.slice(0, 12)}` });
    })) return done();
    if (stop(s9, () => {
      must('dmg', 'signing the image');
      const kind = options.dmgIdentityKind ?? options.identityKind;
      signingKind(kind, 'the disk image');
      const r = io.signDmg(kind);
      if (r.problems.length > 0) throw new Stop(`the signed image does not verify: ${r.problems[0]}`);
      const d = digestNow('signed-dmg');
      held.set('signed-dmg', d);
      log(s9.id, { gate: 'dmg-signed', artifact: 'signed-dmg', sha256: d, ok: true, detail: `signed as ${kind}`, identity: kind });
    })) return done();
    if (stop(s10, () => {
      const d = must('signed-dmg', 'notarization');
      const given = options.notarizationAuthorization;
      const raw = typeof given === 'function' ? (given as (sha: string) => unknown)(d) : given;
      const refused = authorizationProblems(raw, { run: options.mode === 'release' ? 'release' : 'synthetic', dmgSha256: d, commit: options.commit, teamId: options.teamId ?? '', now: io.now(), used: io.authorizations.used(), approvers: new Set(options.approvers ?? []) });
      if (refused.length > 0) throw new Stop(`notarization is not authorized: ${refused[0]}`);
      const a = raw as { nonce: string; approvedBy: string; approvedAt: string; purpose: string };
      // The authorization is spent before the image leaves: a submission that fails does not leave it usable again.
      io.authorizations.consume(a.nonce, d);
      log('authorization', { ok: true, detail: `authorization ${a.nonce.slice(0, 8)} for this image spent; ${a.purpose === 'release' ? '' : `(${a.purpose}) `}approved by ${a.approvedBy} at ${a.approvedAt}`, artifact: 'signed-dmg', sha256: d });
      const r = io.notarize(d);
      if (r.submittedSha256 !== d) throw new Stop('what was submitted is not the authorized image');
      if (!r.accepted) throw new Stop(`Apple did not accept the image: ${r.detail}`);
      log(s10.id, { ok: true, detail: `accepted (${r.detail})`, artifact: 'signed-dmg', sha256: d });
    })) return done();
    if (stop(s11, () => {
      must('signed-dmg', 'stapling');
      const r = io.staple();
      if (!r.valid) throw new Stop(`the stapled ticket does not validate: ${r.detail}`);
      const d = digestNow('notarized-dmg');
      held.set('notarized-dmg', d);
      log(s11.id, { gate: 'apple-acceptance', artifact: 'notarized-dmg', sha256: d, ok: true, detail: 'accepted for exactly the authorized image' });
      log(s11.id, { gate: 'stapled', artifact: 'notarized-dmg', sha256: d, ok: true, detail: r.detail });
    })) return done();
    if (stop(s12, () => {
      const d = must('notarized-dmg', 'the final checks');
      const g = io.gatekeeper();
      if (!g.accepted) throw new Stop(`Gatekeeper does not accept it: ${g.detail}`);
      log(s12.id, { gate: 'gatekeeper', artifact: 'notarized-dmg', sha256: d, ok: true, detail: g.detail });
      must('signed-app', 'the final checks');
      log(s12.id, { gate: 'final-integrity', artifact: 'notarized-dmg', sha256: d, ok: true, detail: 'the signed application is unchanged since it was verified and the image is the stapled one' });
      const p = io.finalPrivacy();
      if (!p.clean) throw new Stop('the final privacy scan found something');
      if (p.termSource !== options.termSource) throw new Stop(`the final scan used ${p.termSource} terms, the run says ${options.termSource}`);
      log(s12.id, { gate: 'privacy-final', artifact: 'notarized-dmg', sha256: d, ok: true, detail: `clean against ${p.termSource} terms` });
    })) return done();
    if (stop(s13, () => {
      // A release that does not hold is a failure of this step. A dry run or an engineering run finishes its ordering and says it is not a release.
      const problems = approvalProblems(ledger, options.record, current(), options.mode, options.attestationFacts);
      if (options.mode === 'release' && problems.length > 0) throw new Stop(problems[0]!);
      if (options.mode === 'release') {
        // The ledger is tamper-evident, not tamper-proof: an approval rests on the artifacts, looked at again now.
        const signed = io.reverifySigned();
        if (signed.problems.length > 0) throw new Stop(`the signed application no longer verifies: ${signed.problems[0]}`);
        const notarized = io.reverifyNotarized();
        if (notarized.problems.length > 0) throw new Stop(`the notarized image no longer verifies: ${notarized.problems[0]}`);
      }
      log(s13.id, { ok: true, detail: options.mode === 'release' ? 'every gate holds, strictly' : `${options.mode.replace('-', ' ')} runs are never an approval` });
    })) return done();
  } catch (err) {
    // Anything a step throws is a failure of that step: the run stops and nothing later starts.
    return fail(current_step, err instanceof Stop ? err.message : `error: ${err instanceof Error ? err.message : String(err)}`);
  }
  return done();

  function done(): RunResult {
    const blocked = STEPS.map((s) => s.id).filter((id) => !completed.includes(id));
    const all = completed.length === STEPS.length;
    if (all && approvalProblems(ledger, options.record, current(), options.mode, options.attestationFacts).length === 0) {
      const dmg = current()['notarized-dmg']!;
      return { ledger, completed, blocked: [], approval: { dmgSha256: dmg, ledgerHash: ledgerHash(ledger) }, verdict: `APPROVED for distribution: ${dmg}. Nothing was published; publishing is the owner's.` };
    }
    const why = approvalProblems(ledger, options.record, current(), options.mode, options.attestationFacts)[0] ?? 'not every step ran';
    return { ledger, completed, blocked, verdict: `${options.mode === 'release' ? 'NOT APPROVED' : `${options.mode.replace('-', ' ').toUpperCase()} RUN, NOT A RELEASE`}: ${why}` };
  }
}

/** Everything that stands between a run and an approval. Empty only for a strict release with every gate held on unchanged artifacts. */
export function approvalProblems(ledger: Ledger, record: AttestationRecord, current: Digests, mode: RunMode, facts?: AttestationFacts): string[] {
  const problems: string[] = [];
  if (mode !== 'release') problems.push(`this was a ${mode.replace('-', ' ')} run, and runs of that kind are never an approval`);
  if (ledger.mode !== 'release') problems.push(`the ledger says ${ledger.mode}`);
  if (ledger.termSource !== 'personal') problems.push("the privacy scan used synthetic terms: a release needs the owner's own");
  if (identityKindOf(ledger) !== 'developer-id') problems.push(`the signing identity was ${identityKindOf(ledger)}, not a Developer ID`);
  const notMeasured = ledger.entries.filter((e) => e.gate && e.source !== 'measured');
  if (notMeasured.length > 0) problems.push(`${notMeasured.length} piece(s) of evidence were ${[...new Set(notMeasured.map((e) => e.source))].join(' and ')}, not measured on the real artifacts`);
  problems.push(...ledgerProblems(ledger));
  for (const g of GATES as readonly Gate[]) {
    const s = gateState(g, { record, ledger, current, strict: true, ...(facts && { facts }) });
    if (!s.passed) problems.push(`gate ${g.id} (${g.stage}) does not hold: ${s.why ?? 'not passed'}`);
  }
  return problems;
}
