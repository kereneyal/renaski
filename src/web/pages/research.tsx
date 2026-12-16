/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { ResearchFact } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, Empty, Field, Flash, Input, PageHeader, Select, Table, Td, Textarea, Tr } from '../ui';
import type { FlashMessage } from '../flash';
import { formatDateTime } from '../../i18n/format';
import type { Tone } from '../format';
import { RESEARCH_CONFIDENCE, RESEARCH_KINDS, RESEARCH_SUBJECTS, researchState, type ResearchState } from '../../research/model';
import { toResearchRecord } from '../../research/store';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * Research facts on the dashboard (ADR 1014): what is known about each
 * company, with its source, its date, how sure it is and when it goes stale.
 * Only a confirmed fact with a source, still current, may reach a message.
 */

const STATE_TONE: Record<ResearchState, Tone> = { usable: 'ok', context: 'info', unconfirmed: 'warn', expired: 'neutral', retired: 'neutral' };

const stateBadge = (state: ResearchState) => <Badge tone={STATE_TONE[state]}>{t(`research.state.${state}` as MessageKey)}</Badge>;
const subjectLabel = (s: string) => ((RESEARCH_SUBJECTS as readonly string[]).includes(s) ? t(`research.subject.${s}` as MessageKey) : s);
const day = (d: Date | null) => (d ? formatDateTime(d, { dateStyle: 'medium', timeZone: 'UTC' }) : '');
const dayValue = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

