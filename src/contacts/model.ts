import { createHash } from 'node:crypto';
import { z } from 'zod';

/*
 * Contacts, interactions and outreach drafts (ADR 1015, spec §6.10, §7.8,
 * §7.9). Pure: the shapes and the rules every writer and page asks.
 *
 * The rules that matter:
 * - Nothing here sends anything. A draft is copied by the person and sent
 *   from their own mail or phone; "I sent it" only records what they did,
 *   as an outbound interaction (spec §2.3, §8: sending is the user's alone).
 * - Do-not-contact wins: no draft is written to, approved for or marked sent
 *   to a contact marked so, and the page says why.
 * - A draft is approved word for word (the hash of its text, as ADR 1013),
 *   and a draft that says something about the candidate's past passes the
 *   fact gate before it can be approved (the check lives in store.ts).
 * - No profile is fetched and no message is sent through LinkedIn: a
 *   profile address is a link the person opens, never a target.
 */

export const CONTACT_KINDS = ['recruiter', 'hiring_manager', 'employee', 'agency', 'referral', 'other'] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

export const CONTACT_STRENGTHS = ['strong', 'medium', 'weak', 'none'] as const;
export type ContactStrength = (typeof CONTACT_STRENGTHS)[number];

export const INTERACTION_CHANNELS = ['email', 'phone', 'meeting', 'message', 'other'] as const;
export type InteractionChannel = (typeof INTERACTION_CHANNELS)[number];

export const INTERACTION_DIRECTIONS = ['inbound', 'outbound'] as const;

export const DRAFT_PURPOSES = ['recruiter', 'employee', 'thank_you', 'follow_up'] as const;
export type DraftPurpose = (typeof DRAFT_PURPOSES)[number];

export const DRAFT_STATUSES = ['draft', 'approved', 'sent'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

const MAX_NAME = 200;
const MAX_NOTE = 4_000;
const MAX_DRAFT = 4_000;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

/** http(s) or nothing. */
export function linkAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export const ContactFieldsSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_NAME),
    title: optionalText(MAX_NAME),
    companyName: optionalText(MAX_NAME),
    kind: z.enum(CONTACT_KINDS),
    strength: z.enum(CONTACT_STRENGTHS).default('none'),
    email: z
      .string()
      .trim()
      .max(MAX_NAME)
      .nullish()
      .transform((v) => (v ? v : null))
      .refine((v) => v === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), { message: 'not an email address' }),
    phone: optionalText(60),
    profileUrl: z
      .string()
      .trim()
      .max(2_000)
      .nullish()
      .transform((v) => linkAddress(v)),
    notes: optionalText(MAX_NOTE),
    doNotContact: z.boolean().default(false),
    doNotContactReason: optionalText(500),
  })
  .transform((f) => ({ ...f, doNotContactReason: f.doNotContact ? f.doNotContactReason : null }));
export type ContactFields = z.infer<typeof ContactFieldsSchema>;

export const InteractionFieldsSchema = z.object({
  at: z.date(),
  channel: z.enum(INTERACTION_CHANNELS),
  direction: z.enum(INTERACTION_DIRECTIONS),
  summary: z.string().trim().min(1).max(MAX_NOTE),
  jobId: z.number().int().positive().nullish().transform((v) => v ?? null),
});
export type InteractionFields = z.infer<typeof InteractionFieldsSchema>;

export const DraftFieldsSchema = z.object({
  purpose: z.enum(DRAFT_PURPOSES),
  text: z.string().trim().min(1).max(MAX_DRAFT),
  jobId: z.number().int().positive().nullish().transform((v) => v ?? null),
});
export type DraftFields = z.infer<typeof DraftFieldsSchema>;

/** The hash an approval binds to: the exact words, NFC and trimmed. */
export function draftHash(text: string): string {
  return createHash('sha256').update(text.normalize('NFC').trim()).digest('hex');
}

export function isDraftApproved(d: { status: string; approvedHash: string | null; text: string }): boolean {
  return (d.status === 'approved' || d.status === 'sent') && d.approvedHash === draftHash(d.text);
}

export type DraftMove = 'approve' | 'unapprove' | 'mark_sent';

const MOVES: Record<DraftMove, { from: DraftStatus[]; to: DraftStatus }> = {
  approve: { from: ['draft'], to: 'approved' },
  unapprove: { from: ['approved'], to: 'draft' },
  mark_sent: { from: ['approved'], to: 'sent' },
};

/** The status after `move`, or null. Do-not-contact refuses every move that leads toward sending. */
export function nextDraftStatus(from: DraftStatus, move: DraftMove, doNotContact: boolean): DraftStatus | null {
  if (doNotContact && move !== 'unapprove') return null;
  return MOVES[move].from.includes(from) ? MOVES[move].to : null;
}

/** A draft that is not approved, or sent, may be edited; an edit of an approved one returns it to draft. A sent one is a record. */
export function draftEditable(status: DraftStatus): boolean {
  return status !== 'sent';
}

export interface DraftContext {
  contactName: string;
  purpose: DraftPurpose;
  jobTitle: string | null;
  companyName: string | null;
}

/**
 * A plain starting text the person rewrites: who it is to, what it is about,
 * and placeholders in [brackets] for everything only they can say. It states
 * nothing about the candidate, so there is nothing in it to fact-check; the
 * words the person adds are checked when they approve it. Written in the
 * interface's language by the caller's message keys; this returns the parts.
 */
export function draftSkeletonParams(ctx: DraftContext): { name: string; role: string; company: string } {
  const first = ctx.contactName.trim().split(/\s+/)[0] ?? ctx.contactName.trim();
  return { name: first, role: ctx.jobTitle?.trim() || '', company: ctx.companyName?.trim() || '' };
}

/** What a follow-up interaction asks of the person: a day from a form, if it is one. */
export function parseDay(raw: string | null | undefined): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
  const d = new Date(`${raw.trim()}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw.trim() ? null : d;
}
