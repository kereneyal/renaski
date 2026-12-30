import { createHash } from 'node:crypto';
import { z } from 'zod';
import { architectureProblems, requiredMachO, sliceFor, type ReadFile } from '../packaging/architecture';
import type { LgplSources } from '../sbom/lgpl-sources';
import { append, ledgerHash, ledgerProblems, newLedger, type Ledger, type RunMode } from './ledger';

/*
 * The release artifact set (ADR 1064, legal-lgpl evidence). Pure. A Renaski release is ONE set: the disk image of
 * every architecture, the notices and the SBOM each image carries, and the corresponding source of the LGPL libraries
 * (the FFmpeg archive `lgpl:sources` writes, GNU libiconv's tarball and its upstream signature, and the manifest of
 * that run), bound together by one release manifest. The manifest's digest is the last entry of a publication ledger,
 * whose other entries are each image (with the hash of the run ledger that approved it) and each source archive.
 *
 * Nothing here uploads or publishes. `artifactSetProblems` is what a future publication must pass first, and
 * draft-publication.ts is how it would publish: a draft, every file checked remotely, then publish. A set that is
 * not complete and exact can never reach that step, so a disk image cannot go out without its sources.
 *
 * An image may be the notarized, stapled copy of the one its run measured (`appleAccepted`), and only on Apple's
 * acceptance of exactly that image (`appleAcceptanceProblems`): the set then publishes the stapled image, never the unstapled one.
 */

export const RELEASE_ARCHES = ['arm64', 'x64'] as const;
export type ReleaseArch = (typeof RELEASE_ARCHES)[number];

const RELEASE_MANIFEST_FORMAT = 'renaski-release-manifest/1';
/** The names of the records of a release: the release manifest, the publication ledger, the checksums, and the `lgpl:sources` manifest. Each carries the version, as every public file does. */
export interface RecordNames {
  manifest: string;
  ledger: string;
  sums: string;
  lgplManifest: string;
}
export const recordNames = (version: string): RecordNames => ({
  manifest: `Renaski-${version}-release-manifest.json`,
  ledger: `Renaski-${version}-publication-ledger.json`,
  sums: `Renaski-${version}-SHA256SUMS`,
  lgplManifest: `Renaski-${version}-lgpl-sources-manifest.json`,
});
const LGPL_LICENCE = 'LGPL-2.1-or-later';

/** A public file name: one path segment, no hidden file, nothing a shell or a URL would read twice. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const Hex40 = z.string().regex(/^[0-9a-f]{40}$/);
const MODES = ['dry-run', 'engineering', 'prepare', 'release'] as const satisfies readonly RunMode[];

export const ROLES = ['dmg', 'notices', 'sbom', 'lgpl-source', 'upstream-signature', 'lgpl-sources-manifest'] as const;
export type ArtifactRole = (typeof ROLES)[number];

const ArtifactSchema = z
  .object({
    name: z.string().regex(SAFE_NAME),
    role: z.enum(ROLES),
    arch: z.enum(['arm64', 'x64', 'shared']),
    version: z.string().min(1),
    bytes: z.number().int().positive(),
    sha256: Hex64,
    licence: z.string().min(1).nullable(),
    upstream: z.string().url().nullable(),
    /** `release` for what stands for the whole release, `dmg:<name>` for what describes one image. */
    relation: z.string().regex(/^(release|dmg:[A-Za-z0-9][A-Za-z0-9._-]*)$/),
  })
  .strict();
export type ReleaseArtifact = z.infer<typeof ArtifactSchema>;

const ArchRunSchema = z
  .object({
    arch: z.enum(RELEASE_ARCHES),
    dmg: z.string().regex(SAFE_NAME),
    dmgSha256: Hex64,
    /** The hash of the run ledger that made this image (its last entry): the image is the one that run approved. */
    ledgerHash: Hex64,
    ledgerMode: z.enum(MODES),
    /**
     * Present when the image is the notarized, stapled copy of the image the run measured (Apple's steps run outside the
     * pipeline): the signed image it was stapled from, that image's code-directory hash (stapling leaves it unchanged),
     * Apple's submission id and the digest of Apple's acceptance log for it.
     */
    appleAccepted: z
      .object({ signedDmgSha256: Hex64, codeDirectoryHash: z.string().regex(/^[0-9a-f]{40,64}$/), submission: z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/), logSha256: Hex64 })
      .strict()
      .optional(),
  })
  .strict();

