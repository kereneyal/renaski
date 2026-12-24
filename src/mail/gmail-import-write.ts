import { JobStatus, Prisma } from '../generated/prisma/client';
import { prisma, retryOnUniqueViolation } from '../db';
import { logger } from '../logger';
import { employerKey } from '../employer';
import { resolveEmployer } from './gmail-import-employer';
import { getInstanceId } from '../settings';
import { normalizeUrlKey, urlKeyNeedle } from '../text-utils';
import { GMAIL_IMPORT_POLICY_VERSION, protectCursor, sanitizeCounts, type RunCounts } from './gmail-import-policy';
import type { WritableJob } from './gmail-import-plan';

/*
 * Phase 3 write path (ADR 1027 / 1041 addenda). The only place an automatic
 * import creates a job. It runs one transaction per run: every job row, its
 * provenance row, the run's counts and the run's success, or nothing at all.
 * The cursor moves here and nowhere else, and only when every message in the
 * window was read and planned (`complete`). A failed commit leaves the run
 * RUNNING for the caller to mark FAILED, with the cursor where it was.
 *
 * Writes are idempotent: a posting already stored, by canonical URL or by its
 * external id under the employer, is counted as a duplicate and not written.
 * The employer must already be a stored company (see gmail-import-employer.ts);
 * nothing here creates a company, so an undo can never leave one behind that
 * this run made.
 *
 * Nothing here logs a title, a URL, an employer name or an id: failures are
 * logged with their code only.
 */

/** A fixed key for the commit lock. Distinct from the run-start lock and the fetch lock, so they never block each other. */
const IMPORT_COMMIT_LOCK_KEY = 7_204_152;

export type CommitResult =
  | { ok: true; created: number; duplicate: number; unresolved: number; createdJobIds: number[] }
  | { ok: false; reason: 'incomplete' | 'run-not-running' | 'write-failed' };

export interface CommitInput {
  runId: number;
  rows: readonly WritableJob[];
  /** The run's counts from the plan. `imported` and `duplicate` are recomputed at write time. */
  counts: Partial<RunCounts>;
  /** False when any message in the window was not read or planned: then nothing is written and the cursor stays. */
  complete: boolean;
  /** Where the cursor moves to: the end of the part of the window this run covered. Defaults to the run's window end. */
  cursorEnd?: Date;
  now: Date;
}

/** A stored job at this canonical link, or null. Same rule as the saved-mail import: tracking and case set aside. */
async function storedAtUrl(tx: Prisma.TransactionClient, url: string): Promise<{ id: number } | null> {
  const key = normalizeUrlKey(url);
  const needle = urlKeyNeedle(url);
  if (key === null || needle === null) return null;
  const rows = await tx.job.findMany({ where: { url: { contains: needle, mode: 'insensitive' } }, select: { id: true, url: true }, orderBy: { id: 'asc' } });
  const found = rows.find((row) => normalizeUrlKey(row.url) === key);
  return found ? { id: found.id } : null;
}

/**
 * Writes one run's postings and completes the run, in one transaction. Any
 * failure rolls every row back. Returns the job ids created, for undo.
 */
export async function commitImportRun(input: CommitInput): Promise<CommitResult> {
  if (!input.complete) return { ok: false, reason: 'incomplete' };
  const instanceId = await getInstanceId();
  try {
    return await retryOnUniqueViolation(() =>
      prisma.$transaction(async (tx): Promise<CommitResult> => {
        // Two commits of one run wait for each other here. The second then sees the run already SUCCEEDED,
        // so it writes nothing and is refused as run-not-running, instead of racing on the unique keys.
        await tx.$queryRaw`SELECT (pg_advisory_xact_lock(${IMPORT_COMMIT_LOCK_KEY}))::text`;
        const run = await tx.gmailImportRun.findUnique({ where: { id: input.runId }, select: { status: true, windowEnd: true } });
        if (!run || run.status !== 'RUNNING' || !run.windowEnd) return { ok: false, reason: 'run-not-running' };

        const createdJobIds: number[] = [];
        let duplicate = 0;
        let unresolved = 0;
        for (const row of input.rows) {
          if (await storedAtUrl(tx, row.url)) {
            duplicate += 1;
            continue;
          }
          const resolution = await resolveEmployer(tx, { companyName: row.companyName, atsTenant: row.atsTenant });
          if (resolution.kind === 'unresolved') {
            unresolved += 1;
            continue;
          }
          const employer = await tx.company.findUniqueOrThrow({ where: { id: resolution.companyId }, select: { id: true, name: true } });
          const existing = await tx.job.findUnique({ where: { companyId_externalId: { companyId: employer.id, externalId: row.externalId } }, select: { id: true } });
          if (existing) {
            duplicate += 1;
            continue;
          }
          const job = await tx.job.create({
            data: {
              companyId: employer.id,
              externalId: row.externalId,
              // The employer is the company the posting names, never the provider or the sender.
              employerKey: employerKey(employer.name),
              title: row.title,
              url: row.url,
              // The location is the one the board names in its layout, or empty. Never guessed.
              location: row.location,
              description: row.description,
              postedAt: row.postedAt,
              postedAtKnown: row.postedAtKnown,
              fetchedAt: input.now,
              status: JobStatus.NEW,
              techMatch: [],
              redFlags: [],
            },
            select: { id: true },
          });
          await tx.gmailImportedJob.create({
            data: { jobId: job.id, runId: input.runId, ingestion: 'gmail', messageProvider: row.provider, relevance: 'high' },
          });
          createdJobIds.push(job.id);
        }

        const completed = await tx.gmailImportRun.updateMany({
          where: { id: input.runId, status: 'RUNNING' },
          data: {
            status: 'SUCCEEDED',
            completedAt: input.now,
            createdJobIds,
            counts: sanitizeCounts({
              ...input.counts,
              imported: createdJobIds.length,
              duplicate: (input.counts.duplicate ?? 0) + duplicate,
              review: (input.counts.review ?? 0) + unresolved,
            }),
            cursorAfter: protectCursor(instanceId, GMAIL_IMPORT_POLICY_VERSION, input.cursorEnd ?? run.windowEnd),
          },
        });
        if (completed.count !== 1) throw new Error('import run changed during commit');
        return { ok: true, created: createdJobIds.length, duplicate, unresolved, createdJobIds };
      }),
    );
  } catch (err) {
    // Only the error's code: a message can carry a title or a URL.
    logger.error({ code: (err as { code?: unknown })?.code ?? 'unknown' }, 'gmail import: commit rolled back; no job written');
    return { ok: false, reason: 'write-failed' };
  }
}
