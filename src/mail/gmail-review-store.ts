import { prisma } from '../db';
import type { GmailReviewItem } from './gmail-read';
import type { InboxReviewConfidence, InboxReviewKind } from './inbox-review';
import { reviewKey, retentionCutoff } from './gmail-daily';

/*
 * The only file that writes the review list (ADR 1041 gap 2 and 3). A row is
 * metadata: a salted hash, the suggested kind, a confidence and the mail's
 * date. Subject, sender, body, links and the Gmail id never reach the table.
 */

export interface StoredReviewRow {
  msgKey: string;
  kind: InboxReviewKind;
  confidence: InboxReviewConfidence;
  receivedAt: Date | null;
}

export function toReviewRow(instanceId: string, item: GmailReviewItem): StoredReviewRow {
  return {
    msgKey: reviewKey(instanceId, item.gmailId),
    kind: item.review.kind,
    confidence: item.review.confidence,
    receivedAt: item.mail.date,
  };
}

/** Adds rows not yet kept. A message already kept is skipped, so a repeated scan adds nothing twice. */
export async function saveReviewRows(rows: readonly StoredReviewRow[], now: Date): Promise<number> {
  if (rows.length === 0) return 0;
  const result = await prisma.gmailReviewItem.createMany({
    data: rows.map((row) => ({ ...row, scannedAt: now })),
    skipDuplicates: true,
  });
  return result.count;
}

/** Deletes rows older than the retention window. Called only after a successful read. */
export async function pruneReviewRows(now: Date): Promise<number> {
  const result = await prisma.gmailReviewItem.deleteMany({ where: { scannedAt: { lt: retentionCutoff(now) } } });
  return result.count;
}

/** Local disconnect: forgets every kept row. Makes no network call. */
export async function clearStoredReviewRows(): Promise<number> {
  const result = await prisma.gmailReviewItem.deleteMany({});
  return result.count;
}

export interface ReviewListSummary {
  total: number;
  unseen: number;
  lastScannedAt: Date | null;
}

/** What the settings page says about the list: rows within retention, and those not yet seen there. */
export async function reviewListSummary(now: Date): Promise<ReviewListSummary> {
  const within = { scannedAt: { gte: retentionCutoff(now) } };
  const [total, unseen, latest] = await Promise.all([
    prisma.gmailReviewItem.count({ where: within }),
    prisma.gmailReviewItem.count({ where: { ...within, seenAt: null } }),
    prisma.gmailReviewItem.findFirst({ where: within, orderBy: { scannedAt: 'desc' }, select: { scannedAt: true } }),
  ]);
  return { total, unseen, lastScannedAt: latest?.scannedAt ?? null };
}

/** Marks what the page has now shown as seen, so the next visit counts only what is new. */
export async function markReviewListSeen(now: Date): Promise<void> {
  await prisma.gmailReviewItem.updateMany({ where: { seenAt: null }, data: { seenAt: now } });
}

/** A kept row as the review list shows it. It carries no key: nothing on the page can name a message. */
export interface ReviewListRow {
  id: number;
  kind: InboxReviewKind;
  confidence: InboxReviewConfidence;
  receivedAt: Date | null;
  scannedAt: Date;
  seen: boolean;
}

/** Rows within retention, newest scan first. */
export async function listReviewRows(now: Date): Promise<ReviewListRow[]> {
  const rows = await prisma.gmailReviewItem.findMany({
    where: { scannedAt: { gte: retentionCutoff(now) } },
    orderBy: [{ scannedAt: 'desc' }, { id: 'desc' }],
    take: 200,
    select: { id: true, kind: true, confidence: true, receivedAt: true, scannedAt: true, seenAt: true },
  });
  return rows.map((row) => ({ id: row.id, kind: row.kind as InboxReviewKind, confidence: row.confidence as InboxReviewConfidence, receivedAt: row.receivedAt, scannedAt: row.scannedAt, seen: row.seenAt !== null }));
}

/** The salted key of one kept row, for opening it. Used on the server only. */
export async function findReviewRowKey(id: number): Promise<{ msgKey: string } | null> {
  const row = await prisma.gmailReviewItem.findUnique({ where: { id }, select: { msgKey: true } });
  return row ? { msgKey: row.msgKey } : null;
}
