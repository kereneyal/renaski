/*
 * The release lifecycle and its gates (ADR 1064, P3-M1b1). Pure. A release goes
 * through five stages; each stage can see only the artifacts that exist by then,
 * so a gate can only be about evidence that can exist at its stage. A gate is
 * either an ATTESTATION (a person, a lawyer or a review says it in a record, with
 * who, when and on what evidence) or MACHINE evidence (a tool measured an
 * artifact and the measurement is bound to that artifact's digest). A machine
 * gate cannot be attested: no file a person edits can say "the signature
 * verified". The graph of gates is checked for cycles, for a dependency on a
 * later stage and for a gate about an artifact that does not exist yet.
 */

export const STAGES = ['pre-build', 'pre-sign', 'post-sign', 'post-notarization', 'pre-distribution'] as const;
export type Stage = (typeof STAGES)[number];

export type Artifact = 'source' | 'unsigned-app' | 'signed-app' | 'dmg' | 'signed-dmg' | 'notarized-dmg';

/** What exists once a stage is reached. A signed app and the disk image made from it come in the same stage, in that order. */
export const AVAILABLE: Record<Stage, readonly Artifact[]> = {
  'pre-build': ['source'],
  'pre-sign': ['source', 'unsigned-app'],
  'post-sign': ['source', 'unsigned-app', 'signed-app', 'dmg', 'signed-dmg'],
  'post-notarization': ['source', 'unsigned-app', 'signed-app', 'dmg', 'signed-dmg', 'notarized-dmg'],
  'pre-distribution': ['source', 'unsigned-app', 'signed-app', 'dmg', 'signed-dmg', 'notarized-dmg'],
};

export type GateKind = 'attestation' | 'machine';

export interface Gate {
  id: string;
  stage: Stage;
  kind: GateKind;
  /** The artifact the gate is about (machine: whose digest the evidence is bound to). */
  artifact: Artifact;
  /** Gates that must hold first; each in this stage or an earlier one. */
  needs: readonly string[];
  /** Who passes an attestation. */
  owner?: 'owner' | 'legal' | 'security';
  what: string;
  /** Machine evidence that only counts from a real release run, with these properties. */
  requires?: { personalTerms?: boolean; developerId?: boolean };
}