const ReleaseManifestSchema = z
  .object({
    format: z.literal(RELEASE_MANIFEST_FORMAT),
    mode: z.enum(MODES),
    commit: Hex40,
    tree: Hex40,
    version: z.string().min(1),
    components: z.object({ electron: z.string().min(1), chromium: z.string().min(1), ffmpeg: z.string().min(1), libiconv: z.string().min(1) }).strict(),
    /** SHA-256 of third-party/lgpl-sources.json at `commit`: the pins every source archive was held to. */
    lgplPinsSha256: Hex64,
    arches: z.array(ArchRunSchema),
    artifacts: z.array(ArtifactSchema),
  })
  .strict();
export type ReleaseManifest = z.infer<typeof ReleaseManifestSchema>;

/** What the checkout says the release is: the facts a set is held to. */
export interface CheckoutFacts {
  commit: string;
  tree: string;
  version: string;
  electron: string;
  chromium: string;
  lgplPinsSha256: string;
}

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** JSON with every object's keys sorted: the bytes a digest is taken over do not depend on how the object was built. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export const manifestDigest = (m: ReleaseManifest): string => sha256(canonicalJson(m));

// --- the names and what each must be ----------------------------------------------------------------------------

export const dmgName = (version: string, arch: ReleaseArch): string => `Renaski-${version}-${arch}.dmg`;
export const noticesName = (version: string, arch: ReleaseArch): string => `Renaski-${version}-${arch}-THIRD_PARTY_NOTICES.txt`;
export const sbomName = (version: string, arch: ReleaseArch): string => `Renaski-${version}-${arch}.cdx.json`;
const basename = (url: string): string => new URL(url).pathname.split('/').pop()!;

/** One file the release must carry, and what is pinned about it ahead of time. */
export interface ExpectedArtifact {
  name: string;
  role: ArtifactRole;
  arch: ReleaseArch | 'shared';
  version: string;
  licence: string | null;
  upstream: string | null;
  relation: string;
  pinned?: { sha256: string; bytes?: number };
}

/** The LGPL source files, shared by every architecture: the same source builds both. */
export function expectedSources(pins: LgplSources, version: string): ExpectedArtifact[] {
  const a = pins.ffmpeg.sourceArchive;
  const i = pins.libiconv;
  return [
    { name: a.file, role: 'lgpl-source', arch: 'shared', version: pins.ffmpeg.version, licence: LGPL_LICENCE, upstream: `${pins.ffmpeg.repository}/+/${pins.ffmpeg.commit}`, relation: 'release', pinned: { sha256: a.sha256, bytes: a.bytes } },
    { name: basename(i.url), role: 'lgpl-source', arch: 'shared', version: i.version, licence: LGPL_LICENCE, upstream: i.url, relation: 'release', pinned: { sha256: i.sha256, bytes: i.bytes } },
    { name: basename(i.signatureUrl), role: 'upstream-signature', arch: 'shared', version: i.version, licence: null, upstream: i.signatureUrl, relation: 'release', pinned: { sha256: i.signatureSha256 } },
    { name: recordNames(version).lgplManifest, role: 'lgpl-sources-manifest', arch: 'shared', version: pins.ffmpeg.version, licence: null, upstream: null, relation: 'release' },
  ];
}

/** Every file of the release: the sources once, and per architecture the image with its notices and SBOM. */
export function expectedArtifacts(pins: LgplSources, version: string): ExpectedArtifact[] {
  const perArch = RELEASE_ARCHES.flatMap((arch): ExpectedArtifact[] => {
    const dmg = dmgName(version, arch);
    return [
      { name: dmg, role: 'dmg', arch, version, licence: null, upstream: null, relation: 'release' },
      { name: noticesName(version, arch), role: 'notices', arch, version, licence: null, upstream: null, relation: `dmg:${dmg}` },
      { name: sbomName(version, arch), role: 'sbom', arch, version, licence: null, upstream: null, relation: `dmg:${dmg}` },
    ];
  });
  return [...expectedSources(pins, version), ...perArch];
}

