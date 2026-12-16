import type { Claim, Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { requestApproval } from '../approvals/store';
import { listFacts } from '../resume/store';
import type { FactLike } from '../resume/facts';
import { claimFacts } from './facts';
import type { DraftClaim } from './import';
import {
  CLAIM_ORIGINS,
  CLAIM_STATUSES,
  ClaimFieldsSchema,
  changeNeedsApproval,
  changedFields,
  describeChange,
  nextClaimStatus,
  normalizeFields,
  textKey,
  type ClaimFields,
  type ClaimMove,
  type ClaimRecord,
  type ClaimStatus,
} from './model';

/*
 * The truth store (ADR 1006): the only file that touches `claim` and
 * `claim_version`. Every change writes a version and an event in the same
 * transaction; a change the system proposes to a verified claim becomes an
 * approval instead (ADR 1004) and is applied by `applyApprovedClaimChange`.
 */

type Tx = Prisma.TransactionClient;

export class ClaimError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'not_allowed' | 'stale' | 'invalid',
  ) {
    super(message);
    this.name = 'ClaimError';
  }
}

export function toRecord(row: Claim): ClaimRecord {
  const fields = ClaimFieldsSchema.parse({ ...row, metrics: row.metrics, evidence: row.evidence });
  return {
    ...fields,
    id: row.id,
    verificationStatus: (CLAIM_STATUSES as readonly string[]).includes(row.verificationStatus) ? (row.verificationStatus as ClaimStatus) : 'draft',
    origin: (CLAIM_ORIGINS as readonly string[]).includes(row.origin) ? (row.origin as ClaimRecord['origin']) : 'user',
    confidence: row.confidence,
    version: row.version,
  };
}

function fieldsOf(row: Claim): ClaimFields {
  const { id: _id, verificationStatus: _s, origin: _o, confidence: _c, version: _v, ...fields } = toRecord(row);
  return fields;
}

function columns(fields: ClaimFields) {
  return {
    ...fields,
    metrics: fields.metrics as unknown as Prisma.InputJsonValue,
    evidence: fields.evidence as unknown as Prisma.InputJsonValue,
    textKey: textKey(fields.canonicalText),
  };
}

async function writeVersion(tx: Tx, row: Claim, by: string, change: string, approvalId: number | null = null): Promise<void> {
  await tx.claimVersion.create({
    data: { claimId: row.id, version: row.version, snapshot: { ...fieldsOf(row), verificationStatus: row.verificationStatus } as Prisma.InputJsonValue, changedBy: by, change, approvalId },
  });
}

export async function createClaim(input: ClaimFields, origin: ClaimRecord['origin'], confidence: number | null = null): Promise<Claim> {
  const fields = normalizeFields(ClaimFieldsSchema.parse(input));
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.claim.create({ data: { ...columns(fields), origin, confidence, verificationStatus: 'draft' } });
    await writeVersion(tx, created, origin, 'created');
    return created;
  });
  await recordEvent({ actor: origin === 'user' ? 'user' : origin === 'ai' ? 'ai' : 'system', action: 'claim.created', entityType: 'claim', entityId: row.id, afterRef: `v${row.version}`, details: { type: row.type, origin } });
  return row;
}

/** Drafts from a resume, minus the facts already in the store (by normalized text). */
export async function importDraftClaims(drafts: readonly DraftClaim[]): Promise<{ added: number; skipped: number }> {
  const held = new Set((await prisma.claim.findMany({ select: { textKey: true } })).map((r) => r.textKey));
  let added = 0;
  for (const d of drafts) {
    if (held.has(d.key)) continue;
    await createClaim(d.fields, 'import', d.confidence);
    held.add(d.key);
    added++;
  }
  return { added, skipped: drafts.length - added };
}

/** The person's own edit. It needs no approval: they typed it. A verified claim stays verified. */
export async function editClaim(id: number, input: ClaimFields, expectedVersion: number): Promise<Claim> {
  const fields = normalizeFields(ClaimFieldsSchema.parse(input));
  const row = await prisma.$transaction(async (tx) => {
    const current = await tx.claim.findUnique({ where: { id } });
    if (!current) throw new ClaimError(`claim ${id} not found`, 'not_found');
    if (current.version !== expectedVersion) throw new ClaimError('the claim changed since this page was opened', 'stale');
    if (changedFields(fieldsOf(current), fields).length === 0) return current;
    const updated = await tx.claim.update({ where: { id, version: expectedVersion }, data: { ...columns(fields), version: { increment: 1 } } });
    await writeVersion(tx, updated, 'user', 'edited');
    return updated;
  });
  await recordEvent({ actor: 'user', action: 'claim.edited', entityType: 'claim', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}` });
  return row;
}

/** Verify, reject, retire or restore — the person's moves only. */
export async function moveClaim(id: number, move: ClaimMove, expectedVersion: number): Promise<Claim> {
  const row = await prisma.$transaction(async (tx) => {
    const current = await tx.claim.findUnique({ where: { id } });
    if (!current) throw new ClaimError(`claim ${id} not found`, 'not_found');
    if (current.version !== expectedVersion) throw new ClaimError('the claim changed since this page was opened', 'stale');
    const to = nextClaimStatus(current.verificationStatus as ClaimStatus, move);
    if (!to) throw new ClaimError(`a ${current.verificationStatus} claim cannot be ${move}d`, 'not_allowed');
    const updated = await tx.claim.update({
      where: { id, version: expectedVersion },
      data: { verificationStatus: to, version: { increment: 1 }, verifiedAt: to === 'verified' ? new Date() : current.verifiedAt },
    });
    await writeVersion(tx, updated, 'user', move === 'verify' ? 'verified' : move === 'reject' ? 'rejected' : move === 'retire' ? 'retired' : 'restored');
    return updated;
  });
  await recordEvent({ actor: 'user', action: 'claim.status.changed', entityType: 'claim', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}`, details: { move, to: row.verificationStatus } });
  return row;
}

