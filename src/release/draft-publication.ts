import type { StagedFile } from './artifact-set';

/*
 * How a release would be published (ADR 1064, legal-lgpl evidence). Pure: the host is an interface, and the only
 * implementations in this repository are the fakes the tests use. No uploader that reaches a network exists, and the
 * command line refuses every upload and publish flag (src/signing/live-refusal.ts, exit 3).
 *
 * A host's release API is not a transaction: every file is its own request. Atomic here means:
 *   1. every file goes to a DRAFT, which the public cannot see;
 *   2. the draft is read back, and every name, size and SHA-256 is compared with the verified set;
 *   3. publish is asked only when the draft holds exactly the set: nothing missing, nothing different, nothing extra;
 *   4. a failure at any step leaves the draft as it is, unpublished: an image never goes out without its sources;
 *   5. a retry uploads only what is missing, and never replaces a file of the same name with other bytes.
 */

export interface RemoteAsset {
  name: string;
  bytes: number;
  /** The digest the host reports, or the one measured by reading the file back. */
  sha256: string | undefined;
}

export interface RemoteRelease {
  id: string;
  draft: boolean;
}

export interface ReleaseHost {
  findRelease(tag: string): Promise<RemoteRelease | null>;
  createDraft(tag: string, title: string): Promise<RemoteRelease>;
  listAssets(id: string): Promise<RemoteAsset[]>;
  upload(id: string, file: StagedFile): Promise<void>;
  publish(id: string): Promise<void>;
}

export interface Publication {
  tag: string;
  title: string;
  files: readonly StagedFile[];
  /** `artifactSetProblems` found nothing: the set is complete and exact. */
  complete: boolean;
  /** The set is a release, every image approved by a release run. */
  publishable: boolean;
}

export type PublicationState = 'refused' | 'draft-incomplete' | 'draft-complete' | 'published';

export interface PublicationResult {
  state: PublicationState;
  uploaded: string[];
  /** Already on the draft with the same size and digest. */
  kept: string[];
  problems: string[];
}

/** The steps a publication would take, for a person to read. Nothing is asked of any host. */
export function draftPlan(p: Publication): string[] {
  const lines = [
    `1. find or create the draft release ${p.tag} (never public while a file is missing)`,
    `2. upload ${p.files.length} file(s), each only if the draft lacks it; a file of the same name with other bytes stops the run and is never replaced:`,
    ...p.files.map((f) => `     ${f.name}  ${f.bytes} bytes  ${f.sha256}`),
    '3. read the draft back: every name, size and SHA-256 must be the set\'s, and nothing else may be on it',
    '4. publish only then, as a separate, approved live step',
  ];
  if (!p.complete) lines.push('REFUSED: the set is not complete and exact, so no step would run');
  else if (!p.publishable) lines.push('NOT PUBLISHABLE: the set is complete, but it is not a release (steps 1-3 may be rehearsed on a fake host; step 4 never runs)');
  return lines;
}

/** What is wrong with the draft's files against the set: missing, different or extra. Empty when the draft is exactly the set. */
export function draftDifferences(files: readonly StagedFile[], remote: readonly RemoteAsset[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const r = remote.filter((x) => x.name === f.name);
    if (r.length === 0) out.push(`${f.name} is not on the draft`);
    else if (r.length > 1) out.push(`${f.name} is on the draft more than once`);
    else if (r[0]!.bytes !== f.bytes || r[0]!.sha256 !== f.sha256) out.push(`${f.name} on the draft is not the set's file (${r[0]!.bytes} bytes, ${r[0]!.sha256?.slice(0, 12) ?? 'no digest'})`);
  }
  for (const r of remote) if (!files.some((f) => f.name === r.name)) out.push(`${r.name} is on the draft and not in the set`);
  return out;
}

/**
 * Uploads the set to a draft and, when asked and only when the draft is then exactly the set, publishes it.
 * `publish` on the host is never called otherwise. A failure leaves the draft unpublished for a later retry.
 */
export async function publishToDraft(p: Publication, host: ReleaseHost, options: { publish: boolean }): Promise<PublicationResult> {
  const result: PublicationResult = { state: 'refused', uploaded: [], kept: [], problems: [] };
  if (!p.complete) return { ...result, problems: ['the set is not complete and exact: nothing was uploaded'] };
  if (options.publish && !p.publishable) return { ...result, problems: ['the set is not a release: it may not be published'] };
  const names = p.files.map((f) => f.name);
  if (new Set(names).size !== names.length) return { ...result, problems: ['the set names a file twice: nothing was uploaded'] };

  try {
    const found = await host.findRelease(p.tag);
    if (found && !found.draft) return { ...result, problems: [`${p.tag} is already public: nothing was changed`] };
    const release = found ?? (await host.createDraft(p.tag, p.title));
    if (!release.draft) return { ...result, problems: [`${p.tag} was not created as a draft: nothing was uploaded`] };

    const before = await host.listAssets(release.id);
    for (const f of p.files) {
      const there = before.filter((r) => r.name === f.name);
      if (there.length === 0) continue;
      if (there.length === 1 && there[0]!.bytes === f.bytes && there[0]!.sha256 === f.sha256) result.kept.push(f.name);
      else result.problems.push(`${f.name} is already on the draft with other bytes: it is not replaced; remove it by hand after checking it`);
    }
    for (const r of before) if (!names.includes(r.name)) result.problems.push(`${r.name} is on the draft and not in the set`);
    if (result.problems.length > 0) return { ...result, state: 'draft-incomplete' };

    for (const f of p.files) {
      if (result.kept.includes(f.name)) continue;
      await host.upload(release.id, f);
      result.uploaded.push(f.name);
    }

    const after = await host.listAssets(release.id);
    const diff = draftDifferences(p.files, after);
    if (diff.length > 0) return { ...result, state: 'draft-incomplete', problems: diff };
    if (!options.publish) return { ...result, state: 'draft-complete' };
    await host.publish(release.id);
    return { ...result, state: 'published' };
  } catch (err) {
    // Whatever failed, the draft stays a draft: nothing was published.
    return { ...result, state: 'draft-incomplete', problems: [...result.problems, `stopped: ${err instanceof Error ? err.message : String(err)}; the draft was left unpublished`] };
  }
}