/** The `lgpl:sources` manifest must describe exactly the pinned archives. */
export function lgplManifestProblems(text: string, pins: LgplSources): string[] {
  let m: { format?: unknown; archives?: { file?: unknown; sha256?: unknown; bytes?: unknown; tarSha256?: unknown }[] };
  try {
    m = JSON.parse(text) as typeof m;
  } catch {
    return ['the lgpl:sources manifest is not JSON'];
  }
  const out: string[] = [];
  if (m.format !== 'renaski-lgpl-sources-manifest/1') out.push('the lgpl:sources manifest has another format');
  const want = expectedSources(pins, '0').filter((e) => e.pinned);
  const got = Array.isArray(m.archives) ? m.archives : [];
  if (got.length !== want.length) out.push(`the lgpl:sources manifest lists ${got.length} archives, the pins ${want.length}`);
  for (const w of want) {
    const g = got.find((x) => x.file === w.name);
    if (!g) out.push(`the lgpl:sources manifest does not list ${w.name}`);
    else if (g.sha256 !== w.pinned!.sha256 || (w.pinned!.bytes !== undefined && g.bytes !== w.pinned!.bytes)) out.push(`the lgpl:sources manifest describes another ${w.name}`);
  }
  const ff = got.find((x) => x.file === pins.ffmpeg.sourceArchive.file);
  if (ff && ff.tarSha256 !== pins.ffmpeg.sourceArchive.tarSha256) out.push('the lgpl:sources manifest names another FFmpeg tar');
  return out;
}

/**
 * Why a release image is not native to the architecture it is published as (macOS 28 ends Rosetta for general Intel
 * apps): every Mach-O file in its Renaski.app, as `readTreeMachO` read it from the mounted image, must carry that CPU's
 * slice, and the executable the user starts must carry that slice alone. An image whose app could not be read fails.
 */
export function nativeArchProblems(arch: ReleaseArch, files: readonly ReadFile[] | undefined): string[] {
  if (!files) return [`the ${arch} image's app could not be read, so it is not shown to be native ${sliceFor(arch)}`];
  const [executable] = requiredMachO('Renaski');
  const out = architectureProblems(files, arch, requiredMachO('Renaski')).map((p) => `the ${arch} image is not native ${sliceFor(arch)}: ${p}`);
  const exe = files.find((f) => f.path === executable)?.slices;
  if (exe && exe.includes(sliceFor(arch)) && exe.length !== 1) out.push(`the ${arch} image's executable carries ${exe.join(', ')}, not ${sliceFor(arch)} alone`);
  return out;
}

// --- building the manifest and the publication ledger -------------------------------------------------------------

export interface StagedFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface ArchRun {
  arch: ReleaseArch;
  /** The run ledger that made the image (release, or engineering for a rehearsal). */
  ledger: Ledger;
  /** When the staged image is the stapled copy of the measured one: the acceptance it was staged on. */
  appleAccepted?: AppleAcceptedRecord;
}

export type AppleAcceptedRecord = NonNullable<z.infer<typeof ArchRunSchema>['appleAccepted']>;

/**
 * What was read about a stapled image and the signed image it claims to come from (desktop-release.ts reads it: the
 * code-directory hash of each image, `stapler validate`, Gatekeeper, and Apple's notarization log for the submission).
 */
export interface AppleAcceptanceFacts {
  stapledSha256: string;
  signedSha256: string;
  stapledCodeDirectoryHash: string | null;
  signedCodeDirectoryHash: string | null;
  /**
   * Where the signed image's facts come from. `file` (the default): the signed image itself, read from the run folder.
   * `apple-log`: that file was stapled in place and is gone, so its digest is the one the run ledger measured and its
   * code directory the one Apple's log lists for the file it judged; the stapled app's code directory must then also
   * be the one Apple's log lists for the app, of this architecture.
   */
  signedFrom?: 'file' | 'apple-log';
  /** The code-directory hash of `Renaski.app` inside the stapled image (read in `apple-log` mode). */
  stapledAppCodeDirectoryHash?: string | null;
  /**
   * Apple's log for the submission (`notarytool log`): its job id, status, the digest of the file it judged, its issues;
   * and, from its ticket contents, the name it was submitted under, that file's code directory, and the app's
   * architecture and code directory (each null when the log does not list it).
   */
  log: {
    jobId: string;
    status: string;
    sha256: string;
    issues: number;
    archiveFilename?: string | null;
    dmgCodeDirectoryHash?: string | null;
    appArch?: string | null;
    appCodeDirectoryHash?: string | null;
  } | null;
  logSha256: string;
  stapleValidates: boolean;
  /** Gatekeeper accepted the stapled image as "Notarized Developer ID". */
  gatekeeperNotarized: boolean;
}

