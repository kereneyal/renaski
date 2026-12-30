/** @jsxImportSource hono/jsx */
import type { TelemetryConsentState } from '../../telemetry/consent';
import { FirstLaunchConsentPrompt } from './telemetry-consent-card';
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Button, Card, CardHeader, CardLink, ConfirmAction, Field, Flash, Hint, Input, Notice, PageHeader, When, latinLang } from '../ui';
import type { FlashMessage } from '../flash';
import { formatDate } from '../format';
import { Icon } from '../icons';
import { jobHref } from '../job-tabs';
import { tRich } from '../rich';
import { addDays, type Attention, type CardItem, type TaskItem } from '../today';
import type { Recommendation, RecommendationKind, UpcomingRound, Waiting } from '../today-plan';
import type { WeeklyKey, WeeklySummary } from '../weekly';
import { ActionRow } from './weekly-card';
import type { ReadyPack } from '../../pack/store';
import type { SetupChecklistView } from '../setup-checklist';
import type { MessageKey } from '../../i18n/catalog';
import { formatDateTime, formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';

/** A stored day as the reader's language writes it ("Thu, Oct 22"). */
export function dayLabel(day: string): string {
  return formatDateTime(new Date(`${day}T00:00:00Z`), { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
}

/** Where a task form came from: a job's rail sends its tab, so the person lands back on it. */
type From = { job: number; tab: string } | null;

function fromFields(from: From): Record<string, string | number> {
  return from ? { from: 'job', tab: from.tab } : {};
}

/** Open follow-ups with Done and Delete; `showJob` names the job each one is about. */
export const TaskList: FC<{ tasks: TaskItem[]; today: string; from: From; showJob?: boolean }> = ({ tasks, today, from, showJob = true }) => (
  <ul class="divide-y divide-line">
    {tasks.map((task) => (
      <li class="flex flex-wrap items-center justify-between gap-2 py-2">
        <div class="min-w-0">
          {/* The person's own words: data. */}
          <div class="break-words text-sm text-ink" translate="no">
            {task.title}
          </div>
          <div class={`text-meta ${task.dueOn < today ? 'text-danger' : 'text-ink-muted'}`}>
            {task.dueOn < today ? t('today.overdueSince', { day: dayLabel(task.dueOn) }) : task.dueOn === today ? t('today.dueToday') : t('today.dueOn', { day: dayLabel(task.dueOn) })}
            {showJob && task.jobId !== null && task.jobTitle !== null && (
              <>
                {' · '}
                <a href={`/jobs/${task.jobId}`} class="text-accent hover:underline" translate="no">
                  {task.jobTitle}
                </a>
              </>
            )}
          </div>
        </div>
        <div class="flex items-center gap-1">
          <ActionForm action={`/tasks/${task.id}/done`} hidden={fromFields(from)}>
            <Button size="sm" variant="secondary">
              {t('today.done')}
            </Button>
          </ActionForm>
          <ConfirmAction
            action={`/tasks/${task.id}/delete`}
            hidden={fromFields(from)}
            label={t('today.delete')}
            confirm={t('today.deleteConfirm')}
            variant="ghost"
            ariaLabel={t('today.deleteNamed', { title: task.title })}
          />
        </div>
      </li>
    ))}
  </ul>
);

/** One follow-up: what, and by which day; tomorrow unless the person picks another. */
export const AddTaskForm: FC<{ today: string; from: From }> = ({ today, from }) => (
  <form method="post" action="/tasks" class="mt-3 flex flex-wrap items-end gap-2">
    {from && <input type="hidden" name="jobId" value={String(from.job)} />}
    {Object.entries(fromFields(from)).map(([k, v]) => (
      <input type="hidden" name={k} value={String(v)} />
    ))}
    <Field label={t('today.whatToDo')} class="min-w-0 flex-1 basis-40">
      <Input type="text" name="title" required maxlength={200} placeholder={t('today.whatToDoExample')} />
    </Field>
    <Field label={t('today.by')}>
      <Input type="date" name="dueOn" required value={addDays(today, 1)} />
    </Field>
    <Button variant="secondary">{t('today.add')}</Button>
  </form>
);

const CardList: FC<{ cards: CardItem[] }> = ({ cards }) => (
  <ul class="divide-y divide-line">
    {cards.map((card) => (
      <li class="py-2">
        <a href={`/jobs/${card.id}`} class="text-sm font-medium text-ink hover:text-accent" translate="no">
          {card.title}
        </a>
        <div class="text-meta text-ink-muted">
          <span translate="no">{card.company}</span>
          {card.line && ` · ${card.line.text}`}
        </div>
      </li>
    ))}
  </ul>
);

export interface SpeakAppTodayStatus {
  /** The stored count of `new` + `reviewed` references (ADR 1052), 0 while disconnected; nothing is asked of SpeakApp to get it. */
  pending: number;
  refreshedAt: Date | null;
  /** The person's last Refresh failed (held in process memory). */
  failed: boolean;
}

export interface TodayPageProps {
  attention: Attention;
  today: string;
  trackingOn: boolean;
  recommendation: Recommendation;
  approvals: number;
  rounds: readonly UpcomingRound[];
  waiting: Waiting;
  packsTotal: number;
  weekly: WeeklySummary;
  speakApp: SpeakAppTodayStatus;
  fetchingEnabled: boolean;
  sourceHealth?: { active: number; failing: number };
  /** Optional post-onboarding setup checklist (null when dismissed or complete). */
  setupChecklist?: SetupChecklistView | null;
  telemetryConsent?: TelemetryConsentState;
  /** "Good morning, Dana", already worded (web/greeting.ts). */
  greeting: string;
  /** Keep the backup's recovery code (ADR 1082): shown once a backup exists, until the person says it is kept. */
  backupReminder?: boolean;
  flash: FlashMessage | null;
}

const QUIET_LINK = 'font-medium text-link transition-colors duration-150 hover:text-link-hover';

/** The words of each rung; `why` takes the count where a plural can say more. */
const STEP_WORDS: Record<RecommendationKind, { title: MessageKey; why: MessageKey; cta: MessageKey }> = {
  interview: { title: 'today.next.interview.title', why: 'today.next.interview.why', cta: 'today.next.interview.cta' },
  overdue: { title: 'today.next.overdue.title', why: 'today.next.overdue.why', cta: 'today.next.open' },
  approval: { title: 'today.next.approval.title', why: 'today.next.approval.why', cta: 'today.next.approval.cta' },
  dueToday: { title: 'today.next.dueToday.title', why: 'today.next.dueToday.why', cta: 'today.next.open' },
  speakapp: { title: 'today.next.speakapp.title', why: 'today.next.speakapp.why', cta: 'today.speakapp.review' },
  ready: { title: 'today.next.ready.title', why: 'today.next.ready.why', cta: 'today.next.open' },
  pack: { title: 'today.next.pack.title', why: 'today.next.pack.why', cta: 'today.next.pack.cta' },
  match: { title: 'overview.continue.title', why: 'today.next.match.why', cta: 'today.next.open' },
  review: { title: 'today.next.review.title', why: 'today.next.review.why', cta: 'today.next.review.cta' },
  stalled: { title: 'today.next.stalled.title', why: 'today.next.stalled.why', cta: 'today.next.open' },
  start: { title: 'today.next.start.title', why: 'today.next.start.title', cta: 'today.next.open' },
  clear: { title: 'today.nothingNeedsYou', why: 'today.nothingNeedsYouBody', cta: 'today.next.clear.cta' },
};

/** The one step: why it comes first, and a link. The only solid button on the page. */
const RecommendedCard: FC<{ step: Recommendation }> = ({ step }) => {
  const words = STEP_WORDS[step.kind];
  return (
    <section aria-labelledby="today-next" class="qs-hero rounded-lg border border-line bg-surface-raised p-5 shadow-card">
      <p class="text-label text-accent-strong">{t('today.next.label')}</p>
      <h2 id="today-next" class="mt-1 text-section text-ink">{t(words.title)}</h2>
      {step.subject !== null && <p class="mt-1 break-words text-entity text-ink" translate="no" lang={latinLang(step.subject)}>{step.subject}</p>}
      <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p class="min-w-0 flex-1 basis-64 text-sm text-ink-muted">{step.detail ?? t(words.why, { count: step.count })}</p>
        <Button href={step.href} variant={step.kind === 'clear' ? 'secondary' : 'primary'}>
          {t(words.cta)}
          <span class="inline-flex rtl:rotate-180" aria-hidden="true"><Icon name="arrow-right" size={16} /></span>
        </Button>
      </div>
    </section>
  );
};

const PackRow: FC<{ pack: ReadyPack }> = ({ pack: p }) => {
  const when = { when: () => <When at={p.finishedAt} /> };
  return (
    <li class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
      <a href={jobHref(p.jobId, 'pack')} class={`min-w-0 ${QUIET_LINK}`} translate="no">
        {p.title} — {p.company}
      </a>
      <span class="text-meta tabular-nums text-ink-faint">
        {p.scoreBefore === null
          ? tRich('overview.packs.prepared', {}, when)
          : p.scoreAfter !== null && p.scoreAfter !== p.scoreBefore
            ? tRich('overview.packs.preparedMoved', { before: p.scoreBefore, after: p.scoreAfter }, when)
            : tRich('overview.packs.preparedMatch', { score: p.scoreBefore }, when)}
      </span>
    </li>
  );
};

/** Prepared, ready to apply, or worth opening: what is one decision of the person's away from moving. */
const WaitingCard: FC<{ waiting: Waiting; packsTotal: number }> = ({ waiting: w, packsTotal }) => {
  const nothing = w.packs.length + w.ready.length + w.matches.length === 0;
  return (
    <Card>
      <CardHeader title={t('today.waiting.title')} action={<CardLink href="/jobs">{t('nav.opportunities')}</CardLink>} />
      {nothing && <Hint>{t('today.waiting.none')}</Hint>}
      {w.packs.length > 0 && (
        <div class="mb-3 last:mb-0">
          <p class="text-label text-ink-muted">{t('overview.packs.title', { n: Math.max(packsTotal, w.packs.length) })}</p>
          <ul class="divide-y divide-line">
            {w.packs.map((p) => <PackRow pack={p} />)}
          </ul>
        </div>
      )}
      {w.ready.length > 0 && (
        <div class="mb-3 last:mb-0">
          <p class="text-label text-ink-muted" title={t('today.readyToApplyInfo')}>{t('today.readyToApply')}</p>
          <CardList cards={w.ready} />
        </div>
      )}
      {w.matches.length > 0 && (
        <div>
          <p class="text-label text-ink-muted">{t('today.waiting.matches')}</p>
          <ul class="divide-y divide-line">
            {w.matches.map((entry) => <ActionRow entry={entry} />)}
          </ul>
        </div>
      )}
    </Card>
  );
};

const PrioritiesCard: FC<{ attention: Attention; today: string; approvals: number }> = ({ attention: a, today, approvals }) => {
  const dueNow = [...a.overdue, ...a.dueToday];
  const nothing = dueNow.length === 0 && approvals === 0 && a.stalled.length === 0;
  return (
    <Card>
      <CardHeader title={t('today.priorities.title')} action={<CardLink href="/follow-ups">{t('nav.followUps')}</CardLink>} />
      {nothing && <Hint>{t('today.priorities.none')}</Hint>}
      {approvals > 0 && (
        <p class="mb-2 text-sm">
          <a href="/approvals" class={QUIET_LINK}>{t('today.priorities.approvals', { count: approvals })}</a>
        </p>
      )}
      {dueNow.length > 0 && <TaskList tasks={dueNow} today={today} from={null} />}
      {a.stalled.length > 0 && (
        <div class="mt-3 first:mt-0">
          <p class="text-label text-ink-muted" title={t('today.stalledInfo')}>{t('today.stalled')}</p>
          <CardList cards={a.stalled} />
        </div>
      )}
    </Card>
  );
};

const InterviewsCard: FC<{ rounds: readonly UpcomingRound[] }> = ({ rounds }) => (
  <Card>
    <CardHeader title={t('today.interviews.title')} action={<CardLink href="/interviews">{t('nav.interviews')}</CardLink>} />
    {rounds.length === 0 ? (
      <Hint>{t('today.interviews.none')}</Hint>
    ) : (
      <ul class="divide-y divide-line">
        {rounds.map((r) => (
          <li class="py-2 first:pt-0 last:pb-0">
            <a href={`/interviews/${r.id}`} class={`text-sm ${QUIET_LINK}`} translate="no">
              {r.name}
            </a>
            <div class="text-meta text-ink-muted">
              <span translate="no">{r.jobTitle}{r.company ? ` · ${r.company}` : ''}</span>
            </div>
            <div class="text-meta text-ink-muted">
              {formatDate(r.scheduledAt)}
              {' · '}
              {r.prepared ? t('today.interviews.prepared') : t('today.interviews.notPrepared')}
            </div>
          </li>
        ))}
      </ul>
    )}
  </Card>
);

/**
 * Only when there is something to do: recordings waiting, or a Refresh that
 * failed. Connecting and disconnecting belong to Settings (ADR 1054). Reading
 * SpeakApp again is the person's press: a form, never this page opening.
 */
const SpeakAppCard: FC<{ status: SpeakAppTodayStatus }> = ({ status }) =>
  status.pending === 0 && !status.failed ? null : (
    <Card>
      <CardHeader title={t('today.speakapp.title')} info={t('today.speakapp.info')} />
      {status.failed && <Notice tone="danger" class="mb-3">{t('today.speakapp.refreshFailed')}</Notice>}
      {status.pending > 0 && <p class="text-sm text-ink">{t('today.speakapp.pending', { count: status.pending })}</p>}
      <p class="mt-1 text-meta text-ink-muted">
        {status.refreshedAt ? <>{t('speakapp.inbox.lastRefreshed')} <When at={status.refreshedAt} /></> : t('speakapp.inbox.neverRefreshed')}
      </p>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <Button href="/interviews/speakapp" variant="secondary" size="sm">{t('today.speakapp.review')}</Button>
        <form method="post" action="/interviews/speakapp/recordings">
          <Button variant="ghost" size="sm">{t('speakapp.inbox.refreshNow')}</Button>
        </form>
      </div>
    </Card>
  );

const MOMENTUM_LABEL: Record<WeeklyKey, MessageKey> = {
  matches: 'weekly.stat.matches',
  comparisons: 'weekly.stat.comparisons',
  tailored: 'weekly.stat.tailored',
  tasksDone: 'weekly.stat.tasksDone',
  almostReady: 'weekly.stat.almostReady',
};

/** The week in five plain numbers, each a stored count (ADR 1043); the charts are on Progress. */
const MomentumCard: FC<{ weekly: WeeklySummary }> = ({ weekly }) => (
  <Card>
    <CardHeader title={t('today.momentum.title')} action={<CardLink href="/progress">{t('nav.progress')}</CardLink>} />
    <dl class="grid grid-cols-2 gap-3 sm:grid-cols-5 xl:grid-cols-2">
      {weekly.stats.map((stat) => (
        <div class="min-w-0">
          <dd class="qs-kpi text-kpi tabular-nums">{formatNumber(stat.count)}</dd>
          <dt class="text-meta text-ink-muted">{t(MOMENTUM_LABEL[stat.key])}</dt>
        </div>
      ))}
    </dl>
  </Card>
);

const SetupChecklistCard: FC<{ view: SetupChecklistView }> = ({ view }) => (
  <Card>
    <CardHeader
      title={t('qs.checklist.title')}
      action={
        <ActionForm action="/today/checklist/dismiss">
          <button type="submit" class="text-meta text-ink-faint hover:text-ink">
            {t('qs.checklist.dismiss')}
          </button>
        </ActionForm>
      }
    />
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-overlay/40 px-3 py-2.5">
      <span class="text-sm font-medium text-ink">{t(view.next.labelKey)}</span>
      <Button href={view.next.href} size="sm" variant="secondary">
        {t('qs.navigation.continue')}
      </Button>
    </div>
    <details class="mt-3">
      <summary class="cursor-pointer select-none text-meta font-medium text-link hover:text-link-hover">
        {t('qs.checklist.moreOptions')}
      </summary>
      <ul class="mt-2 divide-y divide-line">
        {view.items.map((item) => (
          <li class="flex items-center justify-between gap-2 py-1.5 text-note">
            <span class={item.done ? 'text-ink-faint line-through' : 'text-ink'}>{t(item.labelKey)}</span>
            <a href={item.href} class={`text-meta ${QUIET_LINK}`}>
              {item.done ? t('welcome.ready.edit') : t('welcome.ready.setUp')}
            </a>
          </li>
        ))}
      </ul>
    </details>
  </Card>
);

/** The reminder to keep the recovery code (ADR 1082). Both buttons are the person's own: one shows the code, one says it is kept. */
const BackupReminderCard: FC = () => (
  <Card>
    <CardHeader title={t('data.backup.reminder.title')} />
    <p class="text-note text-ink-muted">{t('data.backup.reminder.body')}</p>
    <div class="mt-3 flex flex-wrap gap-2">
      <form method="post" action="/settings/data/backup/code">
        <input type="hidden" name="step" value="confirm" />
        <Button size="sm">{t('data.backup.reminder.open')}</Button>
      </form>
      <form method="post" action="/settings/data/backup/reminder/done">
        <Button size="sm" variant="secondary">
          {t('data.backup.reminder.done')}
        </Button>
      </form>
    </div>
  </Card>
);

export const TodayPage: FC<TodayPageProps> = ({ attention: a, today, trackingOn, recommendation, approvals, rounds, waiting, packsTotal, weekly, speakApp, fetchingEnabled, sourceHealth, setupChecklist, telemetryConsent, greeting, backupReminder, flash }) => (
  <Layout title={t('nav.today')} active="today">
    <PageHeader
      title={greeting}
      help="getting-started"
      meta={dayLabel(today)}
      actions={trackingOn ? <Button href="/applications/timeline" variant="secondary" size="sm">{t('timeline.title')}</Button> : undefined}
    >
      {t('today.intro')}
    </PageHeader>
    <Flash flash={flash} />
    {telemetryConsent && <FirstLaunchConsentPrompt consent={telemetryConsent} returnTo="/" />}
    {!fetchingEnabled && (
      <Notice tone="warn" class="mb-4">
        {t('overview.pausedNotice')}
      </Notice>
    )}
    <div class="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,27%)]">
      <div class="flex min-w-0 flex-col gap-4">
        <RecommendedCard step={recommendation} />
        {setupChecklist && <SetupChecklistCard view={setupChecklist} />}
        {backupReminder && <BackupReminderCard />}
        <PrioritiesCard attention={a} today={today} approvals={approvals} />
        <WaitingCard waiting={waiting} packsTotal={packsTotal} />
      </div>
      <div class="flex min-w-0 flex-col gap-4">
        <InterviewsCard rounds={rounds} />
        <SpeakAppCard status={speakApp} />
        <MomentumCard weekly={weekly} />
        {sourceHealth && (
          <Card>
            <CardHeader title={t('today.health.title')} />
            <p class="text-note text-ink-muted">
              {t('today.health.sources', { active: sourceHealth.active, failing: sourceHealth.failing })}
            </p>
          </Card>
        )}
        <Card>
          <CardHeader title={t('today.comingUp')} />
          {a.upcoming.length > 0 ? <TaskList tasks={a.upcoming} today={today} from={null} /> : <Hint>{t('today.nothingComingUp')}</Hint>}
          <AddTaskForm today={today} from={null} />
        </Card>
      </div>
    </div>
  </Layout>
);
