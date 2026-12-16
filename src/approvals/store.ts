import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { correlationId } from '../audit/correlation';
import type { EventActor } from '../audit/event';
import { ActionRefused, isActionKind, needsApproval, ruleFor, systemMayRun, type ActionKind } from './policy';
import { contentHash, isApprovalStatus, nextStatus, type ApprovalMove, type ApprovalStatus } from './state';

/*
 * The approval queue (ADR 1004): the only file that touches the `approval`
 * table. An action that needs a yes is asked for here, decided on the
 * approval screen, and run through `runApproved`, which runs it at most once.
 */

export interface ApprovalRisk {
  kind: 'salary' | 'eligibility' | 'personal' | 'irreversible' | 'external' | 'other';
  note: string;
}

export interface ApprovalRequest {
  action: ActionKind;
  target: string;
  recipient?: string | null;
  title: string;
  content: string;
  risks?: ApprovalRisk[];
  reversible?: boolean;
  /** The same key asks for the same action: a second request returns the first row. */
  idempotencyKey: string;
  requestedBy: EventActor;
}

export class ApprovalError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'not_allowed' | 'stale' | 'verbatim_required' | 'not_approved' | 'refused',
  ) {
    super(message);
    this.name = 'ApprovalError';
  }
}

export async function requestApproval(req: ApprovalRequest) {
  if (!systemMayRun(req.action)) throw new ActionRefused(req.action, ruleFor(req.action));
  if (!needsApproval(req.action)) throw new ApprovalError(`${req.action} runs without an approval`, 'not_allowed');
  const recipient = req.recipient ?? null;
  const hash = contentHash({ action: req.action, target: req.target, recipient, content: req.content });
  const existing = await prisma.approval.findUnique({ where: { idempotencyKey: req.idempotencyKey } });
  if (existing) return existing;
  const risks = [...(req.risks ?? [])];
  if (req.reversible === false && !risks.some((r) => r.kind === 'irreversible')) risks.push({ kind: 'irreversible', note: 'Cannot be undone once done.' });
  try {
    const row = await prisma.approval.create({
      data: {
        action: req.action,
        target: req.target,
        recipient,
        title: req.title,
        content: req.content,
        contentHash: hash,
        risks: risks as unknown as object,
        reversible: req.reversible ?? false,
        idempotencyKey: req.idempotencyKey,
        requestedBy: req.requestedBy,
        correlationId: correlationId() ?? null,
      },
    });
    await recordEvent({ actor: req.requestedBy, action: 'approval.requested', entityType: 'approval', entityId: row.id, afterRef: hash, details: { kind: req.action } });
    return row;
  } catch (err) {
    // Two requests with one key raced: the other one's row is the answer.
    const raced = await prisma.approval.findUnique({ where: { idempotencyKey: req.idempotencyKey } });
    if (raced) return raced;
    throw err;
  }
}

export interface Decision {
  id: number;
  decision: 'approve' | 'reject';
  /** The hash the screen showed: a yes is a yes to those words only. */
  shownHash: string;
  /** For a `verbatim` action, the person ticked "I read every word". */
  verbatimConfirmed?: boolean;
  note?: string;
}

export async function decideApproval(d: Decision) {
  const row = await prisma.approval.findUnique({ where: { id: d.id } });
  if (!row) throw new ApprovalError(`approval ${d.id} not found`, 'not_found');
  const status = isApprovalStatus(row.status) ? row.status : 'expired';
  const move: ApprovalMove = d.decision;
  const to = nextStatus(status, move);
  if (!to) throw new ApprovalError(`approval ${d.id} is ${status}`, 'not_allowed');
  if (d.decision === 'approve') {
    if (d.shownHash !== row.contentHash || contentHash(row) !== row.contentHash) throw new ApprovalError('the content changed since it was shown', 'stale');
    if (isActionKind(row.action) && ruleFor(row.action) === 'verbatim' && !d.verbatimConfirmed) throw new ApprovalError('word-for-word confirmation required', 'verbatim_required');
  }
  // Only the status we read moves, so two clicks in two tabs decide once.
  const moved = await prisma.approval.updateMany({
    where: { id: d.id, status },
    data: { status: to, decidedAt: new Date(), decisionNote: d.note?.slice(0, 500) ?? null },
  });
  if (moved.count === 0) throw new ApprovalError(`approval ${d.id} was decided meanwhile`, 'not_allowed');
  await recordEvent({ actor: 'user', action: 'approval.decided', entityType: 'approval', entityId: d.id, afterRef: row.contentHash, details: { decision: d.decision, kind: row.action } });
  return prisma.approval.findUniqueOrThrow({ where: { id: d.id } });
}

export type RunOutcome = { ran: true; status: 'executed' | 'failed'; result: string } | { ran: false; reason: string };

/**
 * Runs an approved action once. The claim on `executingAt` is atomic, so a
 * double click or a second worker gets `ran: false`. A run that throws is
 * `failed` and stays so: nothing here tries an external action again.
 */
export async function runApproved(id: number, execute: (row: { action: string; target: string; recipient: string | null; content: string }) => Promise<string>): Promise<RunOutcome> {
  const claimed = await prisma.approval.updateMany({
    where: { id, status: 'approved', executingAt: null },
    data: { executingAt: new Date() },
  });
  if (claimed.count === 0) return { ran: false, reason: 'not approved, or already running or done' };
  const row = await prisma.approval.findUniqueOrThrow({ where: { id } });
  if (contentHash(row) !== row.contentHash) {
    await prisma.approval.update({ where: { id }, data: { status: 'expired', result: 'content changed after approval' } });
    await recordEvent({ actor: 'system', action: 'approval.voided', entityType: 'approval', entityId: id, details: { kind: row.action } });
    return { ran: false, reason: 'content changed after approval' };
  }
  try {
    const result = (await execute(row)).slice(0, 2000);
    await prisma.approval.update({ where: { id }, data: { status: 'executed', executedAt: new Date(), result } });
    await recordEvent({ actor: 'system', action: 'approval.executed', entityType: 'approval', entityId: id, afterRef: row.contentHash, details: { kind: row.action } });
    return { ran: true, status: 'executed', result };
  } catch (err) {
    const result = (err as Error).message.slice(0, 2000);
    await prisma.approval.update({ where: { id }, data: { status: 'failed', result } });
    await recordEvent({ actor: 'system', action: 'approval.failed', entityType: 'approval', entityId: id, details: { kind: row.action } });
    return { ran: true, status: 'failed', result };
  }
}

export function listApprovals(status?: ApprovalStatus) {
  return prisma.approval.findMany({ where: status ? { status } : {}, orderBy: { id: 'desc' }, take: 200 });
}

/** How many wait for the person's yes or no (Today, ADR 1054). */
export function pendingApprovalCount() {
  return prisma.approval.count({ where: { status: 'pending' } });
}

export function getApproval(id: number) {
  return prisma.approval.findUnique({ where: { id } });
}

/** The newest approval of this kind still waiting for a yes, so a page can point at it instead of asking twice. */
export function pendingApprovalOf(action: ActionKind) {
  return prisma.approval.findFirst({ where: { action, status: { in: ['pending', 'approved'] }, executedAt: null }, orderBy: { id: 'desc' }, select: { id: true } });
}