/**
 * Every reason a stapled image does not stand for the image its run measured. Empty only when Apple accepted exactly
 * the measured signed image, the stapled image has that image's code directory (so the same contents and signature,
 * with the ticket added), its staple validates and Gatekeeper accepts it as notarized.
 */
export function appleAcceptanceProblems(arch: ReleaseArch, f: AppleAcceptanceFacts, measured: string | undefined, expectedName?: string): string[] {
  const out: string[] = [];
  const byLog = f.signedFrom === 'apple-log';
  if (f.signedSha256 !== measured) out.push(`the ${arch} image Apple accepted is not the one its run ledger measured`);
  if (!f.log) out.push(`the ${arch} acceptance log could not be read`);
  else {
    if (f.log.status !== 'Accepted') out.push(`Apple's log for the ${arch} image says ${JSON.stringify(f.log.status)}, not Accepted`);
    if (f.log.sha256 !== f.signedSha256) out.push(`the ${arch} acceptance log is for another file than the signed image`);
    if (f.log.issues > 0) out.push(`Apple's log for the ${arch} image lists ${f.log.issues} issue(s)`);
    // The name and the architecture Apple saw: a log of the other architecture never stands for this one.
    if (expectedName && (byLog || f.log.archiveFilename != null) && f.log.archiveFilename !== expectedName) out.push(`Apple's log for the ${arch} image is of ${JSON.stringify(f.log.archiveFilename ?? null)}, not ${expectedName}`);
    if ((byLog || f.log.appArch != null) && f.log.appArch !== MACHO_ARCH[arch]) out.push(`Apple's log for the ${arch} image lists the app as ${JSON.stringify(f.log.appArch ?? null)}, not ${MACHO_ARCH[arch]}`);
    if (byLog && (!f.log.appCodeDirectoryHash || f.log.appCodeDirectoryHash !== f.stapledAppCodeDirectoryHash)) out.push(`the ${arch} stapled image's app is not the app Apple's log lists (its code directory differs)`);
  }
  if (!f.signedCodeDirectoryHash || !f.stapledCodeDirectoryHash || f.signedCodeDirectoryHash !== f.stapledCodeDirectoryHash) out.push(`the ${arch} stapled image is not the signed image with a ticket added (its code directory differs)`);
  if (f.stapledSha256 === f.signedSha256) out.push(`the ${arch} image given as stapled is the signed image itself, with no ticket`);
  if (!f.stapleValidates) out.push(`the ${arch} image's staple does not validate`);
  if (!f.gatekeeperNotarized) out.push(`Gatekeeper does not accept the ${arch} image as notarized`);
  return out;
}

/**
 * Apple's notarization log (`notarytool log <id>`) read into what the acceptance check needs, or null when it is not one.
 * The submitted file's code directory is the ticket entry whose path is the submitted name itself; the app's is the one
 * for `<name>/Renaski.app`, which must name exactly one architecture. Nothing is taken from a name alone: every value is
 * compared again by appleAcceptanceProblems.
 */
export function parseAcceptanceLog(bytes: Buffer): AppleAcceptanceFacts['log'] {
  let j: { jobId?: unknown; status?: unknown; sha256?: unknown; issues?: unknown; archiveFilename?: unknown; ticketContents?: unknown };
  try {
    j = JSON.parse(bytes.toString('utf8')) as typeof j;
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || typeof j.jobId !== 'string' || typeof j.status !== 'string' || typeof j.sha256 !== 'string') return null;
  const name = typeof j.archiveFilename === 'string' ? j.archiveFilename : null;
  const tickets = Array.isArray(j.ticketContents) ? (j.ticketContents as unknown[]).filter((t): t is { path: string; cdhash?: unknown; arch?: unknown } => !!t && typeof t === 'object' && typeof (t as { path?: unknown }).path === 'string') : [];
  const cd = (t: { cdhash?: unknown } | undefined): string | null => (t && typeof t.cdhash === 'string' && /^[0-9a-f]{40,64}$/.test(t.cdhash) ? t.cdhash : null);
  const dmg = name ? tickets.filter((t) => t.path === name) : [];
  const apps = name ? tickets.filter((t) => t.path === `${name}/Renaski.app`) : [];
  const appArchs = [...new Set(apps.map((t) => (typeof t.arch === 'string' ? t.arch : null)))];
  return {
    jobId: j.jobId,
    status: j.status,
    sha256: j.sha256,
    issues: Array.isArray(j.issues) ? j.issues.length : 0,
    archiveFilename: name,
    dmgCodeDirectoryHash: dmg.length === 1 ? cd(dmg[0]) : null,
    appArch: apps.length === 1 && appArchs.length === 1 ? appArchs[0]! : null,
    appCodeDirectoryHash: apps.length === 1 ? cd(apps[0]) : null,
  };
}

