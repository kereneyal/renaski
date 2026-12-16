import { Prisma, type Answer } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { gateFacts, toRecord } from '../claims/store';
import { factCheck, type FactCheckResult } from '../resume/fact-check';
import {
  ANSWER_LANGUAGES,
  ANSWER_STATUSES,
  ANSWER_TOPICS,
  AnswerFieldsSchema,
  answerHash,
  answerSources,
  approvalBlockers,
  editUndoesApproval,
  isStatementTopic,
  nextAnswerStatus,
  normalizeAnswer,
  type AnswerFields,
  type AnswerMove,
  type AnswerRecord,
  type AnswerStatus,
  type ApprovalBlocker,
} from './model';

/*
 * The approved-answers library (ADR 1013): the only file that touches
 * `answer` and `answer_version`. Every change writes a version and an event;
 * every write is the person's own (a POST from the page), so none of them
 * goes through the approval queue — the approval of an answer IS the
 * person's act, refused here when a blocker stands.
 */

type Tx = Prisma.TransactionClient;

export class AnswerError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'not_allowed' | 'stale' | 'blocked',
    readonly blockers: ApprovalBlocker[] = [],
  ) {
    super(message);
    this.name = 'AnswerError';
  }
}

/** A version-guarded update that found no row at that version: another tab changed the answer first. */
function staleOnRace(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
    throw new AnswerError('the answer changed since this page was opened', 'stale');
  }
  throw err;
}

export function toAnswerRecord(row: Answer): AnswerRecord {
  const topic = (ANSWER_TOPICS as readonly string[]).includes(row.topic) ? (row.topic as AnswerFields['topic']) : 'other';
  const language = (ANSWER_LANGUAGES as readonly string[]).includes(row.language) ? (row.language as AnswerFields['language']) : 'en';
  return {
    question: row.question,
    topic,
    language,
    text: row.text,
    claimIds: row.claimIds,
    sensitive: row.sensitive,
    id: row.id,
    status: (ANSWER_STATUSES as readonly string[]).includes(row.status) ? (row.status as AnswerStatus) : 'draft',
    approvedHash: row.approvedHash,
    version: row.version,
  };
}

function fieldsOf(row: Answer): AnswerFields {
  const { id: _id, status: _s, approvedHash: _h, version: _v, ...fields } = toAnswerRecord(row);
  return fields;
}

async function writeVersion(tx: Tx, row: Answer, change: string): Promise<void> {
  await tx.answerVersion.create({
    data: { answerId: row.id, version: row.version, snapshot: { ...fieldsOf(row), status: row.status } as Prisma.InputJsonValue, changedBy: 'user', change },
  });
}

export async function createAnswer(input: AnswerFields): Promise<Answer> {
  const fields = normalizeAnswer(AnswerFieldsSchema.parse(input));
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.answer.create({ data: { ...fields, status: 'draft' } });
    await writeVersion(tx, created, 'created');
    return created;
  });
  await recordEvent({ actor: 'user', action: 'answer.created', entityType: 'answer', entityId: row.id, afterRef: `v${row.version}`, details: { topic: row.topic } });
  return row;
}

