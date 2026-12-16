import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { confidenceOf, pairKey, planLink, signalsOf, unlinkOnReject, type Confidence, type DupJob } from './model';
import { loadByIds } from './jobs';

/*
 * ADR 1034: the only file that touches `duplicate_decision`. A decision is
 * the person's; it may set or take off one job's crossListedOfJobId (the
 * annotation of ADR 0018) and nothing else — no row is merged, hidden or
 * deleted — and every one is on the activity log.
 */

export interface DecisionRow {
  id: number;
  jobId: number;
  otherJobId: number;
  verdict: 'same' | 'different';
  confidence: Confidence | null;
  distance: number | null;
  linkedJobId: number | null;
  createdAt: Date;
  titles: [string, string];
}

export async function loadDecisions(): Promise<DecisionRow[]> {
  const rows = await prisma.duplicateDecision.findMany({
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      jobId: true,
      otherJobId: true,
      verdict: true,
      confidence: true,
      distance: true,
      linkedJobId: true,
      createdAt: true,
      job: { select: { title: true } },
      otherJob: { select: { title: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    jobId: r.jobId,
    otherJobId: r.otherJobId,
    verdict: r.verdict === 'same' ? 'same' : 'different',
    confidence: r.confidence === 'high' || r.confidence === 'medium' || r.confidence === 'low' ? r.confidence : null,
    distance: r.distance,
    linkedJobId: r.linkedJobId,
    createdAt: r.createdAt,
    titles: [r.job.title, r.otherJob.title],
  }));
}

/** The pairs the person called two postings: never offered again. */
export function differentKeys(decisions: readonly DecisionRow[]): Set<string> {
  return new Set(decisions.filter((d) => d.verdict === 'different').map((d) => pairKey(d.jobId, d.otherJobId)));
}

export type DecideOutcome =
  | { ok: true; verdict: 'same' | 'different'; linked: number | null; unlinked: number | null }
  | { ok: false; reason: 'missing' | 'not-offered' | 'copy-elsewhere' | 'has-copies' | 'changed' };

async function reviewPair(aId: number, bId: number): Promise<[DupJob, DupJob] | null> {
  const jobs = await loadByIds([aId, bId]);
  const a = jobs.find((j) => j.id === aId);
  const b = jobs.find((j) => j.id === bId);
  return a && b ? [a, b] : null;
}

/**
 * The person's word on a pair. `seen` is each row's link as the page showed
 * it: a pair that changed since is refused rather than decided on a picture
 * that is no longer true.
 */
export async function decidePair(
  aId: number,
  bId: number,
  verdict: 'same' | 'different',
  seen: { a: number | null; b: number | null },
): Promise<DecideOutcome> {
  if (aId === bId) return { ok: false, reason: 'missing' };
  const pair = await reviewPair(aId, bId);
  if (!pair) return { ok: false, reason: 'missing' };
  const [a, b] = pair;
  const signals = signalsOf(a, b);
  const record = { confidence: confidenceOf(signals), distance: signals.distance };
  const [lo, hi] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];

  if (verdict === 'same') {
    const copies = await prisma.job.findMany({ where: { crossListedOfJobId: { in: [a.id, b.id] } }, select: { crossListedOfJobId: true } });
    const plan = planLink(a, b, seen, (id) => copies.some((c) => c.crossListedOfJobId === id));
    if (!plan.ok) return plan;
    const previous = plan.copy === a.id ? a.crossListedOfJobId : b.crossListedOfJobId;
    await prisma.$transaction(async (tx) => {
      if (!plan.already) await tx.job.update({ where: { id: plan.copy }, data: { crossListedOfJobId: plan.original } });
      await tx.duplicateDecision.upsert({
        where: { jobId_otherJobId: { jobId: lo, otherJobId: hi } },
        create: { jobId: lo, otherJobId: hi, verdict, ...record, linkedJobId: plan.already ? null : plan.copy, linkedTo: plan.already ? null : plan.original, previousLink: plan.already ? null : previous },
        update: { verdict, ...record, linkedJobId: plan.already ? null : plan.copy, linkedTo: plan.already ? null : plan.original, previousLink: plan.already ? null : previous, createdAt: new Date() },
      });
    });
    await recordEvent({ actor: 'user', action: 'duplicate.confirmed', entityType: 'job', entityId: plan.copy, beforeRef: previous === null ? undefined : String(previous), afterRef: String(plan.original), details: { other: plan.copy === a.id ? b.id : a.id, confidence: record.confidence, distance: record.distance } });
    return { ok: true, verdict, linked: plan.already ? null : plan.copy, unlinked: null };
  }

  if (a.crossListedOfJobId !== seen.a || b.crossListedOfJobId !== seen.b) return { ok: false, reason: 'changed' };
  const unlink = unlinkOnReject(a, b);
  await prisma.$transaction(async (tx) => {
    if (unlink) await tx.job.update({ where: { id: unlink.copy }, data: { crossListedOfJobId: null } });
    await tx.duplicateDecision.upsert({
      where: { jobId_otherJobId: { jobId: lo, otherJobId: hi } },
      create: { jobId: lo, otherJobId: hi, verdict, ...record, linkedJobId: unlink?.copy ?? null, linkedTo: null, previousLink: unlink?.previous ?? null },
      update: { verdict, ...record, linkedJobId: unlink?.copy ?? null, linkedTo: null, previousLink: unlink?.previous ?? null, createdAt: new Date() },
    });
  });
  await recordEvent({ actor: 'user', action: 'duplicate.rejected', entityType: 'job', entityId: lo, afterRef: String(hi), details: { unlinked: unlink?.copy ?? null, confidence: record.confidence, distance: record.distance } });
  return { ok: true, verdict, linked: null, unlinked: unlink?.copy ?? null };
}

export type UndoOutcome = { ok: true } | { ok: false; reason: 'missing' | 'changed' };

/**
 * A decision taken back: the link it set or took off is put back as it was,
 * unless something else changed that link since — then nothing moves.
 */
export async function undoDecision(id: number): Promise<UndoOutcome> {
  const d = await prisma.duplicateDecision.findUnique({ where: { id } });
  if (!d) return { ok: false, reason: 'missing' };
  if (d.linkedJobId !== null) {
    const job = await prisma.job.findUnique({ where: { id: d.linkedJobId }, select: { crossListedOfJobId: true } });
    if (!job || job.crossListedOfJobId !== d.linkedTo) return { ok: false, reason: 'changed' };
  }
  await prisma.$transaction(async (tx) => {
    if (d.linkedJobId !== null) await tx.job.update({ where: { id: d.linkedJobId }, data: { crossListedOfJobId: d.previousLink } });
    await tx.duplicateDecision.delete({ where: { id } });
  });
  await recordEvent({ actor: 'user', action: 'duplicate.undone', entityType: 'job', entityId: d.jobId, afterRef: String(d.otherJobId), details: { verdict: d.verdict, restored: d.linkedJobId } });
  return { ok: true };
}
