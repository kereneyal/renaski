/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { Contact, Interaction, OutreachDraft } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, Checkbox, ConfirmAction, Empty, Field, Flash, Input, Notice, PageHeader, SectionTitle, Select, Table, Td, Textarea, Tr } from '../ui';
import type { FlashMessage } from '../flash';
import type { Tone } from '../format';
import { formatDateTime } from '../../i18n/format';
import { CONTACT_KINDS, CONTACT_STRENGTHS, DRAFT_PURPOSES, DRAFT_STATUSES, INTERACTION_CHANNELS, isDraftApproved, type DraftStatus } from '../../contacts/model';
import type { FactCheckResult } from '../../resume/fact-check';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * Contacts on the dashboard (ADR 1015): the people, what passed between you,
 * and the drafts you write them. Nothing on these pages sends a message.
 */

const day = (d: Date) => formatDateTime(d, { dateStyle: 'medium', timeZone: 'UTC' });
const dayValue = (d: Date) => d.toISOString().slice(0, 10);
const label = (prefix: string, v: string) => t(`${prefix}.${v}` as MessageKey);

const DRAFT_TONE: Record<DraftStatus, Tone> = { draft: 'warn', approved: 'ok', sent: 'neutral' };
const draftStatus = (s: string) => ((DRAFT_STATUSES as readonly string[]).includes(s) ? (s as DraftStatus) : 'draft');
const DraftBadge: FC<{ status: string }> = ({ status }) => <Badge tone={DRAFT_TONE[draftStatus(status)]}>{label('contacts.draftStatus', draftStatus(status))}</Badge>;

const DncBadge: FC = () => <Badge tone="danger">{t('contacts.doNotContact')}</Badge>;

const copyScript = <script type="module" dangerouslySetInnerHTML={{ __html: "import { wireCopy } from '/static/copy.mjs'; wireCopy(document);" }} />;

type JobChoice = { id: number; title: string; company: string | null };

const JobSelect: FC<{ jobs: JobChoice[]; name?: string }> = ({ jobs, name = 'jobId' }) => (
  <Select name={name}>
    <option value="">{t('contacts.noJob')}</option>
    {jobs.map((j) => (
      <option value={String(j.id)} translate="no">
        {j.company ? `${j.title} · ${j.company}` : j.title}
      </option>
    ))}
  </Select>
);

export const ContactsPage: FC<{ contacts: (Contact & { interactions: Pick<Interaction, 'at'>[] })[]; q: string; flash?: FlashMessage | null }> = ({ contacts, q, flash }) => (
  <Layout title={t('contacts.title')} active="contacts">
    <PageHeader title={t('contacts.title')} actions={<Button href="/contacts/new" variant="secondary">{t('contacts.add')}</Button>}>
      {t('contacts.intro')}
    </PageHeader>
    <Flash flash={flash} />
    <form method="get" action="/contacts" class="mb-4 flex flex-wrap items-end gap-3">
      <Field label={t('contacts.search')} class="min-w-64">
        <Input name="q" value={q} maxlength={100} dir="auto" />
      </Field>
      <Button variant="secondary">{t('contacts.searchButton')}</Button>
    </form>
    {contacts.length === 0 ? (
      <Empty title={t('contacts.none')}>{t('contacts.noneHint')}</Empty>
    ) : (
      <Card flush>
        <Table columns={[t('contacts.column.name'), t('contacts.column.company'), t('contacts.column.kind'), t('contacts.column.last')]} caption={t('contacts.title')}>
          {contacts.map((ct) => (
            <Tr>
              <Td>
                <a href={`/contacts/${ct.id}`} class="text-ink hover:underline" translate="no" dir="auto">
                  {ct.name}
                </a>
                {ct.title && (
                  <div class="text-note text-ink-muted" translate="no" dir="auto">
                    {ct.title}
                  </div>
                )}
                {ct.doNotContact && <DncBadge />}
              </Td>
              <Td>
                <span translate="no" dir="auto">
                  {ct.companyName ?? ''}
                </span>
              </Td>
              <Td>
                {label('contacts.kind', ct.kind)}
                <div class="text-note text-ink-muted">{label('contacts.strength', ct.strength)}</div>
              </Td>
              <Td>{ct.interactions[0] ? day(ct.interactions[0].at) : ''}</Td>
            </Tr>
          ))}
        </Table>
      </Card>
    )}
  </Layout>
);

