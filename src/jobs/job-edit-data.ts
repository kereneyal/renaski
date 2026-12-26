import { AtsType, Prisma, type Job } from '../generated/prisma/client';
import { APPLY_LINK_FLAGS, withApplyLinkFlags } from '../apply-link';
import { employerKey } from '../employer';
import { simhash64, toDbBigInt } from '../fingerprint';
import { isEmpty, type EditPlan } from './manual-edits';

/*
 * The columns one correction writes (ADR 1076), pure: the corrected values,
 * and the columns that follow them, recomputed by code — the employer key
 * (mutes, the re-apply window), the description's fingerprint (the dedupe
 * scan) and its "posting changed" date (ADR 0043), the apply-link flags
 * (ADR 0023). Nothing else on the row is written: not its id, source,
 * status, stage, score or anything hanging off it.
 */

export type EditedJob = Pick<Job, 'id' | 'url' | 'description' | 'descriptionOriginal' | 'redFlags'> & { company: { name: string; atsType: AtsType } };

/** The columns one plan writes, the derived ones included. Pure. */
export function editData(job: EditedJob, plan: EditPlan, now: Date): Prisma.JobUpdateInput {
  const d = plan.data;
  const data: Prisma.JobUpdateInput = {
    ...d,
    manualEdits: isEmpty(plan.edits) ? Prisma.DbNull : (plan.edits as unknown as Prisma.InputJsonValue),
  };
  if ('employer' in d) data.employerKey = employerKey(d.employer ?? job.company.name);
  if (d.description !== undefined) {
    data.descriptionSimhash = toDbBigInt(simhash64(d.description));
    // The comparisons read this date as "the posting changed" (ADR 0043); the first text is kept for Restore.
    data.descriptionRefreshedAt = now;
    data.descriptionOriginal = plan.edits.fields.description
      ? (job.descriptionOriginal ?? job.description)
      : job.descriptionOriginal === d.description
        ? null
        : job.descriptionOriginal;
  }
  if (d.url !== undefined) {
    const kept = job.redFlags.filter((f) => !(APPLY_LINK_FLAGS as readonly string[]).includes(f));
    data.redFlags = withApplyLinkFlags(kept, { url: d.url, pasted: job.company.atsType === AtsType.MANUAL });
  }
  return data;
}

