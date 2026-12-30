/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type {
  CareerSource,
  DiscoverDigest,
  DiscoverFitEvaluation,
  DiscoverProfile,
  DiscoverProfileSuggestion,
  DiscoverSchedule,
} from '../../generated/prisma/client';
import { Layout } from '../layout';
import {
  ActionForm,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  CompanyName,
  ConfirmAction,
  Disclosure,
  Empty,
  Field,
  FitBadge,
  Flash,
  Input,
  Notice,
  PageHeader,
  PillCheckbox,
  Select,
  Table,
  Tabs,
  Tag,
  Td,
  Textarea,
  Tr,
  When, latinLang } from '../ui';
import type { FlashMessage } from '../flash';
import { safeHref } from '../format';
import { sourceLabel } from '../source-names';
import { PROFILE_WORKPLACES, type WorkplaceCode } from '../../location';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import {
  DISMISS_REASONS,
  type DiscoverResultState,
  type DismissReason,
} from '../../discover/lifecycle';
import type {
  DailyReviewView,
  DiscoverResultsPage,
  DiscoverResultWithListing,
  DiscoverRunWithSources,
} from '../../discover/store';
import { ResultFitCell } from './discover-fit';
import { OccupationFilterControls, OccupationLine, SeekerFields } from './discover-occupation';
import {
  NO_OCCUPATION_FILTER,
  occupationFilterActive,
  occupationParams,
  type OccupationFilter,
} from '../../discover/occupation-filter';
import { DailyReviewCard, REASON_KEY } from './discover-review';
import type { DeepEvalPreviewResult } from '../../discover/deep-eval-service';

const STATE_TONE: Record<DiscoverResultState, 'info' | 'neutral' | 'ok' | 'warn'> = {
  NEW: 'info',
  SEEN: 'neutral',
  SAVED: 'ok',
  DISMISSED: 'warn',
};

const STATE_KEY: Record<DiscoverResultState, MessageKey> = {
  NEW: 'discover.state.NEW',
  SEEN: 'discover.state.SEEN',
  SAVED: 'discover.state.SAVED',
  DISMISSED: 'discover.state.DISMISSED',
};


const WORKPLACE_KEY: Record<WorkplaceCode, MessageKey> = {
  REMOTE: 'workplace.REMOTE',
  HYBRID: 'workplace.HYBRID',
  ONSITE: 'workplace.ONSITE',
  UNKNOWN: 'workplace.UNKNOWN',
};

const RUN_STATUS_TONE: Record<string, 'ok' | 'warn' | 'danger' | 'info'> = {
  OK: 'ok',
  PARTIAL: 'warn',
  FAILED: 'danger',
  RUNNING: 'info',
};

function runStatusLabel(status: string): string {
  switch (status) {
    case 'OK':
      return t('discover.run.status.OK');
    case 'PARTIAL':
      return t('discover.run.status.PARTIAL');
    case 'FAILED':
      return t('discover.run.status.FAILED');
    default:
      return t('discover.run.status.RUNNING');
  }
}

export interface DiscoverPageProps {
  profiles: DiscoverProfile[];
  activeProfile: DiscoverProfile | null;
  latestRun: DiscoverRunWithSources | null;
  resultsPage: DiscoverResultsPage | null;
  filter: {
    state: 'ACTIVE' | DiscoverResultState;
    query: string;
    workplace: string;
    provider: string;
    sort: 'newest' | 'posted' | 'company';
    occupation: OccupationFilter;
  };
  flash?: FlashMessage | null;
  deepEvaluations?: Map<number, DiscoverFitEvaluation>;
  deepEvalPreview?: DeepEvalPreviewResult | null;
  deepEvalPreviewId?: number | null;
  comeetEnabled?: boolean;
  schedule?: DiscoverSchedule | null;
  nextScheduledRunAt?: Date | null;
  latestDigest?: DiscoverDigest | null;
  suggestions?: DiscoverProfileSuggestion[];
  /** The daily review above the default view; null on a tab, a filter or a later page. */
  dailyReview?: DailyReviewView | null;
  /** "Good morning, Dana": the review's greeting, null with no review. */
  reviewGreeting?: string | null;
}

function buildDiscoverHref(
  profileId: number,
  filter: DiscoverPageProps['filter'],
  overrides: Partial<DiscoverPageProps['filter'] & { page?: number }> = {},
): string {
  const merged = { ...filter, ...overrides };
  const params = new URLSearchParams();
  params.set('profileId', String(profileId));
  if (merged.state && merged.state !== 'ACTIVE') params.set('state', merged.state);
  if (merged.query) params.set('q', merged.query);
  if (merged.workplace) params.set('workplace', merged.workplace);
  if (merged.provider) params.set('provider', merged.provider);
  if (merged.occupation) occupationParams(merged.occupation, params);
  if (merged.sort && merged.sort !== 'newest') params.set('sort', merged.sort);
  if (merged.page && merged.page > 1) params.set('page', String(merged.page));
  return `/discover?${params.toString()}`;
}

