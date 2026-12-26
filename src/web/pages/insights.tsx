import type { LocalFeedbackSummary } from '../../telemetry/feedback';
/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { JobStatus } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, Empty, Hint, PageHeader, Table, Td, Tr } from '../ui';
import {
  INSIGHT_WINDOWS,
  type ActionItem,
  type ActionKind,
  type ActionQueue,
  type Breakdown,
  type FunnelRow,
  type FunnelStep,
  type InsightWindow,
  type StageRow,
  type StatusRow,
} from '../insights';
import type { MessageKey } from '../../i18n/catalog';
import type { WeeklySummary } from '../weekly';
import { WeeklyCard } from './weekly-card';
import type { Tone } from '../format';
import { statusLabel } from '../format';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import { dayLabel } from './today';

const KIND_TONE: Record<ActionKind, Tone> = {
  overdue: 'danger',
  'due-today': 'warn',
  ready: 'ok',
  review: 'info',
  stalled: 'neutral',
};

const KIND_LABEL: Record<ActionKind, MessageKey> = {
  overdue: 'insights.kind.overdue',
  'due-today': 'insights.kind.dueToday',
  ready: 'insights.kind.ready',
  review: 'insights.kind.review',
  stalled: 'insights.kind.stalled',
};

const STEP_LABEL: Record<FunnelStep, MessageKey> = {
  found: 'insights.step.found',
  scored: 'insights.step.scored',
  matched: 'insights.step.matched',
  applied: 'insights.step.applied',
  conversation: 'insights.step.conversation',
  offer: 'insights.step.offer',
};

const WINDOW_LABEL: Record<InsightWindow, MessageKey> = {
  30: 'insights.window.30',
  90: 'insights.window.90',
  365: 'insights.window.365',
};

/** Where an action leads: its job, else the page that keeps the task. */
function actionHref(item: ActionItem): string {
  return item.jobId !== null ? `/jobs/${item.jobId}` : '/today';
}

function actionDetail(item: ActionItem, today: string): string | null {
  if (item.kind === 'overdue' && item.dueOn) return t('today.overdueSince', { day: dayLabel(item.dueOn) });
  if (item.kind === 'due-today') return t('today.dueToday');
  if (item.kind === 'review' && item.fitScore !== null) return t('insights.fit', { n: item.fitScore });
  if (item.line) return item.line.text;
  return item.dueOn && item.dueOn > today ? t('today.dueOn', { day: dayLabel(item.dueOn) }) : null;
}

const percent = (n: number | null): string => (n === null ? '—' : t('insights.percent', { n }));

const QueueCardView: FC<{ queue: ActionQueue; today: string; tracking: boolean }> = ({ queue, today, tracking }) => (
  <Card>
    <CardHeader title={t('insights.queue')} info={t('insights.queueInfo')} />
    {queue.items.length === 0 ? (
      <Empty title={t('insights.queueEmpty')} bare>
        {t('insights.queueEmptyWhy')}
      </Empty>
    ) : (
      <ol class="divide-y divide-line">
        {queue.items.map((item) => {
          const detail = actionDetail(item, today);
          return (
            <li class="flex flex-wrap items-center justify-between gap-2 py-2">
              <div class="min-w-0">
                {/* A task's words are the person's own; a posting's title is data. */}
                <a href={actionHref(item)} class="break-words text-sm text-accent hover:underline" translate="no">
                  {item.title}
                </a>
                <div class="text-meta text-ink-muted">
                  {item.company !== null && <span translate="no">{item.company}</span>}
                  {item.company !== null && detail !== null && ' · '}
                  {detail}
                </div>
              </div>
              <Badge tone={KIND_TONE[item.kind]}>{t(KIND_LABEL[item.kind])}</Badge>
            </li>
          );
        })}
      </ol>
    )}
    {queue.more > 0 && <Hint class="mt-2">{t('insights.queueMore', { n: queue.more })}</Hint>}
    {!tracking && <Hint class="mt-2">{t('insights.trackingOff')}</Hint>}
  </Card>
);

const FunnelCard: FC<{ rows: FunnelRow[]; floor: number; forgotten: number }> = ({ rows, floor, forgotten }) => {
  const top = Math.max(1, rows[0]?.count ?? 0);
  return (
    <Card>
      <CardHeader title={t('insights.funnel')} info={t('insights.funnelInfo', { floor })} />
      <ul class="space-y-2">
        {rows.map((row) => (
          <li class="flex items-center gap-3 text-sm">
            <span class="w-36 shrink-0 text-ink">{t(STEP_LABEL[row.step])}</span>
            <span class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-overlay" aria-hidden="true">
              <span class="block h-full rounded-full bg-accent" style={`width:${row.count > 0 ? Math.max(2, (row.count / top) * 100) : 0}%`} />
            </span>
            <span class="w-12 shrink-0 text-end tabular-nums text-ink">{formatNumber(row.count)}</span>
            <span class="w-24 shrink-0 text-end text-meta tabular-nums text-ink-muted">
              {row.fromPrevious === null ? '' : t('insights.fromPrevious', { n: row.fromPrevious })}
            </span>
          </li>
        ))}
      </ul>
      {forgotten > 0 && <Hint class="mt-3">{t('insights.forgotten', { n: forgotten })}</Hint>}
    </Card>
  );
};

