import type { JobDocument } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { gateFacts, toRecord } from '../claims/store';
import { usableExternally } from '../claims/model';
import { hiringName } from '../employer';
import { factCheck, type FactCheckResult } from '../resume/fact-check';
import { DocFieldsSchema, SentFieldsSchema, claimsUsed, docStatusOf, fileHash, keptClaimIds, nextDocStatus, nextVersion, type DocFields, type DocMove, type SentFields } from './model';

/*
 * The documents kept for a job (ADR 1017): the only file that touches
 * `job_document`. Every write is the person's own act from the page.
 * Nothing here sends: "sent" records what the person did themselves.
 */

export class DocumentError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'stale' | 'not_allowed' | 'blocked' | 'empty',
    readonly reasons: string[] = [],
  ) {
    super(message);
    this.name = 'DocumentError';
  }
}

async function verifiedClaims() {
  const rows = await prisma.claim.findMany({ where: { verificationStatus: 'verified' }, orderBy: { id: 'asc' } });
  return rows.map(toRecord);
}

/**
 * The fact gate's reading of a document's text: the verified claims it is
 * linked to and every verified one the person allows outside use, and the
 * gate's facts. Naming the company it goes to is not a claim.
 */
async function gateDocument(text: string, claimIds: readonly number[], addressee: string | null): Promise<FactCheckResult> {
  const [claims, facts] = await Promise.all([verifiedClaims(), gateFacts()]);
  const linked = new Set(claimIds);
  const sources = claims.filter((c) => linked.has(c.id) || usableExternally(c)).flatMap((c) => [c.canonicalText, ...c.approvedVariants]);
  return factCheck({ text, sources, facts, addressee });
}

async function jobAddressee(jobId: number): Promise<string | null> {
  const job = await prisma.job.findUnique({ where: { id: jobId }, select: { employer: true, company: { select: { name: true, atsType: true } } } });
  if (!job) throw new DocumentError(`job ${jobId} not found`, 'not_found');
  return hiringName(job.employer, job.company);
}

/** Keep a file for a job: a new version of its kind, linked to the verified claims its text uses, read by the gate. */
export async function keepDocument(jobId: number, input: DocFields, bytes: Buffer, text: string): Promise<JobDocument> {
  const fields = DocFieldsSchema.parse(input);
  if (bytes.length === 0 || text.trim().length === 0) throw new DocumentError('the file is empty', 'empty');
  const addressee = await jobAddressee(jobId);
  const claimIds = claimsUsed(text, await verifiedClaims());
  const gate = await gateDocument(text, claimIds, addressee);
  const row = await prisma.$transaction(async (tx) => {
    const versions = await tx.jobDocument.findMany({ where: { jobId, kind: fields.kind }, select: { version: true } });
    return tx.jobDocument.create({
      data: { ...fields, jobId, version: nextVersion(versions.map((v) => v.version)), bytes: new Uint8Array(bytes), sha256: fileHash(bytes), text, claimIds, gateVerdict: gate.verdict, gateNotes: gate.reasons },
    });
  });
  await recordEvent({ actor: 'user', action: 'document.kept', entityType: 'document', entityId: row.id, details: { job: jobId, kind: row.kind, version: row.version, origin: row.origin, claims: claimIds.length, gate: gate.verdict } });
  return row;
}

async function current(id: number, rev: number): Promise<JobDocument> {
  const row = await prisma.jobDocument.findUnique({ where: { id } });
  if (!row) throw new DocumentError(`document ${id} not found`, 'not_found');
  if (row.rev !== rev) throw new DocumentError('the document changed since this page was opened', 'stale');
  return row;
}

/**
 * The person's own say on which claims a document uses. The gate reads it
 * again with them; an approval is taken back, since what it rested on moved.
 * A sent document is a record and keeps the claims it went out with.
 */
export async function setDocumentClaims(id: number, raw: readonly string[], rev: number): Promise<JobDocument> {
  const doc = await current(id, rev);
  if (doc.status === 'sent') throw new DocumentError('a sent document is a record', 'not_allowed');
  const claimIds = keptClaimIds(raw, new Set((await verifiedClaims()).map((c) => c.id)));
  const gate = await gateDocument(doc.text, claimIds, await jobAddressee(doc.jobId));
  const row = await prisma.jobDocument.update({
    where: { id, rev },
    data: { claimIds, gateVerdict: gate.verdict, gateNotes: gate.reasons, rev: { increment: 1 }, ...(doc.status === 'approved' ? { status: 'draft', approvedHash: null, approvedAt: null } : {}) },
  });
  await recordEvent({ actor: 'user', action: 'document.claims.changed', entityType: 'document', entityId: id, beforeRef: `r${rev}`, afterRef: `r${row.rev}`, details: { claims: claimIds.length, gate: gate.verdict } });
  return row;
}

/** Approve the exact bytes (refused while the gate blocks), take it back, or record that the person sent it. */
export async function moveDocument(id: number, move: DocMove, rev: number, sent?: SentFields): Promise<JobDocument> {
  const doc = await current(id, rev);
  const to = nextDocStatus(docStatusOf(doc.status), move);
  if (!to) throw new DocumentError(`a ${doc.status} document cannot take ${move}`, 'not_allowed');
  const now = new Date();
  let data: Parameters<typeof prisma.jobDocument.update>[0]['data'];
  if (move === 'approve') {
    const gate = await gateDocument(doc.text, doc.claimIds, await jobAddressee(doc.jobId));
    if (gate.verdict === 'block') throw new DocumentError('the document says something no verified fact backs', 'blocked', gate.reasons);
    data = { status: to, approvedHash: doc.sha256, approvedAt: now, gateVerdict: gate.verdict, gateNotes: gate.reasons };
  } else if (move === 'unapprove') {
    data = { status: to, approvedHash: null, approvedAt: null };
  } else {
    if (doc.approvedHash !== doc.sha256) throw new DocumentError('the file is not the one approved', 'not_allowed');
    const fields = SentFieldsSchema.parse(sent);
    data = { status: to, sentAt: now, sentTo: fields.sentTo, sentChannel: fields.channel };
  }
  const row = await prisma.jobDocument.update({ where: { id, rev }, data: { ...data, rev: { increment: 1 } } });
  await recordEvent({ actor: 'user', action: 'document.status.changed', entityType: 'document', entityId: id, beforeRef: `r${rev}`, afterRef: `r${row.rev}`, details: { move, to: row.status, channel: row.sentChannel ?? undefined } });
  return row;
}

/** The person's delete. The event keeps the id, the job and the hash, never the file. */
export async function deleteDocument(id: number): Promise<number> {
  const doc = await prisma.jobDocument.findUnique({ where: { id }, select: { jobId: true, sha256: true } });
  if (!doc) throw new DocumentError(`document ${id} not found`, 'not_found');
  await prisma.jobDocument.delete({ where: { id } });
  await recordEvent({ actor: 'user', action: 'document.deleted', entityType: 'document', entityId: id, details: { job: doc.jobId, sha256: doc.sha256 } });
  return doc.jobId;
}

/** A job's documents, newest first, without their bytes. */
export function listDocuments(jobId: number) {
  return prisma.jobDocument.findMany({ where: { jobId }, orderBy: [{ kind: 'asc' }, { version: 'desc' }], omit: { bytes: true } });
}

export function getDocumentFile(id: number) {
  return prisma.jobDocument.findUnique({ where: { id }, select: { bytes: true, fileName: true, mimeType: true } });
}
