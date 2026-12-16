import type { ResearchFact } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { employerKey, hiringName } from '../employer';
import { readEvidence } from '../verification/prompts';
import {
  RESEARCH_CONFIDENCE,
  RESEARCH_KINDS,
  RESEARCH_SUBJECTS,
  ResearchFieldsSchema,
  draftsFromVerification,
  expiryOf,
  type ResearchFields,
  type ResearchRecord,
} from './model';

/*
 * Research facts (ADR 1014): the only file that touches `research_fact`.
 * Every write is either the person's own (a POST from the page, which also
 * confirms what they saved) or an import of the "Is it real?" check's
 * findings, which land unverified and unconfirmed.
 */

export class ResearchError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'stale' | 'not_allowed' | 'no_company',
  ) {
    super(message);
    this.name = 'ResearchError';
  }
}

const pick = <T extends string>(list: readonly T[], v: string, fallback: T): T => ((list as readonly string[]).includes(v) ? (v as T) : fallback);

export function toResearchRecord(row: ResearchFact): ResearchRecord {
  return {
    companyName: row.companyName,
    subject: pick(RESEARCH_SUBJECTS, row.subject, 'other'),
    statement: row.statement,
    sourceUrl: row.sourceUrl,
    sourceTitle: row.sourceTitle,
    sourceDate: row.sourceDate,
    kind: pick(RESEARCH_KINDS, row.kind, 'unverified'),
    confidence: pick(RESEARCH_CONFIDENCE, row.confidence, 'low'),
    expiresAt: row.expiresAt,
    collectedAt: row.collectedAt,
    confirmedAt: row.confirmedAt,
    retiredAt: row.retiredAt,
  };
}

function keyFor(companyName: string): string {
  const key = employerKey(companyName);
  if (!key) throw new ResearchError('the company name has no letters to file it under', 'no_company');
  return key;
}

/** The person's own finding: confirmed as they save it. */
export async function createResearch(input: ResearchFields, jobId: number | null = null): Promise<ResearchFact> {
  const fields = ResearchFieldsSchema.parse(input);
  const now = new Date();
  const row = await prisma.researchFact.create({
    data: { ...fields, employerKey: keyFor(fields.companyName), jobId, collectedAt: now, expiresAt: expiryOf(fields, now), origin: 'user', confirmedAt: now },
  });
  await recordEvent({ actor: 'user', action: 'research.created', entityType: 'research', entityId: row.id, afterRef: `v${row.version}`, details: { subject: row.subject, kind: row.kind } });
  return row;
}

/**
 * The "Is it real?" check's findings for a job, kept as research drafts:
 * unverified, low confidence, unconfirmed. A finding already filed under the
 * company with the same source and words is skipped.
 */