/** What separates the human summary from the payload in a claim.change approval. */
const PAYLOAD_MARK = '--- change (applied as written) ---';

interface ChangePayload {
  claimId: number;
  fromVersion: number;
  fields: ClaimFields;
}

/**
 * A change the system wants to make. On a draft it is applied at once (a draft
 * is not a fact yet); on a verified claim it becomes an approval for the
 * person, who sees every changed field before and after.
 */
export async function proposeClaimChange(id: number, input: ClaimFields, by: 'import' | 'ai'): Promise<{ applied: true; claim: Claim } | { applied: false; approvalId: number }> {
  const fields = normalizeFields(ClaimFieldsSchema.parse(input));
  const current = await prisma.claim.findUnique({ where: { id } });
  if (!current) throw new ClaimError(`claim ${id} not found`, 'not_found');
  const status = current.verificationStatus as ClaimStatus;
  if (!changeNeedsApproval(status, by)) {
    const row = await prisma.$transaction(async (tx) => {
      const updated = await tx.claim.update({ where: { id, version: current.version }, data: { ...columns(fields), version: { increment: 1 } } });
      await writeVersion(tx, updated, by, 'edited');
      return updated;
    });
    return { applied: true, claim: row };
  }
  const payload: ChangePayload = { claimId: id, fromVersion: current.version, fields };
  const approval = await requestApproval({
    action: 'claim.change',
    target: `claim #${id} v${current.version}`,
    title: `Change to a verified claim: ${current.canonicalText.slice(0, 80)}`,
    content: `${describeChange(fieldsOf(current), fields)}\n\n${PAYLOAD_MARK}\n${JSON.stringify(payload)}`,
    reversible: true,
    idempotencyKey: `claim.change:${id}:v${current.version}:${textKey(JSON.stringify(fields))}`,
    requestedBy: by === 'ai' ? 'ai' : 'system',
  });
  return { applied: false, approvalId: approval.id };
}

/** The executor of an approved claim.change (src/approvals/executors.ts). Refuses when the claim moved on since the ask. */
export async function applyApprovedClaimChange(approval: { content: string }, approvalId: number): Promise<string> {
  const at = approval.content.lastIndexOf(PAYLOAD_MARK);
  if (at < 0) throw new Error('the approval carries no change');
  const payload = JSON.parse(approval.content.slice(at + PAYLOAD_MARK.length)) as ChangePayload;
  const fields = normalizeFields(ClaimFieldsSchema.parse(payload.fields));
  const row = await prisma.$transaction(async (tx) => {
    const current = await tx.claim.findUnique({ where: { id: payload.claimId } });
    if (!current) throw new Error(`claim ${payload.claimId} is gone`);
    if (current.version !== payload.fromVersion) throw new Error(`claim ${payload.claimId} changed since this was asked (v${payload.fromVersion} → v${current.version}); nothing applied`);
    const updated = await tx.claim.update({ where: { id: current.id, version: current.version }, data: { ...columns(fields), version: { increment: 1 } } });
    await writeVersion(tx, updated, 'ai-approved', 'edited', approvalId);
    return updated;
  });
  await recordEvent({ actor: 'user', action: 'claim.edited', entityType: 'claim', entityId: row.id, beforeRef: `v${payload.fromVersion}`, afterRef: `v${row.version}`, details: { approval: approvalId } });
  return `claim #${row.id} is now v${row.version}`;
}

export interface ClaimFilter {
  status?: ClaimStatus;
  type?: string;
}

export function listClaims(filter: ClaimFilter = {}) {
  return prisma.claim.findMany({
    where: { verificationStatus: filter.status, type: filter.type },
    orderBy: [{ type: 'asc' }, { id: 'asc' }],
  });
}

export function getClaim(id: number) {
  return prisma.claim.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' } } } });
}

export async function claimCounts(): Promise<Record<ClaimStatus, number>> {
  const rows = await prisma.claim.groupBy({ by: ['verificationStatus'], _count: true });
  const counts = { draft: 0, verified: 0, rejected: 0, retired: 0 };
  for (const r of rows) if (r.verificationStatus in counts) counts[r.verificationStatus as ClaimStatus] = r._count;
  return counts;
}

/**
 * The facts every gate reads: the person's own answers (CandidateFact) and
 * the verified claims they allow outside use (claims/facts.ts).
 */
export async function gateFacts(): Promise<FactLike[]> {
  const [answered, verified] = await Promise.all([listFacts(), prisma.claim.findMany({ where: { verificationStatus: 'verified' } })]);
  return [...answered, ...claimFacts(verified.map(toRecord), answered)];
}

/** The verified claims as records: what a tailoring draft may stand on (ADR 1032). */
export async function verifiedClaims(): Promise<ClaimRecord[]> {
  const rows = await prisma.claim.findMany({ where: { verificationStatus: 'verified' }, orderBy: { id: 'asc' } });
  return rows.map(toRecord);
}