const SourceLink: FC<{ url: string | null; title: string | null }> = ({ url, title }) =>
  url ? (
    <a href={url} target="_blank" rel="noopener noreferrer" class="break-all text-meta text-link hover:underline" translate="no">
      {title || url.replace(/^https?:\/\//, '').slice(0, 80)}
    </a>
  ) : (
    <span class="text-meta text-ink-muted">{t('research.noSource')}</span>
  );

export interface ResearchPageProps {
  facts: ResearchFact[];
  companies: { employerKey: string; companyName: string; count: number }[];
  company: string | null;
  now: Date;
  flash?: FlashMessage | null;
}

export const ResearchPage: FC<ResearchPageProps> = ({ facts, companies, company, now, flash }) => {
  const named = company ? companies.find((c) => c.employerKey === company)?.companyName : undefined;
  const newHref = named ? `/research/new?company=${encodeURIComponent(named)}` : '/research/new';
  return (
    <Layout title={t('research.title')} active="research">
      <PageHeader title={t('research.title')} actions={<Button href={newHref} variant="secondary">{t('research.add')}</Button>}>
        {t('research.intro')}
      </PageHeader>
      <Flash flash={flash} />
      {companies.length > 0 && (
        <form method="get" action="/research" class="mb-4 flex flex-wrap items-end gap-3">
          <Field label={t('research.field.company')} class="min-w-64">
            <Select name="company">
              <option value="">{t('research.allCompanies')}</option>
              {companies.map((c) => (
                <option value={c.employerKey} selected={c.employerKey === company} translate="no">
                  {c.companyName} ({c.count})
                </option>
              ))}
            </Select>
          </Field>
          <Button variant="secondary">{t('research.show')}</Button>
        </form>
      )}
      {facts.length === 0 ? (
        <Empty title={t('research.none')}>{t('research.noneHint')}</Empty>
      ) : (
        <Card flush>
          <Table columns={[t('research.column.finding'), t('research.column.subject'), t('research.column.kind'), t('research.column.state'), t('research.column.expires')]} caption={t('research.title')}>
            {facts.map((f) => {
              const r = toResearchRecord(f);
              return (
                <Tr>
                  <Td>
                    <div class="text-note text-ink-muted" translate="no" dir="auto">
                      {f.companyName}
                    </div>
                    <a href={`/research/${f.id}`} class="text-ink hover:underline" translate="no" dir="auto">
                      {f.statement}
                    </a>
                    <div>
                      <SourceLink url={f.sourceUrl} title={f.sourceTitle} />
                    </div>
                  </Td>
                  <Td>{subjectLabel(f.subject)}</Td>
                  <Td>
                    {t(`research.kind.${r.kind}` as MessageKey)}
                    <div class="text-note text-ink-muted">{t(`research.confidence.${r.confidence}` as MessageKey)}</div>
                  </Td>
                  <Td>{stateBadge(researchState(r, now))}</Td>
                  <Td>{day(f.expiresAt)}</Td>
                </Tr>
              );
            })}
          </Table>
        </Card>
      )}
    </Layout>
  );
};

const ResearchForm: FC<{ fact?: ResearchFact; companyName?: string; jobId?: number | null; action: string }> = ({ fact, companyName, jobId, action }) => (
  <form method="post" action={action} class="grid gap-4 sm:grid-cols-2">
    {fact && <input type="hidden" name="version" value={String(fact.version)} />}
    {!fact && jobId && <input type="hidden" name="jobId" value={String(jobId)} />}
    <Field label={t('research.field.company')}>
      <Input name="companyName" value={fact?.companyName ?? companyName ?? ''} required maxlength={300} dir="auto" />
    </Field>
    <Field label={t('research.column.subject')}>
      <Select name="subject">
        {RESEARCH_SUBJECTS.map((s) => (
          <option value={s} selected={fact?.subject === s}>
            {subjectLabel(s)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('research.field.statement')} hint={t('research.field.statementHint')} class="sm:col-span-2">
      <Textarea name="statement" rows={3} required maxlength={2000} dir="auto">
        {fact?.statement ?? ''}
      </Textarea>
    </Field>
    <Field label={t('research.field.sourceUrl')} hint={t('research.field.sourceUrlHint')}>
      <Input name="sourceUrl" type="url" value={fact?.sourceUrl ?? ''} maxlength={2000} />
    </Field>
    <Field label={t('research.field.sourceTitle')}>
      <Input name="sourceTitle" value={fact?.sourceTitle ?? ''} maxlength={300} dir="auto" />
    </Field>
    <Field label={t('research.field.sourceDate')}>
      <Input name="sourceDate" type="date" value={dayValue(fact?.sourceDate ?? null)} />
    </Field>
    <Field label={t('research.field.expiresAt')} hint={t('research.field.expiresAtHint')}>
      <Input name="expiresAt" type="date" value={dayValue(fact?.expiresAt ?? null)} />
    </Field>
    <Field label={t('research.column.kind')} hint={t('research.field.kindHint')}>
      <Select name="kind">
        {RESEARCH_KINDS.map((k) => (
          <option value={k} selected={(fact?.kind ?? 'fact') === k}>
            {t(`research.kind.${k}` as MessageKey)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('research.field.confidence')}>
      <Select name="confidence">
        {RESEARCH_CONFIDENCE.map((k) => (
          <option value={k} selected={(fact?.confidence ?? 'medium') === k}>
            {t(`research.confidence.${k}` as MessageKey)}
          </option>
        ))}
      </Select>
    </Field>
    <div class="sm:col-span-2">
      <Button>{fact ? t('research.save') : t('research.add')}</Button>
    </div>
  </form>
);

export const ResearchNewPage: FC<{ companyName: string; jobId: number | null; flash?: FlashMessage | null }> = ({ companyName, jobId, flash }) => (
  <Layout title={t('research.add')} active="research">
    <PageHeader title={t('research.add')} back={{ href: '/research', label: t('research.title') }}>
      {t('research.newIntro')}
    </PageHeader>
    <Flash flash={flash} />
    <Card>
      <ResearchForm companyName={companyName} jobId={jobId} action="/research" />
    </Card>
  </Layout>
);

export const ResearchDetailPage: FC<{ fact: ResearchFact; now: Date; flash?: FlashMessage | null }> = ({ fact, now, flash }) => {
  const state = researchState(toResearchRecord(fact), now);
  const moves: string[] = fact.retiredAt ? ['restore'] : fact.confirmedAt ? ['retire'] : ['confirm', 'retire'];
  return (
    <Layout title={fact.statement.slice(0, 80)} titleIsData active="research">
      <PageHeader
        title={fact.statement.slice(0, 120)}
        titleIsData
        back={{ href: `/research?company=${encodeURIComponent(fact.employerKey)}`, label: t('research.title') }}
        meta={stateBadge(state)}
      />
      <Flash flash={flash} />
      <p class="mb-4 text-sm text-ink-muted">{t(`research.stateHint.${state}` as MessageKey)}</p>
      <div class="mb-4 flex flex-wrap items-center gap-2">
        {moves.map((move) => (
          <ActionForm action={`/research/${fact.id}/move`} hidden={{ move, version: fact.version }}>
            <Button size="sm" variant={move === 'confirm' ? 'primary' : 'secondary'}>
              {t(`research.${move}` as MessageKey)}
            </Button>
          </ActionForm>
        ))}
        {fact.jobId && (
          <a href={`/jobs/${fact.jobId}?tab=verify`} class="text-note text-link hover:underline">
            {t('research.fromJob')}
          </a>
        )}
      </div>
      <Card>
        <p class="mb-3 text-note text-ink-muted" data-ui="hint">
          {t('research.collected', { day: day(fact.collectedAt) })} · {t(fact.origin === 'ai' ? 'research.origin.ai' : 'research.origin.user')}
        </p>
        <ResearchForm fact={fact} action={`/research/${fact.id}`} />
      </Card>
    </Layout>
  );
};
