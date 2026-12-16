/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, CardHeader, ConfirmAction, Empty, Field, Flash, Hint, Input, Notice, PageHeader, PillCheckbox, Select, Tag, When, latinLang } from '../ui';
import type { FlashMessage } from '../flash';
import { formatDate, statusLabel } from '../format';
import { formatNumber, weekdayName } from '../../i18n/format';
import { placeName, workplaceName } from '../../i18n/places';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { WORKPLACE_CODES } from '../../location';
import { companyForPage } from '../../employer';
import { hourLabel } from '../../notifications/model';
import { ALERT_MODES, criteriaCount, isNew, MAX_SAVED_SEARCHES, RESULT_LIMIT, WEEKDAYS, type AlertMode, type AlertPlan, type SearchCriteria, type SearchInput } from '../../saved-searches/model';
import type { ResultJob, SavedSearchRow, SearchCounts } from '../../saved-searches/store';

const POSTED_KEY: Record<string, MessageKey> = {
  '24h': 'jobs.posted.day',
  '7d': 'jobs.posted.week',
  '30d': 'jobs.posted.month',
  unknown: 'jobs.posted.unknown',
};
const MODE_KEY: Record<AlertMode, MessageKey> = {
  off: 'savedSearches.alert.off',
  daily: 'savedSearches.alert.daily',
  weekly: 'savedSearches.alert.weekly',
};
const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** The filters a search holds, one tag each; none = every job still in play. */
const CriteriaTags: FC<{ c: SearchCriteria }> = ({ c }) =>
  criteriaCount(c) === 0 ? (
    <Hint>{t('savedSearches.criteria.none')}</Hint>
  ) : (
    <span class="flex flex-wrap gap-1">
      {c.keywords.map((k) => (
        <Tag>
          <span translate="no">{k}</span>
        </Tag>
      ))}
      {c.places.map((p) => (
        <Tag>{p === 'unknown' ? t('jobs.active.placeUnknown') : placeName(p)}</Tag>
      ))}
      {c.workplaces.map((w) => (
        <Tag>{workplaceName(w)}</Tag>
      ))}
      {c.minFit !== null && <Tag>{t('savedSearches.criteria.minFit', { n: c.minFit })}</Tag>}
      {c.company && (
        <Tag>
          {t('savedSearches.criteria.company')} <span translate="no">{c.company}</span>
        </Tag>
      )}
      {c.posted && POSTED_KEY[c.posted] && <Tag>{t(POSTED_KEY[c.posted]!)}</Tag>}
    </span>
  );

/** The plan in words, and when its next look is; the plan sends nothing. */
const PlanLine: FC<{ plan: AlertPlan; next: Date | null }> = ({ plan, next }) => (
  <span class="text-meta text-ink-muted">
    {plan.mode === 'off'
      ? t('savedSearches.plan.off')
      : plan.mode === 'daily'
        ? t('savedSearches.plan.daily', { hour: hourLabel(plan.hour) })
        : t('savedSearches.plan.weekly', { day: weekdayName(plan.weekday, 'long'), hour: hourLabel(plan.hour) })}
    {next && (
      <>
        {' · '}
        {t('savedSearches.plan.next', { at: formatDate(next) })}
      </>
    )}
  </span>
);

export interface ListEntry {
  search: SavedSearchRow;
  counts: SearchCounts;
  due: boolean;
  next: Date | null;
}

export const SavedSearchesPage: FC<{ entries: ListEntry[]; flash: FlashMessage | null }> = ({ entries, flash }) => (
  <Layout title={t('savedSearches.title')} active="savedSearches">
    <PageHeader
      title={t('savedSearches.title')}
      actions={
        entries.length < MAX_SAVED_SEARCHES && (
          <Button href="/saved-searches/new" size="sm">
            {t('savedSearches.new')}
          </Button>
        )
      }
    >
      <Hint>{t('savedSearches.intro')}</Hint>
    </PageHeader>
    <Flash flash={flash} />
    {entries.length === 0 ? (
      <Empty title={t('savedSearches.empty.title')} action={<Button href="/saved-searches/new">{t('savedSearches.new')}</Button>}>
        {t('savedSearches.empty.body')}
      </Empty>
    ) : (
      <Card flush>
        <ul class="divide-y divide-line">
          {entries.map(({ search, counts, due, next }) => (
            <li class="space-y-1.5 px-5 py-3" data-saved-search={search.id} data-new={counts.fresh} data-due={due ? '1' : '0'}>
              <div class="flex flex-wrap items-center gap-2">
                <a href={`/saved-searches/${search.id}`} class="text-entity text-ink hover:text-accent" translate="no" lang={latinLang(search.name)}>
                  {search.name}
                </a>
                {counts.fresh > 0 && <Badge tone="info">{t('savedSearches.newCount', { n: formatNumber(counts.fresh) })}</Badge>}
                {due && <Badge tone="warn">{t('savedSearches.due')}</Badge>}
                <span class="text-meta text-ink-muted">{t('savedSearches.total', { n: formatNumber(counts.total) })}</span>
              </div>
              <CriteriaTags c={search.criteria} />
              <PlanLine plan={search.plan} next={next} />
            </li>
          ))}
        </ul>
      </Card>
    )}
    <Hint class="mt-4">{t('savedSearches.localOnly')}</Hint>
  </Layout>
);

