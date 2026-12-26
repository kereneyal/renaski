import { z } from 'zod';
import { OpenSslPinsSchema } from './openssl-pins';

/*
 * The record of the licence texts of the native components (ADR 1064, P3-0b):
 * `third-party/licenses/index.json`. Pure: parsing and the questions the
 * inventory asks of it. A text is used for a component only when the record is
 * bound to what the package carries (an npm integrity hash for the Postgres
 * bundle, Electron's version for its parts), so a different build is never
 * described with another build's texts.
 */

const Entry = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  /** exact: the binary or its package says so. derived: worked out from facts they state. unresolved: not known. */
  resolution: z.enum(['exact', 'derived', 'unresolved']),
  versionEvidence: z.string().min(1),
  license: z.string().min(1),
  files: z.array(z.string().regex(/^[A-Za-z0-9._-]+$/)),
  fileSha256: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
  source: z.string().url(),
  sourceRef: z.string().min(1),
  fetched: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  correspondingSource: z.array(z.string().url()),
  /** For a component whose version is unresolved: the evidence that its licence text is the same in every release that could be it. */
  textStable: z.string().optional(),
});

const ThirdPartyIndexSchema = z.object({
  format: z.literal('renaski-third-party-texts/1'),
  bindings: z.object({
    postgresBundle: z.object({
      edbArchive: z.object({ name: z.string(), url: z.string().url(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
      compared: z.string(),
      dataDigest: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), files: z.number().int().positive(), what: z.string() }),
      /** The same digest after the build removed what cannot load (ADR 1064, P3-M1b): the package as shipped. Every file it lacks is a file of the package the build removed, listed in `removedFiles`. */
      prunedDataDigest: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), files: z.number().int().positive(), removedFiles: z.number().int().nonnegative(), why: z.string() }),
      /** The shipped digests of the two OpenSSL libraries (src/sbom/openssl-pins.ts); the inventory checks the package against them. */
      payloadLibraries: OpenSslPinsSchema.optional(),
      npmPackages: z.record(z.string(), z.string().startsWith('sha512-')),
      chain: z.string(),
      components: z.array(z.string()),
    }),
    electron: z.object({ version: z.string(), chromium: z.string(), components: z.array(z.string()) }),
    /**
     * The Prisma engines and what they link statically (the OpenSSL that openssl-src vendors). Bound by the engine
     * commit @prisma/engines-version names, which every engine binary also carries as text: the build re-signs the
     * engines, so their digests as shipped change with every signature, and the digests recorded here are the ones
     * Prisma published, for provenance. Optional, so a record from before it was kept still parses; without it the
     * embedded copy has no recorded licence text and the inventory stops the build.
     */
    prismaEngines: z
      .object({
        enginesVersion: z.string().regex(/^\d+\.\d+\.\d+-\d+\.[0-9a-f]{40}$/),
        prismaVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
        opensslSrc: z.object({ crate: z.string().min(1), version: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/), source: z.string().url() }),
        upstreamSha256: z.record(z.string().regex(/^[a-z0-9-]+\/[A-Za-z0-9._-]+$/), z.string().regex(/^[0-9a-f]{64}$/)),
        components: z.array(z.string()),
        evidence: z.string().min(10),
      })
      .optional(),
    /**
     * The Noto Sans Hebrew web font the dashboard ships (src/web/public/fonts/noto-sans-hebrew/): every file of its
     * folder by SHA-256, as the package carries it. Its licence text (the component `noto-sans-hebrew`) is used only
     * when the files the package carries are exactly these; any other font, a changed digest or a missing licence file
     * leaves it without a notice and stops the build. Optional, so a record from before it was kept still parses.
     */
    notoSansHebrew: z
      .object({
        component: z.string().min(1),
        folder: z.string().min(1),
        files: z.record(z.string().regex(/^[A-Za-z0-9._-]+$/), z.string().regex(/^[0-9a-f]{64}$/)),
        evidence: z.string().min(10),
      })
      .optional(),
  }),
  components: z.array(Entry),
});

export type ThirdPartyIndex = z.infer<typeof ThirdPartyIndexSchema>;
export type ThirdPartyEntry = z.infer<typeof Entry>;

export function parseThirdPartyIndex(text: string): ThirdPartyIndex {
  return ThirdPartyIndexSchema.parse(JSON.parse(text));
}

/** The prefix a licence file path carries when it is read from `third-party/licenses/` rather than from the package. */
export const THIRD_PARTY_PREFIX = '@third-party/licenses/';

/**
 * The licence record of a component. Two builds may ship one component at two versions (ICU 68.2 on macOS, 67.1 on
 * Windows): with a version, the record of that version, else the first record of the id.
 */
export function entryFor(index: ThirdPartyIndex, id: string, version?: string): ThirdPartyEntry | undefined {
  return (version === undefined ? undefined : index.components.find((c) => c.id === id && c.version === version)) ?? index.components.find((c) => c.id === id);
}

/** Whether the Postgres bundle in the package is the one the record describes: its npm package is listed and the digest of its data files is the recorded one, as the npm package has it or as the build ships it after removing what cannot load. */
export function postgresBundleBound(index: ThirdPartyIndex, packageName: string, version: string, digest: string): boolean {
  const b = index.bindings.postgresBundle;
  return `${packageName}@${version}` in b.npmPackages && (b.dataDigest.sha256 === digest || b.prunedDataDigest.sha256 === digest);
}

/** The engine commit an engines version names ("7.1.1-3.<40 hex>"). */
export function engineCommit(enginesVersion: string): string | null {
  return /\.([0-9a-f]{40})$/.exec(enginesVersion)?.[1] ?? null;
}

/** Whether the Prisma engines in the package are the ones the record describes: the same engines version, and every engine binary carries that commit. */
export function prismaEnginesBound(index: ThirdPartyIndex, enginesVersion: string | null, binariesCarryCommit: boolean): boolean {
  const b = index.bindings.prismaEngines;
  return Boolean(b && enginesVersion && b.enginesVersion === enginesVersion && binariesCarryCommit);
}

export function electronBound(index: ThirdPartyIndex, electronVersion: string): boolean {
  return index.bindings.electron.version === electronVersion;
}

/**
 * Why the Noto Sans Hebrew files the package carries (file name → SHA-256) are not the ones the record binds, or an
 * empty list when they are: no binding or no licence record, a recorded file missing, one whose digest differs, or a
 * file the record does not name.
 */
export function notoSansHebrewProblems(index: ThirdPartyIndex, shipped: Readonly<Record<string, string>>): string[] {
  const b = index.bindings.notoSansHebrew;
  if (!b) return ['third-party/licenses/index.json binds no Noto Sans Hebrew files'];
  const problems: string[] = [];
  if (!entryFor(index, b.component)) problems.push(`third-party/licenses/index.json has no licence record "${b.component}"`);
  for (const [name, digest] of Object.entries(b.files)) {
    const have = shipped[name];
    if (have === undefined) problems.push(`${name} is missing from ${b.folder}`);
    else if (have !== digest) problems.push(`${name} is not the recorded file (sha256 ${have.slice(0, 12)}…, recorded ${digest.slice(0, 12)}…)`);
  }
  for (const name of Object.keys(shipped)) if (!(name in b.files)) problems.push(`${name} in ${b.folder} is not in the record`);
  return problems.sort();
}