const ResultRow: FC<{
  item: DiscoverResultWithListing;
  profileId: number;
  returnHref: string;
  deepEval?: DiscoverFitEvaluation | null;
  deepEvalPreview?: DeepEvalPreviewResult | null;
  deepEvalPreviewId?: number | null;
}> = ({ item, profileId, returnHref, deepEval = null, deepEvalPreview = null, deepEvalPreviewId = null }) => {
  const { listing } = item;
  const state = (item.state as DiscoverResultState) || 'NEW';
  const externalHref = safeHref(listing.canonicalUrl);
  const providerNames = [
    ...new Set(listing.sources.map((s) => sourceLabel(s.provider))),
  ].join(' + ');
  const savedJob = listing.savedJob;

  return (
    <Tr>
      <Td class="align-top">
        <div class="space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            {externalHref ? (
              <a
                href={externalHref}
                target="_blank"
                rel="noopener noreferrer"
                class="text-entity text-ink hover:text-accent-strong hover:underline"
                translate="no"
               lang={latinLang(listing.title)}>
                {listing.title}
              </a>
            ) : (
              <span class="text-entity text-ink" translate="no" lang={latinLang(listing.title)}>
                {listing.title}
              </span>
            )}
            {listing.lifecycle !== 'active' && (
              <Badge tone="warn">{t('discover.provenance.stale')}</Badge>
            )}
          </div>
          <div class="flex flex-wrap items-center gap-2 text-note text-ink-muted">
            <CompanyName name={listing.employerName} />
            {listing.department && (
              <span class="text-meta text-ink-faint" translate="no">
                · {listing.department}
              </span>
            )}
          </div>
          <OccupationLine listing={listing} />
          {listing.candidateDupOf && (
            <div class="pt-0.5">
              <Badge tone="warn" wrap>
                {t('discover.provenance.possibleDup', {
                  id: listing.candidateDupOf.id,
                  title: listing.candidateDupOf.title,
                })}
              </Badge>
            </div>
          )}
        </div>
      </Td>

      <Td class="align-top">
        <ResultFitCell
          item={item}
          returnHref={returnHref}
          deepEval={deepEval}
          deepEvalPreview={deepEvalPreview}
          deepEvalPreviewId={deepEvalPreviewId}
        />
      </Td>

      <Td class="align-top">
        <div class="space-y-1">
          <div class="text-sm text-ink" translate="no">
            {listing.city ?? (listing.primaryLocation || '—')}
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            {listing.countries.map((code) => (
              <Tag>{code}</Tag>
            ))}
            {listing.workplace !== 'UNKNOWN' && (
              <Badge tone="neutral">{t(WORKPLACE_KEY[listing.workplace])}</Badge>
            )}
          </div>
        </div>
      </Td>

      <Td class="align-top">
        <div class="space-y-1 text-note text-ink-muted">
          <div>
            {t('discover.provenance.foundIn', {
              sources: providerNames || 'ATS',
            })}
          </div>
          <div class="text-meta text-ink-faint">
            {listing.postedAtKnown && listing.postedAt ? (
              <>
                {t('discover.provenance.posted')} <When at={listing.postedAt} />
              </>
            ) : (
              <>
                {t('discover.provenance.firstSeen')} <When at={listing.firstSeenAt} />
              </>
            )}
          </div>
          {item.matchedTitle && (
            <div>
              <Tag wrap>
                {t('discover.provenance.matchedRule', { rule: item.matchedTitle })}
              </Tag>
            </div>
          )}
        </div>
      </Td>

      <Td class="align-top">
        <div class="flex flex-wrap items-center gap-1.5">
          <Badge tone={STATE_TONE[state] ?? 'neutral'}>
            {t(STATE_KEY[state] ?? 'discover.state.NEW')}
          </Badge>
          {state === 'DISMISSED' &&
            item.dismissReason &&
            item.dismissReason in REASON_KEY && (
              <Tag wrap>{t(REASON_KEY[item.dismissReason as DismissReason])}</Tag>
            )}
          {savedJob && savedJob.fitScore !== null && (
            <FitBadge score={savedJob.fitScore} />
          )}
        </div>
      </Td>

      <Td class="align-top">
        <div class="flex flex-col items-start gap-2">
          {savedJob ? (
            <div class="flex flex-wrap items-center gap-1.5">
              <Button href={`/jobs/${savedJob.id}`} variant="primary" size="sm">
                {t('discover.action.openJob')}
              </Button>
              <Button href={`/jobs/${savedJob.id}/tailoring`} variant="secondary" size="sm">
                {t('discover.action.tailor')}
              </Button>
              <Button href={`/interviews?jobId=${savedJob.id}`} variant="ghost" size="sm">
                {t('discover.action.stories')}
              </Button>
            </div>
          ) : (
            <div class="flex flex-wrap items-center gap-1.5">
              <ActionForm
                action={`/discover/listings/${listing.id}/save`}
                hidden={{ profileId, returnTo: returnHref }}
                once
              >
                <Button variant="primary" size="sm">
                  {t('discover.action.saveToPipeline')}
                </Button>
              </ActionForm>

              {state === 'NEW' && (
                <ActionForm
                  action={`/discover/results/${item.id}/state`}
                  hidden={{ action: 'seen', returnTo: returnHref }}
                >
                  <Button variant="secondary" size="sm">
                    {t('discover.action.markSeen')}
                  </Button>
                </ActionForm>
              )}

              {state === 'DISMISSED' ? (
                <ActionForm
                  action={`/discover/results/${item.id}/state`}
                  hidden={{ action: 'restore', returnTo: returnHref }}
                >
                  <Button variant="secondary" size="sm">
                    {t('discover.action.restore')}
                  </Button>
                </ActionForm>
              ) : (
                <form
                  method="post"
                  action={`/discover/results/${item.id}/state`}
                  class="inline-flex flex-wrap items-center gap-1"
                >
                  <input type="hidden" name="action" value="dismiss" />
                  <input type="hidden" name="returnTo" value={returnHref} />
                  <Select
                    name="reason"
                    aria-label={t('discover.action.dismissReasonLabel')}
                    class="!w-auto !py-1 text-meta"
                  >
                    {DISMISS_REASONS.map((reason) => (
                      <option value={reason}>{t(REASON_KEY[reason])}</option>
                    ))}
                  </Select>
                  <Button variant="ghost" size="sm">
                    {t('discover.action.dismiss')}
                  </Button>
                </form>
              )}
            </div>
          )}
          {externalHref && (
            <a
              href={externalHref}
              target="_blank"
              rel="noopener noreferrer"
              class="text-meta text-ink-faint hover:text-ink hover:underline"
            >
              {t('discover.action.sourceLink')}
            </a>
          )}
        </div>
      </Td>
    </Tr>
  );
};

