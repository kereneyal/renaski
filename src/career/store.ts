import type { CareerItem as CareerItemRow, CareerSource as CareerSourceRow, Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import type { Metric } from '../claims/model';
import {
  MAX_SOURCE_TEXT,
  draftItemsFromText,
  sanitizeFilename,
  type CareerItemFields,
  type EvidenceLevel,
  type ItemKind,
  type ItemStatus,
  type Readiness,
} from './model';

/*
 * ADR 1039: the only file that touches `career_source` / `career_item`. A
 * new import is a new version — the uploaded file or pasted text is never
 * rewritten, and nothing here deletes an earlier version. Every item from
 * extraction lands `status: 'draft'`; only `confirmItem` / `rejectItem`
 * (the person's own action on the Career Master page) can move it, and
 * nothing in this file ever writes `confirmed` on its own.
 */

export class CareerError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'stale' | 'too_long',
  ) {
    super(message);
    this.name = 'CareerError';
  }
}

export interface CareerSourceRecord {
  id: number;
  version: number;
  filename: string | null;
  rawText: string;
  readiness: Readiness;
  importedAt: Date;
}

export interface CareerItemRecord extends CareerItemFields {
  id: number;
  sourceId: number;
  status: ItemStatus;
  metrics: Metric[];
  sourceQuote: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const readinessOf = (raw: string): Readiness => (raw === 'ready' ? 'ready' : 'draft');

function toSource(r: CareerSourceRow): CareerSourceRecord {
  return { id: r.id, version: r.version, filename: r.filename, rawText: r.rawText, readiness: readinessOf(r.readiness), importedAt: r.importedAt };
}

function toItem(r: CareerItemRow): CareerItemRecord {
  return {
    id: r.id,
    sourceId: r.sourceId,
    kind: r.kind as ItemKind,
    text: r.text,
    evidenceLevel: r.evidenceLevel as EvidenceLevel,
    employer: r.employer,
    role: r.role,
    startDate: r.startDate,
    endDate: r.endDate,
    context: r.context,
    metrics: JSON.parse(r.metrics || '[]'),
    skills: JSON.parse(r.skills || '[]'),
    sourceQuote: r.sourceQuote,
    status: r.status as ItemStatus,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export async function listSources(): Promise<CareerSourceRecord[]> {
  const rows = await prisma.careerSource.findMany({ orderBy: { version: 'desc' } });
  return rows.map(toSource);
}

export async function getSource(id: number): Promise<CareerSourceRecord | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = await prisma.careerSource.findUnique({ where: { id } });
  return row ? toSource(row) : null;
}

export async function listItems(sourceId?: number): Promise<CareerItemRecord[]> {
  const rows = await prisma.careerItem.findMany({ where: sourceId ? { sourceId } : undefined, orderBy: [{ id: 'asc' }] });
  return rows.map(toItem);
}

export async function getItem(id: number): Promise<CareerItemRecord | null> {
  const row = await prisma.careerItem.findUnique({ where: { id } });
  return row ? toItem(row) : null;
}

/** Items a resume suggestion may read: every confirmed one, whatever its evidence level (the gate reads the level itself). */
export async function confirmedItems(): Promise<CareerItemRecord[]> {
  const rows = await prisma.careerItem.findMany({ where: { status: 'confirmed' }, orderBy: [{ id: 'asc' }] });
  return rows.map(toItem);
}

/**
 * A new source version, read for its draft items and stored with them in
 * one transaction. Nothing is marked reviewed. Logged by reference only —
 * never the text.
 */
export async function createSource(rawText: string, filename: string | null): Promise<{ source: CareerSourceRecord; draftCount: number }> {
  const text = rawText.slice(0, MAX_SOURCE_TEXT);
  if (rawText.length > MAX_SOURCE_TEXT) throw new CareerError('source text too long', 'too_long');
  const drafts = draftItemsFromText(text);
  const latest = await prisma.careerSource.findFirst({ orderBy: { version: 'desc' }, select: { version: true } });
  const version = (latest?.version ?? 0) + 1;
  const row = await prisma.$transaction(async (tx) => {
    const source = await tx.careerSource.create({ data: { version, filename: sanitizeFilename(filename), rawText: text, readiness: 'draft' } });
    if (drafts.length > 0) {
      await tx.careerItem.createMany({
        data: drafts.map((d) => ({
          sourceId: source.id,
          kind: d.kind,
          text: d.text,
          evidenceLevel: d.evidenceLevel,
          employer: d.employer,
          role: d.role,
          startDate: d.startDate,
          endDate: d.endDate,
          context: d.context,
          metrics: JSON.stringify(d.metrics),
          skills: JSON.stringify(d.skills),
          sourceQuote: d.sourceQuote,
          status: 'draft',
        })),
      });
    }
    return source;
  });
  await recordEvent({ actor: 'user', action: 'career.source.imported', entityType: 'career_source', entityId: row.id, details: { version, draftCount: drafts.length } });
  return { source: toSource(row), draftCount: drafts.length };
}

/**
 * Re-read an existing source's stored text with the current extractor, as a
 * fresh version. Non-destructive: the original version and its items stay for
 * traceability — this only adds a new, clean version beside them. The fix path
 * for a version imported by an earlier, noisier extractor (ADR 1039).
 */
export async function reprocessSource(id: number): Promise<{ source: CareerSourceRecord; draftCount: number }> {
  const existing = await prisma.careerSource.findUnique({ where: { id } });
  if (!existing) throw new CareerError(`career source ${id} not found`, 'not_found');
  const result = await createSource(existing.rawText, existing.filename);
  await recordEvent({ actor: 'user', action: 'career.source.reprocessed', entityType: 'career_source', entityId: result.source.id, details: { fromVersion: existing.version, draftCount: result.draftCount } });
  return result;
}

export async function setReadiness(id: number, readiness: Readiness): Promise<CareerSourceRecord> {
  const row = await prisma.careerSource.update({ where: { id }, data: { readiness } });
  await recordEvent({ actor: 'user', action: 'career.source.readiness', entityType: 'career_source', entityId: id, details: { readiness } });
  return toSource(row);
}

/** The person's own entry, typed directly: it lands confirmed, since nobody but the person wrote it — the evidence level still decides if it may ever be used as achieved. */
export async function createManualItem(sourceId: number, fields: CareerItemFields): Promise<CareerItemRecord> {
  const row = await prisma.careerItem.create({
    data: { sourceId, kind: fields.kind, text: fields.text, evidenceLevel: fields.evidenceLevel, employer: fields.employer, role: fields.role, startDate: fields.startDate, endDate: fields.endDate, context: fields.context, skills: JSON.stringify(fields.skills), metrics: '[]', status: 'confirmed' },
  });
  await recordEvent({ actor: 'user', action: 'career.item.added', entityType: 'career_item', entityId: row.id, details: { kind: row.kind, evidenceLevel: row.evidenceLevel } });
  return toItem(row);
}

async function moveItem(id: number, expectedVersion: number, data: Prisma.CareerItemUpdateInput, action: 'career.item.confirmed' | 'career.item.rejected'): Promise<CareerItemRecord> {
  const current = await prisma.careerItem.findUnique({ where: { id } });
  if (!current) throw new CareerError(`career item ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new CareerError('the item changed since this page was opened', 'stale');
  const done = await prisma.careerItem.updateMany({ where: { id, version: expectedVersion }, data: { ...data, version: { increment: 1 } } });
  if (done.count === 0) throw new CareerError('the item changed since this page was opened', 'stale');
  await recordEvent({ actor: 'user', action, entityType: 'career_item', entityId: id });
  return toItem((await prisma.careerItem.findUnique({ where: { id } }))!);
}

/** The person's review: this item is theirs as recorded — never a claim that extraction read it right by itself. */
export function confirmItem(id: number, expectedVersion: number): Promise<CareerItemRecord> {
  return moveItem(id, expectedVersion, { status: 'confirmed' }, 'career.item.confirmed');
}

export function rejectItem(id: number, expectedVersion: number): Promise<CareerItemRecord> {
  return moveItem(id, expectedVersion, { status: 'rejected' }, 'career.item.rejected');
}

export async function editItem(id: number, fields: CareerItemFields, expectedVersion: number): Promise<CareerItemRecord> {
  const current = await prisma.careerItem.findUnique({ where: { id } });
  if (!current) throw new CareerError(`career item ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new CareerError('the item changed since this page was opened', 'stale');
  const done = await prisma.careerItem.updateMany({
    where: { id, version: expectedVersion },
    data: { kind: fields.kind, text: fields.text, evidenceLevel: fields.evidenceLevel, employer: fields.employer, role: fields.role, startDate: fields.startDate, endDate: fields.endDate, context: fields.context, skills: JSON.stringify(fields.skills), version: { increment: 1 } },
  });
  if (done.count === 0) throw new CareerError('the item changed since this page was opened', 'stale');
  await recordEvent({ actor: 'user', action: 'career.item.edited', entityType: 'career_item', entityId: id, details: { kind: fields.kind, evidenceLevel: fields.evidenceLevel } });
  return toItem((await prisma.careerItem.findUnique({ where: { id } }))!);
}

export async function deleteItem(id: number): Promise<boolean> {
  const done = await prisma.careerItem.deleteMany({ where: { id } });
  if (done.count === 0) return false;
  await recordEvent({ actor: 'user', action: 'career.item.deleted', entityType: 'career_item', entityId: id });
  return true;
}
