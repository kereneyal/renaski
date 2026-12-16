import { createHash } from 'node:crypto';
import { z } from 'zod';

/*
 * A claim: one atomic, checkable fact about the candidate (ADR 1006, spec
 * §6.2). Pure — the shapes, the rules, and what a change does. The store
 * writes what these return.
 *
 * The rules that matter:
 * - Only the person verifies. `origin` import/ai always lands as `draft`.
 * - A verified claim the system wants changed goes through the approval
 *   queue; the person's own edit is its own approval.
 * - `confidential` and `secret` claims never leave this machine: external use
 *   is off for them whatever the flag says.
 */

export const CLAIM_TYPES = ['experience', 'achievement', 'skill', 'education', 'certification', 'project', 'language', 'other'] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

export const CLAIM_STATUSES = ['draft', 'verified', 'rejected', 'retired'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const SENSITIVITIES = ['normal', 'confidential', 'secret'] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

export const CLAIM_ORIGINS = ['user', 'import', 'ai'] as const;
export type ClaimOrigin = (typeof CLAIM_ORIGINS)[number];

const MAX_TEXT = 2_000;
const MAX_FIELD = 200;
const MAX_LIST = 60;

const optionalLine = z
  .string()
  .trim()
  .max(MAX_FIELD)
  .nullish()
  .transform((v) => (v ? v : null));

const MetricSchema = z.object({
  value: z.number(),
  unit: z.string().max(20),
  text: z.string().max(60),
});
export type Metric = z.infer<typeof MetricSchema>;

const EvidenceSchema = z.object({
  kind: z.enum(['resume', 'document', 'link', 'note']),
  source: z.string().trim().max(MAX_FIELD),
  quote: z.string().trim().max(MAX_TEXT).optional(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

/** Everything about a claim that a version records. */
export const ClaimFieldsSchema = z.object({
  type: z.enum(CLAIM_TYPES),
  canonicalText: z.string().trim().min(1).max(MAX_TEXT),
  employer: optionalLine,
  role: optionalLine,
  project: optionalLine,
  startDate: optionalLine,
  endDate: optionalLine,
  metrics: z.array(MetricSchema).max(MAX_LIST).default([]),
  skills: z.array(z.string().trim().min(1).max(MAX_FIELD)).max(MAX_LIST).default([]),
  evidence: z.array(EvidenceSchema).max(MAX_LIST).default([]),
  approvedVariants: z.array(z.string().trim().min(1).max(MAX_TEXT)).max(MAX_LIST).default([]),
  sensitivity: z.enum(SENSITIVITIES).default('normal'),
  externalUseAllowed: z.boolean().default(true),
});
export type ClaimFields = z.infer<typeof ClaimFieldsSchema>;

export interface ClaimRecord extends ClaimFields {
  id: number;
  verificationStatus: ClaimStatus;
  origin: ClaimOrigin;
  confidence: number | null;
  version: number;
}

/** Whitespace, case and punctuation do not make a fact a different fact. */
export function textKey(text: string): string {
  const norm = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[֑-ׇ]/g, '') // Hebrew points and cantillation
    .replace(/[^\p{L}\p{N}%$€₪]+/gu, ' ')
    .trim();
  return createHash('sha256').update(norm).digest('hex').slice(0, 32);
}

const NUMBER = /(?<![\p{L}\d])([$€£₪]?)(\d{1,3}(?:[,.]\d{3})+|\d+(?:\.\d+)?)\s*(%|percent|k|m|million|billion|bn|x)?(?![\p{L}\d])/giu;

/** The numbers a text states, each with its unit — what the fact gate holds the claim to. */
export function metricsIn(text: string): Metric[] {
  const out: Metric[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const [whole, currency, digits, suffix] = m;
    const value = Number(digits!.replace(/,(?=\d{3}\b)/g, '').replace(/\.(?=\d{3}\b)/g, ''));
    if (!Number.isFinite(value)) continue;
    // A bare year is a date, not a metric.
    if (!currency && !suffix && /^(19|20)\d{2}$/.test(digits!)) continue;
    const unit = currency ? 'money' : suffix ? (/%|percent/i.test(suffix) ? 'pct' : suffix.toLowerCase()) : 'count';
    out.push({ value, unit, text: whole!.trim() });
  }
  return out.slice(0, MAX_LIST);
}

/** Whether the claim may be used in anything that leaves this machine (a resume, a letter, a message). */
export function usableExternally(c: Pick<ClaimRecord, 'verificationStatus' | 'sensitivity' | 'externalUseAllowed'>): boolean {
  return c.verificationStatus === 'verified' && c.sensitivity === 'normal' && c.externalUseAllowed;
}

export type ClaimMove = 'verify' | 'reject' | 'retire' | 'restore';

const MOVES: Record<ClaimMove, { from: ClaimStatus[]; to: ClaimStatus }> = {
  verify: { from: ['draft', 'rejected'], to: 'verified' },
  reject: { from: ['draft'], to: 'rejected' },
  retire: { from: ['verified'], to: 'retired' },
  restore: { from: ['retired', 'rejected'], to: 'draft' },
};

/** The status after `move`, or null when the move does not apply. Only the person makes these moves. */
export function nextClaimStatus(from: ClaimStatus, move: ClaimMove): ClaimStatus | null {
  return MOVES[move].from.includes(from) ? MOVES[move].to : null;
}

/** The fields of `after` that differ from `before` — what an approval shows and a version records. */
export function changedFields(before: ClaimFields, after: ClaimFields): (keyof ClaimFields)[] {
  return (Object.keys(ClaimFieldsSchema.shape) as (keyof ClaimFields)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}

/** A change the person did not type needs their yes when it touches a verified claim. */
export function changeNeedsApproval(status: ClaimStatus, by: 'user' | 'import' | 'ai'): boolean {
  return status === 'verified' && by !== 'user';
}

/** Confidential and secret claims are never for outside use, whatever was ticked. */
export function normalizeFields(fields: ClaimFields): ClaimFields {
  const skills = [...new Map(fields.skills.map((s) => [s.toLowerCase(), s])).values()];
  const variants = [...new Set(fields.approvedVariants.filter((v) => v !== fields.canonicalText))];
  return {
    ...fields,
    skills,
    approvedVariants: variants,
    externalUseAllowed: fields.sensitivity === 'normal' ? fields.externalUseAllowed : false,
  };
}

/** A human-readable account of a proposed change, for the approval screen: field by field, before and after. */
export function describeChange(before: ClaimFields, after: ClaimFields): string {
  const lines: string[] = [];
  for (const k of changedFields(before, after)) {
    lines.push(`${k}:`, `  before: ${JSON.stringify(before[k])}`, `  after:  ${JSON.stringify(after[k])}`);
  }
  return lines.join('\n');
}