export interface FormValues {
  name: string;
  criteria: SearchCriteria;
  plan: AlertPlan;
}

export const SavedSearchFormPage: FC<{ id: number | null; values: FormValues | SearchInput; flash: FlashMessage | null }> = ({ id, values, flash }) => {
  const { criteria: c, plan } = values;
  const title = id === null ? t('savedSearches.form.newTitle') : t('savedSearches.form.editTitle');
  return (
    <Layout title={title} active="savedSearches">
      <PageHeader title={title} back={id === null ? { href: '/saved-searches', label: t('savedSearches.back') } : { href: `/saved-searches/${id}`, label: t('savedSearches.backToSearch') }}>
        <Hint>{t('savedSearches.form.intro')}</Hint>
      </PageHeader>
      <Flash flash={flash} />
      <Card>
        <form method="post" action={id === null ? '/saved-searches' : `/saved-searches/${id}`} class="space-y-4">
          <Field label={t('savedSearches.form.name')}>
            <Input name="name" value={values.name} required maxlength={80} />
          </Field>
          <Field label={t('savedSearches.form.keywords')} hint={t('savedSearches.form.keywordsHint')}>
            <Input name="keywords" value={c.keywords.join(', ')} />
          </Field>
          <Field label={t('savedSearches.form.places')} hint={t('savedSearches.form.placesHint')}>
            <Input name="country" value={c.places.join(', ')} />
          </Field>
          <fieldset>
            <legend class="text-label text-ink">{t('savedSearches.form.workplace')}</legend>
            <div class="mt-1.5 flex flex-wrap gap-2">
              {WORKPLACE_CODES.map((w) => (
                <PillCheckbox name="workplace" value={w.toLowerCase()} checked={c.workplaces.includes(w)}>
                  {workplaceName(w)}
                </PillCheckbox>
              ))}
            </div>
          </fieldset>
          <Field label={t('savedSearches.form.minFit')} hint={t('savedSearches.form.minFitHint')}>
            <Input name="minFit" type="number" min={0} max={100} value={c.minFit === null ? '' : String(c.minFit)} />
          </Field>
          <Field label={t('savedSearches.form.company')} hint={t('savedSearches.form.companyHint')}>
            <Input name="company" value={c.company} maxlength={80} />
          </Field>
          <Field label={t('savedSearches.form.posted')}>
            <Select name="posted">
              <option value="" selected={c.posted === ''}>
                {t('savedSearches.form.postedAny')}
              </option>
              {Object.entries(POSTED_KEY).map(([value, key]) => (
                <option value={value} selected={c.posted === value}>
                  {t(key)}
                </option>
              ))}
            </Select>
          </Field>
          <fieldset class="space-y-3 rounded-md border border-line p-4">
            <legend class="px-1 text-label text-ink">{t('savedSearches.form.alert')}</legend>
            <Hint>{t('savedSearches.form.alertHint')}</Hint>
            <div class="flex flex-wrap gap-3">
              <Field label={t('savedSearches.form.alertMode')}>
                <Select name="mode">
                  {ALERT_MODES.map((m) => (
                    <option value={m} selected={plan.mode === m}>
                      {t(MODE_KEY[m])}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('savedSearches.form.hour')}>
                <Select name="hour">
                  {HOURS.map((h) => (
                    <option value={String(h)} selected={plan.hour === h}>
                      {hourLabel(h)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t('savedSearches.form.weekday')}>
                <Select name="weekday">
                  {WEEKDAYS.map((d) => (
                    <option value={String(d)} selected={plan.weekday === d}>
                      {weekdayName(d, 'long')}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </fieldset>
          <Button>{id === null ? t('savedSearches.form.create') : t('savedSearches.form.save')}</Button>
        </form>
      </Card>
    </Layout>
  );
};

export const SavedSearchPage: FC<{
  search: SavedSearchRow;
  counts: SearchCounts;
  results: ResultJob[];
  since: Date;
  next: Date | null;
  due: boolean;
  /** When the page was drawn: "Mark as seen" stops at it, so a job found meanwhile stays new. */
  drawnAt: Date;
  flash: FlashMessage | null;
}> = ({ search, counts, results, since, next, due, drawnAt, flash }) => (
  <Layout title={search.name} titleIsData active="savedSearches">
    <PageHeader
      title={search.name}
      titleIsData
      back={{ href: '/saved-searches', label: t('savedSearches.back') }}
      actions={
        <span class="flex flex-wrap gap-2">
          <Button href={`/saved-searches/${search.id}/edit`} variant="secondary" size="sm">
            {t('savedSearches.edit')}
          </Button>
          <ConfirmAction
            action={`/saved-searches/${search.id}/delete`}
            label={t('savedSearches.delete')}
            confirm={t('savedSearches.deleteConfirm')}
            variant="danger"
            size="sm"
          />
        </span>
      }
    >
      <CriteriaTags c={search.criteria} />
    </PageHeader>
    <Flash flash={flash} />
    <Card class="mb-4">
      <CardHeader title={t('savedSearches.detail.status')} class="mb-2" />
      <p class="text-sm text-ink" data-counts={`${counts.total}:${counts.fresh}`}>
        {t('savedSearches.detail.counts', { total: formatNumber(counts.total), fresh: formatNumber(counts.fresh) })}{' '}
        <span class="text-meta text-ink-muted">
          {search.lastViewedAt ? t('savedSearches.detail.seenAt') : t('savedSearches.detail.savedAt')} <When at={since} />
        </span>
      </p>
      <div class="mt-1">
        <PlanLine plan={search.plan} next={next} />
      </div>
      {due && (
        <Notice tone="warn" class="mt-3">
          {t('savedSearches.detail.due')}
        </Notice>
      )}
      {search.plan.mode !== 'off' && (
        <div class="mt-3 rounded-md border border-dashed border-line px-3 py-2" data-alert-draft>
          <div class="text-label text-ink">{t('savedSearches.draft.title')}</div>
          <p class="text-sm text-ink-muted">
            {t('savedSearches.draft.line', { n: formatNumber(counts.fresh), name: search.name })}
          </p>
          <Hint>{t('savedSearches.draft.note')}</Hint>
        </div>
      )}
      {counts.fresh > 0 && (
        <ActionForm action={`/saved-searches/${search.id}/seen`} hidden={{ at: drawnAt.toISOString() }} class="mt-3">
          <Button variant="secondary" size="sm">
            {t('savedSearches.markSeen')}
          </Button>
        </ActionForm>
      )}
    </Card>
    <Card flush>
      <div class="px-5 pt-4">
        <CardHeader title={t('savedSearches.detail.results')} class="mb-2" />
        {counts.total > RESULT_LIMIT && <Hint>{t('savedSearches.detail.limited', { n: RESULT_LIMIT })}</Hint>}
      </div>
      {results.length === 0 ? (
        <Empty bare title={t('savedSearches.detail.noResults')}>
          {t('savedSearches.detail.noResultsBody')}
        </Empty>
      ) : (
        <ul class="divide-y divide-line">
          {results.map((j) => (
            <li class="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5" data-result={j.id} data-fresh={isNew(j.fetchedAt, since) ? '1' : '0'}>
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <a href={`/jobs/${j.id}`} class="text-sm font-medium text-ink hover:text-accent" translate="no">
                    {j.title}
                  </a>
                  {isNew(j.fetchedAt, since) && <Badge tone="info">{t('savedSearches.newBadge')}</Badge>}
                </div>
                <div class="text-meta text-ink-muted">
                  <span translate="no">{companyForPage(j.employer, j.company)}</span>
                  {j.location && (
                    <>
                      {' · '}
                      <span translate="no">{j.location}</span>
                    </>
                  )}
                  {' · '}
                  {statusLabel(j.status)}
                  {' · '}
                  {t('savedSearches.detail.found')} <When at={j.fetchedAt} />
                </div>
              </div>
              {j.fitScore !== null && <Badge>{t('savedSearches.fit', { n: j.fitScore })}</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  </Layout>
);
