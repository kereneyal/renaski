/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, ConfirmAction, Empty, Field, Flash, Hint, Input, PageHeader, Select, Tabs, Tag, Textarea, When, latinLang } from '../ui';
import type { FlashMessage } from '../flash';
import { statusLabel, type Tone } from '../format';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { companyForPage } from '../../employer';
import { PRIORITIES, type Priority } from '../../followups/model';
import { INTEREST_LEVELS, MAX_TARGETS, stepFor, type CompanyHoldings, type GapCode, type InterestLevel, type TargetFields, type TargetFilter } from '../../targets/model';
import type { TargetJob, TargetRow } from '../../targets/store';
import type { CompanyCompSummary } from '../../compensation/model';
import { CompSummaryCard } from './compensation';

const INTEREST_KEY: Record<InterestLevel, MessageKey> = {
  very_interested: 'targets.interest.very_interested',
  interested: 'targets.interest.interested',
  exploring: 'targets.interest.exploring',
  paused: 'targets.interest.paused',
  not_interested: 'targets.interest.not_interested',
};
const INTEREST_TONE: Record<InterestLevel, Tone> = { very_interested: 'ok', interested: 'info', exploring: 'violet', paused: 'neutral', not_interested: 'neutral' };
const PRIORITY_KEY: Record<Priority, MessageKey> = { high: 'followups.priority.high', normal: 'followups.priority.normal', low: 'followups.priority.low' };
const GAP_KEY: Record<GapCode, MessageKey> = {
  no_research: 'targets.gap.no_research',
  research_expired: 'targets.gap.research_expired',
  no_open_jobs: 'targets.gap.no_open_jobs',
  jobs_without_follow_up: 'targets.gap.jobs_without_follow_up',
};
const STEP_KEY: Record<GapCode, MessageKey> = {
  no_research: 'targets.step.research',
  research_expired: 'targets.step.research',
  no_open_jobs: 'targets.step.plan',
  jobs_without_follow_up: 'targets.step.followUp',
};

const Gaps: FC<{ gaps: readonly GapCode[] }> = ({ gaps }) =>
  gaps.length === 0 ? null : (
    <span class="flex flex-wrap gap-1">
      {gaps.map((g) => (
        <Badge tone="warn">{t(GAP_KEY[g])}</Badge>
      ))}
    </span>
  );

const Holdings: FC<{ target: TargetRow; h: CompanyHoldings }> = ({ target, h }) => (
  <span class="flex flex-wrap gap-x-3 gap-y-1 text-meta text-ink-muted" data-holdings={`${h.openJobs}:${h.currentResearch}:${h.contacts}:${h.openTasks}`}>
    <a href={`/targets/${target.id}#jobs`} class="hover:text-accent">
      {t('targets.count.jobs', { n: formatNumber(h.openJobs) })}
    </a>
    <a href={`/research?company=${encodeURIComponent(target.employerKey)}`} class="hover:text-accent">
      {t('targets.count.research', { n: formatNumber(h.currentResearch) })}
    </a>
    <a href={`/contacts?q=${encodeURIComponent(target.name)}`} class="hover:text-accent">
      {t('targets.count.contacts', { n: formatNumber(h.contacts) })}
    </a>
    <a href={`/targets/${target.id}#follow-ups`} class="hover:text-accent">
      {t('targets.count.tasks', { n: formatNumber(h.openTasks) })}
    </a>
  </span>
);

export interface TargetEntry {
  target: TargetRow;
  holdings: CompanyHoldings;
  gaps: GapCode[];
}

