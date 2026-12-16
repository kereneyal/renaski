/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { prisma } from '../../db';
import { CONTACT_KINDS, CONTACT_STRENGTHS, DRAFT_PURPOSES, INTERACTION_CHANNELS, INTERACTION_DIRECTIONS, draftSkeletonParams, parseDay, type ContactFields, type DraftMove, type DraftPurpose } from '../../contacts/model';
import { ContactError, checkDraft, createContact, createDraft, deleteContact, editContact, editDraft, getContact, getDraft, listContacts, moveDraft, recordInteraction } from '../../contacts/store';
import { hiringName } from '../../employer';
import { ContactDetailPage, ContactNewPage, ContactsPage, DraftPage } from '../pages/contacts';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { idParam } from '../params';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * Contacts, interactions and outreach drafts (ADR 1015). Every POST is the
 * person's own act. Nothing here sends a message: an approved draft is
 * copied, sent by the person, and then marked sent.
 */

export const contactsRoute = new Hono();

const ContactFormSchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  companyName: z.string().optional(),
  kind: z.enum(CONTACT_KINDS),
  strength: z.enum(CONTACT_STRENGTHS).default('none'),
  email: z.string().optional(),
  phone: z.string().optional(),
  profileUrl: z.string().optional(),
  notes: z.string().optional(),
  doNotContact: z.literal('1').optional(),
  doNotContactReason: z.string().optional(),
  version: z.coerce.number().int().optional(),
});

const contactFields = (f: z.infer<typeof ContactFormSchema>): ContactFields => ({
  name: f.name,
  title: f.title ?? null,
  companyName: f.companyName ?? null,
  kind: f.kind,
  strength: f.strength,
  email: f.email ?? null,
  phone: f.phone ?? null,
  profileUrl: f.profileUrl ?? null,
  notes: f.notes ?? null,
  doNotContact: f.doNotContact === '1',
  doNotContactReason: f.doNotContactReason ?? null,
});

const REFUSAL: Record<ContactError['code'], MessageKey> = {
  not_found: 'contacts.flash.notFound',
  stale: 'contacts.flash.stale',
  not_allowed: 'contacts.flash.notAllowed',
  do_not_contact: 'contacts.flash.doNotContact',
  blocked: 'contacts.flash.blocked',
};

const JOB_CHOICES = 100;

/** The postings a draft or an interaction may be about: the latest, dismissed ones left out. */
async function jobChoices() {
  const jobs = await prisma.job.findMany({
    where: { status: { not: 'DISMISSED' } },
    orderBy: { id: 'desc' },
    take: JOB_CHOICES,
    select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } },
  });
  return jobs.map((j) => ({ id: j.id, title: j.title, company: hiringName(j.employer, j.company) }));
}

contactsRoute.get('/contacts', async (c) => {
  const q = (c.req.query('q') ?? '').slice(0, 100);
  const contacts = await listContacts({ q });
  return c.html(<ContactsPage contacts={contacts} q={q} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

contactsRoute.get('/contacts/new', (c) =>
  c.html(<ContactNewPage companyName={(c.req.query('company') ?? '').slice(0, 200)} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() }),
);

contactsRoute.post('/contacts', async (c) => {
  const parsed = ContactFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect('/contacts/new', 'err', t('contacts.flash.invalid'));
  try {
    const row = await createContact(contactFields(parsed.data));
    return flashRedirect(`/contacts/${row.id}`, 'ok', t('contacts.flash.added'));
  } catch {
    return flashRedirect('/contacts/new', 'err', t('contacts.flash.invalid'));
  }
});

contactsRoute.get('/contacts/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const contact = Number.isNaN(id) ? null : await getContact(id);
  if (!contact) return c.notFound();
  return c.html(<ContactDetailPage contact={contact} jobs={await jobChoices()} today={new Date()} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

contactsRoute.post('/contacts/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/contacts/${id}`;
  const parsed = ContactFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success || parsed.data.version === undefined) return flashRedirect(back, 'err', t('contacts.flash.invalid'));
  try {
    await editContact(id, contactFields(parsed.data), parsed.data.version);
  } catch (err) {
    if (err instanceof ContactError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    return flashRedirect(back, 'err', t('contacts.flash.invalid'));
  }
  return flashRedirect(back, 'ok', t('contacts.flash.saved'));
});

contactsRoute.post('/contacts/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  try {
    await deleteContact(id);
  } catch (err) {
    if (err instanceof ContactError) return flashRedirect('/contacts', 'err', t(REFUSAL[err.code]));
    throw err;
  }
  return flashRedirect('/contacts', 'ok', t('contacts.flash.deleted'));
});

const InteractionFormSchema = z.object({
  at: z.string().optional(),
  channel: z.enum(INTERACTION_CHANNELS),
  direction: z.enum(INTERACTION_DIRECTIONS),
  summary: z.string(),
  jobId: z.string().optional(),
  followUpOn: z.string().optional(),
});

contactsRoute.post('/contacts/:id/interactions', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/contacts/${id}#interactions`;
  const parsed = InteractionFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('contacts.flash.interactionInvalid'));
  const jobId = idParam(parsed.data.jobId);
  const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
  try {
    await recordInteraction(
      id,
      { at: parseDay(parsed.data.at) ?? today, channel: parsed.data.channel, direction: parsed.data.direction, summary: parsed.data.summary, jobId: Number.isNaN(jobId) ? null : jobId },
      parseDay(parsed.data.followUpOn),
    );
  } catch (err) {
    if (err instanceof ContactError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    return flashRedirect(back, 'err', t('contacts.flash.interactionInvalid'));
  }
  return flashRedirect(back, 'ok', t('contacts.flash.interactionAdded'));
});

