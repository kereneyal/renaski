import type { Contact, OutreachDraft } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { gateFacts, toRecord } from '../claims/store';
import { usableExternally } from '../claims/model';
import { employerKey } from '../employer';
import { factCheck, type FactCheckResult } from '../resume/fact-check';
import { t } from '../i18n/t';
import {
  ContactFieldsSchema,
  DRAFT_STATUSES,
  DraftFieldsSchema,
  InteractionFieldsSchema,
  draftEditable,
  draftHash,
  nextDraftStatus,
  type ContactFields,
  type DraftFields,
  type DraftMove,
  type DraftStatus,
  type InteractionFields,
} from './model';

/*
 * Contacts (ADR 1015): the only file that touches `contact`, `interaction`
 * and `outreach_draft`. Every write is the person's own act from the page.
 * Nothing here sends: "mark sent" records what the person did themselves.
 */

export class ContactError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'stale' | 'not_allowed' | 'do_not_contact' | 'blocked',
    readonly reasons: string[] = [],
  ) {
    super(message);
    this.name = 'ContactError';
  }
}

const keyOf = (companyName: string | null) => (companyName ? employerKey(companyName) : null);

export async function createContact(input: ContactFields): Promise<Contact> {
  const fields = ContactFieldsSchema.parse(input);
  const row = await prisma.contact.create({ data: { ...fields, employerKey: keyOf(fields.companyName) } });
  await recordEvent({ actor: 'user', action: 'contact.created', entityType: 'contact', entityId: row.id, details: { kind: row.kind } });
  return row;
}

export async function editContact(id: number, input: ContactFields, expectedVersion: number): Promise<Contact> {
  const fields = ContactFieldsSchema.parse(input);
  const current = await prisma.contact.findUnique({ where: { id } });
  if (!current) throw new ContactError(`contact ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new ContactError('the contact changed since this page was opened', 'stale');
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.contact.update({ where: { id, version: expectedVersion }, data: { ...fields, employerKey: keyOf(fields.companyName), version: { increment: 1 } } });
    // Do-not-contact takes back every approval still waiting: nothing approved stays ready to go to them.
    if (fields.doNotContact) await tx.outreachDraft.updateMany({ where: { contactId: id, status: 'approved' }, data: { status: 'draft', approvedHash: null, approvedAt: null, version: { increment: 1 } } });
    return updated;
  });
  await recordEvent({ actor: 'user', action: 'contact.edited', entityType: 'contact', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}`, details: fields.doNotContact !== current.doNotContact ? { doNotContact: fields.doNotContact } : undefined });
  return row;
}

/** The person's delete: the contact, their interactions and drafts. The event keeps the id only. */
export async function deleteContact(id: number): Promise<void> {
  const { count } = await prisma.contact.deleteMany({ where: { id } });
  if (count === 0) throw new ContactError(`contact ${id} not found`, 'not_found');
  await recordEvent({ actor: 'user', action: 'contact.deleted', entityType: 'contact', entityId: id });
}

/** An interaction the person records, and the follow-up task it asks for, if any (ADR 1010's tasks; nothing is sent). */
export async function recordInteraction(contactId: number, input: InteractionFields, followUpOn: Date | null): Promise<void> {
  const fields = InteractionFieldsSchema.parse(input);
  const contact = await prisma.contact.findUnique({ where: { id: contactId }, select: { name: true } });
  if (!contact) throw new ContactError(`contact ${contactId} not found`, 'not_found');
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.interaction.create({ data: { ...fields, contactId } });
    if (followUpOn) await tx.task.create({ data: { title: t('contacts.followUpTask', { name: contact.name }), dueOn: followUpOn, jobId: fields.jobId, contactId } });
    return created;
  });
  await recordEvent({ actor: 'user', action: 'interaction.recorded', entityType: 'contact', entityId: contactId, details: { interaction: row.id, channel: row.channel, direction: row.direction, followUp: followUpOn !== null } });
}