/** The architecture name Apple's log and `lipo` give each release architecture. */
const MACHO_ARCH: Record<ReleaseArch, string> = { arm64: 'arm64', x64: 'x86_64' };

export const appleAcceptedRecord = (f: AppleAcceptanceFacts): AppleAcceptedRecord => ({ signedDmgSha256: f.signedSha256, codeDirectoryHash: f.signedCodeDirectoryHash ?? '', submission: f.log?.jobId ?? '', logSha256: f.logSha256 });

/** The manifest of a staged set: each expected file with what was measured on disk. A file that was not staged is left out, and the check says so. */
export function buildManifest(input: { checkout: CheckoutFacts; pins: LgplSources; mode: RunMode; staged: readonly StagedFile[]; runs: readonly ArchRun[] }): ReleaseManifest {
  const { checkout, pins } = input;
  const artifacts = expectedArtifacts(pins, checkout.version).flatMap((e): ReleaseArtifact[] => {
    const s = input.staged.find((f) => f.name === e.name);
    return s ? [{ name: e.name, role: e.role, arch: e.arch, version: e.version, bytes: s.bytes, sha256: s.sha256, licence: e.licence, upstream: e.upstream, relation: e.relation }] : [];
  });
  return ReleaseManifestSchema.parse({
    format: RELEASE_MANIFEST_FORMAT,
    mode: input.mode,
    commit: checkout.commit,
    tree: checkout.tree,
    version: checkout.version,
    components: { electron: checkout.electron, chromium: checkout.chromium, ffmpeg: pins.ffmpeg.version, libiconv: pins.libiconv.version },
    lgplPinsSha256: checkout.lgplPinsSha256,
    arches: input.runs.map((r) => {
      const dmg = artifacts.find((a) => a.role === 'dmg' && a.arch === r.arch);
      return { arch: r.arch, dmg: dmg?.name ?? dmgName(checkout.version, r.arch), dmgSha256: dmg?.sha256 ?? '0'.repeat(64), ledgerHash: ledgerHash(r.ledger), ledgerMode: r.ledger.mode, ...(r.appleAccepted && { appleAccepted: r.appleAccepted }) };
    }),
    artifacts,
  });
}

/** The publication ledger: each image with the run that approved it, each source archive, and last the manifest itself. */
export function buildPublicationLedger(m: ReleaseManifest, at: string): Ledger {
  let l = newLedger({ mode: m.mode, commit: m.commit, termSource: m.mode === 'release' ? 'personal' : 'synthetic' });
  for (const r of m.arches) l = append(l, { at, step: 'arch-image', sha256: r.dmgSha256, ok: true, detail: `${r.arch} ${r.dmg}, approved by run ledger ${r.ledgerHash}${r.appleAccepted ? `; notarized and stapled from ${r.appleAccepted.signedDmgSha256}, Apple submission ${r.appleAccepted.submission}` : ''}` });
  for (const a of m.artifacts.filter((x) => x.arch === 'shared')) l = append(l, { at, step: 'lgpl-source', sha256: a.sha256, ok: true, detail: a.name });
  return append(l, { at, step: 'artifact-set', sha256: manifestDigest(m), ok: true, detail: recordNames(m.version).manifest });
}

/** SHA256SUMS of the set: every published file and the manifest and ledger, in the sha256sum format, sorted by name. */
export function setSums(files: readonly StagedFile[]): string {
  return [...files].sort((a, b) => (a.name < b.name ? -1 : 1)).map((f) => `${f.sha256}  ${f.name}`).join('\n') + '\n';
}

// --- the check ------------------------------------------------------------------------------------------------

/** A file in the candidate folder, as lstat saw it: links, folders and devices are never followed. */
export interface CandidateFile {
  name: string;
  kind: 'file' | 'symlink' | 'dir' | 'other';
  bytes: number;
  /** Only for a regular file. */
  sha256?: string;
}