const ContactForm: FC<{ contact?: Contact; companyName?: string; action: string }> = ({ contact, companyName, action }) => (
  <form method="post" action={action} class="grid gap-4 sm:grid-cols-2">
    {contact && <input type="hidden" name="version" value={String(contact.version)} />}
    <Field label={t('contacts.field.name')}>
      <Input name="name" value={contact?.name ?? ''} required maxlength={200} dir="auto" />
    </Field>
    <Field label={t('contacts.field.title')}>
      <Input name="title" value={contact?.title ?? ''} maxlength={200} dir="auto" />
    </Field>
    <Field label={t('contacts.column.company')}>
      <Input name="companyName" value={contact?.companyName ?? companyName ?? ''} maxlength={200} dir="auto" />
    </Field>
    <Field label={t('contacts.column.kind')}>
      <Select name="kind">
        {CONTACT_KINDS.map((k) => (
          <option value={k} selected={contact?.kind === k}>
            {label('contacts.kind', k)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('contacts.field.strength')}>
      <Select name="strength">
        {CONTACT_STRENGTHS.map((k) => (
          <option value={k} selected={(contact?.strength ?? 'none') === k}>
            {label('contacts.strength', k)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('contacts.field.email')}>
      <Input name="email" type="email" value={contact?.email ?? ''} maxlength={200} />
    </Field>
    <Field label={t('contacts.field.phone')}>
      <Input name="phone" type="tel" value={contact?.phone ?? ''} maxlength={60} />
    </Field>
    <Field label={t('contacts.field.profileUrl')} hint={t('contacts.field.profileUrlHint')}>
      <Input name="profileUrl" type="url" value={contact?.profileUrl ?? ''} maxlength={2000} />
    </Field>
    <Field label={t('contacts.field.notes')} class="sm:col-span-2">
      <Textarea name="notes" rows={3} maxlength={4000} dir="auto">
        {contact?.notes ?? ''}
      </Textarea>
    </Field>
    <div class="sm:col-span-2">
      <Checkbox name="doNotContact" value="1" checked={contact?.doNotContact ?? false}>
        {t('contacts.field.doNotContact')}
      </Checkbox>
    </div>
    <Field label={t('contacts.field.doNotContactReason')} class="sm:col-span-2">
      <Input name="doNotContactReason" value={contact?.doNotContactReason ?? ''} maxlength={500} dir="auto" />
    </Field>
    <div class="sm:col-span-2">
      <Button>{contact ? t('contacts.save') : t('contacts.add')}</Button>
    </div>
  </form>
);

export const ContactNewPage: FC<{ companyName: string; flash?: FlashMessage | null }> = ({ companyName, flash }) => (
  <Layout title={t('contacts.add')} active="contacts">
    <PageHeader title={t('contacts.add')} back={{ href: '/contacts', label: t('contacts.title') }}>
      {t('contacts.newIntro')}
    </PageHeader>
    <Flash flash={flash} />
    <Card>
      <ContactForm companyName={companyName} action="/contacts" />
    </Card>
  </Layout>
);

type ContactDetail = Contact & {
  interactions: (Interaction & { job: { id: number; title: string } | null })[];
  drafts: (OutreachDraft & { job: { id: number; title: string } | null })[];
};

export const ContactDetailPage: FC<{ contact: ContactDetail; jobs: JobChoice[]; today: Date; flash?: FlashMessage | null }> = ({ contact, jobs, today, flash }) => (
  <Layout title={contact.name} titleIsData active="contacts">
    <PageHeader title={contact.name} titleIsData back={{ href: '/contacts', label: t('contacts.title') }} meta={contact.doNotContact ? <DncBadge /> : undefined} />
    <Flash flash={flash} />
    {contact.doNotContact && (
      <Notice tone="danger" class="mb-4">
        {t('contacts.dncNotice')}
        {contact.doNotContactReason && (
          <span translate="no" dir="auto">
            {' '}
            ({contact.doNotContactReason})
          </span>
        )}
      </Notice>
    )}
    <Card class="mb-4" id="drafts">
      <SectionTitle>{t('contacts.drafts')}</SectionTitle>
      {contact.drafts.length > 0 && (
        <ul class="mb-4 space-y-2 text-sm">
          {contact.drafts.map((d) => (
            <li class="flex flex-wrap items-center gap-2">
              <DraftBadge status={d.status} />
              <a href={`/outreach/${d.id}`} class="text-ink hover:underline">
                {label('contacts.purpose', d.purpose)}
              </a>
              {d.job && (
                <span class="text-note text-ink-muted" translate="no" dir="auto">
                  {d.job.title}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {!contact.doNotContact && (
        <form method="post" action={`/contacts/${contact.id}/drafts`} class="flex flex-wrap items-end gap-3">
          <Field label={t('contacts.field.purpose')}>
            <Select name="purpose">
              {DRAFT_PURPOSES.map((p) => (
                <option value={p}>{label('contacts.purpose', p)}</option>
              ))}
            </Select>
          </Field>
          <Field label={t('contacts.field.job')} class="min-w-64">
            <JobSelect jobs={jobs} />
          </Field>
          <Button variant="secondary">{t('contacts.newDraft')}</Button>
        </form>
      )}
    </Card>
    <Card class="mb-4" id="interactions">
      <SectionTitle>{t('contacts.interactions')}</SectionTitle>
      {contact.interactions.length > 0 && (
        <ul class="mb-4 space-y-3 text-sm">
          {contact.interactions.map((i) => (
            <li>
              <div class="text-note text-ink-muted">
                {day(i.at)} · {label('contacts.channel', i.channel)} · {label('contacts.direction', i.direction)}
                {i.job && (
                  <>
                    {' · '}
                    <a href={`/jobs/${i.job.id}`} class="hover:underline" translate="no" dir="auto">
                      {i.job.title}
                    </a>
                  </>
                )}
              </div>
              <p class="whitespace-pre-wrap text-ink" translate="no" dir="auto">
                {i.summary}
              </p>
            </li>
          ))}
        </ul>
      )}
      <form method="post" action={`/contacts/${contact.id}/interactions`} class="grid gap-3 sm:grid-cols-2">
        <Field label={t('contacts.field.at')}>
          <Input name="at" type="date" value={dayValue(today)} />
        </Field>
        <Field label={t('contacts.field.channel')}>
          <Select name="channel">
            {INTERACTION_CHANNELS.map((ch) => (
              <option value={ch}>{label('contacts.channel', ch)}</option>
            ))}
          </Select>
        </Field>
        <Field label={t('contacts.field.direction')}>
          <Select name="direction">
            <option value="inbound">{label('contacts.direction', 'inbound')}</option>
            <option value="outbound">{label('contacts.direction', 'outbound')}</option>
          </Select>
        </Field>
        <Field label={t('contacts.field.job')}>
          <JobSelect jobs={jobs} />
        </Field>
        <Field label={t('contacts.field.summary')} class="sm:col-span-2">
          <Textarea name="summary" rows={3} required maxlength={4000} dir="auto" />
        </Field>
        <Field label={t('contacts.field.followUpOn')} hint={t('contacts.field.followUpOnHint')}>
          <Input name="followUpOn" type="date" value="" />
        </Field>
        <div class="self-end">
          <Button variant="secondary">{t('contacts.addInteraction')}</Button>
        </div>
      </form>
    </Card>
    <Card>
      <SectionTitle>{t('contacts.details')}</SectionTitle>
      {contact.profileUrl && (
        <p class="mb-3 text-sm">
          <a href={contact.profileUrl} target="_blank" rel="noopener noreferrer" class="break-all text-link hover:underline" translate="no">
            {contact.profileUrl.replace(/^https?:\/\//, '').slice(0, 80)}
          </a>
        </p>
      )}
      <ContactForm contact={contact} action={`/contacts/${contact.id}`} />
      <div class="mt-4">
        <ConfirmAction action={`/contacts/${contact.id}/delete`} label={t('contacts.delete')} confirm={t('contacts.deleteConfirm')} variant="ghost" size="sm" />
      </div>
    </Card>
  </Layout>
);

type DraftDetail = OutreachDraft & { contact: Contact; job: { id: number; title: string } | null };

export const DraftPage: FC<{ draft: DraftDetail; gate: FactCheckResult | null; flash?: FlashMessage | null }> = ({ draft, gate, flash }) => {
  const status = draftStatus(draft.status);
  const approved = isDraftApproved(draft);
  const dnc = draft.contact.doNotContact;
  const blocked = gate?.verdict === 'block';
  return (
    <Layout title={t('contacts.draftTitle', { name: draft.contact.name })} titleIsData active="contacts">
      <PageHeader title={t('contacts.draftTitle', { name: draft.contact.name })} titleIsData back={{ href: `/contacts/${draft.contactId}#drafts`, label: t('contacts.title') }} meta={<DraftBadge status={draft.status} />}>
        {label('contacts.purpose', draft.purpose)}
      </PageHeader>
      <Flash flash={flash} />
      {dnc && (
        <Notice tone="danger" class="mb-4">
          {t('contacts.dncNotice')}
        </Notice>
      )}
      <Notice tone="warn" class="mb-4">
        {t('contacts.neverSends')}
      </Notice>
      {approved && (
        <Card class="mb-4">
          <SectionTitle>{t('contacts.approvedText')}</SectionTitle>
          <p class="whitespace-pre-wrap text-sm text-ink" translate="no" dir="auto">
            {draft.text}
          </p>
          <div class="mt-3 flex flex-wrap gap-2">
            <Button type="button" size="sm" data-copy={draft.text}>
              {t('contacts.copy')}
            </Button>
            {status === 'approved' && !dnc && (
              <ActionForm action={`/outreach/${draft.id}/move`} hidden={{ move: 'mark_sent', version: draft.version }}>
                <Button size="sm" variant="secondary">
                  {t('contacts.markSent')}
                </Button>
              </ActionForm>
            )}
            {status === 'approved' && (
              <ActionForm action={`/outreach/${draft.id}/move`} hidden={{ move: 'unapprove', version: draft.version }}>
                <Button size="sm" variant="ghost">
                  {t('contacts.unapprove')}
                </Button>
              </ActionForm>
            )}
          </div>
          {status === 'approved' && <p class="mt-2 text-note text-ink-muted">{t('contacts.markSentHint')}</p>}
          {status === 'sent' && draft.sentAt && <p class="mt-2 text-note text-ink-muted">{t('contacts.sentOn', { day: day(draft.sentAt) })}</p>}
        </Card>
      )}
      {status !== 'sent' && (
        <Card>
          <form method="post" action={`/outreach/${draft.id}`} class="space-y-3">
            <input type="hidden" name="version" value={String(draft.version)} />
            <Field label={t('contacts.field.text')} hint={t('contacts.field.textHint')}>
              <Textarea name="text" rows={12} required maxlength={4000} dir="auto">
                {draft.text}
              </Textarea>
            </Field>
            <Button variant="secondary">{t('contacts.saveDraft')}</Button>
          </form>
          {status === 'draft' && gate && (
            <div class="mt-4">
              {gate.verdict === 'pass' ? (
                <p class="text-sm text-ink-muted">{t('contacts.gatePass')}</p>
              ) : (
                <>
                  <p class="text-sm text-ink-muted">{t(blocked ? 'contacts.gateBlock' : 'contacts.gateWarn')}</p>
                  <ul class="mt-1 list-disc ps-5 text-note text-ink-muted" lang="en">
                    {gate.reasons.map((r) => (
                      <li>{r}</li>
                    ))}
                  </ul>
                </>
              )}
              {!blocked && !dnc && (
                <ActionForm action={`/outreach/${draft.id}/move`} hidden={{ move: 'approve', version: draft.version }} class="mt-3">
                  <Button size="sm">{t('contacts.approve')}</Button>
                </ActionForm>
              )}
            </div>
          )}
        </Card>
      )}
      {copyScript}
    </Layout>
  );
};
