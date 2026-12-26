import { Prisma, type AtsType, type Job } from '../generated/prisma/client';
import { prisma } from '../db';
import { logger } from '../logger';
import { simhash64, toDbBigInt } from '../fingerprint';
import { classifyExistingJob, type ClassifiableJob } from './classify-existing';
import { normaliseDescription } from './description-diff';
import { editableOf, forget, isEmpty, planEdit, readManualEdits } from './manual-edits';
import { editData } from './job-edit-data';

/*
 * The swap behind "Replace the description" and "Restore the original"
 * (#162 stage 3, ADR 0043). The posting's text IS evidence — every search's
 * verdict, every keyword and every gate read it — so a change to it is
 * confirmed by the user, keeps what it replaces, and re-judges what it can
 * at once: the classifier here, the keyword frame on the next comparison
 * (resume/keyword-frame.ts reads `descriptionRefreshedAt`). The fingerprint
 * follows the text so the dedupe scan (ADR 0018) keeps seeing this posting;
 * the cross-listing link, annotation only, is left as it was.
 */

export interface DescriptionSwap {
  job: Job;
  /** False when no running search could re-score it. */
  reclassified: boolean;
}

/**
 * A local addition is deliberately separate from a fetched replacement: it is
 * saved, but never calls the classifier on the user's behalf. It is a
 * correction like any other (ADR 1076): the source's text is kept to restore,
 * a refresh of the source does not write over it, and the fit score reads as
 * pending until the person re-scores.
 */
export async function editDescription(job: Job & { company: { name: string; atsType: AtsType } }, text: string): Promise<Job> {
  const description = normaliseDescription(text);
  const before = editableOf(job);
  const plan = planEdit(before, { ...before, description }, readManualEdits(job.manualEdits), new Date());
  const updated = await prisma.job.update({ where: { id: job.id }, data: editData(job, plan, new Date()) });
  logger.info({ jobId: job.id, before: job.description.length, after: description.length }, 'description: edited locally');
  return updated;
}

/** Replace the description with the listing's text; the first refresh keeps the original, later ones keep the first. */
export async function refreshDescription(job: ClassifiableJob, fetched: string): Promise<DescriptionSwap> {
  const description = normaliseDescription(fetched);
  return swap(job, {
    description,
    descriptionOriginal: job.descriptionOriginal ?? job.description,
    descriptionRefreshedAt: new Date(),
  });
}

/** Put the original back; the swap stays dated so stored comparisons of the listing's text are not reused either. */
export async function restoreDescription(job: ClassifiableJob): Promise<DescriptionSwap | null> {
  if (job.descriptionOriginal === null) return null;
  // The original is the source's text again: no correction is left on it (ADR 1076).
  const edits = forget(readManualEdits(job.manualEdits), 'description');
  return swap(job, {
    description: job.descriptionOriginal,
    descriptionOriginal: null,
    descriptionRefreshedAt: new Date(),
    manualEdits: isEmpty(edits) ? Prisma.DbNull : (edits as unknown as Prisma.InputJsonValue),
  });
}

async function swap(
  job: ClassifiableJob,
  data: { description: string; descriptionOriginal: string | null; descriptionRefreshedAt: Date; manualEdits?: Prisma.InputJsonValue | typeof Prisma.DbNull },
): Promise<DescriptionSwap> {
  const updated = await prisma.job.update({
    where: { id: job.id },
    data: { ...data, descriptionSimhash: toDbBigInt(simhash64(data.description)) },
  });
  let reclassified = false;
  try {
    // The user cares about this posting — they just refreshed it — so a
    // search that now rejects it must not dismiss it under them.
    reclassified = (await classifyExistingJob({ ...job, ...updated }, { keepStatus: true })).kind === 'scored';
  } catch (err) {
    logger.error({ err, jobId: job.id }, 'description-refresh: re-classify failed');
  }
  logger.info(
    { jobId: job.id, before: job.description.length, after: data.description.length, restored: data.descriptionOriginal === null, reclassified },
    'description-refresh: swapped',
  );
  return { job: updated, reclassified };
}
