import { z } from 'zod';
import { ATTESTATIONS_FORMAT, type AttestationRecord } from './attestations';
import { GATES, type Artifact, type Gate } from './model';
import { gateState, ledgerProblems, type Ledger } from './ledger';

/*
 * The offline half of a release (ADR 1064, P3-M1 B2b). A `prepare` run builds the
 * unsigned application, measures the four pre-sign machine gates on it with the
 * owner's own privacy terms, and stops: it never signs, images, or contacts Apple.
 * Its output is an immutable manifest (what was built, from which commit and tree)
 * and the run's ledger. `--gates --prepared <folder>` reads both and holds the
 * four gates only when every check here passes; any failure refuses the ledger
 * altogether, so no gate can hold on evidence that does not match the checkout.
 *
 * Pure: it reads nothing and writes nothing. The caller reads the folder, the
 * repository and the ledger file, and passes them in.
 */

export const PREPARED_FORMAT = 'renaski-prepared-manifest/2';
/** The format before the LGPL source set was part of a preparation: read only to say why it is refused. */
const OLD_PREPARED_FORMAT = 'renaski-prepared-manifest/1';
const PREPARED_MODE = 'prepare' as const;
/** The machine gates a prepare run can measure. Every other gate needs a signature, Apple, or a person. */
export const PREPARED_GATE_IDS = ['build-integrity', 'native-closure', 'sbom-licenses', 'privacy-local'] as const;
/** Artifacts a prepare run may never name: each one comes after a signature. */
const UNSIGNED_ONLY: readonly Artifact[] = ['unsigned-app'];

const Hex = z.string().regex(/^[0-9a-f]{64}$/);
const Sha1 = z.string().regex(/^[0-9a-f]{40}$/);

export const PreparedManifestSchema = z
  .object({
    format: z.literal(PREPARED_FORMAT),
    commit: Sha1,
    tree: Sha1,
    arch: z.enum(['arm64', 'x64']),
    /** Where the unsigned application sits, relative to the prepared folder. Never absolute, never climbing out of it. */
    appPath: z
      .string()
      .min(1)
      .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'the app path must stay inside the prepared folder'),
    appSha256: Hex,
    payloadSha256: Hex,
    sbomSha256: Hex,
    identitySha256: Hex,
    iconSha256: Hex.nullable(),
    components: z.record(z.string().min(1), z.string().min(1)),
    /**
     * The LGPL corresponding source the release will publish beside the image (release/artifact-set.ts), verified
     * against the pins before the build: the pins' digest and every source file by name and SHA-256.
     */
    lgplSources: z
      .object({
        pinsSha256: Hex,
        files: z.array(z.object({ name: z.string().min(1), sha256: Hex }).strict()).min(1),
      })
      .strict(),
  })
  .strict();

export type PreparedManifest = z.infer<typeof PreparedManifestSchema>;

/** An attestation record with nothing in it: the prepare path decides no attestation, so it has none to read. */
export const NO_ATTESTATIONS: AttestationRecord = { format: ATTESTATIONS_FORMAT, attestations: [] };

export interface PreparedInput {
  manifest: PreparedManifest;
  ledger: Ledger;
  /** The checkout the gates are read against: the commit and its tree, as `git rev-parse` gives them now. */
  head: { commit: string; tree: string };
  /** The digest of the unsigned application on disk now, recomputed by the caller. */
  appOnDiskSha256: string;
  /** The machine gates, from `model.ts`; a parameter so tests can pass a smaller set. */
  gates?: readonly Gate[];
  /** The LGPL source set this checkout's pins call for: the pins' digest and each file by name and SHA-256. */
  lgplNow: { pinsSha256: string; files: readonly { name: string; sha256: string }[] };
}