export const DiscoverPage: FC<DiscoverPageProps> = ({
  profiles,
  activeProfile,
  latestRun,
  resultsPage,
  filter,
  flash,
  deepEvaluations,
  deepEvalPreview = null,
  deepEvalPreviewId = null,
  comeetEnabled = false,
  schedule = null,
  nextScheduledRunAt = null,
  latestDigest = null,
  suggestions = [],
  dailyReview = null,
  reviewGreeting = null,
}) => {
  if (!activeProfile || profiles.length === 0) {
    return (
      <Layout title={t('discover.title')} active="discover">
        <PageHeader
          title={t('discover.title')}
          actions={
            <Button href="/discover/profiles/new" variant="primary">
              {t('discover.newProfile')}
            </Button>
          }
        >
          {t('discover.intro')}
        </PageHeader>
        <Flash flash={flash} />
        <Empty
          title={t('discover.empty.noProfiles.title')}
          action={
            <Button href="/discover/profiles/new" variant="primary">
              {t('discover.newProfile')}
            </Button>
          }
        >
          {t('discover.empty.noProfiles.body')}
        </Empty>
      </Layout>
    );
  }

  const canRun =
    activeProfile.titlesApproved && activeProfile.includedTitles.length > 0;
  const returnHref = buildDiscoverHref(activeProfile.id, filter, {
    page: resultsPage?.page ?? 1,
  });

  const counts = resultsPage?.counts ?? {
    ACTIVE: 0,
    NEW: 0,
    SEEN: 0,
    SAVED: 0,
    DISMISSED: 0,
  };

  const totalPages = resultsPage
    ? Math.max(1, Math.ceil(resultsPage.total / resultsPage.pageSize))
    : 1;
  const currentPage = resultsPage?.page ?? 1;

  return (
    <Layout title={t('discover.title')} active="discover">
      <PageHeader
        title={t('discover.title')}
        actions={
          <div class="flex flex-wrap items-center gap-2">
            <Button href="/discover/profiles/new" variant="secondary">
              {t('discover.newProfile')}
            </Button>
            <Button
              href={`/discover/profiles/${activeProfile.id}/edit`}
              variant="secondary"
            >
              {t('discover.editProfile')}
            </Button>
            <ActionForm
              action={`/discover/profiles/${activeProfile.id}/run`}
              once
            >
              <Button variant="primary" disabled={!canRun}>
                {t('discover.runNow')}
              </Button>
            </ActionForm>
          </div>
        }
      >
        {t('discover.intro')}
      </PageHeader>

      <Flash flash={flash} />

      {dailyReview && (
        <DailyReviewCard
          view={dailyReview}
          greeting={reviewGreeting}
          profileId={activeProfile.id}
          returnHref={returnHref}
          dismissedHref={buildDiscoverHref(activeProfile.id, filter, { state: 'DISMISSED' })}
        />
      )}

      <Notice tone={comeetEnabled ? 'warn' : 'ok'} class="mb-4" role="status">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="text-note">
            <strong class="font-medium">{t('discover.comeet.label')}:</strong>{' '}
            <span>
              {comeetEnabled
                ? t('discover.comeet.enabledNotice')
                : t('discover.comeet.disabledNotice')}
            </span>
          </div>
          <ActionForm action="/discover/comeet">
            <input type="hidden" name="returnTo" value={buildDiscoverHref(activeProfile.id, filter)} />
            <input type="hidden" name="enabled" value={comeetEnabled ? '0' : '1'} />
            <Button variant={comeetEnabled ? 'danger' : 'secondary'} size="sm">
              {comeetEnabled ? t('discover.comeet.disableBtn') : t('discover.comeet.enableBtn')}
            </Button>
          </ActionForm>
        </div>
      </Notice>

      {!canRun && (
        <Notice tone="warn" class="mb-4" role="status">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <span>{t('discover.profile.approvalGate.notice')}</span>
            <div class="flex flex-wrap items-center gap-2">
              {activeProfile.includedTitles.length > 0 && (
                <ActionForm
                  action={`/discover/profiles/${activeProfile.id}/approve-titles`}
                >
                  <Button variant="primary" size="sm">
                    {t('discover.profile.approveBtn')}
                  </Button>
                </ActionForm>
              )}
              <Button
                href={`/discover/profiles/${activeProfile.id}/edit`}
                variant="secondary"
                size="sm"
              >
                {t('discover.editProfile')}
              </Button>
            </div>
          </div>
        </Notice>
      )}

      <div class="mb-6 grid gap-4 lg:grid-cols-3">
        <Card class="lg:col-span-2">
          <CardHeader
            title={t('discover.profile.cardTitle')}
            action={
              <div class="flex flex-wrap items-center gap-2">
                {profiles.length > 1 && (
                  <form method="get" action="/discover" class="inline-flex items-center gap-2">
                    <Select
                      name="profileId"
                      aria-label={t('discover.profile.switch')}
                      onchange="this.form.submit()"
                      class="!w-auto"
                    >
                      {profiles.map((p) => (
                        <option
                          value={String(p.id)}
                          selected={p.id === activeProfile.id}
                          translate="no"
                        >
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  </form>
                )}
                <ActionForm
                  action={`/discover/profiles/${activeProfile.id}/suggest-titles`}
                  once
                >
                  <Button variant="secondary" size="sm">
                    {t('discover.profile.suggestBtn')}
                  </Button>
                </ActionForm>
                <ConfirmAction
                  action={`/discover/profiles/${activeProfile.id}/delete`}
                  label={t('discover.deleteProfile')}
                  confirm={t('discover.deleteProfileConfirm')}
                  variant="danger"
                  size="sm"
                />
              </div>
            }
          >
            <Badge tone={canRun ? 'ok' : 'warn'}>
              {canRun
                ? t('discover.profile.approvalBadge.approved')
                : t('discover.profile.approvalBadge.pending')}
            </Badge>
          </CardHeader>

          <div class="grid gap-4 sm:grid-cols-2">
            <div>
              <div class="text-label text-ink-muted">
                {t('discover.profile.includedTitles')}
              </div>
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                {activeProfile.includedTitles.length === 0 ? (
                  <span class="text-note text-ink-faint">
                    {t('discover.profile.none')}
                  </span>
                ) : (
                  activeProfile.includedTitles.map((title) => (
                    <Tag tone="ok" wrap>
                      <span translate="no">{title}</span>
                    </Tag>
                  ))
                )}
              </div>
            </div>

            <div>
              <div class="text-label text-ink-muted">
                {t('discover.profile.excludedTerms')}
              </div>
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                {activeProfile.excludedTerms.length === 0 ? (
                  <span class="text-note text-ink-faint">
                    {t('discover.profile.none')}
                  </span>
                ) : (
                  activeProfile.excludedTerms.map((term) => (
                    <Tag tone="danger" wrap>
                      <span translate="no">{term}</span>
                    </Tag>
                  ))
                )}
              </div>
            </div>

            <div>
              <div class="text-label text-ink-muted">
                {t('discover.profile.locations')}
              </div>
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                {activeProfile.countries.map((c) => (
                  <Tag>
                    <span translate="no">{c}</span>
                  </Tag>
                ))}
                {activeProfile.cities.map((city) => (
                  <Tag wrap>
                    <span translate="no">{city}</span>
                  </Tag>
                ))}
              </div>
            </div>

            <div>
              <div class="text-label text-ink-muted">
                {t('discover.profile.workplace')}
              </div>
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                {activeProfile.workplace.length === 0 ? (
                  <span class="text-note text-ink-muted">
                    {t('discover.profile.anyWorkplace')}
                  </span>
                ) : (
                  activeProfile.workplace.map((wp) => (
                    <Badge tone="neutral">{t(WORKPLACE_KEY[wp])}</Badge>
                  ))
                )}
              </div>
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader title={t('discover.run.summaryTitle')}>
            {latestRun && (
              <Badge tone={RUN_STATUS_TONE[latestRun.status] ?? 'neutral'}>
                {runStatusLabel(latestRun.status)}
              </Badge>
            )}
          </CardHeader>

          {!latestRun ? (
            <p class="text-note text-ink-muted">{t('discover.run.neverRun')}</p>
          ) : (
            <div class="space-y-2.5">
              <div class="text-note text-ink">
                {t('discover.run.stats', {
                  sources: latestRun.sourcesQueried,
                  matched: latestRun.jobsMatched,
                  newCount: latestRun.jobsNew,
                  failed: latestRun.sourcesFailed,
                })}
              </div>
              <div class="text-meta text-ink-faint">
                <When at={latestRun.finishedAt ?? latestRun.startedAt} />
              </div>
              {latestRun.status !== 'RUNNING' &&
                latestRun.errorSummary?.toLowerCase().includes('interrupted') && (
                  <p class="text-note text-warn">{t('discover.run.interruptedNotice')}</p>
                )}
              {latestRun.errorSummary && (
                <div class="rounded border border-warn/30 bg-warn/5 p-2 text-meta text-warn" translate="no">
                  {latestRun.errorSummary}
                </div>
              )}
              {latestRun.sourceRuns.length > 0 && (
                <Disclosure
                  summary={t('discover.run.sourceDetails', {
                    n: latestRun.sourceRuns.length,
                  })}
                >
                  <div class="mt-2 max-h-48 space-y-1 overflow-y-auto text-meta text-ink-muted">
                    {latestRun.sourceRuns.map((sr) => (
                      <div class="flex items-center justify-between gap-2 py-0.5">
                        <span class="truncate" translate="no">
                          {sr.company.name} ({sourceLabel(sr.provider)})
                        </span>
                        <span class="shrink-0 tabular-nums" translate="no">
                          {sr.status} · {sr.jobsMatched}/{sr.jobsFetched}
                        </span>
                      </div>
                    ))}
                  </div>
                </Disclosure>
              )}
            </div>
          )}
        </Card>
      </div>

      <Card class="mb-6">
        <Disclosure
          summary={`${t('discover.schedule.title')} — ${
            schedule?.enabled
              ? schedule.paused
                ? t('discover.schedule.statusPaused')
                : t('discover.schedule.statusActive')
              : t('discover.schedule.statusOff')
          }`}
        >
          <div class="mt-3 space-y-4">
            <p class="text-note text-ink-muted">{t('discover.schedule.localNote')}</p>
            {nextScheduledRunAt && (
              <div class="text-note text-ink">
                {t('discover.schedule.nextRun')}: <When at={nextScheduledRunAt} />
              </div>
            )}
            <form method="post" action={`/discover/profiles/${activeProfile.id}/schedule`} class="grid gap-3 sm:grid-cols-4">
              <input type="hidden" name="returnTo" value={returnHref} />
              <label class="flex items-center gap-2 text-note">
                <input type="checkbox" name="enabled" value="1" checked={schedule?.enabled ?? false} />
                <span>{t('discover.schedule.enableLabel')}</span>
              </label>
              <div>
                <div class="text-label text-ink-muted">{t('discover.schedule.frequencyLabel')}</div>
                <Select name="frequency">
                  <option value="daily" selected={(schedule?.frequency ?? 'daily') === 'daily'}>{t('discover.schedule.freq.daily')}</option>
                  <option value="weekdays" selected={schedule?.frequency === 'weekdays'}>{t('discover.schedule.freq.weekdays')}</option>
                  <option value="weekly" selected={schedule?.frequency === 'weekly'}>{t('discover.schedule.freq.weekly')}</option>
                </Select>
              </div>
              <div>
                <div class="text-label text-ink-muted">{t('discover.schedule.hourLabel')}</div>
                <Input type="number" name="runHour" min="0" max="23" value={String(schedule?.runHour ?? 9)} />
              </div>
              <div>
                <div class="text-label text-ink-muted">{t('discover.schedule.timezoneLabel')}</div>
                <Input type="text" name="timezone" value={schedule?.timezone ?? 'UTC'} />
              </div>
              <div>
                <div class="text-label text-ink-muted">{t('discover.schedule.quietStartLabel')}</div>
                <Input type="number" name="quietStartHour" min="0" max="23" value={schedule?.quietStartHour != null ? String(schedule.quietStartHour) : ''} />
              </div>
              <div>
                <div class="text-label text-ink-muted">{t('discover.schedule.quietEndLabel')}</div>
                <Input type="number" name="quietEndHour" min="0" max="23" value={schedule?.quietEndHour != null ? String(schedule.quietEndHour) : ''} />
              </div>
              <div>
                <div class="text-label text-ink-muted">{t('discover.schedule.missedLabel')}</div>
                <Select name="missedPolicy">
                  <option value="skip_to_next" selected={(schedule?.missedPolicy ?? 'skip_to_next') === 'skip_to_next'}>{t('discover.schedule.missed.skip')}</option>
                  <option value="run_once_if_missed" selected={schedule?.missedPolicy === 'run_once_if_missed'}>{t('discover.schedule.missed.runOnce')}</option>
                </Select>
              </div>
              <div class="flex items-end gap-2">
                <Button variant="secondary" size="sm">{t('discover.schedule.saveBtn')}</Button>
              </div>
            </form>
            {schedule?.enabled && (
              <ActionForm action={`/discover/profiles/${activeProfile.id}/schedule`}>
                <input type="hidden" name="returnTo" value={returnHref} />
                <input type="hidden" name="togglePause" value={schedule.paused ? '0' : '1'} />
                <Button variant="ghost" size="sm">
                  {schedule.paused ? t('discover.schedule.resumeBtn') : t('discover.schedule.pauseBtn')}
                </Button>
              </ActionForm>
            )}
            <div class="border-t border-line pt-3">
              <div class="text-label text-ink-muted">{t('discover.digest.title')}</div>
              {!latestDigest ? (
                <p class="mt-1 text-note text-ink-muted">{t('discover.digest.empty')}</p>
              ) : (
                <div class="mt-1 text-note text-ink">
                  {t('discover.digest.summary', {
                    newCount: latestDigest.newCount,
                    strongCount: latestDigest.strongGoodCount,
                    failedCount: latestDigest.failedSourcesCount,
                  })}
                </div>
              )}
            </div>
          </div>
        </Disclosure>
      </Card>

      <Card class="mb-6">
        <Disclosure
          summary={`${t('discover.suggestions.title')} (${suggestions.filter((s) => s.status === 'PENDING').length})`}
        >
          <div class="mt-3 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-note text-ink-muted">{t('discover.suggestions.intro')}</p>
              <ActionForm action={`/discover/profiles/${activeProfile.id}/suggestions/refresh`}>
                <input type="hidden" name="returnTo" value={returnHref} />
                <Button variant="secondary" size="sm">{t('discover.suggestions.refreshBtn')}</Button>
              </ActionForm>
            </div>
            {suggestions.length === 0 ? (
              <p class="text-note text-ink-muted">{t('discover.suggestions.empty')}</p>
            ) : (
              <div class="space-y-2">
                {suggestions.map((s) => (
                  <div class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-line p-3">
                    <div class="space-y-1">
                      <div class="text-note font-medium text-ink">{s.expectedEffect}</div>
                      <div class="text-meta text-ink-muted">
                        {s.kind} · {s.confidence} · {s.status}
                      </div>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5">
                      {s.status === 'PENDING' ? (
                        <>
                          <ActionForm action={`/discover/suggestions/${s.id}/decide`}>
                            <input type="hidden" name="returnTo" value={returnHref} />
                            <input type="hidden" name="decision" value="accept" />
                            <Button variant="primary" size="sm">{t('discover.suggestions.acceptBtn')}</Button>
                          </ActionForm>
                          <ActionForm action={`/discover/suggestions/${s.id}/decide`}>
                            <input type="hidden" name="returnTo" value={returnHref} />
                            <input type="hidden" name="decision" value="reject" />
                            <Button variant="danger" size="sm">{t('discover.suggestions.rejectBtn')}</Button>
                          </ActionForm>
                          <ActionForm action={`/discover/suggestions/${s.id}/decide`}>
                            <input type="hidden" name="returnTo" value={returnHref} />
                            <input type="hidden" name="decision" value="snooze" />
                            <Button variant="ghost" size="sm">{t('discover.suggestions.snoozeBtn')}</Button>
                          </ActionForm>
                        </>
                      ) : (
                        <ActionForm action={`/discover/suggestions/${s.id}/decide`}>
                          <input type="hidden" name="returnTo" value={returnHref} />
                          <input type="hidden" name="decision" value="undo" />
                          <Button variant="secondary" size="sm">{t('discover.suggestions.undoBtn')}</Button>
                        </ActionForm>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Disclosure>
      </Card>

      <Card flush>
        <div class="border-b border-line px-4 pt-3">
          <Tabs
            label={t('discover.tab.label')}
            tabs={[
              {
                href: buildDiscoverHref(activeProfile.id, filter, {
                  state: 'ACTIVE',
                  page: 1,
                }),
                label: t('discover.tab.active'),
                count: counts.ACTIVE,
                current: filter.state === 'ACTIVE',
              },
              {
                href: buildDiscoverHref(activeProfile.id, filter, {
                  state: 'NEW',
                  page: 1,
                }),
                label: t('discover.tab.new'),
                count: counts.NEW,
                current: filter.state === 'NEW',
              },
              {
                href: buildDiscoverHref(activeProfile.id, filter, {
                  state: 'SEEN',
                  page: 1,
                }),
                label: t('discover.tab.seen'),
                count: counts.SEEN,
                current: filter.state === 'SEEN',
              },
              {
                href: buildDiscoverHref(activeProfile.id, filter, {
                  state: 'SAVED',
                  page: 1,
                }),
                label: t('discover.tab.saved'),
                count: counts.SAVED,
                current: filter.state === 'SAVED',
              },
              {
                href: buildDiscoverHref(activeProfile.id, filter, {
                  state: 'DISMISSED',
                  page: 1,
                }),
                label: t('discover.tab.dismissed'),
                count: counts.DISMISSED,
                current: filter.state === 'DISMISSED',
              },
            ]}
          />
        </div>

        <form
          method="get"
          action="/discover"
          class="flex flex-wrap items-center gap-2 border-b border-line bg-surface-overlay/40 px-4 py-3"
        >
          <input type="hidden" name="profileId" value={String(activeProfile.id)} />
          <input type="hidden" name="state" value={filter.state} />

          <div class="min-w-[200px] flex-1">
            <Input
              type="search"
              name="q"
              value={filter.query}
              placeholder={t('discover.filter.query')}
              aria-label={t('discover.filter.query')}
            />
          </div>

          <Select
            name="workplace"
            aria-label={t('discover.filter.workplace')}
            class="!w-auto"
          >
            <option value="">{t('discover.filter.workplace')}</option>
            {PROFILE_WORKPLACES.map((wp) => (
              <option value={wp} selected={filter.workplace === wp}>
                {t(WORKPLACE_KEY[wp])}
              </option>
            ))}
          </Select>

          <Select
            name="provider"
            aria-label={t('discover.filter.provider')}
            class="!w-auto"
          >
            <option value="">{t('discover.filter.provider')}</option>
            {[
              'GREENHOUSE',
              'LEVER',
              'ASHBY',
              'SMARTRECRUITERS',
              'RECRUITEE',
              'WORKABLE',
            ].map((prov) => (
              <option value={prov} selected={filter.provider === prov} translate="no">
                {sourceLabel(prov)}
              </option>
            ))}
          </Select>

          <Select
            name="sort"
            aria-label={t('discover.filter.sort')}
            class="!w-auto"
          >
            <option value="newest" selected={filter.sort === 'newest'}>
              {t('discover.filter.sort.newest')}
            </option>
            <option value="posted" selected={filter.sort === 'posted'}>
              {t('discover.filter.sort.posted')}
            </option>
            <option value="company" selected={filter.sort === 'company'}>
              {t('discover.filter.sort.company')}
            </option>
          </Select>

          <OccupationFilterControls filter={filter.occupation} />

          <Button variant="secondary" size="md">
            {t('discover.filter.apply')}
          </Button>
          {(filter.query || filter.workplace || filter.provider || filter.sort !== 'newest' || occupationFilterActive(filter.occupation)) && (
            <Button
              href={buildDiscoverHref(activeProfile.id, {
                state: filter.state,
                query: '',
                workplace: '',
                provider: '',
                sort: 'newest',
                occupation: NO_OCCUPATION_FILTER,
              })}
              variant="ghost"
              size="md"
            >
              {t('discover.filter.reset')}
            </Button>
          )}
        </form>

        {!resultsPage || resultsPage.items.length === 0 ? (
          <Empty
            bare
            title={t('discover.empty.noResults.title')}
            action={
              canRun ? (
                <ActionForm
                  action={`/discover/profiles/${activeProfile.id}/run`}
                  once
                >
                  <Button variant="primary">{t('discover.runNow')}</Button>
                </ActionForm>
              ) : undefined
            }
          >
            {t('discover.empty.noResults.body')}
          </Empty>
        ) : (
          <>
            <Table
              caption={t('discover.table.caption')}
              columns={[
                t('discover.col.role'),
                t('discover.col.fit'),
                t('discover.col.location'),
                t('discover.col.provenance'),
                t('discover.col.state'),
                t('discover.col.actions'),
              ]}
            >
              {resultsPage.items.map((item) => (
                <ResultRow
                  item={item}
                  profileId={activeProfile.id}
                  returnHref={returnHref}
                  deepEval={deepEvaluations?.get(item.id) ?? null}
                  deepEvalPreview={deepEvalPreview}
                  deepEvalPreviewId={deepEvalPreviewId}
                />
              ))}
            </Table>

            {totalPages > 1 && (
              <div class="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3">
                <div class="text-note text-ink-muted">
                  {t('discover.pagination.summary', {
                    page: currentPage,
                    total: totalPages,
                  })}
                </div>
                <div class="flex items-center gap-2">
                  {currentPage > 1 && (
                    <Button
                      href={buildDiscoverHref(activeProfile.id, filter, {
                        page: currentPage - 1,
                      })}
                      variant="secondary"
                      size="sm"
                    >
                      {t('discover.pagination.prev')}
                    </Button>
                  )}
                  {currentPage < totalPages && (
                    <Button
                      href={buildDiscoverHref(activeProfile.id, filter, {
                        page: currentPage + 1,
                      })}
                      variant="secondary"
                      size="sm"
                    >
                      {t('discover.pagination.next')}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </Card>
    </Layout>
  );
};

export interface DiscoverProfileFormPageProps {
  profile: DiscoverProfile | null;
  careerSources: (CareerSource & { _count: { items: number } })[];
  suggestedIncluded?: string[];
  suggestedExcluded?: string[];
  flash?: FlashMessage | null;
  deepEvaluations?: Map<number, DiscoverFitEvaluation>;
  deepEvalPreview?: DeepEvalPreviewResult | null;
  deepEvalPreviewId?: number | null;
  comeetEnabled?: boolean;
  schedule?: DiscoverSchedule | null;
  nextScheduledRunAt?: Date | null;
  latestDigest?: DiscoverDigest | null;
  suggestions?: DiscoverProfileSuggestion[];
}

export const DiscoverProfileFormPage: FC<DiscoverProfileFormPageProps> = ({
  profile,
  careerSources,
  suggestedIncluded,
  suggestedExcluded,
  flash,
}) => {
  const isEdit = profile !== null;
  const title = isEdit ? t('discover.form.editTitle') : t('discover.form.newTitle');
  const action = isEdit ? `/discover/profiles/${profile.id}` : '/discover/profiles';
  const includedValues = suggestedIncluded ?? profile?.includedTitles ?? [];
  const excludedValues = suggestedExcluded ?? profile?.excludedTerms ?? [];
  const countriesValue = (profile?.countries ?? ['IL']).join(', ');
  const citiesValue = (profile?.cities ?? []).join('\n');
  const selectedWorkplaces = new Set<string>(profile?.workplace ?? []);

  return (
    <Layout title={title} active="discover">
      <PageHeader
        title={title}
        back={{
          href: profile ? `/discover?profileId=${profile.id}` : '/discover',
          label: t('discover.form.back'),
        }}
      >
        {t('discover.intro')}
      </PageHeader>

      <Flash flash={flash} />

      <Card>
        {isEdit && (
          <div class="mb-4 flex justify-end">
            <ActionForm
              action={`/discover/profiles/${profile.id}/suggest-titles`}
              once
            >
              <Button variant="secondary" size="sm">
                {t('discover.profile.suggestBtn')}
              </Button>
            </ActionForm>
          </div>
        )}

        <form method="post" action={action} class="space-y-5">
          <div class="grid gap-4 sm:grid-cols-2">
            <Field label={t('discover.form.name')} hint={t('discover.form.nameHint')}>
              <Input
                name="name"
                required
                value={profile?.name ?? ''}
                placeholder="Israel Product Leadership"
                translate="no"
              />
            </Field>

            <Field
              label={t('discover.form.seedRole')}
              hint={t('discover.form.seedRoleHint')}
            >
              <Input
                name="seedRole"
                value={profile?.seedRole ?? ''}
                placeholder="VP Product"
                translate="no"
              />
            </Field>
          </div>

          <Field
            label={t('discover.form.careerSource')}
            hint={t('discover.form.careerSourceHint')}
          >
            <Select name="careerSourceId">
              <option value="">{t('discover.profile.noCareerMaster')}</option>
              {careerSources.map((cs) => (
                <option
                  value={String(cs.id)}
                  selected={profile?.careerSourceId === cs.id}
                  translate="no"
                >
                  v{formatNumber(cs.version)} · {cs.filename ?? 'Career Master'} (
                  {formatNumber(cs._count.items)})
                </option>
              ))}
            </Select>
          </Field>

          <SeekerFields profile={profile} />

          <div class="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('discover.form.includedTitles')}
              hint={t('discover.form.includedTitlesHint')}
            >
              <Textarea
                name="includedTitles"
                rows={7}
                mono
                placeholder={'VP Product\nVP of Product\nHead of Product\nDirector of Product\nDirector * Product\nGroup Product Manager'}
                translate="no"
              >
                {includedValues.join('\n')}
              </Textarea>
            </Field>

            <Field
              label={t('discover.form.excludedTerms')}
              hint={t('discover.form.excludedTermsHint')}
            >
              <Textarea
                name="excludedTerms"
                rows={7}
                mono
                placeholder={'Product Marketing\nProduct Designer\nProject Manager\nIntern\nJunior'}
                translate="no"
              >
                {excludedValues.join('\n')}
              </Textarea>
            </Field>
          </div>

          <div class="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('discover.form.countries')}
              hint={t('discover.form.countriesHint')}
            >
              <Input name="countries" value={countriesValue} placeholder="IL" translate="no" />
            </Field>

            <Field
              label={t('discover.form.cities')}
              hint={t('discover.form.citiesHint')}
            >
              <Textarea
                name="cities"
                rows={3}
                placeholder={'Tel Aviv\nHerzliya'}
                translate="no"
              >
                {citiesValue}
              </Textarea>
            </Field>
          </div>

          <Field
            label={t('discover.form.workplace')}
            hint={t('discover.form.workplaceHint')}
          >
            <div class="flex flex-wrap gap-2">
              {PROFILE_WORKPLACES.map((wp) => (
                <PillCheckbox
                  name="workplace"
                  value={wp}
                  checked={selectedWorkplaces.has(wp)}
                >
                  {t(WORKPLACE_KEY[wp])}
                </PillCheckbox>
              ))}
            </div>
          </Field>

          <div class="rounded-md border border-line bg-surface-overlay/50 p-3.5">
            <Checkbox
              name="titlesApproved"
              value="1"
              checked={profile?.titlesApproved ?? true}
            >
              {t('discover.form.approveNow')}
            </Checkbox>
          </div>

          <div class="flex items-center justify-end gap-3 pt-2">
            <Button
              href={profile ? `/discover?profileId=${profile.id}` : '/discover'}
              variant="secondary"
            >
              {t('discover.form.back')}
            </Button>
            <Button variant="primary">{t('discover.form.save')}</Button>
          </div>
        </form>
      </Card>
    </Layout>
  );
};
