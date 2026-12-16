import { createHash } from 'node:crypto';
import { ATTESTATIONS_FORMAT, attestationGates, ATTESTATION_SUBJECTS, type AttestationFacts, type AttestationRecord, type ReleaseSubjects } from './attestations';
import type { Artifact } from './model';
import type { ReleaseIo } from './pipeline';
import type { EvidenceSource, TermSource } from './ledger';

/*
 * A release environment in memory (ADR 1064, P3-M1b1): artifacts are strings,
 * their digests are hashes of them, and every operation is recorded. The tests
 * use it to drive the pipeline through every success and failure without a disk,
 * a certificate or Apple; the dry run's disk-backed twin is in desktop-release.ts.
 * Nothing here can reach the network: there is no method that does.
 */

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

export interface FakeEnv {
  io: ReleaseIo;
  /** What was called, in order. */
  calls: string[];
  /** The artifacts as they are now. Tests change these to model a file edited behind the pipeline's back. */
  files: Partial<Record<Artifact, string>>;
  /** The authorizations spent so far. */
  spent: Set<string>;
  behave: {
    evidenceSource: EvidenceSource;
    readinessProblems: string[];
    reverifySignedProblems: string[];
    reverifyNotarizedProblems: string[];
    commit: string;
    clean: boolean;
    closureProblems: string[];
    sbomProblems: string[];
    privacyClean: boolean;
    termSource: TermSource;
    verifyProblems: string[];
    qaOk: boolean;
    /** Makes the QA edit the signed app. */
    qaTampers: boolean;
    /** What the image is made from: 'signed' packs the signed application, 'unsigned' packs the unsigned one. */
    dmgPacks: 'signed' | 'unsigned';
    dmgProblems: string[];
    accepted: boolean;
    /** What is submitted to Apple: 'authorized' is the image given, 'other' is some other file. */
    submits: 'authorized' | 'other';
    stapleValid: boolean;
    gatekeeperAccepted: boolean;
    finalPrivacyClean: boolean;
    finalTermSource: TermSource;
    /** Signing leaves the application unchanged (the wrong build was signed). */
    signIsNoop: boolean;
  };
}

/** The digest the signed image will have when a healthy run signs everything with `kind`: lets a test authorize notarization of it before the run. */
export const healthySignedDmgDigest = (kind: string): string => sha(`dmg(app-v1+signed:${kind})+signed:${kind}`);

/** The digest of the stapled image a healthy run leaves when everything is signed with `kind`: what the pre-distribution attestations of a test are about. */
export const healthyNotarizedDmgDigest = (kind: string): string => sha(`dmg(app-v1+signed:${kind})+signed:${kind}+ticket`);

/** The facts an in-memory release is about. Invented values: no real identifier, icon or version is claimed. */
const FAKE_TODAY = '2026-11-25';
export const FAKE_SUBJECTS: Required<Omit<ReleaseSubjects, 'notarizedDmgSha256'>> = { bundleId: 'io.example.renaski', iconSha256: sha('an invented icon'), electronVersion: '45.4.1', chromiumVersion: '156.0.8078.100', postgresVersion: '16.16', opensslVersion: '3.5.9', libsslSha256: sha('invented libssl'), libcryptoSha256: sha('invented libcrypto'), libsslCanonicalSha256: sha('invented libssl canonical'), libcryptoCanonicalSha256: sha('invented libcrypto canonical'), postgresArchiveSha256: sha('invented edb archive'), ffmpegVersion: 'git-2026-01-01-invented', ffmpegSourceSha256: sha('invented ffmpeg source'), libiconvVersion: '1.99', libiconvSourceSha256: sha('invented libiconv source') };
export const fakeFacts = (over: Partial<AttestationFacts> = {}): AttestationFacts => ({ subjects: FAKE_SUBJECTS, today: FAKE_TODAY, readiness: [], ...over });

