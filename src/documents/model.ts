import { createHash } from 'node:crypto';
import { z } from 'zod';

/*
 * The documents kept for a job (ADR 1017, spec §6.8, §7.7, MVP criterion 7).
 * Pure: the shapes, the life of a document and which claims it rests on.
 *
 * The rules that matter:
 * - A document is the exact file: its bytes, their hash and the text read
 *   out of them. It is never rewritten; a changed file is a new version.
 * - Every document names the job it is for and the verified claims it
 *   uses. `claimsUsed` finds them in the text by code, never by a model,
 *   and the person can add or take one away.
 * - Approval is of the exact bytes (their hash) and passes the fact gate
 *   first; "sent" records what the person sent and to whom, and only an
 *   approved document whose bytes still match can be marked so. Nothing is
 *   sent from here.
 */

export const DOC_KINDS = ['resume', 'cover_letter', 'other'] as const;
export type DocKind = (typeof DOC_KINDS)[number];

const DOC_ORIGINS = ['upload', 'pack', 'letter'] as const;
export type DocOrigin = (typeof DOC_ORIGINS)[number];

const DOC_STATUSES = ['draft', 'approved', 'sent'] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];

export const SEND_CHANNELS = ['ats', 'email', 'recruiter', 'referral', 'other'] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];

const MAX_NAME = 200;

export const DocFieldsSchema = z.object({
  kind: z.enum(DOC_KINDS),
  name: z.string().trim().min(1).max(MAX_NAME),
  origin: z.enum(DOC_ORIGINS),
  sourceRef: z.string().max(MAX_NAME).nullish().transform((v) => v ?? null),
  fileName: z.string().trim().min(1).max(MAX_NAME),
  mimeType: z.string().min(1).max(MAX_NAME),
});
export type DocFields = z.infer<typeof DocFieldsSchema>;

export const SentFieldsSchema = z.object({
  sentTo: z.string().trim().min(1).max(MAX_NAME),
  channel: z.enum(SEND_CHANNELS),
});
export type SentFields = z.infer<typeof SentFieldsSchema>;

/** The hash an approval binds to: the exact bytes. */
export function fileHash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The next version of a job's documents of one kind: one more than the highest. */
export function nextVersion(existing: readonly number[]): number {
  return existing.reduce((a, b) => Math.max(a, b), 0) + 1;
}

export type DocMove = 'approve' | 'unapprove' | 'mark_sent';

const MOVES: Record<DocMove, { from: DocStatus[]; to: DocStatus }> = {
  approve: { from: ['draft'], to: 'approved' },
  unapprove: { from: ['approved'], to: 'draft' },
  mark_sent: { from: ['approved'], to: 'sent' },
};

/** The status after `move`, or null when it does not apply. */
export function nextDocStatus(from: DocStatus, move: DocMove): DocStatus | null {
  return MOVES[move].from.includes(from) ? MOVES[move].to : null;
}

export function docStatusOf(s: string): DocStatus {
  return (DOC_STATUSES as readonly string[]).includes(s) ? (s as DocStatus) : 'draft';
}

/** Approved, or sent, and the bytes are still the ones approved. */
export function isDocApproved(d: { status: string; approvedHash: string | null; sha256: string }): boolean {
  return (d.status === 'approved' || d.status === 'sent') && d.approvedHash === d.sha256;
}

/** Words too common to say a claim is there. */
const COMMON = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'our', 'their', 'was', 'were', 'have', 'has', 'של', 'עם', 'את', 'על', 'כדי']);

/** Of a claim's own words, the share one line must hold for the claim to count as written there. */
const LINE_SHARE = 0.6;
/** A claim of fewer words than this is matched only whole. */
const MIN_WORDS = 3;

function normalize(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%+#]+/gu, ' ')
    .trim();
}

function contentWords(s: string): string[] {
  return [...new Set(normalize(s).split(' '))].filter((w) => (w.length >= 3 || /\d/.test(w)) && !COMMON.has(w));
}

export interface UsableClaim {
  id: number;
  canonicalText: string;
  approvedVariants: readonly string[];
}

/**
 * The claims a document's text uses: a claim whose text, or one of its
 * approved wordings, is written in it whole, or whose own words fill most of
 * one line of it. In the order the claims came in.
 */
export function claimsUsed(text: string, claims: readonly UsableClaim[]): number[] {
  const whole = ` ${normalize(text)} `;
  const lines = text
    .split(/\n+/)
    .map((l) => new Set(normalize(l).split(' ')))
    .filter((l) => l.size > 0);
  const used: number[] = [];
  for (const claim of claims) {
    const wordings = [claim.canonicalText, ...claim.approvedVariants].filter((w) => w.trim().length > 0);
    const hit = wordings.some((w) => {
      const n = normalize(w);
      if (n.length > 0 && whole.includes(` ${n} `)) return true;
      const words = contentWords(w);
      if (words.length < MIN_WORDS) return false;
      return lines.some((line) => words.filter((x) => line.has(x)).length / words.length >= LINE_SHARE);
    });
    if (hit) used.push(claim.id);
  }
  return used;
}

/** The ids a form sent, kept only when they name one of `known`. */
export function keptClaimIds(raw: readonly string[], known: ReadonlySet<number>): number[] {
  const ids = raw.map((v) => Number(v)).filter((n) => Number.isInteger(n) && known.has(n));
  return [...new Set(ids)];
}