export interface SetInput {
  manifestText: string;
  ledgerText: string;
  sumsText: string;
  listing: readonly CandidateFile[];
  pins: LgplSources;
  checkout: CheckoutFacts;
  /** The run ledgers the images came from, per architecture. */
  runs: Partial<Record<ReleaseArch, Ledger>>;
  /** The notices text of each architecture as staged (read back from the image when it was staged). */
  notices: Partial<Record<ReleaseArch, string>>;
  lgplManifestText: string | undefined;
  /** Every file of each image's Renaski.app with the Mach-O slices it carries, read from the mounted image (desktop-release.ts). */
  architecture: Partial<Record<ReleaseArch, ReadFile[]>>;
  /** For each image the manifest says is stapled: what was read about it and its signed image (desktop-release.ts). */
  acceptance?: Partial<Record<ReleaseArch, AppleAcceptanceFacts>>;
}

export interface SetVerdict {
  /** Why the set is not complete and exact. Empty only when every file is the one the manifest names. */
  problems: string[];
  /** Why a complete set still may not be published: a rehearsal, or a run that was not a release approval. */
  notPublishable: string[];
  manifest?: ReleaseManifest;
  manifestSha256?: string;
}

/** The image digest a run ledger stands behind: the last image it measured (notarized in a release, signed in a rehearsal). */
export function imageOf(ledger: Ledger): string | undefined {
  return [...ledger.entries].reverse().find((e) => (e.artifact === 'notarized-dmg' || e.artifact === 'signed-dmg') && e.ok && e.sha256)?.sha256;
}