/** Why a prepared manifest that does not parse is refused, in words a person can act on. */
export function preparedFormatProblem(raw: unknown): string | null {
  const format = raw && typeof raw === 'object' ? (raw as { format?: unknown }).format : undefined;
  if (format === OLD_PREPARED_FORMAT) return `the prepared folder is format ${OLD_PREPARED_FORMAT}, made before the LGPL source set was required: prepare again with --sources`;
  const parsed = PreparedManifestSchema.safeParse(raw);
  return parsed.success ? null : `the prepared manifest is not well formed (format ${PREPARED_FORMAT}): ${parsed.error.issues[0]?.message ?? 'refused'}`;
}

export interface PreparedEvidence {
  /** The ledger the gates may be read against, or null when any check failed: then no prepared gate holds. */
  usable: Ledger | null;
  problems: string[];
}

/**
 * Every reason the prepared evidence must not hold a gate. Empty only when the manifest matches the checkout and the
 * application on disk, the ledger is a clean prepare run against the owner's terms, and each prepared gate passes
 * on its own measured evidence.
 */
export function preparedProblems(input: PreparedInput): string[] {
  const { manifest, ledger, head } = input;
  const gates = input.gates ?? GATES;
  const problems: string[] = [];

  if (manifest.commit !== head.commit) problems.push(`the prepared build is commit ${manifest.commit.slice(0, 12)}, the checkout is ${head.commit.slice(0, 12)}`);
  if (manifest.tree !== head.tree) problems.push('the prepared build tree differs from the checkout tree');
  if (input.appOnDiskSha256 !== manifest.appSha256) problems.push('the unsigned application on disk is not the one the manifest records: it changed after it was prepared');
  // The LGPL source set: prepared against this checkout's pins, file for file.
  const lgpl = manifest.lgplSources;
  if (lgpl.pinsSha256 !== input.lgplNow.pinsSha256) problems.push('the prepared LGPL sources were checked against other pins than this checkout has: prepare again with --sources');
  const key = (fs: readonly { name: string; sha256: string }[]): string => fs.map((f) => `${f.name}=${f.sha256}`).sort().join('|');
  if (key(lgpl.files) !== key(input.lgplNow.files)) problems.push('the prepared LGPL source set is not the one this checkout\'s pins call for');

  if (ledger.mode !== PREPARED_MODE) problems.push(`the ledger is a ${ledger.mode} run, not a prepare run`);
  if (ledger.termSource !== 'personal') problems.push("the prepare run used synthetic terms: the gates need the owner's own privacy terms");
  if (ledger.commit !== manifest.commit) problems.push('the ledger names another commit than the manifest');
  problems.push(...ledgerProblems(ledger, gates));

  for (const e of ledger.entries) {
    if (e.identity !== undefined) problems.push(`entry ${e.seq} (${e.step}) signed the application: a prepare run never signs`);
    if (e.artifact !== undefined && !UNSIGNED_ONLY.includes(e.artifact)) problems.push(`entry ${e.seq} (${e.step}) is about the ${e.artifact}, which a prepare run never makes`);
  }

  // Each prepared gate must hold on its own: the attestation record is not consulted, because machine gates have none to read.
  const current = { 'unsigned-app': input.appOnDiskSha256 } as const;
  for (const id of PREPARED_GATE_IDS) {
    const gate = gates.find((g) => g.id === id);
    if (!gate) {
      problems.push(`${id} is not a gate`);
      continue;
    }
    const s = gateState(gate, { record: NO_ATTESTATIONS, ledger, current, strict: true });
    if (!s.passed) problems.push(`${id} does not hold on the prepared evidence: ${s.why ?? 'not passed'}`);
  }
  return problems;
}

/** The ledger the gates may read: the ledger itself when the prepared evidence is sound, else nothing. */
export function preparedEvidence(input: PreparedInput): PreparedEvidence {
  const problems = preparedProblems(input);
  return { usable: problems.length === 0 ? input.ledger : null, problems };
}

/** The digests a prepared gate is checked against: only the unsigned application, the one artifact a prepare run measures. */
export function preparedDigests(manifest: PreparedManifest): Partial<Record<Artifact, string>> {
  return { 'unsigned-app': manifest.appSha256 };
}
