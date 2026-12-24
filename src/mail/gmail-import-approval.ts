import { prisma } from '../db';
import { GMAIL_IMPORT_POLICY_VERSION, checkConsent } from './gmail-import-policy';
import { hasValidAcknowledgement, importFingerprint, type AckInput } from './gmail-import-ack';
import { SOURCE_PARSER_VERSION } from './gmail-import-sources';
import { readImportSettings } from './gmail-import-store';
import type { PreviewCandidate, PreviewResult } from './gmail-import-run';
import type { PreviewOnlyItem, ReviewPosting } from './gmail-import-plan';

/*
 * Preview persistence and the explicit approval of it. No Gmail, Keychain or AI
 * call happens here: the preview was made by the run path, and this only
 * stores it, checks it, and records the person's approval. The approval never
 * imports anything.
 */

const PREVIEW_TTL_MS = 60 * 60_000;
const MAX_STORED_CANDIDATES = 50;

export interface StoredPreviewSummary {
  window: PreviewResult['window'];
  messagesBySource: PreviewResult['messagesBySource'];
  counts: PreviewResult['counts'];
  refused: PreviewResult['refused'];
  wouldWrite: number;
  remaining: boolean;
  candidates: PreviewCandidate[];
  candidatesTruncated: boolean;
  /** Absent in previews stored before this field existed. */
  previewOnly?: PreviewOnlyItem[];
  /** Review and skipped postings, capped like candidates. Absent in previews stored before this field existed. */
  postings?: ReviewPosting[];
  postingsTruncated?: boolean;
}

export type PreviewStatus = 'none' | 'valid' | 'expired' | 'used' | 'parser-updated' | 'settings-changed';

export interface ImportPanelView {
  status: PreviewStatus;
  /** Whether an approval for the current settings exists right now. */
  approved: boolean;
  preview: { id: number; fingerprint: string; expiresAt: Date; summary: StoredPreviewSummary } | null;
}

/** Keeps the preview for one hour. The candidates are capped; the counts are not. */
export async function storePreview(input: { preview: PreviewResult; policyVersion?: string; now: Date }): Promise<{ id: number; expiresAt: Date }> {
  const p = input.preview;
  const summary: StoredPreviewSummary = {
    window: p.window,
    messagesBySource: p.messagesBySource,
    counts: p.counts,
    refused: p.refused,
    wouldWrite: p.wouldWrite,
    remaining: p.remaining,
    candidates: p.candidates.slice(0, MAX_STORED_CANDIDATES),
    candidatesTruncated: p.candidates.length > MAX_STORED_CANDIDATES,
    previewOnly: p.previewOnly.slice(0, MAX_STORED_CANDIDATES),
    postings: p.postings.slice(0, MAX_STORED_CANDIDATES),
    postingsTruncated: p.postings.length > MAX_STORED_CANDIDATES,
  };
  const expiresAt = new Date(input.now.getTime() + PREVIEW_TTL_MS);
  const row = await prisma.gmailImportPreview.create({
    data: {
      fingerprint: p.fingerprint,
      parserVersion: p.parserVersion,
      policyVersion: input.policyVersion ?? GMAIL_IMPORT_POLICY_VERSION,
      createdAt: input.now,
      expiresAt,
      summary: JSON.stringify(summary),
    },
    select: { id: true },
  });
  return { id: row.id, expiresAt };
}

/** The panel's state: the latest preview, and why it is or is not usable now. Reads only. */
export async function importPanelView(input: AckInput & { now: Date }): Promise<ImportPanelView> {
  const current = importFingerprint(input);
  const approved = await hasValidAcknowledgement(input);
  const row = await prisma.gmailImportPreview.findFirst({ orderBy: { id: 'desc' } });
  if (!row) return { status: 'none', approved, preview: null };
  const summary = JSON.parse(row.summary) as StoredPreviewSummary;
  const base = { approved, preview: { id: row.id, fingerprint: row.fingerprint, expiresAt: row.expiresAt, summary } };
  if (row.usedAt) return { ...base, status: 'used' };
  if (row.expiresAt.getTime() <= input.now.getTime()) return { ...base, status: 'expired' };
  if (row.parserVersion !== SOURCE_PARSER_VERSION) return { ...base, status: 'parser-updated' };
  if (row.fingerprint !== current) return { ...base, status: 'settings-changed' };
  return { ...base, status: 'valid' };
}

export type ApproveRefusal =
  | 'flag-off'
  | 'no-consent'
  | 'no-preview'
  | 'fingerprint-mismatch'
  | 'used'
  | 'expired'
  | 'parser-updated'
  | 'settings-changed';

/**
 * Records the person's approval of one stored preview. Refused unless the flag is on, consent is valid, the
 * preview is the latest one, unused, unexpired, made by this parser version, and its fingerprint is the current one.
 * A double submit is safe: the second finds the preview used and the approval already in place, and nothing is created twice.
 */
export async function approvePreview(input: { previewId: number; shownFingerprint: string; query: string; flag: boolean; now: Date }): Promise<{ ok: true; created: boolean } | { ok: false; reason: ApproveRefusal }> {
  if (!input.flag) return { ok: false, reason: 'flag-off' };
  const { settings } = await readImportSettings();
  if (!settings.consent || !checkConsent(settings).ok || !settings.consent.limits) return { ok: false, reason: 'no-consent' };
  const ack: AckInput = { query: input.query, allowlist: settings.allowlist, limits: settings.consent.limits };
  const current = importFingerprint(ack);

  return prisma.$transaction(async (tx) => {
    const ackExists = async (): Promise<boolean> => (await tx.gmailImportAck.findFirst({ where: { fingerprint: current }, select: { id: true } })) !== null;
    const row = await tx.gmailImportPreview.findUnique({ where: { id: input.previewId } });
    if (!row) return { ok: false, reason: 'no-preview' } as const;
    if (row.fingerprint !== input.shownFingerprint) return { ok: false, reason: 'fingerprint-mismatch' } as const;
    if (row.usedAt) {
      // A repeated submit: safe when the approval for these settings is already in place.
      if (row.fingerprint === current && (await ackExists())) return { ok: true, created: false } as const;
      return { ok: false, reason: 'used' } as const;
    }
    if (row.expiresAt.getTime() <= input.now.getTime()) return { ok: false, reason: 'expired' } as const;
    if (row.parserVersion !== SOURCE_PARSER_VERSION) return { ok: false, reason: 'parser-updated' } as const;
    if (row.fingerprint !== current) return { ok: false, reason: 'settings-changed' } as const;
    // Claim the preview atomically: a concurrent second submit updates zero rows and is refused above.
    const claimed = await tx.gmailImportPreview.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: input.now } });
    if (claimed.count !== 1) return { ok: false, reason: 'used' } as const;
    if (await ackExists()) return { ok: true, created: false } as const;
    await tx.gmailImportAck.create({ data: { fingerprint: current, acknowledgedAt: input.now } });
    return { ok: true, created: true } as const;
  });
}

/** Cancels every approval. The next run needs a new preview and a new approval. Returns how many were removed. */
export async function revokeApproval(): Promise<number> {
  const removed = await prisma.gmailImportAck.deleteMany({});
  return removed.count;
}
