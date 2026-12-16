import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FactCheckResult } from '../resume/fact-check';
import { usableExternally, type ClaimRecord } from '../claims/model';

/*
 * The approved-answers library (ADR 1013, spec §7.8): answers to the
 * questions applications keep asking, written once, approved once, copied by
 * the person into a form. Pure: the shapes, the moves and what stops an
 * approval. `store.ts` writes what these return.
 *
 * The rules that matter:
 * - Only the person approves, and an approval is of the exact words: the
 *   answer keeps the hash of the text it was approved with, and any edit
 *   puts it back to draft (spec §8: salary, work authorization and other
 *   sensitive details are approved word for word; here every answer is).
 * - An answer about the candidate's past is held to the truth store: the
 *   fact gate (ADR 0020) reads it against the verified claims, and a `block`
 *   refuses the approval. An answer that states a wish (pay, start date,
 *   relocation, work authorization) is the person's own statement, not a
 *   claim about the past; it is marked sensitive instead.
 * - A linked claim that is not verified refuses the approval too: the link is
 *   the answer's provenance.
 * - Nothing here sends anything. The page offers Copy.
 */

export const ANSWER_TOPICS = ['motivation', 'experience', 'strengths', 'salary', 'work_authorization', 'availability', 'relocation', 'other'] as const;
export type AnswerTopic = (typeof ANSWER_TOPICS)[number];

/** Topics whose answer states the person's terms, not their history: no fact gate, always sensitive. */
const STATEMENT_TOPICS: ReadonlySet<AnswerTopic> = new Set(['salary', 'work_authorization', 'availability', 'relocation']);

export const ANSWER_LANGUAGES = ['en', 'he'] as const;
export type AnswerLanguage = (typeof ANSWER_LANGUAGES)[number];

export const ANSWER_STATUSES = ['draft', 'approved', 'retired'] as const;
export type AnswerStatus = (typeof ANSWER_STATUSES)[number];

const MAX_QUESTION = 500;
const MAX_TEXT = 4_000;
const MAX_CLAIMS = 30;

export const AnswerFieldsSchema = z.object({
  question: z.string().trim().min(1).max(MAX_QUESTION),
  topic: z.enum(ANSWER_TOPICS),
  language: z.enum(ANSWER_LANGUAGES).default('en'),
  text: z.string().trim().min(1).max(MAX_TEXT),
  claimIds: z.array(z.number().int().positive()).max(MAX_CLAIMS).default([]),
  sensitive: z.boolean().default(false),
});
export type AnswerFields = z.infer<typeof AnswerFieldsSchema>;

export interface AnswerRecord extends AnswerFields {
  id: number;
  status: AnswerStatus;
  approvedHash: string | null;
  version: number;
}

/** Whether the topic's answer is a statement of terms rather than a claim about the past. */
export function isStatementTopic(topic: AnswerTopic): boolean {
  return STATEMENT_TOPICS.has(topic);
}

/** A statement of terms is always sensitive; the person may mark any other answer so too. Linked claims are deduplicated. */
export function normalizeAnswer(fields: AnswerFields): AnswerFields {
  return {
    ...fields,
    text: fields.text.normalize('NFC'),
    question: fields.question.normalize('NFC'),
    claimIds: [...new Set(fields.claimIds)].sort((a, b) => a - b),
    sensitive: fields.sensitive || isStatementTopic(fields.topic),
  };
}

/** The hash an approval binds to: the exact words, after Unicode normalization and trimming. Nothing else is folded. */
export function answerHash(text: string): string {
  return createHash('sha256').update(text.normalize('NFC').trim()).digest('hex');
}

/** Approved, and still the words that were approved. */
export function isApproved(a: { status: string; approvedHash: string | null; text: string }): boolean {
  return a.status === 'approved' && a.approvedHash === answerHash(a.text);
}

/** Any change to what the answer says or rests on undoes the approval; a change of the question alone does not. */
export function editUndoesApproval(before: AnswerFields, after: AnswerFields): boolean {
  return (
    answerHash(before.text) !== answerHash(after.text) ||
    before.topic !== after.topic ||
    before.language !== after.language ||
    before.sensitive !== after.sensitive ||
    JSON.stringify(before.claimIds) !== JSON.stringify(after.claimIds)
  );
}

export type AnswerMove = 'approve' | 'retire' | 'restore';

const MOVES: Record<AnswerMove, { from: AnswerStatus[]; to: AnswerStatus }> = {
  approve: { from: ['draft'], to: 'approved' },
  retire: { from: ['draft', 'approved'], to: 'retired' },
  restore: { from: ['retired'], to: 'draft' },
};

/** The status after `move`, or null when the move does not apply. Only the person makes these moves. */
export function nextAnswerStatus(from: AnswerStatus, move: AnswerMove): AnswerStatus | null {
  return MOVES[move].from.includes(from) ? MOVES[move].to : null;
}

export interface LinkedClaim {
  id: number;
  verificationStatus: string;
}

export type ApprovalBlocker = { kind: 'claim_missing'; claimId: number } | { kind: 'claim_unverified'; claimId: number } | { kind: 'fact'; reasons: string[] };

/**
 * What stops the person from approving: a linked claim gone or not verified,
 * or a fact-gate `block` on an answer about the past. `facts` is null for a
 * statement of terms, which the gate does not read. A `warn` does not stop
 * the approval; the page shows it beside the button.
 */
export function approvalBlockers(answer: AnswerFields, linked: readonly LinkedClaim[], facts: FactCheckResult | null): ApprovalBlocker[] {
  const out: ApprovalBlocker[] = [];
  const byId = new Map(linked.map((c) => [c.id, c]));
  for (const id of answer.claimIds) {
    const c = byId.get(id);
    if (!c) out.push({ kind: 'claim_missing', claimId: id });
    else if (c.verificationStatus !== 'verified') out.push({ kind: 'claim_unverified', claimId: id });
  }
  if (facts?.verdict === 'block') out.push({ kind: 'fact', reasons: facts.reasons });
  return out;
}

/** Parse "12, #14 15" into claim ids; anything that is not a positive whole number is dropped. */
export function parseClaimIds(raw: string): number[] {
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((s) => s.replace(/^#/, ''))
        .filter((s) => /^\d+$/.test(s))
        .map(Number)
        .filter((n) => n > 0 && Number.isSafeInteger(n)),
    ),
  ].slice(0, MAX_CLAIMS);
}

/**
 * The grounded text an answer about the past is read against: the words of
 * every verified claim the person allows outside use, and the wordings they
 * approved for it. A claim kept confidential never grounds an answer that
 * would be pasted into someone else's form.
 */
export function answerSources(claims: readonly Pick<ClaimRecord, 'verificationStatus' | 'sensitivity' | 'externalUseAllowed' | 'canonicalText' | 'approvedVariants'>[]): string[] {
  return claims.filter(usableExternally).flatMap((c) => [c.canonicalText, ...c.approvedVariants]);
}