export const TargetsPage: FC<{
  entries: TargetEntry[];
  all: TargetEntry[];
  filter: TargetFilter;
  lacking: { job: TargetJob; targetId: number | null }[];
  flash: FlashMessage | null;
}> = ({ entries, all, filter, lacking, flash }) => {
  const tabs = [
    { href: '/targets', label: t('targets.filter.all'), count: all.length, current: filter === 'all' },
    { href: '/targets?show=gaps', label: t('targets.filter.gaps'), count: all.filter((e) => e.gaps.length > 0).length, current: filter === 'gaps' },
    ...INTEREST_LEVELS.map((level) => ({ href: `/targets?show=${level}`, label: t(INTEREST_KEY[level]), count: all.filter((e) => e.target.interest === level).length, current: filter === level })),
  ];
  return (
    <Layout title={t('targets.title')} active="targets">
      <PageHeader
        title={t('targets.title')}
        actions={
          all.length < MAX_TARGETS && (
            <Button href="/targets/new" size="sm">
              {t('targets.new')}
            </Button>
          )
        }
      >
        <Hint>{t('targets.intro')}</Hint>
      </PageHeader>
      <Flash flash={flash} />
      {all.length === 0 ? (
        <Empty title={t('targets.empty.title')} action={<Button href="/targets/new">{t('targets.new')}</Button>}>
          {t('targets.empty.body')}
        </Empty>
      ) : (
        <>
          <Tabs label={t('targets.filter.label')} tabs={tabs} class="mb-4" />
          {entries.length === 0 ? (
            <Empty title={t('targets.empty.filtered')}>{t('targets.empty.filteredBody')}</Empty>
          ) : (
            <Card flush>
              <ul class="divide-y divide-line">
                {entries.map(({ target, holdings, gaps }) => (
                  <li class="space-y-1.5 px-5 py-3" data-target={target.id} data-gaps={gaps.join(',')}>
                    <div class="flex flex-wrap items-center gap-2">
                      <a href={`/targets/${target.id}`} class="text-entity text-ink hover:text-accent" translate="no" lang={latinLang(target.name)}>
                        {target.name}
                      </a>
                      <Badge tone={INTEREST_TONE[target.interest]}>{t(INTEREST_KEY[target.interest])}</Badge>
                      <span class="text-meta text-ink-muted">{t('targets.priorityLine', { priority: t(PRIORITY_KEY[target.priority]) })}</span>
                      {target.sector && (
                        <Tag>
                          <span translate="no">{target.sector}</span>
                        </Tag>
                      )}
                    </div>
                    <Holdings target={target} h={holdings} />
                    <Gaps gaps={gaps} />
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      <Card flush class="mt-4">
        <div class="px-5 pt-4">
          <CardHeader title={t('targets.lacking.title')} info={t('targets.lacking.info')} class="mb-2" />
        </div>
        {lacking.length === 0 ? (
          <Empty bare title={t('targets.lacking.none')}>
            {t('targets.lacking.noneBody')}
          </Empty>
        ) : (
          <ul class="divide-y divide-line">
            {lacking.map(({ job, targetId }) => {
              const company = companyForPage(job.employer, job.company);
              return (
                <li class="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5" data-lacking={job.id}>
                  <div class="min-w-0">
                    <a href={`/jobs/${job.id}`} class="text-sm font-medium text-ink hover:text-accent" translate="no">
                      {job.title}
                    </a>
                    <div class="text-meta text-ink-muted">
                      <span translate="no">{company}</span>
                      {' · '}
                      {statusLabel(job.status)}
                    </div>
                  </div>
                  <span class="flex flex-wrap gap-2">
                    <Button href={`/research/new?company=${encodeURIComponent(company)}&job=${job.id}`} variant="secondary" size="sm">
                      {t('targets.lacking.addResearch')}
                    </Button>
                    {targetId === null ? (
                      <Button href={`/targets/new?company=${encodeURIComponent(company)}`} variant="ghost" size="sm">
                        {t('targets.lacking.track')}
                      </Button>
                    ) : (
                      <Button href={`/targets/${targetId}`} variant="ghost" size="sm">
                        {t('targets.lacking.open')}
                      </Button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <Hint class="mt-4">{t('targets.localOnly')}</Hint>
    </Layout>
  );
};

export const TargetFormPage: FC<{
  id: number | null;
  version: number | null;
  values: TargetFields;
  flash: FlashMessage | null;
  /** The target that already holds this company, when the store refused a second one. */
  existing?: string | null;
}> = ({ id, version, values, flash, existing = null }) => {
  const title = id === null ? t('targets.form.newTitle') : t('targets.form.editTitle');
  return (
    <Layout title={title} active="targets">
      <PageHeader title={title} back={id === null ? { href: '/targets', label: t('targets.back') } : { href: `/targets/${id}`, label: t('targets.backToTarget') }}>
        <Hint>{t('targets.form.intro')}</Hint>
      </PageHeader>
      <Flash flash={flash} />
      {existing && (
        <p class="mb-4 text-sm">
          <a href={existing} class="text-accent hover:underline" data-existing-target>
            {t('targets.form.openExisting')}
          </a>
        </p>
      )}
      <Card>
        <form method="post" action={id === null ? '/targets' : `/targets/${id}`} class="space-y-4">
          {version !== null && <input type="hidden" name="version" value={String(version)} />}
          <Field label={t('targets.form.name')} hint={t('targets.form.nameHint')}>
            <Input name="name" value={values.name} required maxlength={200} />
          </Field>
          <div class="flex flex-wrap gap-3">
            <Field label={t('targets.form.interest')}>
              <Select name="interest">
                {INTEREST_LEVELS.map((level) => (
                  <option value={level} selected={values.interest === level}>
                    {t(INTEREST_KEY[level])}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('targets.form.priority')}>
              <Select name="priority">
                {PRIORITIES.map((p) => (
                  <option value={p} selected={values.priority === p}>
                    {t(PRIORITY_KEY[p])}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label={t('targets.form.sector')} hint={t('targets.form.sectorHint')}>
            <Input name="sector" value={values.sector ?? ''} maxlength={80} />
          </Field>
          <Field label={t('targets.form.notes')} hint={t('targets.form.notesHint')}>
            <Textarea name="notes" rows={5} maxlength={4000}>
              {values.notes ?? ''}
            </Textarea>
          </Field>
          <Button>{id === null ? t('targets.form.create') : t('targets.form.save')}</Button>
        </form>
      </Card>
    </Layout>
  );
};

export interface TargetTask {
  id: number;
  title: string;
  dueOn: Date;
  priority: string;
  job: { id: number; title: string } | null;
  contact: { id: number; name: string } | null;
}

export const TargetPage: FC<{
  target: TargetRow;
  holdings: CompanyHoldings;
  gaps: GapCode[];
  jobs: TargetJob[];
  research: { usable: number; unconfirmed: number };
  contacts: { id: number; name: string; title: string | null; doNotContact: boolean }[];
  tasks: TargetTask[];
  compSummary?: CompanyCompSummary | null;
  flash: FlashMessage | null;
}> = ({ target, holdings, gaps, jobs, research, contacts, tasks, compSummary = null, flash }) => (
  <Layout title={target.name} titleIsData active="targets">
    <PageHeader
      title={target.name}
      titleIsData
      back={{ href: '/targets', label: t('targets.back') }}
      actions={
        <span class="flex flex-wrap gap-2">
          <Button href={`/targets/${target.id}/edit`} variant="secondary" size="sm">
            {t('targets.edit')}
          </Button>
          <ConfirmAction action={`/targets/${target.id}/delete`} label={t('targets.delete')} confirm={t('targets.deleteConfirm')} variant="danger" size="sm" />
        </span>
      }
    >
      <span class="flex flex-wrap items-center gap-2">
        <Badge tone={INTEREST_TONE[target.interest]}>{t(INTEREST_KEY[target.interest])}</Badge>
        <span class="text-meta text-ink-muted">{t('targets.priorityLine', { priority: t(PRIORITY_KEY[target.priority]) })}</span>
        {target.sector && (
          <Tag>
            <span translate="no">{target.sector}</span>
          </Tag>
        )}
      </span>
    </PageHeader>
    <Flash flash={flash} />
    <Card class="mb-4">
      <CardHeader title={t('targets.detail.holdings')} class="mb-2" />
      <Holdings target={target} h={holdings} />
      {gaps.length === 0 ? (
        <Hint class="mt-2">{t('targets.detail.noGaps')}</Hint>
      ) : (
        <ul class="mt-3 space-y-2" data-gap-list>
          {gaps.map((g) => {
            const step = stepFor(g, target);
            return (
              <li class="rounded-md border border-line px-3 py-2" data-gap={g}>
                <div class="text-label text-ink">{t(GAP_KEY[g])}</div>
                {step.kind === 'page' ? (
                  <a href={step.href} class="text-sm text-accent hover:underline">
                    {t(STEP_KEY[g])}
                  </a>
                ) : (
                  <div class="border-s-2 border-dashed border-line ps-2" data-plan>
                    <p class="text-sm text-ink-muted">{t(STEP_KEY[g])}</p>
                    <Hint>{t('targets.step.planNote')}</Hint>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
    <CompSummaryCard
      companyName={target.name}
      employerKey={target.employerKey}
      summary={compSummary}
      returnTo={`/targets/${target.id}`}
    />
    <Card class="mb-4">
      <CardHeader title={t('targets.detail.notes')} info={t('targets.detail.notesInfo')} class="mb-2" />
      {target.notes ? <p class="whitespace-pre-wrap text-sm text-ink" translate="no">
          {target.notes}
        </p> : <Hint>{t('targets.detail.noNotes')}</Hint>}
    </Card>
    <Card flush class="mb-4">
      <div id="jobs" class="px-5 pt-4">
        <CardHeader title={t('targets.detail.jobs')} class="mb-2" />
      </div>
      {jobs.length === 0 ? (
        <Empty bare title={t('targets.detail.noJobs')}>
          {t('targets.detail.noJobsBody')}
        </Empty>
      ) : (
        <ul class="divide-y divide-line">
          {jobs.map((j) => (
            <li class="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5" data-job={j.id}>
              <div class="min-w-0">
                <a href={`/jobs/${j.id}`} class="text-sm font-medium text-ink hover:text-accent" translate="no">
                  {j.title}
                </a>
                <div class="text-meta text-ink-muted">
                  {j.location && (
                    <>
                      <span translate="no">{j.location}</span>
                      {' · '}
                    </>
                  )}
                  {statusLabel(j.status)}
                  {' · '}
                  {t('targets.detail.found')} <When at={j.fetchedAt} />
                </div>
              </div>
              {j.fitScore !== null && <Badge>{t('targets.fit', { n: j.fitScore })}</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Card>
    <Card class="mb-4">
      <CardHeader title={t('targets.detail.research')} class="mb-2" />
      <p class="text-sm text-ink" data-research={`${holdings.currentResearch}:${research.usable}`}>
        {t('targets.detail.researchLine', { current: formatNumber(holdings.currentResearch), usable: formatNumber(research.usable), unconfirmed: formatNumber(research.unconfirmed) })}
      </p>
      <span class="mt-2 flex flex-wrap gap-3 text-sm">
        <a href={`/research?company=${encodeURIComponent(target.employerKey)}`} class="text-accent hover:underline">
          {t('targets.detail.openResearch')}
        </a>
        <a href={`/research/new?company=${encodeURIComponent(target.name)}`} class="text-accent hover:underline">
          {t('targets.lacking.addResearch')}
        </a>
      </span>
    </Card>
    <Card class="mb-4">
      <CardHeader title={t('targets.detail.contacts')} class="mb-2" />
      {contacts.length === 0 ? (
        <Hint>{t('targets.detail.noContacts')}</Hint>
      ) : (
        <ul class="space-y-1 text-sm">
          {contacts.map((p) => (
            <li>
              <a href={`/contacts/${p.id}`} class="text-ink hover:text-accent" translate="no">
                {p.name}
              </a>
              {p.title && (
                <span class="text-meta text-ink-muted">
                  {' · '}
                  <span translate="no">{p.title}</span>
                </span>
              )}
              {p.doNotContact && (
                <>
                  {' '}
                  <Badge tone="danger">{t('targets.detail.doNotContact')}</Badge>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
    <Card>
      <div id="follow-ups">
        <CardHeader title={t('targets.detail.tasks')} action={<a href="/follow-ups" class="text-note text-accent hover:underline">{t('targets.detail.openPlanner')}</a>} class="mb-2" />
      </div>
      {tasks.length === 0 ? (
        <Hint>{t('targets.detail.noTasks')}</Hint>
      ) : (
        <ul class="space-y-1 text-sm">
          {tasks.map((task) => (
            <li data-task={task.id}>
              <span class="text-ink" translate="no">
                {task.title}
              </span>{' '}
              <span class="text-meta text-ink-muted">
                <When at={task.dueOn} />
                {task.job && (
                  <>
                    {' · '}
                    <a href={`/jobs/${task.job.id}`} class="hover:text-accent" translate="no">
                      {task.job.title}
                    </a>
                  </>
                )}
                {task.contact && (
                  <>
                    {' · '}
                    <a href={`/contacts/${task.contact.id}`} class="hover:text-accent" translate="no">
                      {task.contact.name}
                    </a>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  </Layout>
);