const BREAKDOWN_HIDE = ['', '', 'sm', '', 'md', 'md', 'lg', 'lg'] as const;
/** The name follows the reading direction; every count and share sits at the end, over its figures. */
const BREAKDOWN_ALIGN = ['', 'text-end', 'text-end', 'text-end', 'text-end', 'text-end', 'text-end', 'text-end'];

const BreakdownCard: FC<{ title: string; first: string; data: Breakdown; info: string }> = ({ title, first, data, info }) => (
  <Card>
    <CardHeader title={title} info={info} />
    {data.rows.length === 0 ? (
      <Hint>{t('insights.none')}</Hint>
    ) : (
      <Table
        caption={title}
        hideBelow={BREAKDOWN_HIDE}
        thClasses={BREAKDOWN_ALIGN}
        columns={[
          first,
          t('insights.col.found'),
          t('insights.col.matched'),
          t('insights.col.applied'),
          t('insights.col.conversation'),
          t('insights.col.avgFit'),
          t('insights.col.matchRate'),
          t('insights.col.responseRate'),
        ]}
      >
        {data.rows.map((row) => (
          <Tr>
            <Td class="font-medium text-ink">
              <span translate="no">{row.label}</span>
            </Td>
            <Td num>{formatNumber(row.found)}</Td>
            <Td num>{formatNumber(row.matched)}</Td>
            <Td num>{formatNumber(row.applied)}</Td>
            <Td num>{formatNumber(row.conversation)}</Td>
            <Td num class="text-ink-muted">{row.avgFit === null ? '—' : formatNumber(row.avgFit)}</Td>
            <Td num class="text-ink-muted">{percent(row.matchRate)}</Td>
            <Td num class="text-ink-muted">{percent(row.responseRate)}</Td>
          </Tr>
        ))}
      </Table>
    )}
    {data.more > 0 && <Hint class="mt-2">{t('insights.breakdownMore', { n: data.more })}</Hint>}
  </Card>
);

const StatusCard: FC<{ statuses: StatusRow[]; stages: (StageRow & { label: string })[] }> = ({ statuses, stages }) => (
  <Card>
    <CardHeader title={t('insights.byStatus')} info={t('insights.byStatusInfo')} />
    {statuses.length === 0 ? (
      <Hint>{t('insights.none')}</Hint>
    ) : (
      <ul class="divide-y divide-line">
        {statuses.map((row) => (
          <li class="flex items-center justify-between gap-2 py-2 text-sm">
            <a href={`/jobs?status=${row.status}`} class="text-accent hover:underline">
              {statusLabel(row.status as JobStatus)}
            </a>
            <span class="tabular-nums text-ink-muted">
              {formatNumber(row.count)} · {t('insights.percent', { n: row.share })}
            </span>
          </li>
        ))}
      </ul>
    )}
    {stages.length > 0 && (
      <>
        <h3 class="mt-4 text-label text-ink-muted">{t('insights.byStage')}</h3>
        <ul class="divide-y divide-line">
          {stages.map((row) => (
            <li class="flex items-center justify-between gap-2 py-2 text-sm">
              <span class="text-ink">{row.label}</span>
              <span class="tabular-nums text-ink-muted">{formatNumber(row.count)}</span>
            </li>
          ))}
        </ul>
      </>
    )}
  </Card>
);

/** The insights hub (ADR 1025): today's action queue, the funnel and the breakdowns, read off stored rows. */
export const InsightsPage: FC<{
  days: InsightWindow;
  weekly: WeeklySummary;
  floor: number;
  today: string;
  tracking: boolean;
  queue: ActionQueue;
  funnel: FunnelRow[];
  forgotten: number;
  bySource: Breakdown;
  byCompany: Breakdown;
  statuses: StatusRow[];
  stages: (StageRow & { label: string })[];
  feedbackSummary?: LocalFeedbackSummary;
}> = (p) => (
  <Layout title={t('insights.title')} active="insights">
    <PageHeader title={t('insights.title')} meta={dayLabel(p.today)}>
      {t('insights.intro')}
    </PageHeader>
    <div class="space-y-4">
      <WeeklyCard weekly={p.weekly} />
      <QueueCardView queue={p.queue} today={p.today} tracking={p.tracking} />
      <div class="flex flex-wrap items-center gap-2" role="group" aria-label={t('insights.windowLabel')}>
        {INSIGHT_WINDOWS.map((window) => (
          <Button href={`/insights?days=${window}`} variant={window === p.days ? 'primary' : 'secondary'} size="sm">
            {t(WINDOW_LABEL[window])}
          </Button>
        ))}
      </div>
      <FunnelCard rows={p.funnel} floor={p.floor} forgotten={p.forgotten} />
      <BreakdownCard title={t('insights.bySource')} first={t('insights.col.source')} data={p.bySource} info={t('insights.bySourceInfo')} />
      <BreakdownCard title={t('insights.byCompany')} first={t('common.company')} data={p.byCompany} info={t('insights.byCompanyInfo')} />
      <StatusCard statuses={p.statuses} stages={p.stages} />
      {p.feedbackSummary && (
        <Card>
          <CardHeader title={t('insights.feedback.title')} />
          {p.feedbackSummary.totalRated === 0 ? (
            <Hint>{t('insights.feedback.empty')}</Hint>
          ) : (
            <p class="text-note text-ink">
              {t('insights.feedback.summary', {
                count: p.feedbackSummary.totalRated,
                avg: p.feedbackSummary.averageRating ?? 0,
              })}
            </p>
          )}
        </Card>
      )}
      <Hint>{t('insights.localOnly')}</Hint>
    </div>
  </Layout>
);