export function artifactSetProblems(input: SetInput): SetVerdict {
  const problems: string[] = [];
  const notPublishable: string[] = [];
  const R = recordNames(input.checkout.version);
  const META = [R.manifest, R.ledger, R.sums];

  // The folder: regular files only, names that are safe, nothing that is not in the set.
  const lower = new Map<string, string>();
  for (const f of input.listing) {
    if (!SAFE_NAME.test(f.name)) problems.push(`${JSON.stringify(f.name)} is not a name a release file may have`);
    if (f.kind !== 'file') problems.push(`${f.name} is a ${f.kind}, not a regular file`);
    const k = f.name.toLowerCase();
    if (lower.has(k)) problems.push(`${f.name} and ${lower.get(k)} are the same name to a case-insensitive disk`);
    lower.set(k, f.name);
  }
  const file = (name: string): CandidateFile | undefined => input.listing.find((f) => f.name === name && f.kind === 'file');
  const digestOf = (name: string): string | undefined => file(name)?.sha256;
  for (const m of META) if (!file(m)) problems.push(`${m} is missing`);

  let m: ReleaseManifest;
  try {
    m = ReleaseManifestSchema.parse(JSON.parse(input.manifestText));
  } catch (err) {
    problems.push(`${R.manifest} is not a release manifest (${RELEASE_MANIFEST_FORMAT}): ${err instanceof z.ZodError ? (err.issues[0]?.message ?? 'refused') : 'not JSON'}`);
    return { problems, notPublishable };
  }
  const digest = manifestDigest(m);
  if (digestOf(R.manifest) !== undefined && digestOf(R.manifest) !== sha256(input.manifestText)) problems.push(`${R.manifest} on disk is not the text that was checked`);

  // The checkout the set claims to be.
  const c = input.checkout;
  if (m.commit !== c.commit) problems.push(`the set is of commit ${m.commit.slice(0, 12)}, the checkout is ${c.commit.slice(0, 12)}`);
  if (m.tree !== c.tree) problems.push('the set is of another tree than the checkout');
  if (m.version !== c.version) problems.push(`the set is version ${m.version}, the checkout ${c.version}`);
  if (m.components.electron !== c.electron) problems.push(`the set is for Electron ${m.components.electron}, the checkout pins ${c.electron}`);
  if (m.components.chromium !== c.chromium) problems.push(`the set names Chromium ${m.components.chromium}, the checkout ${c.chromium}`);
  if (m.components.ffmpeg !== input.pins.ffmpeg.version) problems.push(`the set names FFmpeg ${m.components.ffmpeg}, the pins ${input.pins.ffmpeg.version}`);
  if (m.components.libiconv !== input.pins.libiconv.version) problems.push(`the set names libiconv ${m.components.libiconv}, the pins ${input.pins.libiconv.version}`);
  if (input.pins.ffmpeg.electron.version !== c.electron) problems.push(`the LGPL pins are for Electron ${input.pins.ffmpeg.electron.version}, the checkout pins ${c.electron}`);
  if (m.lgplPinsSha256 !== c.lgplPinsSha256) problems.push('the sources were held to other LGPL pins than this checkout has (another commit\'s sources)');

  // Every expected file, once, as the manifest says and as the disk has it.
  const expected = expectedArtifacts(input.pins, c.version);
  const names = m.artifacts.map((a) => a.name);
  for (const n of new Set(names.filter((n, i) => names.indexOf(n) !== i))) problems.push(`${n} is listed more than once`);
  for (const e of expected) {
    const a = m.artifacts.find((x) => x.name === e.name);
    if (!a) {
      problems.push(`${e.name} (${e.role}, ${e.arch}) is missing from the set`);
      continue;
    }
    if (a.role !== e.role || a.arch !== e.arch || a.relation !== e.relation || a.version !== e.version || a.licence !== e.licence || a.upstream !== e.upstream) problems.push(`${e.name} is described as something else than the release needs`);
    if (e.pinned && (a.sha256 !== e.pinned.sha256 || (e.pinned.bytes !== undefined && a.bytes !== e.pinned.bytes))) problems.push(`${e.name} is not the pinned archive`);
    const f = file(e.name);
    if (!f) problems.push(`${e.name} is in the manifest but not in the folder`);
    else if (f.bytes !== a.bytes || f.sha256 !== a.sha256) problems.push(`${e.name} on disk is not the file the manifest names`);
  }
  for (const a of m.artifacts) if (!expected.some((e) => e.name === a.name)) problems.push(`${a.name} is not a file the release carries`);
  for (const f of input.listing) if (!expected.some((e) => e.name === f.name) && !META.includes(f.name)) problems.push(`${f.name} is in the folder and in no manifest`);
  for (const a of m.artifacts.filter((x) => x.role === 'lgpl-source' || x.role === 'upstream-signature')) if (!a.upstream) problems.push(`${a.name} has no source address`);

  if (input.lgplManifestText === undefined) problems.push(`${R.lgplManifest} could not be read`);
  else problems.push(...lgplManifestProblems(input.lgplManifestText, input.pins));

  // The images and the runs that made them: both architectures, each image the one its run approved.
  for (const arch of RELEASE_ARCHES) {
    const r = m.arches.find((x) => x.arch === arch);
    const img = m.artifacts.find((a) => a.role === 'dmg' && a.arch === arch);
    if (!r) {
      problems.push(`the set has no ${arch} run: a release needs both architectures`);
      continue;
    }
    if (img && (r.dmg !== img.name || r.dmgSha256 !== img.sha256)) problems.push(`the ${arch} run names another image than the set carries`);
    const run = input.runs[arch];
    if (!run) problems.push(`the ${arch} run ledger was not given, so its image cannot be checked`);
    else {
      const lp = ledgerProblems(run);
      if (lp.length > 0) problems.push(`the ${arch} run ledger does not hold: ${lp[0]}`);
      if (run.commit !== m.commit) problems.push(`the ${arch} image was built from commit ${run.commit.slice(0, 12)}, the set is of ${m.commit.slice(0, 12)}`);
      if (ledgerHash(run) !== r.ledgerHash || run.mode !== r.ledgerMode) problems.push(`the ${arch} run ledger is not the one the set was sealed with`);
      if (r.appleAccepted) {
        // A stapled image is not the bytes the run measured: it stands for them only on Apple's acceptance of exactly those bytes.
        const f = input.acceptance?.[arch];
        if (!f) problems.push(`the ${arch} image is a stapled image, but its acceptance was not checked (give --accepted-image and --acceptance-log)`);
        else {
          problems.push(...appleAcceptanceProblems(arch, f, imageOf(run), dmgName(m.version, arch)));
          if (f.stapledSha256 !== r.dmgSha256) problems.push(`the ${arch} stapled image checked is not the one the set carries`);
          const want = appleAcceptedRecord(f);
          if (want.signedDmgSha256 !== r.appleAccepted.signedDmgSha256 || want.codeDirectoryHash !== r.appleAccepted.codeDirectoryHash || want.submission !== r.appleAccepted.submission || want.logSha256 !== r.appleAccepted.logSha256) problems.push(`the ${arch} acceptance is not the one the set was sealed with`);
        }
      } else if (imageOf(run) !== r.dmgSha256) problems.push(`the ${arch} image is not the one its run ledger measured`);
      if (run.mode !== 'release') notPublishable.push(`the ${arch} image comes from a run in ${run.mode} mode, not a release`);
      else if (!run.entries.some((e) => e.step === 'authorize' && e.ok)) notPublishable.push(`the ${arch} release run did not authorize its image`);
    }
    // Each image native to its own CPU, never one that only Rosetta can run.
    if (img) problems.push(...nativeArchProblems(arch, input.architecture[arch]));
    const text = input.notices[arch];
    if (text === undefined) problems.push(`the ${arch} notices could not be read`);
    else {
      if (!text.includes('LGPL LIBRARIES AND THEIR SOURCE') || !text.includes('REPLACING AN LGPL LIBRARY')) problems.push(`the ${arch} notices do not carry the LGPL section and the replacement steps`);
      if (!text.includes(input.pins.libiconv.url)) problems.push(`the ${arch} notices do not offer ${input.pins.libiconv.url}`);
      if (!text.includes(`Electron ${c.electron}`)) problems.push(`the ${arch} notices are not for Electron ${c.electron}`);
    }
  }
  const images = RELEASE_ARCHES.map((arch) => m.artifacts.find((a) => a.role === 'dmg' && a.arch === arch));
  if (images[0] && images[1] && images[0].sha256 === images[1].sha256) problems.push('the arm64 and x64 images are the same file: a release needs one native image per architecture');
  for (const r of m.arches) if (!(RELEASE_ARCHES as readonly string[]).includes(r.arch) || m.arches.filter((x) => x.arch === r.arch).length > 1) problems.push(`the ${r.arch} run is listed more than once`);

  // The publication ledger: intact, of this commit, and ending with this manifest's digest.
  let ledger: Ledger | undefined;
  try {
    ledger = JSON.parse(input.ledgerText) as Ledger;
  } catch {
    problems.push(`${R.ledger} is not JSON`);
  }
  if (ledger) {
    const lp = ledgerProblems(ledger);
    if (lp.length > 0) problems.push(`${R.ledger} does not hold: ${lp[0]}`);
    if (ledger.commit !== m.commit || ledger.mode !== m.mode) problems.push(`${R.ledger} is of another run than the manifest`);
    const last = ledger.entries.at(-1);
    if (!last || last.step !== 'artifact-set' || last.sha256 !== digest) problems.push(`${R.ledger} does not end with this manifest (it was edited after sealing, or the manifest was)`);
    for (const r of m.arches) if (!ledger.entries.some((e) => e.step === 'arch-image' && e.sha256 === r.dmgSha256 && e.detail.includes(r.ledgerHash))) problems.push(`${R.ledger} does not record the ${r.arch} image`);
    for (const a of m.artifacts.filter((x) => x.arch === 'shared')) if (!ledger.entries.some((e) => e.step === 'lgpl-source' && e.sha256 === a.sha256 && e.detail === a.name)) problems.push(`${R.ledger} does not record ${a.name}`);
  }

  // SHA256SUMS: every file of the set and the two records, exactly.
  const want = setSums([...m.artifacts.map((a) => ({ name: a.name, bytes: a.bytes, sha256: a.sha256 })), ...[R.manifest, R.ledger].flatMap((n) => (file(n)?.sha256 ? [{ name: n, bytes: file(n)!.bytes, sha256: file(n)!.sha256! }] : []))]);
  if (input.sumsText !== want) problems.push(`${R.sums} does not list exactly the files of the set`);
  if (digestOf(R.sums) !== undefined && digestOf(R.sums) !== sha256(input.sumsText)) problems.push(`${R.sums} on disk is not the text that was checked`);
  if (digestOf(R.ledger) !== undefined && digestOf(R.ledger) !== sha256(input.ledgerText)) problems.push(`${R.ledger} on disk is not the text that was checked`);

  if (m.mode !== 'release') notPublishable.push(`the set was sealed in ${m.mode} mode, not as a release`);
  return { problems, notPublishable, manifest: m, manifestSha256: digest };
}

/** The files a publication uploads, in order: the sources and the per-architecture files first, the records last. */
export function publicationFiles(m: ReleaseManifest, listing: readonly CandidateFile[]): StagedFile[] {
  const R = recordNames(m.version);
  const rec = (n: string): StagedFile[] => {
    const f = listing.find((x) => x.name === n && x.kind === 'file' && x.sha256);
    return f ? [{ name: n, bytes: f.bytes, sha256: f.sha256! }] : [];
  };
  return [...m.artifacts.map((a) => ({ name: a.name, bytes: a.bytes, sha256: a.sha256 })), ...rec(R.ledger), ...rec(R.manifest), ...rec(R.sums)];
}
