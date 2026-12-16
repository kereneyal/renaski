/** @jsxImportSource hono/jsx */
import type { Child, FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, CardHeader, Empty, Flash, HistoryChip, Hint, Input, Notice, PageHeader, Select, Tabs, Tag, When, latinLang } from '../ui';
import { formatStamp, formatUntil, safeHref } from '../format';
import { isFailureStatus, type FetchStatus } from '../../fetchers/source-health';
import { TICK_DAYS } from '../../source-hub/model';
import { formatList, formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { hashShortId } from '../../text-utils';
import { healthLabel, healthStreak } from '../health-label';
import { sourceLabel } from '../source-names';
import { wordedSource } from '../source-groups';
import type { FlashMessage } from '../flash';
import { CHECK_INTERVALS, intervalLabel } from '../../watchlist/interval';
import {
  ACTIVITY_DAYS,
  ADD_HREF,
  OVERVIEW_ROWS,
  SINCE_MAX_DAYS,
  SOURCE_HEALTHS,
  SOURCE_KINDS,
  SOURCE_SORTS,
  SOURCE_STATES,
  WATCHED_FILTERS,
  WATCHED_SORTS,
  BULK_ACTIONS,
  BULK_MAX,
  activeFilterCount,
  monitorHref,
  reliabilityOf,
  trendOf,
  sourcesHref,
  watchedHref,
  type Activity,
  type Attention,
  type BulkAction,
  type Health,
  type MonitorRow,
  type MonitorView,
  type Monitoring,
  type OverviewNumbers,
  type RowDetails,
  type SinceMode,
  type SinceVisit,
  type SourceKind,
  type SourcesQuery,
  type Trend,
  type WatchedQuery,
} from '../company-monitoring';
import { MutedCompaniesSection, type MutedRow } from './muted-companies';
import { BrowserPages, type WatchedRow } from './watchlist';
import { FolderSourcesSection, type FolderSourceRow } from './folder-source';
import {
  EMPLOYER_DAYS,
  EMPLOYER_FILTERS,
  EMPLOYER_LIST_MAX,
  GAP_MIN_POSTINGS,
  employerJobsHref,
  employerTargetHref,
  employersHref,
  ownSourceHref,
  type Coverage,
  type EmployerFilter,
  type EmployerList,
  type EmployerRow,
  type EmployersQuery,
} from '../monitor-employers';

/*
 * Company monitoring (ADR 1055): Overview, Watched companies, Sources, Muted
 * companies — four views of one page, the view in the address. The words a
 * row says come from company-monitoring.ts; this file only draws them, as a
 * table from `md` up and as cards on a phone.
 */

type Tone = 'ok' | 'warn' | 'danger' | 'neutral' | 'info';

const MONITORING: Record<Monitoring, { key: MessageKey; tone: Tone }> = {
  on: { key: 'monitor.monitoring.on', tone: 'ok' },
  paused: { key: 'monitor.monitoring.paused', tone: 'neutral' },
  manual: { key: 'monitor.monitoring.manual', tone: 'info' },
};

/** A shape beside the word, so a state never rests on its colour alone. */
const HEALTH: Record<Health, { key: MessageKey; color: string; mark: string }> = {
  healthy: { key: 'monitor.health.healthy', color: 'text-ok', mark: '●' },
  degraded: { key: 'monitor.health.degraded', color: 'text-warn', mark: '▲' },
  broken: { key: 'monitor.health.broken', color: 'text-danger', mark: '■' },
  notChecked: {
    key: 'monitor.health.notChecked',
    color: 'text-ink-faint',
    mark: '○',
  },
};

const KIND: Record<SourceKind, MessageKey> = {
  board: 'monitor.kind.board',
  aggregator: 'monitor.kind.aggregator',
  feed: 'monitor.kind.feed',
  folder: 'monitor.kind.folder',
};

const LINK = 'font-medium text-link hover:text-link-hover';
/** On a phone a control is a 44px target (WCAG 2.5.5). */
const TOUCH = 'max-md:min-h-11 max-md:min-w-11';

/** Numbers, addresses and tokens read left to right inside a right-to-left page. */
const Ltr: FC<{ children: Child; class?: string }> = ({ children, class: extra }) => (
  <span dir="ltr" class={`[unicode-bidi:isolate] ${extra ?? ''}`}>
    {children}
  </span>
);

const MonitoringBadge: FC<{ row: MonitorRow }> = ({ row }) => (
  <Badge tone={MONITORING[row.monitoring].tone}>
    {t(MONITORING[row.monitoring].key)}
    {row.monitoring === 'paused' && row.familyPaused && <span class="sr-only"> {t('monitor.familyOff')}</span>}
  </Badge>
);

/** `detailed` names what the source last answered, with its streak, instead of the bare count. */
const HealthWord: FC<{ row: MonitorRow; detailed?: boolean }> = ({ row, detailed }) => {
  const h = HEALTH[row.health];
  const detail = row.lastFetchStatus === null ? null : healthLabel(row.lastFetchStatus, row.atsType);
  return (
    <span class="inline-flex flex-col gap-0.5">
      <span class="inline-flex items-center gap-1.5 whitespace-nowrap text-note text-ink" title={detail ?? undefined}>
        <span aria-hidden="true" class={`shrink-0 ${h.color}`}>
          {h.mark}
        </span>
        {t(h.key)}
      </span>
      {row.consecutiveFailures > 0 && (
        <span class="text-meta text-ink-faint">
          {detailed ? healthStreak(row.lastFetchStatus, row.atsType, row.consecutiveFailures) : t('monitor.failures', { n: row.consecutiveFailures })}
        </span>
      )}
    </span>
  );
};

const ACTIVITY: Record<Exclude<Activity, 'newJobs'>, MessageKey> = {
  pageChanged: 'monitor.activity.pageChanged',
  none: 'monitor.activity.none',
};

const ActivityWord: FC<{ row: MonitorRow }> = ({ row }) =>
  row.activity === 'newJobs' ? (
    <span class="font-medium text-ink">{t('monitor.activity.newJobs', { n: row.newJobs })}</span>
  ) : (
    <span class={row.activity === 'none' ? 'text-ink-faint' : 'text-ink'}>{t(ACTIVITY[row.activity])}</span>
  );

const REASON: Record<Attention, MessageKey> = {
  failing: 'monitor.reason.failing',
  paste: 'monitor.reason.paste',
  silent: 'monitor.reason.silent',
  erroring: 'monitor.reason.erroring',
  never: 'monitor.reason.never',
};

function reasonOf(row: MonitorRow): string {
  if (row.attention === null) return '';
  return t(REASON[row.attention], {
    n: row.consecutiveFailures,
    status: row.lastFetchStatus === null ? '' : healthLabel(row.lastFetchStatus, row.atsType),
  });
}

/** Where the person goes back to after a POST from this view: the same view, at the same row. */
function backTo(view: MonitorView, row: MonitorRow, here: string): string {
  return view === 'overview' ? here : `${here}${here.includes('#') ? '' : `#row-${row.id}`}`;
}

/** The one thing a row suggests, as a button that names its company (WCAG 2.5.3: the label leads the name). */
const RowAction: FC<{ row: MonitorRow; back: string; size?: 'sm' | 'md' }> = ({ row, back, size = 'sm' }) => {
  const named = (key: MessageKey) => t('monitor.actionNamed', { action: t(key), name: row.name });
  const link = (href: string, key: MessageKey) => (
    <Button href={href} size={size} variant="secondary" class={TOUCH} aria-label={named(key)}>
      {t(key)}
    </Button>
  );
  const post = (action: string, key: MessageKey, extra: Record<string, string> = {}) => (
    <ActionForm action={action} hidden={{ back, ...extra }}>
      <Button size={size} variant="secondary" class={TOUCH} aria-label={named(key)}>
        {t(key)}
      </Button>
    </ActionForm>
  );
  switch (row.action) {
    case 'paste':
      return link(monitorHref('watched', {}, `paste-${row.id}`), 'monitor.action.paste');
    case 'reprobe':
      return post(`/companies/${row.id}/reprobe`, 'monitor.action.reprobe');
    case 'files':
      return link(`/companies/${row.id}/files`, 'monitor.action.files');
    case 'mapping':
      return link(`/companies/${row.id}/files`, 'monitor.action.mapping');
    case 'keys':
      return link('/settings?tab=sources', 'monitor.action.keys');
    case 'review':
      return link(`/sources/${row.id}`, 'monitor.action.review');
    case 'enable':
      return post(`/companies/${row.id}/toggle-active`, 'monitor.action.enable', { active: '1' });
    case 'family':
      return link('/settings?tab=sources', 'monitor.action.family');
    case 'viewJobs':
      return link(`/jobs?source=${row.id}`, 'monitor.action.viewJobs');
    case 'none':
      return null;
  }
};

/** A row's name: the careers page when there is one, its kind beside it. */
const NameCell: FC<{ row: MonitorRow; token?: boolean }> = ({ row, token = false }) => {
  const href = safeHref(row.careerUrl);
  return (
    <div class="min-w-0">
      <div class="truncate font-medium text-ink" title={row.name} translate="no">
        {row.watched && <span aria-hidden="true">★ </span>}
        {href ? (
          <a href={href} target="_blank" rel="noopener" class="hover:text-accent-strong">
            {row.name}
          </a>
        ) : (
          row.name
        )}
      </div>
      <div class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span translate={wordedSource(row.atsType) ? undefined : 'no'}>
          <Tag>{sourceLabel(row.atsType)}</Tag>
        </span>
        {token && (
          <span dir="ltr" translate="no" title={row.atsToken} class="min-w-0 max-w-full truncate font-mono text-meta text-ink-faint [unicode-bidi:isolate]">
            {row.atsToken}
          </span>
        )}
      </div>
    </div>
  );
};

/** "20 minutes ago" for the last read, "in 3 hours" for the next — or the word for neither. */
const Checked: FC<{ row: MonitorRow; next?: boolean }> = ({ row, next = false }) => (
  <span class="flex flex-col gap-0.5 text-note text-ink-muted">
    <span>{row.lastFetchedAt ? <When at={row.lastFetchedAt} /> : t('monitor.neverChecked')}</span>
    {next && row.monitoring === 'on' && (
      <span class="text-meta text-ink-faint">{row.nextCheckAt === null ? t('monitor.nextTick') : t('monitor.nextAt', { when: formatUntil(row.nextCheckAt) })}</span>
    )}
  </span>
);

// --- the row's details: a native popover drawer, no script, focus back on close ----

/** A row's latest answers, newest first: when, how, how many it listed. */
const TREND: Record<Exclude<Trend, 'none'>, { mark: string; key: MessageKey }> = {
  up: { mark: '↑', key: 'monitor.trend.up' },
  down: { mark: '↓', key: 'monitor.trend.down' },
  same: { mark: '→', key: 'monitor.trend.same' },
};

/** Stage 3: this week's postings beside the week before, a direction in a word and a mark. */
const TrendLine: FC<{ row: MonitorRow }> = ({ row }) => {
  if (row.monitoring === 'manual') return null;
  const trend = trendOf(row);
  return (
    <section class="mb-4 border-t border-line pt-4" aria-label={t('monitor.drawer.trend')}>
      <div class="mb-1 text-label font-[550] text-ink">{t('monitor.drawer.trend')}</div>
      {trend === 'none' ? (
        <p class="text-note text-ink-muted" data-ui="hint">
          {t('monitor.drawer.trendNone', { days: ACTIVITY_DAYS })}
        </p>
      ) : (
        <p class="text-note text-ink-muted">
          <Badge tone="neutral">
            <span aria-hidden="true">{TREND[trend].mark} </span>
            {t(TREND[trend].key)}
          </Badge>{' '}
          {t('monitor.drawer.trendLine', { now: row.newJobs, before: row.jobsWeekBefore })}
        </p>
      )}
    </section>
  );
};

const ShortHistoryList: FC<{
  row: MonitorRow;
  details: RowDetails | undefined;
}> = ({ row, details }) => {
  const h = details?.history;
  if (row.monitoring === 'manual') return null;
  return (
    <section class="mb-4 border-t border-line pt-4" aria-label={t('monitor.drawer.history')}>
      <div class="mb-2 text-label font-[550] text-ink">{t('monitor.drawer.history')}</div>
      {!h || h.read === 0 ? (
        <p class="text-note text-ink-muted" data-ui="hint">
          {t('monitor.drawer.noHistory', { days: TICK_DAYS })}
        </p>
      ) : (
        <>
          <p class="mb-2 text-note text-ink-muted" data-ui="hint">
            {t('monitor.drawer.historySummary', {
              n: h.read,
              failed: h.failed,
              days: ACTIVITY_DAYS,
            })}
          </p>
          {reliabilityOf(h) !== null && (
            <p class="mb-2 text-note text-ink-muted" data-ui="hint">
              {t('monitor.drawer.reliability', { pct: reliabilityOf(h) ?? 0, n: h.read })}
            </p>
          )}
          <ol class="divide-y divide-line text-note">
            {h.ticks.map((tick) => {
              const failed = isFailureStatus(tick.status as FetchStatus);
              return (
                <li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                  <span class="tabular-nums text-ink-muted" dir="ltr">
                    {formatStamp(tick.at)}
                  </span>
                  <Badge tone={failed ? 'warn' : 'ok'}>
                    <span aria-hidden="true">{failed ? '! ' : '✓ '}</span>
                    {healthLabel(tick.status, row.atsType)}
                  </Badge>
                  <span class="text-ink-muted">{t('sourceHub.detail.listed', { n: tick.count })}</span>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
};

/** The company behind a board: its target and its research, each a page here (ADR 1037, 1014). Never on an aggregator. */
const CompanyLinksBlock: FC<{ details: RowDetails | undefined }> = ({ details }) => {
  const links = details?.company;
  if (!links) return null;
  const { current, expired } = links.research;
  return (
    <section class="mb-4 border-t border-line pt-4" aria-label={t('monitor.drawer.company')}>
      <div class="mb-2 text-label font-[550] text-ink">{t('monitor.drawer.company')}</div>
      <dl class="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-note">
        <dt class="text-ink-muted">{t('monitor.drawer.target')}</dt>
        <dd>
          <a href={links.targetHref} class={`${LINK} ${TOUCH} inline-flex items-center`}>
            {t(links.targetId === null ? 'monitor.drawer.targetAdd' : 'monitor.drawer.targetOpen')}
          </a>
        </dd>
        <dt class="text-ink-muted">{t('monitor.drawer.research')}</dt>
        <dd>
          <a href={links.researchHref} class={`${LINK} ${TOUCH} inline-flex items-center`}>
            {current + expired === 0 ? t('monitor.drawer.researchAdd') : t('monitor.drawer.researchOpen', { current, expired })}
          </a>
        </dd>
      </dl>
    </section>
  );
};

/** `place`: the table and the phone's cards each draw the row, and each popover needs an id of its own. */
const RowSettings: FC<{
  row: MonitorRow;
  back: string;
  place: 'table' | 'card';
  details?: RowDetails;
}> = ({ row, back, place, details }) => {
  const id = `details-${place}-${hashShortId(`${row.id}`)}`;
  const label = t('monitor.detailsNamed', { name: row.name });
  const canToggle = row.monitoring !== 'manual' && !row.familyPaused;
  return (
    <>
      <Button type="button" size="sm" variant="ghost" class={TOUCH} popovertarget={id} aria-label={label}>
        {t('monitor.details')}
      </Button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        class="m-auto max-h-[85dvh] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-line bg-surface-raised p-5 text-start text-ink shadow-pop backdrop:bg-[rgb(13_20_33/0.25)] max-md:mb-0 max-md:w-full max-md:max-w-full max-md:rounded-b-none md:my-0 md:me-0 md:h-dvh md:max-h-dvh md:w-[28rem] md:rounded-none md:border-y-0 md:border-e-0"
      >
        <div class="mb-3 flex items-start justify-between gap-3">
          <div class="min-w-0 truncate text-entity" translate="no" lang={latinLang(row.name)}>
            {row.name}
          </div>
          <Button type="button" size="sm" variant="ghost" class={TOUCH} popovertarget={id} popovertargetaction="hide" aria-label={t('monitor.close')}>
            <span aria-hidden="true">✕</span>
          </Button>
        </div>
        <dl class="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-note">
          <dt class="text-ink-muted">{t('monitor.col.monitoring')}</dt>
          <dd>
            <MonitoringBadge row={row} />
          </dd>
          <dt class="text-ink-muted">{t('monitor.col.health')}</dt>
          <dd>
            <HealthWord row={row} detailed />
          </dd>
          <dt class="text-ink-muted">{t('monitor.col.lastJobs')}</dt>
          <dd>{row.lastOkAt ? <When at={row.lastOkAt} /> : t('monitor.never')}</dd>
          <dt class="text-ink-muted">{t('monitor.drawer.stored')}</dt>
          <dd>
            {row.jobsTotal > 0 ? (
              <a href={`/jobs?source=${row.id}`} class={LINK}>
                {t('monitor.drawer.storedN', {
                  n: row.jobsTotal,
                  fresh: row.newJobs,
                  days: ACTIVITY_DAYS,
                })}
              </a>
            ) : (
              t('monitor.drawer.storedNone')
            )}
          </dd>
          <dt class="text-ink-muted">{t('monitor.col.token')}</dt>
          <dd class="min-w-0 truncate font-mono text-meta" title={row.atsToken} translate="no" dir="ltr">
            {row.atsToken}
          </dd>
        </dl>
        {row.watched && row.monitoring !== 'manual' && (
          <form method="post" action={`/companies/${row.id}/watch`} class="mb-4 grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="back" value={back} />
            <label class="flex flex-col gap-1 text-label text-ink-muted">
              {t('monitor.howOften')}
              <Select name="checkEvery">
                {CHECK_INTERVALS.map((i) => (
                  <option value={i} selected={i === row.checkEvery}>
                    {intervalLabel(i)}
                  </option>
                ))}
              </Select>
            </label>
            {row.atsType === 'CAREER_PAGE' ? (
              <input type="hidden" name="alertPolicy" value={row.alertPolicy} />
            ) : (
              <label class="flex flex-col gap-1 text-label text-ink-muted">
                {t('monitor.alertAbout')}
                <Select name="alertPolicy">
                  <option value="all" selected={row.alertPolicy === 'all'}>
                    {t('watchlist.policy.all')}
                  </option>
                  <option value="matches" selected={row.alertPolicy !== 'all'}>
                    {t('watchlist.policy.matches')}
                  </option>
                </Select>
              </label>
            )}
            <div class="sm:col-span-2">
              <Button size="sm" class={TOUCH}>
                {t('common.save')}
              </Button>
            </div>
          </form>
        )}
        {(row.monitoring === 'on' || canToggle) && (
          <div class="mb-4 flex flex-wrap gap-2 border-t border-line pt-4">
            {row.monitoring === 'on' && (
              <ActionForm action={`/companies/${row.id}/check-now`} hidden={{ back }}>
                <Button size="sm" variant="secondary" class={TOUCH}>
                  {t('monitor.action.checkNow')}
                </Button>
              </ActionForm>
            )}
            {row.monitoring !== 'manual' && !row.familyPaused && (
              <ActionForm action={`/companies/${row.id}/toggle-active`} hidden={{ back, active: row.active ? '0' : '1' }}>
                <Button size="sm" variant="secondary" class={TOUCH}>
                  {t(row.active ? 'monitor.turnOff' : 'monitor.action.enable')}
                </Button>
              </ActionForm>
            )}
          </div>
        )}
        <TrendLine row={row} />
        <ShortHistoryList row={row} details={details} />
        {row.monitoring !== 'manual' && (
          <div class="-mt-2 mb-4">
            <a href={`/sources/${row.id}`} class={`${LINK} text-note`}>
              {t('monitor.history')}
            </a>
          </div>
        )}
        <CompanyLinksBlock details={details} />
        {/* What takes something away sits apart, closed, below the rest. */}
        <details class="mt-4 border-t border-line pt-3">
          <summary class="cursor-pointer text-note text-ink-muted">{t('monitor.removeSection')}</summary>
          <div class="mt-3 flex flex-wrap gap-2">
            {row.watched && row.monitoring !== 'manual' && (
              <ActionForm action={`/companies/${row.id}/unwatch`} hidden={{ back }}>
                <Button size="sm" variant="secondary" class={TOUCH}>
                  {t('watchlist.unwatch')}
                </Button>
              </ActionForm>
            )}
            <Button href={`/companies/${row.id}/delete`} size="sm" variant="danger" class={TOUCH}>
              {t('monitor.deleteEllipsis')}
            </Button>
          </div>
        </details>
        <div class="mt-4 flex justify-end">
          <Button type="button" size="sm" variant="secondary" class={TOUCH} popovertarget={id} popovertargetaction="hide">
            {t('monitor.close')}
          </Button>
        </div>
      </div>
    </>
  );
};

// --- many rows at once: a tick on each row, one form above the list ---------------

/** Where the browser writes the count into the one translated sentence. */
const TICKED_SLOT = '__N__';

const BULK_FORM: Record<'watched' | 'sources', string> = {
  watched: 'bulk-watched',
  sources: 'bulk-sources',
};

/** A row's tick: it belongs to the bulk form by `form=`, so it never sits inside another form. */
const Pick: FC<{ row: MonitorRow; form: string }> = ({ row, form }) => (
  <label class={`inline-flex items-center justify-center ${TOUCH}`}>
    <input type="checkbox" name="ids" value={String(row.id)} form={form} class="size-4 accent-accent" aria-label={t('monitor.bulk.pick', { name: row.name })} />
  </label>
);

const BULK_LABEL: Record<BulkAction, MessageKey> = {
  on: 'monitor.bulk.do.on',
  off: 'monitor.bulk.do.off',
  interval: 'monitor.bulk.do.interval',
  policy: 'monitor.bulk.do.policy',
  unwatch: 'monitor.bulk.do.unwatch',
};

/** The form every tick posts to. Delete is not in it on purpose: a source is removed one at a time, behind its impact screen. */
const BulkBar: FC<{ view: 'watched' | 'sources'; back: string }> = ({ view, back }) => {
  const form = BULK_FORM[view];
  const actions = view === 'watched' ? BULK_ACTIONS : (['on', 'off'] as const);
  return (
    <form id={form} method="post" action="/companies/bulk" class="flex flex-wrap items-end gap-2 border-b border-line px-5 py-3" aria-label={t('monitor.bulk.label')}>
      <input type="hidden" name="back" value={back} />
      <span
        class="basis-full text-note text-ink-muted"
        data-bulk-count={form}
        data-words={JSON.stringify({
          none: t('monitor.bulk.hint', { max: BULK_MAX }),
          some: t('monitor.bulk.ticked', { n: TICKED_SLOT }),
        })}
        aria-live="polite"
      >
        {t('monitor.bulk.hint', { max: BULK_MAX })}
      </span>
      {/* A phone has no table header, so its "all" box sits here; shown by the script, like the header's. */}
      <label hidden data-bulk-all-wrap class={`basis-full items-center gap-2 text-note text-ink md:hidden ${TOUCH}`}>
        <input type="checkbox" hidden data-bulk-all={form} class="size-4 accent-accent" />
        {t('monitor.bulk.pickAll')}
      </label>
      <label class="flex flex-col gap-1 text-label text-ink-muted">
        {t('monitor.bulk.action')}
        <Select name="do" data-bulk-do={form}>
          {actions.map((a) => (
            <option value={a}>{t(BULK_LABEL[a])}</option>
          ))}
        </Select>
      </label>
      {view === 'watched' && (
        <>
          <label class="flex flex-col gap-1 text-label text-ink-muted" data-bulk-for="interval">
            {t('monitor.howOften')}
            <Select name="checkEvery">
              {CHECK_INTERVALS.map((i) => (
                <option value={i}>{intervalLabel(i)}</option>
              ))}
            </Select>
          </label>
          <label class="flex flex-col gap-1 text-label text-ink-muted" data-bulk-for="policy">
            {t('monitor.alertAbout')}
            <Select name="alertPolicy">
              <option value="matches">{t('watchlist.policy.matches')}</option>
              <option value="all">{t('watchlist.policy.all')}</option>
            </Select>
          </label>
        </>
      )}
      <Button variant="secondary" class={TOUCH}>
        {t('monitor.bulk.apply')}
      </Button>
    </form>
  );
};

/**
 * With a script: the header's "all" box, the count of ticked rows, and the
 * value select shown only for the action that needs it. Without one each row
 * is ticked by hand and both selects stay in sight.
 */
const BULK_BOOT = `
for (const count of document.querySelectorAll('[data-bulk-count]')) {
  const form = count.getAttribute('data-bulk-count');
  const formEl = document.getElementById(form);
  const shown = (el) => el.offsetParent !== null;
  const boxes = () => [...document.querySelectorAll('input[name="ids"][form="' + form + '"]')].filter(shown);
  const alls = [...document.querySelectorAll('[data-bulk-all="' + form + '"]')];
  const words = JSON.parse(count.getAttribute('data-words') || '{}');
  const paint = () => {
    const list = boxes();
    const ticked = list.filter((b) => b.checked).length;
    for (const all of alls) {
      all.checked = ticked > 0 && ticked === list.length;
      all.indeterminate = ticked > 0 && ticked < list.length;
    }
    if (words.none) count.textContent = ticked === 0 ? words.none : words.some.replace('__N__', String(ticked));
  };
  for (const all of alls) {
    all.hidden = false;
    all.closest('[data-bulk-all-wrap]')?.removeAttribute('hidden');
    all.addEventListener('change', () => { for (const b of boxes()) b.checked = all.checked; paint(); });
  }
  document.addEventListener('change', (e) => { if (e.target instanceof HTMLInputElement && e.target.getAttribute('form') === form && e.target.name === 'ids') paint(); });
  // A box a narrower window hid (the table's on a phone, the card's on a desk) is not what the person sees: it does not post.
  formEl?.addEventListener('submit', () => { for (const b of document.querySelectorAll('input[name="ids"][form="' + form + '"]')) if (!shown(b)) b.checked = false; });
  const pick = formEl?.querySelector('[data-bulk-do]');
  const shape = () => { for (const el of formEl.querySelectorAll('[data-bulk-for]')) el.style.display = el.getAttribute('data-bulk-for') === pick.value ? '' : 'none'; };
  if (pick) { pick.addEventListener('change', shape); shape(); }
  paint();
}`;

// --- a list: a table from md up, cards below ----------------------------------

interface Column {
  label: string;
  /** The sort this header links to, and which way it runs. */
  sort?: { href: string; current: boolean; dir: 'ascending' | 'descending' };
  class?: string;
}

const HeaderCell: FC<{ col: Column }> = ({ col }) => (
  <th
    scope="col"
    aria-sort={col.sort?.current ? col.sort.dir : undefined}
    class={`border-b border-line bg-surface-overlay/70 px-3 py-2.5 text-start text-label font-[550] text-ink-muted first:ps-5 last:pe-5 ${col.class ?? ''}`}
  >
    {col.sort ? (
      <a href={col.sort.href} class={`inline-flex items-center gap-1 hover:text-ink ${col.sort.current ? 'text-ink' : ''}`}>
        {col.label}
        <span aria-hidden="true">{col.sort.current ? (col.sort.dir === 'ascending' ? '↑' : '↓') : '↕'}</span>
      </a>
    ) : (
      col.label
    )}
  </th>
);

interface ListProps {
  caption: string;
  columns: Column[];
  rows: MonitorRow[];
  cells: (row: MonitorRow) => Child[];
  card: (row: MonitorRow) => Child;
  /** The bulk form the rows' ticks post to, when the list has one. */
  bulk?: string;
}

/**
 * `#row-N` names the table's row; on a phone the table is hidden and the row
 * is a card, so the page scrolls to the card instead.
 */
const CARD_ANCHOR_BOOT =
  "const h = location.hash; if (/^#row-\\d+$/.test(h)) { const row = document.getElementById(h.slice(1)); if (row && !row.offsetParent) document.getElementById(h.slice(1) + '-card')?.scrollIntoView(); }";

const RowList: FC<ListProps> = ({ caption, columns, rows, cells, card, bulk }) => (
  <>
    <div class="hidden md:block">
      <table class="w-full text-sm">
        <caption class="sr-only">{caption}</caption>
        <thead>
          <tr>
            {bulk && (
              <th scope="col" class="w-10 border-b border-line bg-surface-overlay/70 ps-5 pe-1 py-2.5 text-start">
                <span class="sr-only">{t('monitor.bulk.pickColumn')}</span>
                <input type="checkbox" hidden data-bulk-all={bulk} class="size-4 accent-accent" aria-label={t('monitor.bulk.pickAll')} />
              </th>
            )}
            {columns.map((c) => (
              <HeaderCell col={c} />
            ))}
          </tr>
        </thead>
        <tbody class="divide-y divide-line">
          {rows.map((r) => (
            <tr id={`row-${r.id}`} class="scroll-mt-4 align-top transition-colors duration-150 hover:bg-surface-selected/50">
              {bulk && (
                <td class="w-10 ps-5 pe-1 py-2">
                  <Pick row={r} form={bulk} />
                </td>
              )}
              {cells(r).map((cell, i) => (
                <td class={`px-3 py-3 last:pe-5 ${bulk ? '' : 'first:ps-5'} ${i === 0 ? 'w-full max-w-0' : 'whitespace-nowrap'}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <ul class="divide-y divide-line md:hidden" aria-label={caption}>
      {rows.map((r) => (
        <li id={`row-${r.id}-card`} class="flex scroll-mt-4 items-start gap-2 px-4 py-4">
          {bulk && <Pick row={r} form={bulk} />}
          <div class="min-w-0 flex-1">{card(r)}</div>
        </li>
      ))}
    </ul>
  </>
);

/** One row as a card on a phone: name, the three states as words, the action at full width. */
const RowCard: FC<{
  row: MonitorRow;
  back: string;
  settings?: boolean;
  lines?: Child;
  details?: RowDetails;
}> = ({ row, back, settings = true, lines, details }) => (
  <div class="flex flex-col gap-2">
    <NameCell row={row} />
    {row.attention !== null && <p class="text-note text-warn">{reasonOf(row)}</p>}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-note">
      <MonitoringBadge row={row} />
      <HealthWord row={row} />
      <ActivityWord row={row} />
    </div>
    {lines}
    <div class="flex flex-wrap items-center gap-2">
      <RowAction row={row} back={back} />
      {settings && <RowSettings row={row} back={back} place="card" details={details} />}
    </div>
  </div>
);

// --- choices: chips on a wide screen, a bottom sheet on a phone ---------------

interface ChoiceGroup {
  label: string;
  choices: { label: string; href: string; current: boolean }[];
}

const Choices: FC<{ groups: ChoiceGroup[] }> = ({ groups }) => (
  <div class="flex flex-col gap-3">
    {groups.map((g) => (
      <div class="flex flex-wrap items-center gap-2" role="group" aria-label={g.label}>
        <span class="text-label text-ink-muted">{g.label}</span>
        {g.choices.map((c) => (
          <HistoryChip href={c.href} current={c.current}>
            {c.label}
          </HistoryChip>
        ))}
      </div>
    ))}
  </div>
);

/** The search box, the filters, the sort. Plain GET links and a GET form: the address keeps the view. */
const Toolbar: FC<{
  view: MonitorView;
  q: string;
  hidden: Record<string, string | null>;
  groups: ChoiceGroup[];
  active: number;
  clear: string;
}> = ({ view, q, hidden, groups, active, clear }) => {
  const sheet = `filters-${view}`;
  return (
    <div class="mb-4 flex flex-col gap-3">
      <form method="get" action="/companies" role="search" class="flex flex-wrap items-end gap-2">
        <input type="hidden" name="view" value={view} />
        {Object.entries(hidden).map(([k, v]) => (v === null ? null : <input type="hidden" name={k} value={v} />))}
        <label class="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-label text-ink-muted">
          {t('monitor.search')}
          <Input type="search" name="q" value={q} placeholder={t('monitor.searchPlaceholder')} class={TOUCH} />
        </label>
        <Button variant="secondary" class={TOUCH}>
          {t('monitor.searchGo')}
        </Button>
        <Button type="button" variant="secondary" class={`${TOUCH} md:hidden`} popovertarget={sheet}>
          {t('monitor.filters')}
          {active > 0 && <Ltr class="tabular-nums">({formatNumber(active)})</Ltr>}
        </Button>
        {active > 0 && (
          <a href={clear} class={`${LINK} self-center text-note`}>
            {t('monitor.clearFilters')}
          </a>
        )}
      </form>
      <div class="hidden md:block">
        <Choices groups={groups} />
      </div>
      <div
        id={sheet}
        popover="auto"
        role="dialog"
        aria-label={t('monitor.filters')}
        class="m-0 mt-auto w-full max-w-full rounded-t-lg border border-line bg-surface-raised p-5 text-start text-ink shadow-pop backdrop:bg-[rgb(13_20_33/0.25)] [inset:auto_0_0_0] md:hidden"
      >
        <div class="mb-4 text-entity">{t('monitor.filters')}</div>
        <Choices groups={groups} />
        <div class="mt-5 flex justify-end">
          <Button type="button" variant="secondary" class={TOUCH} popovertarget={sheet} popovertargetaction="hide">
            {t('monitor.close')}
          </Button>
        </div>
      </div>
    </div>
  );
};

// --- the four views ------------------------------------------------------------

const Stat: FC<{ label: string; value: Child; href?: string }> = ({ label, value, href }) => (
  <div class="relative rounded-lg border border-line bg-surface-raised p-4 shadow-card">
    <dt class="text-label text-ink-muted">{label}</dt>
    <dd class="mt-1 text-kpi tabular-nums text-ink">
      {href ? (
        <a href={href} class="after:absolute after:inset-0 after:rounded-lg hover:text-accent-strong">
          <Ltr>{value}</Ltr>
        </a>
      ) : (
        <Ltr>{value}</Ltr>
      )}
    </dd>
  </div>
);

const SINCE_TITLE: Record<SinceMode, MessageKey> = {
  visit: 'monitor.since.titleVisit',
  clamped: 'monitor.since.titleDays',
  first: 'monitor.since.titleDays',
};

/** Stage 3: what is new since the person last pressed "Mark as seen", counted from the stored stamp. */
const SinceCard: FC<{ since: SinceVisit; drawnAt: Date }> = ({ since, drawnAt }) => {
  const w = since.window;
  const days = w.mode === 'clamped' ? SINCE_MAX_DAYS : ACTIVITY_DAYS;
  const nothing = since.newJobs === 0 && since.pageChanges.length === 0 && since.added.length === 0 && since.newProblems.length === 0;
  return (
    <Card id="since" class="mb-6 scroll-mt-4" flush>
      <div class="flex flex-wrap items-start justify-between gap-3 px-5 pt-5">
        <div class="min-w-0">
          <CardHeader title={t(SINCE_TITLE[w.mode], { days })} info={t('monitor.since.info')} />
          {w.lastVisit !== null && (
            <p class="-mt-2 text-note text-ink-muted" data-ui="hint">
              <span>{t('monitor.since.lastVisit')}</span> <When at={w.lastVisit} />
            </p>
          )}
        </div>
        <ActionForm action="/companies/seen" hidden={{ at: drawnAt.toISOString() }}>
          <Button size="sm" variant="secondary" class={TOUCH}>
            {t('monitor.since.mark')}
          </Button>
        </ActionForm>
      </div>
      <div class="px-5 pb-5">
        {w.mode === 'first' && <Hint class="mb-3">{t('monitor.since.first', { days: ACTIVITY_DAYS })}</Hint>}
        {w.mode === 'clamped' && <Hint class="mb-3">{t('monitor.since.clamped', { days: SINCE_MAX_DAYS })}</Hint>}
        {nothing ? (
          <Notice tone="ok">{w.mode === 'visit' ? t('monitor.since.nothing') : t('monitor.since.nothingDays', { days })}</Notice>
        ) : (
          <>
            <dl class="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label={t('monitor.since.stat.newJobs')} value={formatNumber(since.newJobs)} href={since.withJobs.length > 0 ? '#since-top' : undefined} />
              <Stat label={t('monitor.since.stat.pageChanges')} value={formatNumber(since.pageChanges.length)} />
              <Stat label={t('monitor.since.stat.problems')} value={formatNumber(since.newProblems.length)} href={since.newProblems.length > 0 ? '#attention' : undefined} />
              <Stat label={t('monitor.since.stat.added')} value={formatNumber(since.added.length)} />
            </dl>
            {since.withJobs.length > 0 && (
              <div id="since-top" class="mt-4 scroll-mt-4">
                <div class="mb-2 text-label font-[550] text-ink">{t('monitor.since.topTitle')}</div>
                <ul class="divide-y divide-line rounded-lg border border-line">
                  {since.withJobs.slice(0, OVERVIEW_ROWS).map((r) => (
                    <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2">
                      <span class="min-w-0 truncate font-medium text-ink" translate="no">
                        {r.name}
                      </span>
                      <a href={`/jobs?source=${r.id}`} class={`${LINK} text-note`}>
                        {t('monitor.since.newCount', { n: r.newSinceVisit })}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
};

const OverviewView: FC<{
  attention: MonitorRow[];
  recent: MonitorRow[];
  numbers: OverviewNumbers;
  since: SinceVisit;
  drawnAt: Date;
  worth: EmployerRow[];
}> = ({ attention, recent, numbers, since, drawnAt, worth }) => {
  const here = monitorHref('overview');
  return (
    <>
      <SinceCard since={since} drawnAt={drawnAt} />
      {worth.length > 0 && <WorthAddingCard rows={worth} />}
      <Card id="attention" class="mb-6 scroll-mt-4" flush>
        <div class="px-5 pt-5">
          <CardHeader title={t('monitor.attention.title')} info={t('monitor.attention.info')}>
            {attention.length > 0 && <Badge tone="warn">{formatNumber(attention.length)}</Badge>}
          </CardHeader>
        </div>
        {attention.length === 0 ? (
          <div class="px-5 pb-5">
            <Notice tone="ok">{t('monitor.attention.none')}</Notice>
          </div>
        ) : (
          <ul class="divide-y divide-line border-t border-line">
            {attention.map((r) => (
              <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
                <div class="min-w-0 flex-1 basis-56">
                  <div class="truncate font-medium text-ink" translate="no">
                    {r.name}
                  </div>
                  <div class="text-note text-ink-muted">
                    <span aria-hidden="true" class={HEALTH[r.health].color}>
                      {HEALTH[r.health].mark}{' '}
                    </span>
                    {reasonOf(r)}
                  </div>
                </div>
                <RowAction row={r} back={here} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <section class="mb-6" aria-labelledby="activity-title">
        <h2 id="activity-title" class="mb-3 text-section text-ink">
          {t('monitor.activity.title', { days: ACTIVITY_DAYS })}
        </h2>
        <dl class="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label={t('monitor.stat.newJobs')} value={formatNumber(numbers.newJobs)} href="#recent" />
          <Stat label={t('monitor.stat.watchedActive')} value={formatNumber(numbers.watchedWithActivity)} href={monitorHref('watched', { filter: 'new' })} />
          <Stat label={t('monitor.stat.attention')} value={formatNumber(numbers.attention)} href="#attention" />
          <Stat
            label={t('monitor.stat.healthy')}
            value={t('monitor.stat.ofTotal', {
              n: numbers.healthy,
              total: numbers.monitored,
            })}
            href={monitorHref('sources', { health: 'healthy', state: 'on' })}
          />
        </dl>
        <Hint class="mt-2">{t('monitor.activity.hint', { days: ACTIVITY_DAYS })}</Hint>
      </section>

      <Card id="recent" class="scroll-mt-4" flush>
        <div class="px-5 pt-5">
          <CardHeader title={t('monitor.recent.title')} />
        </div>
        {recent.length === 0 ? (
          <div class="px-5 pb-5">
            <Empty bare title={t('monitor.recent.emptyTitle')}>
              {t('monitor.recent.empty', { days: ACTIVITY_DAYS })}
            </Empty>
          </div>
        ) : (
          <RowList
            caption={t('monitor.recent.title')}
            columns={[
              { label: t('common.company') },
              { label: t('monitor.col.activity') },
              { label: t('monitor.col.lastChecked') },
              { label: t('monitor.col.monitoring') },
              { label: t('common.actions'), class: 'text-end' },
            ]}
            rows={recent.slice(0, OVERVIEW_ROWS)}
            cells={(r) => [
              <NameCell row={r} />,
              <ActivityWord row={r} />,
              <Checked row={r} />,
              <MonitoringBadge row={r} />,
              <div class="flex justify-end">
                <RowAction row={r} back={here} />
              </div>,
            ]}
            card={(r) => <RowCard row={r} back={here} settings={false} />}
          />
        )}
      </Card>
    </>
  );
};

const WATCHED_FILTER_KEY: Record<(typeof WATCHED_FILTERS)[number], MessageKey> = {
  new: 'monitor.filter.new',
  attention: 'monitor.filter.attention',
  on: 'monitor.filter.on',
  paused: 'monitor.filter.paused',
  manual: 'monitor.filter.manual',
};

const WATCHED_SORT_KEY: Record<(typeof WATCHED_SORTS)[number], MessageKey> = {
  issues: 'monitor.sort.issues',
  activity: 'monitor.sort.activity',
  name: 'monitor.sort.name',
  next: 'monitor.sort.next',
};

type Details = ReadonlyMap<number, RowDetails>;

const WatchedView: FC<{
  rows: MonitorRow[];
  total: number;
  query: WatchedQuery;
  pastes: WatchedRow[];
  details: Details;
}> = ({ rows, total, query, pastes, details }) => {
  const here = watchedHref(query);
  const groups: ChoiceGroup[] = [
    {
      label: t('monitor.show'),
      choices: [
        {
          label: t('monitor.filter.all'),
          href: watchedHref(query, { filter: null }),
          current: query.filter === null,
        },
        ...WATCHED_FILTERS.map((f) => ({
          label: t(WATCHED_FILTER_KEY[f]),
          href: watchedHref(query, { filter: f }),
          current: query.filter === f,
        })),
      ],
    },
    {
      label: t('monitor.sortBy'),
      choices: WATCHED_SORTS.map((s) => ({
        label: t(WATCHED_SORT_KEY[s]),
        href: watchedHref(query, { sort: s }),
        current: query.sort === s,
      })),
    },
  ];
  return (
    <>
      <Hint class="mb-4">{t('monitor.watched.hint')}</Hint>
      <Toolbar
        view="watched"
        q={query.q}
        hidden={{
          filter: query.filter,
          sort: query.sort === 'issues' ? null : query.sort,
        }}
        groups={groups}
        active={activeFilterCount(query)}
        clear={monitorHref('watched')}
      />
      <Card flush>
        {total === 0 ? (
          <div class="p-5">
            <Empty bare title={t('monitor.watched.emptyTitle')} action={<Button href={ADD_HREF}>{t('monitor.add')}</Button>}>
              {t('monitor.watched.empty')}
            </Empty>
          </div>
        ) : rows.length === 0 ? (
          <div class="p-5">
            <Empty
              bare
              title={t('monitor.noMatchTitle')}
              action={
                <Button href={monitorHref('watched')} variant="secondary">
                  {t('monitor.clearFilters')}
                </Button>
              }
            >
              {t('monitor.noMatch')}
            </Empty>
          </div>
        ) : (
          <>
            <BulkBar view="watched" back={here} />
            <RowList
              bulk={BULK_FORM.watched}
              caption={t('monitor.tab.watched')}
              columns={[
                {
                  label: t('common.company'),
                  sort: {
                    href: watchedHref(query, { sort: 'name' }),
                    current: query.sort === 'name',
                    dir: 'ascending',
                  },
                },
                {
                  label: t('monitor.col.activity'),
                  sort: {
                    href: watchedHref(query, { sort: 'activity' }),
                    current: query.sort === 'activity',
                    dir: 'descending',
                  },
                },
                { label: t('monitor.col.monitoring') },
                { label: t('monitor.col.health') },
                {
                  label: t('monitor.col.checks'),
                  sort: {
                    href: watchedHref(query, { sort: 'next' }),
                    current: query.sort === 'next',
                    dir: 'ascending',
                  },
                },
                { label: t('common.actions'), class: 'text-end' },
              ]}
              rows={rows}
              cells={(r) => {
                const back = backTo('watched', r, here);
                return [
                  <>
                    <NameCell row={r} />
                    {r.attention !== null && <div class="mt-1 text-note text-warn">{reasonOf(r)}</div>}
                  </>,
                  <ActivityWord row={r} />,
                  <MonitoringBadge row={r} />,
                  <HealthWord row={r} />,
                  <Checked row={r} next />,
                  <div class="flex items-center justify-end gap-1">
                    <RowAction row={r} back={back} />
                    <RowSettings row={r} back={back} place="table" details={details.get(r.id)} />
                  </div>,
                ];
              }}
              card={(r) => <RowCard row={r} back={backTo('watched', r, here)} lines={<Checked row={r} next />} details={details.get(r.id)} />}
            />
          </>
        )}
      </Card>
      {pastes.length > 0 && (
        <Card class="mt-6" flush>
          <BrowserPages rows={pastes} />
        </Card>
      )}
    </>
  );
};

const HEALTH_FILTER_KEY = HEALTH;
const STATE_KEY: Record<(typeof SOURCE_STATES)[number], MessageKey> = {
  on: 'monitor.monitoring.on',
  paused: 'monitor.monitoring.paused',
};
const SOURCE_SORT_KEY: Record<(typeof SOURCE_SORTS)[number], MessageKey> = {
  issues: 'monitor.sort.issues',
  activity: 'monitor.sort.activity',
  name: 'monitor.sort.name',
  checked: 'monitor.sort.checked',
};

const SourcesView: FC<{
  rows: MonitorRow[];
  total: number;
  query: SourcesQuery;
  folders: FolderSourceRow[];
  details: Details;
}> = ({ rows, total, query, folders, details }) => {
  const here = sourcesHref(query);
  const all = (label: string, patch: Partial<SourcesQuery>, current: boolean) => ({ label, href: sourcesHref(query, patch), current });
  const groups: ChoiceGroup[] = [
    {
      label: t('monitor.col.health'),
      choices: [
        all(t('monitor.filter.all'), { health: null }, query.health === null),
        ...SOURCE_HEALTHS.map((h) => all(t(HEALTH_FILTER_KEY[h].key), { health: h }, query.health === h)),
      ],
    },
    {
      label: t('monitor.col.kind'),
      choices: [all(t('monitor.filter.all'), { kind: null }, query.kind === null), ...SOURCE_KINDS.map((k) => all(t(KIND[k]), { kind: k }, query.kind === k))],
    },
    {
      label: t('monitor.col.monitoring'),
      choices: [all(t('monitor.filter.all'), { state: null }, query.state === null), ...SOURCE_STATES.map((s) => all(t(STATE_KEY[s]), { state: s }, query.state === s))],
    },
    {
      label: t('monitor.sortBy'),
      choices: SOURCE_SORTS.map((s) => all(t(SOURCE_SORT_KEY[s]), { sort: s }, query.sort === s)),
    },
  ];
  return (
    <>
      <Hint class="mb-4">{t('monitor.sources.hint')}</Hint>
      <Toolbar
        view="sources"
        q={query.q}
        hidden={{
          health: query.health,
          kind: query.kind,
          state: query.state,
          sort: query.sort === 'issues' ? null : query.sort,
        }}
        groups={groups}
        active={activeFilterCount(query)}
        clear={monitorHref('sources')}
      />
      <Card flush>
        {total === 0 ? (
          <div class="p-5">
            <Empty bare title={t('companies.noCompaniesYet')} action={<Button href={ADD_HREF}>{t('monitor.add')}</Button>}>
              {t('companies.theHourlySearchReadsThe')}
            </Empty>
          </div>
        ) : rows.length === 0 ? (
          <div class="p-5">
            <Empty
              bare
              title={t('monitor.noMatchTitle')}
              action={
                <Button href={monitorHref('sources')} variant="secondary">
                  {t('monitor.clearFilters')}
                </Button>
              }
            >
              {t('monitor.noMatch')}
            </Empty>
          </div>
        ) : (
          <>
            <BulkBar view="sources" back={here} />
            <RowList
              bulk={BULK_FORM.sources}
              caption={t('monitor.tab.sources')}
              columns={[
                {
                  label: t('monitor.col.source'),
                  sort: {
                    href: sourcesHref(query, { sort: 'name' }),
                    current: query.sort === 'name',
                    dir: 'ascending',
                  },
                },
                { label: t('monitor.col.monitoring') },
                { label: t('monitor.col.health') },
                {
                  label: t('monitor.col.activity'),
                  sort: {
                    href: sourcesHref(query, { sort: 'activity' }),
                    current: query.sort === 'activity',
                    dir: 'descending',
                  },
                },
                {
                  label: t('monitor.col.lastChecked'),
                  sort: {
                    href: sourcesHref(query, { sort: 'checked' }),
                    current: query.sort === 'checked',
                    dir: 'descending',
                  },
                },
                { label: t('monitor.col.lastJobs') },
                { label: t('common.actions'), class: 'text-end' },
              ]}
              rows={rows}
              cells={(r) => {
                const back = backTo('sources', r, here);
                return [
                  <>
                    <NameCell row={r} token />
                    {r.attention !== null && <div class="mt-1 text-note text-warn">{reasonOf(r)}</div>}
                  </>,
                  <MonitoringBadge row={r} />,
                  <HealthWord row={r} />,
                  <ActivityWord row={r} />,
                  <Checked row={r} />,
                  <span class="text-note text-ink-muted">{r.lastOkAt ? <When at={r.lastOkAt} /> : t('monitor.never')}</span>,
                  <div class="flex items-center justify-end gap-1">
                    <RowAction row={r} back={back} />
                    <RowSettings row={r} back={back} place="table" details={details.get(r.id)} />
                  </div>,
                ];
              }}
              card={(r) => (
                <RowCard
                  row={r}
                  back={backTo('sources', r, here)}
                  details={details.get(r.id)}
                  lines={
                    <div class="text-meta text-ink-faint">
                      {t('monitor.col.lastChecked')}: {r.lastFetchedAt ? <When at={r.lastFetchedAt} /> : t('monitor.neverChecked')} · {t('monitor.col.lastJobs')}:{' '}
                      {r.lastOkAt ? <When at={r.lastOkAt} /> : t('monitor.never')}
                    </div>
                  }
                />
              )}
            />
          </>
        )}
      </Card>
      {folders.length > 0 && (query.kind === null || query.kind === 'folder') && (
        <div class="mt-6">
          <FolderSourcesSection folders={folders} />
        </div>
      )}
    </>
  );
};


// --- employers (stage 3b) -------------------------------------------------------

const COVERAGE: Record<Coverage, { key: MessageKey; tone: Tone }> = {
  gap: { key: 'monitor.employers.cov.gap', tone: 'warn' },
  paused: { key: 'monitor.employers.cov.paused', tone: 'warn' },
  covered: { key: 'monitor.employers.cov.covered', tone: 'ok' },
  quiet: { key: 'monitor.employers.cov.quiet', tone: 'neutral' },
  muted: { key: 'monitor.employers.cov.muted', tone: 'neutral' },
};

const EMPLOYER_FILTER_KEY: Record<EmployerFilter, MessageKey> = {
  gaps: 'monitor.employers.filter.gaps',
  targets: 'monitor.employers.filter.targets',
  covered: 'monitor.employers.filter.covered',
  muted: 'monitor.employers.filter.muted',
};

/** Why the row is worth a look, in one sentence. */
function employerReason(e: EmployerRow): string {
  switch (e.coverage) {
    case 'gap':
      if (e.target?.pursued && e.postings === 0) return t('monitor.employers.why.targetOnly');
      return e.target?.pursued
        ? t('monitor.employers.why.target', { n: e.postings, days: EMPLOYER_DAYS })
        : t('monitor.employers.why.aggregated', { n: e.postings, days: EMPLOYER_DAYS });
    case 'paused':
      return t('monitor.employers.why.paused');
    case 'covered':
      return t('monitor.employers.why.covered');
    case 'muted':
      return t('monitor.employers.why.muted');
    case 'quiet':
      return t('monitor.employers.why.quiet', { n: e.postings, days: EMPLOYER_DAYS });
  }
}

/** The one thing to do about an employer; the rest are quiet links beside it. */
const EmployerAction: FC<{ row: EmployerRow }> = ({ row }) => {
  switch (row.coverage) {
    case 'gap':
      return (
        <Button href={ADD_HREF} size="sm" class={TOUCH}>
          {t('monitor.employers.act.add')}
        </Button>
      );
    case 'paused':
      return (
        <Button href={ownSourceHref(row.own[0]!)} size="sm" variant="secondary" class={TOUCH}>
          {t('monitor.employers.act.enable')}
        </Button>
      );
    case 'covered': {
      const on = row.own.find((s) => s.monitoring !== 'paused') ?? row.own[0]!;
      return (
        <a href={ownSourceHref(on)} class={`${LINK} text-note`}>
          {t('monitor.employers.act.source')}
        </a>
      );
    }
    case 'muted':
      return (
        <a href={monitorHref('muted')} class={`${LINK} text-note`}>
          {t('monitor.employers.act.muted')}
        </a>
      );
    case 'quiet':
      return null;
  }
};

const EmployerLinks: FC<{ row: EmployerRow }> = ({ row }) => (
  <span class="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-note">
    {row.postings > 0 && (
      <a href={employerJobsHref(row)} class={LINK}>
        {t('monitor.employers.viewPostings')}
      </a>
    )}
    <a href={employerTargetHref(row)} class={LINK}>
      {row.target === null ? t('monitor.employers.makeTarget') : t('monitor.employers.openTarget')}
    </a>
  </span>
);

const EmployerName: FC<{ row: EmployerRow }> = ({ row }) => (
  <div class="min-w-0">
    <div class="flex flex-wrap items-center gap-2">
      <span class="truncate font-medium text-ink" translate="no">
        {row.name}
      </span>
      {row.target !== null && <Tag tone={row.target.pursued ? 'violet' : 'neutral'}>{t('monitor.employers.target')}</Tag>}
    </div>
    <div class="text-note text-ink-muted">{employerReason(row)}</div>
  </div>
);

/** The sources its postings came through, three by name and the rest counted. */
const ViaLine: FC<{ row: EmployerRow }> = ({ row }) => {
  if (row.via.length === 0)
    return <span class="text-note text-ink-faint">{row.postings > 0 ? t('monitor.employers.viaOther') : t('monitor.employers.viaNone')}</span>;
  const shown = row.via.slice(0, 3);
  const more = row.via.length - shown.length;
  const names = formatList(shown.map((v) => v.name));
  return (
    <span class="text-note text-ink-muted" translate="no">
      {more > 0 ? t('monitor.employers.viaMore', { names, n: more }) : names}
    </span>
  );
};

const EmployerCard: FC<{ row: EmployerRow }> = ({ row }) => (
  <div class="flex flex-col gap-2">
    <EmployerName row={row} />
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-note">
      <Badge tone={COVERAGE[row.coverage].tone}>{t(COVERAGE[row.coverage].key)}</Badge>
      <span class="tabular-nums text-ink-muted">{t('monitor.employers.postings', { n: row.postings, days: EMPLOYER_DAYS })}</span>
    </div>
    <ViaLine row={row} />
    <div class="flex flex-wrap items-center gap-3">
      <EmployerAction row={row} />
      <EmployerLinks row={row} />
    </div>
  </div>
);

const EmployerTable: FC<{ rows: EmployerRow[]; caption: string }> = ({ rows, caption }) => (
  <>
    <div class="hidden md:block">
      <table class="w-full text-sm">
        <caption class="sr-only">{caption}</caption>
        <thead>
          <tr>
            <HeaderCell col={{ label: t('monitor.employers.col.employer') }} />
            <HeaderCell col={{ label: t('monitor.employers.col.postings', { days: EMPLOYER_DAYS }), class: 'text-end' }} />
            <HeaderCell col={{ label: t('monitor.employers.col.via') }} />
            <HeaderCell col={{ label: t('monitor.employers.col.coverage') }} />
            <HeaderCell col={{ label: t('common.actions'), class: 'text-end' }} />
          </tr>
        </thead>
        <tbody class="divide-y divide-line">
          {rows.map((r) => (
            <tr class="align-top transition-colors duration-150 hover:bg-surface-selected/50">
              <td class="w-full max-w-0 px-3 py-3 ps-5">
                <EmployerName row={r} />
              </td>
              <td class="whitespace-nowrap px-3 py-3 text-end tabular-nums">
                <Ltr>{formatNumber(r.postings)}</Ltr>
              </td>
              <td class="min-w-40 max-w-56 px-3 py-3">
                <ViaLine row={r} />
              </td>
              <td class="whitespace-nowrap px-3 py-3">
                <Badge tone={COVERAGE[r.coverage].tone}>{t(COVERAGE[r.coverage].key)}</Badge>
              </td>
              <td class="whitespace-nowrap px-3 py-3 pe-5">
                <div class="flex flex-col items-end gap-1.5">
                  <EmployerAction row={r} />
                  <EmployerLinks row={r} />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <ul class="divide-y divide-line md:hidden" aria-label={caption}>
      {rows.map((r) => (
        <li class="px-4 py-4">
          <EmployerCard row={r} />
        </li>
      ))}
    </ul>
  </>
);

/** The Overview's nudge to Expand: employers with no source of their own, or one switched off. */
const WorthAddingCard: FC<{ rows: EmployerRow[] }> = ({ rows }) => (
  <Card id="worth-adding" class="mb-6 scroll-mt-4" flush>
    <div class="px-5 pt-5">
      <CardHeader
        title={t('monitor.worth.title')}
        info={t('monitor.worth.info', { n: GAP_MIN_POSTINGS, days: EMPLOYER_DAYS })}
        action={
          <a href={employersHref({ q: '', filter: 'gaps' })} class={`${LINK} text-note`}>
            {t('monitor.worth.all')}
          </a>
        }
      />
    </div>
    <ul class="divide-y divide-line border-t border-line">
      {rows.map((r) => (
        <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
          <div class="min-w-0 flex-1 basis-56">
            <EmployerName row={r} />
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <EmployerAction row={r} />
            <EmployerLinks row={r} />
          </div>
        </li>
      ))}
    </ul>
  </Card>
);

const EmployersView: FC<{ list: EmployerList; total: number; query: EmployersQuery }> = ({ list, total, query }) => {
  const groups: ChoiceGroup[] = [
    {
      label: t('monitor.show'),
      choices: [
        { label: t('monitor.filter.all'), href: employersHref(query, { filter: null }), current: query.filter === null },
        ...EMPLOYER_FILTERS.map((f) => ({ label: t(EMPLOYER_FILTER_KEY[f]), href: employersHref(query, { filter: f }), current: query.filter === f })),
      ],
    },
  ];
  return (
    <>
      <Hint class="mb-4">{t('monitor.employers.hint', { days: EMPLOYER_DAYS })}</Hint>
      <Toolbar
        view="employers"
        q={query.q}
        hidden={{ filter: query.filter }}
        groups={groups}
        active={(query.filter === null ? 0 : 1) + (query.q === '' ? 0 : 1)}
        clear={monitorHref('employers')}
      />
      <Card flush>
        {total === 0 ? (
          <div class="p-5">
            <Empty bare title={t('monitor.employers.emptyTitle')} action={<Button href={ADD_HREF}>{t('monitor.add')}</Button>}>
              {t('monitor.employers.empty', { days: EMPLOYER_DAYS })}
            </Empty>
          </div>
        ) : list.rows.length === 0 ? (
          <div class="p-5">
            <Empty
              bare
              title={t('monitor.noMatchTitle')}
              action={
                <Button href={monitorHref('employers')} variant="secondary">
                  {t('monitor.clearFilters')}
                </Button>
              }
            >
              {t('monitor.noMatch')}
            </Empty>
          </div>
        ) : (
          <>
            <EmployerTable rows={list.rows} caption={t('monitor.tab.employers')} />
            {list.matched > list.rows.length && (
              <Hint class="border-t border-line px-5 py-3">{t('monitor.employers.cut', { shown: EMPLOYER_LIST_MAX, n: list.matched })}</Hint>
            )}
          </>
        )}
      </Card>
    </>
  );
};

export interface CompanyMonitoringProps {
  view: MonitorView;
  flash?: FlashMessage | null;
  fetchingEnabled: boolean;
  counts: { watched: number; sources: number; muted: number };
  numbers: OverviewNumbers;
  attention: MonitorRow[];
  recent: MonitorRow[];
  /** Stage 3: what is new since the last "Mark as seen", and the moment this page was drawn (the stamp the button posts). */
  since: SinceVisit;
  drawnAt: Date;
  watched: { rows: MonitorRow[]; query: WatchedQuery; pastes: WatchedRow[] };
  sources: {
    rows: MonitorRow[];
    query: SourcesQuery;
    folders: FolderSourceRow[];
  };
  /** Each row's drawer; empty on the views that draw none. */
  details: Details;
  muted: MutedRow[];
  /** Stage 3b: who hires, apart from the sources that carry them. */
  employers: { list: EmployerList; total: number; query: EmployersQuery; worth: EmployerRow[] };
}

const TAB_KEY: Record<MonitorView, MessageKey> = {
  overview: 'monitor.tab.overview',
  watched: 'monitor.tab.watched',
  sources: 'monitor.tab.sources',
  employers: 'monitor.tab.employers',
  muted: 'monitor.tab.muted',
};

export const CompanyMonitoringPage: FC<CompanyMonitoringProps> = (p) => (
  <Layout title={p.view === 'overview' ? t('monitor.title') : `${t(TAB_KEY[p.view])} · ${t('monitor.title')}`} active="companies">
    <PageHeader
      title={t('monitor.title')}
      help="fetch-and-review"
      actions={
        <Button href={ADD_HREF} class={TOUCH}>
          {t('monitor.add')}
        </Button>
      }
    >
      {t('monitor.subtitle')}
    </PageHeader>
    <Flash flash={p.flash} />
    {!p.fetchingEnabled && (
      <Notice tone="warn" class="mb-4">
        {t('monitor.fetchingPaused')}{' '}
        <a href="/settings?tab=search" class="underline">
          {t('monitor.fetchingPausedLink')}
        </a>
      </Notice>
    )}
    <Tabs
      label={t('monitor.title')}
      class="mb-5"
      tabs={(['overview', 'watched', 'sources', 'employers', 'muted'] as const).map((v) => ({
        href: monitorHref(v),
        label: t(TAB_KEY[v]),
        count: v === 'overview' || v === 'employers' ? undefined : p.counts[v],
        current: p.view === v,
      }))}
    />
    {p.view === 'overview' && <OverviewView attention={p.attention} recent={p.recent} numbers={p.numbers} since={p.since} drawnAt={p.drawnAt} worth={p.employers.worth} />}
    {p.view === 'employers' && <EmployersView list={p.employers.list} total={p.employers.total} query={p.employers.query} />}
    {p.view === 'watched' && <WatchedView rows={p.watched.rows} total={p.counts.watched} query={p.watched.query} pastes={p.watched.pastes} details={p.details} />}
    {p.view === 'sources' && <SourcesView rows={p.sources.rows} total={p.counts.sources} query={p.sources.query} folders={p.sources.folders} details={p.details} />}
    {p.view === 'muted' && (
      <>
        <Hint class="mb-4">{t('monitor.muted.hint')}</Hint>
        <MutedCompaniesSection rows={p.muted} />
      </>
    )}
    {(p.view === 'watched' || p.view === 'sources') && <script type="module" dangerouslySetInnerHTML={{ __html: CARD_ANCHOR_BOOT + BULK_BOOT }} />}
  </Layout>
);