/** Every attestation passed by a named reviewer, each about exactly the facts its gate binds it to (the final image's digest given). */
export function passedRecordFor(notarizedDmgSha256: string, subjects: ReleaseSubjects = FAKE_SUBJECTS, on = FAKE_TODAY): AttestationRecord {
  const all: ReleaseSubjects = { ...subjects, notarizedDmgSha256 };
  return {
    format: ATTESTATIONS_FORMAT,
    attestations: attestationGates().map((g) => ({
      id: g.id,
      status: 'passed' as const,
      by: 'A. Reviewer',
      on,
      evidence: g.id === 'chromium-cve' ? `Electron ${all.electronVersion ?? ''}, Chromium ${all.chromiumVersion ?? ''}: chromium-cve-review.md, recorded in the release folder`
        : g.id === 'openssl-review' ? `docs/desktop-release/openssl-review.md, reviewed at commit ${'a'.repeat(40)}: loopback only, ssl = off, pg_stat_ssl = false`
        : g.id === 'legal-edb' ? `Owner Risk Acceptance, not an EDB approval: no written approval from EDB was received and no legal opinion was received. A commercial distribution needs a new decision. Subject: ${all.postgresArchiveSha256 ?? ''}`
        : g.id === 'legal-lgpl' ? `Electron ${all.electronVersion ?? ''}: FFmpeg ${all.ffmpegVersion ?? ''} (source ${all.ffmpegSourceSha256 ?? ''}) and libiconv ${all.libiconvVersion ?? ''} (source ${all.libiconvSourceSha256 ?? ''}), reviewed at commit ${'b'.repeat(40)}`
        : 'recorded in the release folder',
      subject: Object.fromEntries((ATTESTATION_SUBJECTS[g.id]?.about ?? []).map((k) => [k, all[k] ?? ''])),
    })),
  };
}

export function fakeEnv(over: Partial<FakeEnv['behave']> = {}): FakeEnv {
  const calls: string[] = [];
  const files: FakeEnv['files'] = {};
  const spent = new Set<string>();
  const behave: FakeEnv['behave'] = { evidenceSource: 'measured', readinessProblems: [], reverifySignedProblems: [], reverifyNotarizedProblems: [], commit: 'ab'.repeat(20), clean: true, closureProblems: [], sbomProblems: [], privacyClean: true, termSource: 'personal', verifyProblems: [], qaOk: true, qaTampers: false, dmgPacks: 'signed', dmgProblems: [], accepted: true, submits: 'authorized', stapleValid: true, gatekeeperAccepted: true, finalPrivacyClean: true, finalTermSource: 'personal', signIsNoop: false, ...over };
  let t = 0;
  const io: ReleaseIo = {
    get evidenceSource() {
      return behave.evidenceSource;
    },
    readiness: () => behave.readinessProblems,
    authorizations: { used: () => spent, consume: (n) => void spent.add(n) },
    reverifySigned: () => ({ problems: behave.reverifySignedProblems }),
    reverifyNotarized: () => ({ problems: behave.reverifyNotarizedProblems }),
    now: () => `2026-11-25T00:00:${String(t++ % 60).padStart(2, '0')}Z`,
    digest: (a) => (files[a] === undefined ? undefined : sha(files[a]!)),
    verifySource: () => (calls.push('verifySource'), { commit: behave.commit, clean: behave.clean }),
    build: () => void (calls.push('build'), (files['unsigned-app'] = 'app-v1')),
    validatePayload: () => (calls.push('validatePayload'), { closureProblems: behave.closureProblems, sbomProblems: behave.sbomProblems }),
    privacyLocal: () => (calls.push('privacyLocal'), { termSource: behave.termSource, clean: behave.privacyClean }),
    signApp: (kind) => void (calls.push(`signApp:${kind}`), (files['signed-app'] = behave.signIsNoop ? (files['unsigned-app'] ?? '') : `${files['unsigned-app']}+signed:${kind}`)),
    verifySigned: () => (calls.push('verifySigned'), { problems: behave.verifyProblems }),
    qaSigned: () => {
      calls.push('qaSigned');
      if (behave.qaTampers) files['signed-app'] = `${files['signed-app']}+edited`;
      return { ok: behave.qaOk, detail: behave.qaOk ? 'the drill held' : 'the drill failed' };
    },
    makeDmg: () => {
      calls.push('makeDmg');
      const packed = behave.dmgPacks === 'signed' ? files['signed-app']! : files['unsigned-app']!;
      files.dmg = `dmg(${packed})`;
      return { packedAppSha256: sha(packed) };
    },
    signDmg: (kind) => (calls.push(`signDmg:${kind}`), (files['signed-dmg'] = `${files.dmg}+signed:${kind}`), { problems: behave.dmgProblems }),
    notarize: (digest) => (calls.push('notarize'), { accepted: behave.accepted, submittedSha256: behave.submits === 'authorized' ? digest : sha('some other file'), detail: behave.accepted ? 'Accepted' : 'Invalid' }),
    staple: () => (calls.push('staple'), (files['notarized-dmg'] = `${files['signed-dmg']}+ticket`), { valid: behave.stapleValid, detail: behave.stapleValid ? 'validated' : 'ticket does not validate' }),
    gatekeeper: () => (calls.push('gatekeeper'), { accepted: behave.gatekeeperAccepted, detail: behave.gatekeeperAccepted ? 'accepted, source=Notarized Developer ID' : 'rejected' }),
    finalPrivacy: () => (calls.push('finalPrivacy'), { termSource: behave.finalTermSource, clean: behave.finalPrivacyClean }),
  };
  return { io, calls, files, behave, spent };
}
