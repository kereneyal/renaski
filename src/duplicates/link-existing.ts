import { canonicalPostingId, withoutMailTokens } from '../posting-id';
import { pairKey, planLink, type DupJob } from './model';

/*
 * The rows stored before links were read by posting id (#98): one job kept
 * several times, each row found under a mail's own parameters. Pure: what to
 * link and why not, for `npm run duplicates:link` to show and apply. A link
 * goes through the same rule and the same decision as "Same posting" on
 * /duplicates, so each one can be undone there. Nothing is deleted.
 */

export type LinkSkip = 'worked-on' | 'marked-different' | 'not-offered' | 'copy-elsewhere' | 'has-copies' | 'changed';

export interface PlannedLink {
  postingId: string;
  original: DupJob;
  copy: DupJob;
  /** The pair as `decidePair` is told it was seen. */
  seen: { a: number | null; b: number | null };
}

export interface SkippedLink {
  postingId: string;
  job: DupJob;
  reason: LinkSkip;
}

export interface ExistingLinks {
  links: PlannedLink[];
  skipped: SkippedLink[];
}

function byPosting(jobs: readonly DupJob[]): Map<string, DupJob[]> {
  const groups = new Map<string, DupJob[]>();
  for (const job of jobs) {
    const id = canonicalPostingId(job.url);
    if (id !== null) groups.set(id, [...(groups.get(id) ?? []), job]);
  }
  return groups;
}

const earliest = (a: DupJob, b: DupJob) => a.fetchedAt.getTime() - b.fetchedAt.getTime() || a.id - b.id;

/**
 * Every later row of a posting is a copy of the first, unless linking it would
 * hide work: a row applied to or on the applications board keeps its card and
 * is named for the person to settle, as is a pair they called different.
 */
export function planExistingLinks(
  jobs: readonly DupJob[],
  opts: { different: ReadonlySet<string>; workedOn: ReadonlySet<number>; hasCopies: (id: number) => boolean },
): ExistingLinks {
  const links: PlannedLink[] = [];
  const skipped: SkippedLink[] = [];
  for (const [postingId, group] of byPosting(jobs)) {
    if (group.length < 2) continue;
    const [first, ...later] = [...group].sort(earliest);
    if (!first) continue;
    for (const job of later) {
      const skip = (reason: LinkSkip) => skipped.push({ postingId, job, reason });
      if (opts.workedOn.has(job.id)) {
        skip('worked-on');
        continue;
      }
      if (opts.different.has(pairKey(first.id, job.id))) {
        skip('marked-different');
        continue;
      }
      const seen = { a: first.crossListedOfJobId, b: job.crossListedOfJobId };
      const plan = planLink(first, job, seen, opts.hasCopies);
      if (!plan.ok) skip(plan.reason);
      else if (!plan.already) links.push({ postingId, original: first, copy: job, seen });
    }
  }
  return { links, skipped };
}

export interface UrlClean {
  id: number;
  url: string;
}

/** The stored mail links that still carry a recipient's parameters. */
export function urlCleanups(jobs: readonly Pick<DupJob, 'id' | 'url'>[]): UrlClean[] {
  return jobs.flatMap((job) => {
    const url = withoutMailTokens(job.url);
    return url === job.url ? [] : [{ id: job.id, url }];
  });
}