export const GATES: readonly Gate[] = [
  // pre-build: decisions and reviews that exist before there is anything to build
  { id: 'identity-final', stage: 'pre-build', kind: 'attestation', artifact: 'source', needs: [], owner: 'owner', what: 'A permanent bundle identifier under a domain the owner holds, or the approved io.github namespace of a GitHub account the owner controls, declared in desktop/identity.json' },
  { id: 'icon-rights', stage: 'pre-build', kind: 'attestation', artifact: 'source', needs: [], owner: 'owner', what: "The owner's confirmation of the right to use the mark as the application icon, and the approved icon built from it" },
  { id: 'legal-lgpl', stage: 'pre-build', kind: 'attestation', artifact: 'source', needs: [], owner: 'legal', what: 'Review of the LGPL components (FFmpeg, libiconv) shipped as separate libraries inside a signed, notarized app, and of the written source offer' },
  { id: 'legal-edb', stage: 'pre-build', kind: 'attestation', artifact: 'source', needs: [], owner: 'legal', what: "Review of EDB's terms for redistributing its PostgreSQL build, and of the repack's chain of custody" },
  { id: 'chromium-cve', stage: 'pre-build', kind: 'attestation', artifact: 'source', needs: [], owner: 'security', what: 'A triage of the Chromium and Electron advisories that apply to the Electron version in the build' },
  { id: 'openssl-review', stage: 'pre-build', kind: 'attestation', artifact: 'source', needs: [], owner: 'security', what: 'A review of the OpenSSL advisories that apply to every OpenSSL the package ships: the libraries of the PostgreSQL bundle, and the copy the Prisma engines link statically, bound to those engines' },
  // pre-sign: what can be measured on the unsigned payload
  { id: 'build-integrity', stage: 'pre-sign', kind: 'machine', artifact: 'unsigned-app', needs: [], what: 'The exact source commit, from a clean checkout verified before and after the build' },
  { id: 'native-closure', stage: 'pre-sign', kind: 'machine', artifact: 'unsigned-app', needs: ['build-integrity'], what: 'Every library every native file asks for is in the bundle or the system, and nothing that cannot load is shipped' },
  { id: 'sbom-licenses', stage: 'pre-sign', kind: 'machine', artifact: 'unsigned-app', needs: ['build-integrity'], what: 'The SBOM has no blocker, every file belongs to a component, every licence text is present' },
  { id: 'privacy-local', stage: 'pre-sign', kind: 'machine', artifact: 'unsigned-app', needs: ['build-integrity'], what: "The privacy scan of the unsigned payload with the owner's own terms", requires: { personalTerms: true } },
  // post-sign
  { id: 'signing-verified', stage: 'post-sign', kind: 'machine', artifact: 'signed-app', needs: [], what: 'Developer ID on every file, one Team ID, secure timestamps, hardened runtime, policy entitlements only, library validation on, nothing tolerated', requires: { developerId: true } },
  { id: 'signed-app-qa', stage: 'post-sign', kind: 'machine', artifact: 'signed-app', needs: ['signing-verified'], what: 'The signed app started and driven in an isolated environment with synthetic data, and unchanged afterwards', requires: { developerId: true } },
  { id: 'dmg-from-signed-app', stage: 'post-sign', kind: 'machine', artifact: 'dmg', needs: ['signed-app-qa'], what: "The disk image was made from the application whose signature was verified and QA'd, and holds exactly that application" },
  { id: 'dmg-signed', stage: 'post-sign', kind: 'machine', artifact: 'signed-dmg', needs: ['dmg-from-signed-app'], what: 'The disk image is signed with the same identity and the signature verifies', requires: { developerId: true } },
  // post-notarization
  { id: 'apple-acceptance', stage: 'post-notarization', kind: 'machine', artifact: 'notarized-dmg', needs: [], what: "Apple's notary service accepted the exact signed image that was authorized", requires: { developerId: true } },
  { id: 'stapled', stage: 'post-notarization', kind: 'machine', artifact: 'notarized-dmg', needs: ['apple-acceptance'], what: 'The notarization ticket is stapled to the image and validates', requires: { developerId: true } },
  { id: 'gatekeeper', stage: 'post-notarization', kind: 'machine', artifact: 'notarized-dmg', needs: ['stapled'], what: 'Gatekeeper accepts the image and the app inside it as notarized Developer ID', requires: { developerId: true } },
  { id: 'final-integrity', stage: 'post-notarization', kind: 'machine', artifact: 'notarized-dmg', needs: ['gatekeeper'], what: "The final image's SHA-256 is recorded and every earlier digest still holds" },
  // pre-distribution
  { id: 'privacy-final', stage: 'pre-distribution', kind: 'machine', artifact: 'notarized-dmg', needs: [], what: "The privacy scan of the final image, mounted, with the owner's own terms", requires: { personalTerms: true } },
  { id: 'clean-user-install', stage: 'pre-distribution', kind: 'attestation', artifact: 'notarized-dmg', needs: [], owner: 'owner', what: 'Installed and run from the downloaded, stapled image on a clean second macOS user account or a clean machine' },
  { id: 'keychain-real-isolation', stage: 'pre-distribution', kind: 'attestation', artifact: 'notarized-dmg', needs: ['clean-user-install'], owner: 'owner', what: "With the real login Keychain: the app's own service item is created when the app first stores a secret (with none saved by the person, the first daily backup's key, on the second launch), and the legacy Renaski item and data are never read" },
  { id: 'legal-security-clearance', stage: 'pre-distribution', kind: 'attestation', artifact: 'notarized-dmg', needs: ['privacy-final'], owner: 'legal', what: 'Final legal and security clearance of the exact artifact' },
];

const stageIndex = (s: Stage): number => STAGES.indexOf(s);

/** What is wrong with the gate graph itself: unknown or later dependencies, a gate about an artifact that does not exist at its stage, a cycle, an attestation without an owner. */
export function gateGraphProblems(gates: readonly Gate[]): string[] {
  const problems: string[] = [];
  const byId = new Map(gates.map((g) => [g.id, g]));
  if (byId.size !== gates.length) problems.push('a gate id is listed twice');
  for (const g of gates) {
    if (!AVAILABLE[g.stage].includes(g.artifact)) problems.push(`gate ${g.id} (${g.stage}) is about ${g.artifact}, which does not exist at that stage`);
    if (g.kind === 'attestation' && !g.owner) problems.push(`attestation ${g.id} has no owner`);
    if (g.kind === 'machine' && g.owner) problems.push(`machine gate ${g.id} names an owner: a machine gate cannot be attested`);
    for (const n of g.needs) {
      const d = byId.get(n);
      if (!d) problems.push(`gate ${g.id} needs ${n}, which does not exist`);
      else if (stageIndex(d.stage) > stageIndex(g.stage)) problems.push(`gate ${g.id} (${g.stage}) needs ${n} (${d.stage}), which comes later`);
    }
  }
  // A cycle among gates of one stage (a later-stage need is already refused above).
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      problems.push(`the gates depend on each other in a circle: ${[...trail.slice(trail.indexOf(id)), id].join(' -> ')}`);
      return;
    }
    state.set(id, 1);
    for (const n of byId.get(id)?.needs ?? []) if (byId.has(n)) visit(n, [...trail, id]);
    state.set(id, 2);
  };
  for (const g of gates) visit(g.id, []);
  return problems;
}