const NewDraftSchema = z.object({ purpose: z.enum(DRAFT_PURPOSES), jobId: z.string().optional() });

contactsRoute.post('/contacts/:id/drafts', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/contacts/${id}#drafts`;
  const parsed = NewDraftSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('contacts.flash.invalid'));
  const jobId = idParam(parsed.data.jobId);
  const [contact, job] = await Promise.all([
    prisma.contact.findUnique({ where: { id }, select: { name: true, companyName: true } }),
    Number.isNaN(jobId) ? null : prisma.job.findUnique({ where: { id: jobId }, select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } }),
  ]);
  if (!contact) return c.notFound();
  const purpose: DraftPurpose = parsed.data.purpose;
  const p = draftSkeletonParams({ contactName: contact.name, purpose, jobTitle: job?.title ?? null, companyName: (job ? hiringName(job.employer, job.company) : null) ?? contact.companyName });
  // A starting text with no claim in it: the person writes the substance in the brackets.
  const text = t(`contacts.skeleton.${purpose}` as MessageKey, { name: p.name, role: p.role || t('contacts.skeleton.someRole'), company: p.company || t('contacts.skeleton.someCompany') });
  try {
    const draft = await createDraft(id, { purpose, text, jobId: job?.id ?? null });
    return flashRedirect(`/outreach/${draft.id}`, 'ok', t('contacts.flash.drafted'));
  } catch (err) {
    if (err instanceof ContactError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    throw err;
  }
});

contactsRoute.get('/outreach/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const draft = Number.isNaN(id) ? null : await getDraft(id);
  if (!draft) return c.notFound();
  const gate = draft.status === 'draft' ? await checkDraft(draft.text, draft.contact) : null;
  return c.html(<DraftPage draft={draft} gate={gate} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

const DraftEditSchema = z.object({ text: z.string(), version: z.coerce.number().int() });

contactsRoute.post('/outreach/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/outreach/${id}`;
  const parsed = DraftEditSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('contacts.flash.draftInvalid'));
  try {
    const { unapproved } = await editDraft(id, parsed.data.text, parsed.data.version);
    return flashRedirect(back, 'ok', t(unapproved ? 'contacts.flash.draftSavedUnapproved' : 'contacts.flash.draftSaved'));
  } catch (err) {
    if (err instanceof ContactError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    return flashRedirect(back, 'err', t('contacts.flash.draftInvalid'));
  }
});

const DraftMoveSchema = z.object({ move: z.enum(['approve', 'unapprove', 'mark_sent']), version: z.coerce.number().int() });

contactsRoute.post('/outreach/:id/move', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/outreach/${id}`;
  const parsed = DraftMoveSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('contacts.flash.draftInvalid'));
  try {
    await moveDraft(id, parsed.data.move as DraftMove, parsed.data.version);
  } catch (err) {
    if (err instanceof ContactError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    throw err;
  }
  return flashRedirect(back, 'ok', t(`contacts.flash.${parsed.data.move === 'mark_sent' ? 'markSent' : parsed.data.move}` as MessageKey));
});