/** The person's edit. A change to what an approved answer says or rests on returns it to draft: the approval was of the old words. */
export async function editAnswer(id: number, input: AnswerFields, expectedVersion: number): Promise<{ answer: Answer; unapproved: boolean }> {
  const fields = normalizeAnswer(AnswerFieldsSchema.parse(input));
  let unapproved = false;
  const row = await prisma.$transaction(async (tx) => {
    const current = await tx.answer.findUnique({ where: { id } });
    if (!current) throw new AnswerError(`answer ${id} not found`, 'not_found');
    if (current.version !== expectedVersion) throw new AnswerError('the answer changed since this page was opened', 'stale');
    const before = fieldsOf(current);
    if (JSON.stringify(before) === JSON.stringify(fields)) return current;
    unapproved = current.status === 'approved' && editUndoesApproval(before, fields);
    const updated = await tx.answer.update({
      where: { id, version: expectedVersion },
      data: { ...fields, version: { increment: 1 }, ...(unapproved ? { status: 'draft', approvedHash: null, approvedAt: null } : {}) },
    }).catch(staleOnRace);
    await writeVersion(tx, updated, 'edited');
    return updated;
  });
  await recordEvent({ actor: 'user', action: 'answer.edited', entityType: 'answer', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}`, details: unapproved ? { unapproved: true } : undefined });
  return { answer: row, unapproved };
}

/** The fact gate's reading of an answer about the past; null for a statement of terms, which it does not read. */
async function checkAnswerFacts(fields: AnswerFields): Promise<FactCheckResult | null> {
  if (isStatementTopic(fields.topic)) return null;
  const [claims, facts] = await Promise.all([prisma.claim.findMany({ where: { verificationStatus: 'verified' } }), gateFacts()]);
  return factCheck({ text: fields.text, sources: answerSources(claims.map(toRecord)), facts });
}

/** What would stop an approval now: the linked claims as they stand, and the fact gate. */
export async function answerReview(fields: AnswerFields): Promise<{ blockers: ApprovalBlocker[]; facts: FactCheckResult | null }> {
  const [linked, facts] = await Promise.all([
    fields.claimIds.length > 0 ? prisma.claim.findMany({ where: { id: { in: fields.claimIds } }, select: { id: true, verificationStatus: true } }) : [],
    checkAnswerFacts(fields),
  ]);
  return { blockers: approvalBlockers(fields, linked, facts), facts };
}

/** Approve, retire or restore — the person's moves only. An approval is refused while a blocker stands, and binds to the words as they are. */
export async function moveAnswer(id: number, move: AnswerMove, expectedVersion: number): Promise<Answer> {
  const current = await prisma.answer.findUnique({ where: { id } });
  if (!current) throw new AnswerError(`answer ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new AnswerError('the answer changed since this page was opened', 'stale');
  const to = nextAnswerStatus(current.status as AnswerStatus, move);
  if (!to) throw new AnswerError(`a ${current.status} answer cannot be ${move}d`, 'not_allowed');
  if (move === 'approve') {
    const { blockers } = await answerReview(fieldsOf(current));
    if (blockers.length > 0) throw new AnswerError('the answer cannot be approved yet', 'blocked', blockers);
  }
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.answer.update({
      where: { id, version: expectedVersion },
      data:
        to === 'approved'
          ? { status: to, approvedHash: answerHash(current.text), approvedAt: new Date(), version: { increment: 1 } }
          : { status: to, approvedHash: to === 'draft' ? null : current.approvedHash, approvedAt: to === 'draft' ? null : current.approvedAt, version: { increment: 1 } },
    }).catch(staleOnRace);
    await writeVersion(tx, updated, move === 'approve' ? 'approved' : move === 'retire' ? 'retired' : 'restored');
    return updated;
  });
  await recordEvent({ actor: 'user', action: 'answer.status.changed', entityType: 'answer', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}`, details: { move, to: row.status } });
  return row;
}

export interface AnswerFilter {
  status?: AnswerStatus;
  topic?: string;
}

export function listAnswers(filter: AnswerFilter = {}) {
  return prisma.answer.findMany({ where: { status: filter.status, topic: filter.topic }, orderBy: [{ topic: 'asc' }, { id: 'asc' }] });
}

export function getAnswer(id: number) {
  return prisma.answer.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' } } } });
}

export async function answerCounts(): Promise<Record<AnswerStatus, number>> {
  const rows = await prisma.answer.groupBy({ by: ['status'], _count: true });
  const counts = { draft: 0, approved: 0, retired: 0 };
  for (const r of rows) if (r.status in counts) counts[r.status as AnswerStatus] = r._count;
  return counts;
}