async function contactOrThrow(id: number): Promise<Contact> {
  const c = await prisma.contact.findUnique({ where: { id } });
  if (!c) throw new ContactError(`contact ${id} not found`, 'not_found');
  return c;
}

export async function createDraft(contactId: number, input: DraftFields): Promise<OutreachDraft> {
  const fields = DraftFieldsSchema.parse(input);
  const contact = await contactOrThrow(contactId);
  if (contact.doNotContact) throw new ContactError('this contact is marked do-not-contact', 'do_not_contact');
  const row = await prisma.outreachDraft.create({ data: { ...fields, contactId } });
  await recordEvent({ actor: 'user', action: 'outreach.drafted', entityType: 'outreach', entityId: row.id, details: { contact: contactId, purpose: row.purpose } });
  return row;
}

/** The person's edit; an approved draft whose words change is a draft again. A sent one is a record and is not edited. */
export async function editDraft(id: number, text: string, expectedVersion: number): Promise<{ draft: OutreachDraft; unapproved: boolean }> {
  const current = await prisma.outreachDraft.findUnique({ where: { id } });
  if (!current) throw new ContactError(`draft ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new ContactError('the draft changed since this page was opened', 'stale');
  if (!draftEditable(current.status as DraftStatus)) throw new ContactError('a sent draft is a record', 'not_allowed');
  const fields = DraftFieldsSchema.parse({ purpose: current.purpose, text, jobId: current.jobId });
  const unapproved = current.status === 'approved' && draftHash(fields.text) !== current.approvedHash;
  const row = await prisma.outreachDraft.update({
    where: { id, version: expectedVersion },
    data: { text: fields.text, version: { increment: 1 }, ...(unapproved ? { status: 'draft', approvedHash: null, approvedAt: null } : {}) },
  });
  await recordEvent({ actor: 'user', action: 'outreach.edited', entityType: 'outreach', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}`, details: unapproved ? { unapproved: true } : undefined });
  return { draft: row, unapproved };
}

/** The fact gate's reading of a draft: the verified claims the person allows outside use, and the gate's facts. Naming the contact and their company is not a claim. */
export async function checkDraft(text: string, contact: Pick<Contact, 'name' | 'companyName'>): Promise<FactCheckResult> {
  const [claims, facts] = await Promise.all([prisma.claim.findMany({ where: { verificationStatus: 'verified' } }), gateFacts()]);
  const sources = claims
    .map(toRecord)
    .filter(usableExternally)
    .flatMap((c) => [c.canonicalText, ...c.approvedVariants]);
  return factCheck({ text, sources, facts, addressee: [contact.name, contact.companyName].filter(Boolean).join(' ') });
}

export async function moveDraft(id: number, move: DraftMove, expectedVersion: number): Promise<OutreachDraft> {
  const current = await prisma.outreachDraft.findUnique({ where: { id }, include: { contact: true } });
  if (!current) throw new ContactError(`draft ${id} not found`, 'not_found');
  if (current.version !== expectedVersion) throw new ContactError('the draft changed since this page was opened', 'stale');
  const from = (DRAFT_STATUSES as readonly string[]).includes(current.status) ? (current.status as DraftStatus) : 'draft';
  if (current.contact.doNotContact && move !== 'unapprove') throw new ContactError('this contact is marked do-not-contact', 'do_not_contact');
  const to = nextDraftStatus(from, move, current.contact.doNotContact);
  if (!to) throw new ContactError(`a ${from} draft cannot take ${move}`, 'not_allowed');
  if (move === 'approve') {
    const gate = await checkDraft(current.text, current.contact);
    if (gate.verdict === 'block') throw new ContactError('the draft says something no verified fact backs', 'blocked', gate.reasons);
  }
  if (move === 'mark_sent' && current.approvedHash !== draftHash(current.text)) throw new ContactError('the words changed since they were approved', 'not_allowed');
  const now = new Date();
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.outreachDraft.update({
      where: { id, version: expectedVersion },
      data:
        move === 'approve'
          ? { status: to, approvedHash: draftHash(current.text), approvedAt: now, version: { increment: 1 } }
          : move === 'unapprove'
            ? { status: to, approvedHash: null, approvedAt: null, version: { increment: 1 } }
            : { status: to, sentAt: now, version: { increment: 1 } },
    });
    // What the person sent, on the contact's record: the day, an outbound message, the words as approved.
    if (move === 'mark_sent') {
      await tx.interaction.create({
        data: { contactId: current.contactId, jobId: current.jobId, at: new Date(now.toISOString().slice(0, 10) + 'T00:00:00Z'), channel: 'message', direction: 'outbound', summary: current.text, draftId: current.id },
      });
    }
    return updated;
  });
  await recordEvent({ actor: 'user', action: 'outreach.status.changed', entityType: 'outreach', entityId: id, beforeRef: `v${expectedVersion}`, afterRef: `v${row.version}`, details: { move, to: row.status } });
  return row;
}