export async function importVerificationFindings(jobId: number): Promise<{ added: number; skipped: number; employerKey: string }> {
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    select: { employer: true, company: { select: { name: true, atsType: true } }, verifications: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  if (!job) throw new ResearchError(`job ${jobId} not found`, 'not_found');
  const companyName = hiringName(job.employer, job.company);
  if (!companyName) throw new ResearchError('the posting names no company', 'no_company');
  const key = keyFor(companyName);
  const verification = job.verifications[0];
  const drafts = verification ? draftsFromVerification(readEvidence(verification.evidence)) : [];
  const held = new Set(
    (await prisma.researchFact.findMany({ where: { employerKey: key }, select: { sourceUrl: true, statement: true } })).map((r) => `${r.sourceUrl}\n${r.statement.toLowerCase()}`),
  );
  const collectedAt = verification?.createdAt ?? new Date();
  let added = 0;
  for (const d of drafts) {
    if (held.has(`${d.sourceUrl}\n${d.statement.toLowerCase()}`)) continue;
    const fields = { companyName, subject: d.subject, statement: d.statement, sourceUrl: d.sourceUrl, sourceTitle: null, sourceDate: null, kind: 'unverified' as const, confidence: 'low' as const, expiresAt: null };
    const row = await prisma.researchFact.create({
      data: { ...fields, employerKey: key, jobId, collectedAt, expiresAt: expiryOf(fields, collectedAt), origin: 'ai', confirmedAt: null },
    });
    await recordEvent({ actor: 'ai', action: 'research.created', entityType: 'research', entityId: row.id, afterRef: `v${row.version}`, details: { from: 'verification', verification: verification?.id } });
    added++;
  }
  return { added, skipped: drafts.length - added, employerKey: key };
}

/** The person's edit, which also confirms the finding as it now reads. */
export async function editResearch(id: number, input: ResearchFields, expectedVersion: number): Promise<ResearchFact> {
  const fields = ResearchFieldsSchema.parse(input);
  const current = await prisma.researchFact.findUnique({ where: { id } });
  if (!current) throw new ResearchError(`research ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new ResearchError('the finding changed since this page was opened', 'stale');
  const row = await prisma.researchFact.update({
    where: { id, version: expectedVersion },
    data: { ...fields, employerKey: keyFor(fields.companyName), expiresAt: expiryOf(fields, current.collectedAt), confirmedAt: new Date(), version: { increment: 1 } },
  });
  await recordEvent({ actor: 'user', action: 'research.edited', entityType: 'research', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}` });
  return row;
}

export type ResearchMove = 'confirm' | 'retire' | 'restore';

export async function moveResearch(id: number, move: ResearchMove, expectedVersion: number): Promise<ResearchFact> {
  const current = await prisma.researchFact.findUnique({ where: { id } });
  if (!current) throw new ResearchError(`research ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new ResearchError('the finding changed since this page was opened', 'stale');
  const allowed = move === 'restore' ? current.retiredAt !== null : current.retiredAt === null && (move !== 'confirm' || current.confirmedAt === null);
  if (!allowed) throw new ResearchError(`this finding cannot be ${move}ed now`, 'not_allowed');
  const now = new Date();
  const row = await prisma.researchFact.update({
    where: { id, version: expectedVersion },
    data: { ...(move === 'confirm' ? { confirmedAt: now } : move === 'retire' ? { retiredAt: now } : { retiredAt: null }), version: { increment: 1 } },
  });
  await recordEvent({ actor: 'user', action: 'research.status.changed', entityType: 'research', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}`, details: { move } });
  return row;
}

export function listResearch(filter: { employerKey?: string } = {}) {
  return prisma.researchFact.findMany({ where: { employerKey: filter.employerKey }, orderBy: [{ companyName: 'asc' }, { subject: 'asc' }, { id: 'asc' }] });
}

export function getResearch(id: number) {
  return prisma.researchFact.findUnique({ where: { id } });
}

/** The companies with research on file, with their counts, for the page's picker. */
export async function researchCompanies(): Promise<{ employerKey: string; companyName: string; count: number }[]> {
  const rows = await prisma.researchFact.groupBy({ by: ['employerKey'], _count: true, _max: { companyName: true }, orderBy: { employerKey: 'asc' } });
  return rows.map((r) => ({ employerKey: r.employerKey, companyName: r._max.companyName ?? r.employerKey, count: r._count }));
}

/** ADR 1037: per company, the findings not retired, split by whether they are still current at `now`. */
export async function researchCounts(keys: readonly string[], now: Date): Promise<Map<string, { current: number; expired: number }>> {
  const out = new Map<string, { current: number; expired: number }>();
  if (keys.length === 0) return out;
  const rows = await prisma.researchFact.findMany({ where: { employerKey: { in: [...keys] }, retiredAt: null }, select: { employerKey: true, expiresAt: true } });
  for (const r of rows) {
    const entry = out.get(r.employerKey) ?? { current: 0, expired: 0 };
    if (r.expiresAt.getTime() > now.getTime()) entry.current++;
    else entry.expired++;
    out.set(r.employerKey, entry);
  }
  return out;
}