export function listContacts(filter: { q?: string } = {}) {
  const q = filter.q?.trim();
  return prisma.contact.findMany({
    where: q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { companyName: { contains: q, mode: 'insensitive' } }] } : undefined,
    orderBy: [{ companyName: 'asc' }, { name: 'asc' }],
    include: { interactions: { orderBy: { at: 'desc' }, take: 1, select: { at: true } } },
  });
}

export function getContact(id: number) {
  return prisma.contact.findUnique({
    where: { id },
    include: {
      interactions: { orderBy: [{ at: 'desc' }, { id: 'desc' }], include: { job: { select: { id: true, title: true } } } },
      drafts: { orderBy: { id: 'desc' }, include: { job: { select: { id: true, title: true } } } },
    },
  });
}

export function getDraft(id: number) {
  return prisma.outreachDraft.findUnique({ where: { id }, include: { contact: true, job: { select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } } } });
}

/**
 * Who belongs to one job's case file (ADR 1030): the contacts at its employer,
 * the interactions and drafts recorded against the job, and the contacts
 * those name. Contact details stay out: the case file names people, the
 * contact's own page holds the rest.
 */
export async function contactsForJob(jobId: number, employerKey: string | null, limit: number) {
  const [interactions, drafts] = await Promise.all([
    prisma.interaction.findMany({ where: { jobId }, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: limit, include: { contact: { select: { name: true } } } }),
    prisma.outreachDraft.findMany({ where: { jobId }, orderBy: { id: 'desc' }, take: limit, select: { id: true, contactId: true, purpose: true, status: true, contact: { select: { name: true } } } }),
  ]);
  const linked = [...new Set([...interactions.map((i) => i.contactId), ...drafts.map((d) => d.contactId)])];
  const or = [...(employerKey ? [{ employerKey }] : []), ...(linked.length > 0 ? [{ id: { in: linked } }] : [])];
  const contacts =
    or.length === 0
      ? []
      : await prisma.contact.findMany({
          where: { OR: or },
          orderBy: [{ name: 'asc' }],
          take: limit,
          select: { id: true, name: true, title: true, kind: true, strength: true, doNotContact: true },
        });
  return { contacts, interactions, drafts };
}

/** ADR 1037: how many contacts each company has. */
export async function contactCounts(keys: readonly string[]): Promise<Map<string, number>> {
  if (keys.length === 0) return new Map();
  const rows = await prisma.contact.groupBy({ by: ['employerKey'], where: { employerKey: { in: [...keys] } }, _count: true });
  return new Map(rows.flatMap((r) => (r.employerKey ? [[r.employerKey, r._count] as const] : [])));
}

/** ADR 1037: the people at one company, by name; their details stay on the contact's own page. */
export function contactsAt(key: string, limit: number) {
  return prisma.contact.findMany({ where: { employerKey: key }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: limit, select: { id: true, name: true, title: true, kind: true, doNotContact: true } });
}
