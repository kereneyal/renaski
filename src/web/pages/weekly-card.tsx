/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Badge, Button, Card, CardHeader, CompanyName, Empty, FitBadge, StatCard, latinLang } from '../ui';
import type { Tone } from '../format';
import type { IconName } from '../icons';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { dayLabel } from './today';
import type { ShortlistEntry } from '../jobs-shortlist';
import type { WeeklyKey, WeeklyStat, WeeklySummary } from '../weekly';

/** Each stat's tile: its icon, a calm tone, its label and the sentence under the number. */
const STAT_LOOK: Record<WeeklyKey, { icon: IconName; tone: Tone; label: MessageKey; note: MessageKey }> = {
  matches: { icon: 'target', tone: 'info', label: 'weekly.stat.matches', note: 'weekly.stat.matchesNote' },
  comparisons: { icon: 'layers', tone: 'neutral', label: 'weekly.stat.comparisons', note: 'weekly.stat.comparisonsNote' },
  tailored: { icon: 'file-text', tone: 'neutral', label: 'weekly.stat.tailored', note: 'weekly.stat.tailoredNote' },
  tasksDone: { icon: 'circle-check', tone: 'ok', label: 'weekly.stat.tasksDone', note: 'weekly.stat.tasksDoneNote' },
  almostReady: { icon: 'briefcase', tone: 'info', label: 'weekly.stat.almostReady', note: 'weekly.stat.almostReadyNote' },
};

const StatTile: FC<{ stat: WeeklyStat }> = ({ stat }) => {
  const look = STAT_LOOK[stat.key];
  return (
    <StatCard
      label={t(look.label)}
      value={stat.count}
      tone={look.tone}
      icon={look.icon}
      delta={<span>{t(look.note)}</span>}
      href={stat.href ?? undefined}
      hrefLabel={stat.href ? t('weekly.openList') : undefined}
    />
  );
};

/** One match to pick up next: the /jobs shortlist entry, with its single local next step. */
export const ActionRow: FC<{ entry: ShortlistEntry }> = ({ entry }) => (
  <li class="flex items-start justify-between gap-3 py-3">
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <a href={`/jobs/${entry.id}`} class="text-entity hover:underline" translate="no" lang={latinLang(entry.title)}>
          {entry.title}
        </a>
        <FitBadge score={entry.fitScore} />
        <span class="text-meta text-ink-muted">
          <CompanyName name={entry.company} />
        </span>
      </div>
      {entry.missing.length > 0 && (
        <div class="mt-1 flex flex-wrap items-center gap-1">
          <span class="text-meta text-ink-muted">{t('shortlist.missingLabel')}:</span>
          {entry.missing.map((term) => (
            // The posting's own words: data, never translated.
            <Badge tone="neutral" size="sm">
              <span translate="no">{term}</span>
            </Badge>
          ))}
        </div>
      )}
    </div>
    <Button href={entry.action.href} size="sm" variant="secondary">
      {entry.action.label}
    </Button>
  </li>
);

/**
 * The weekly progress recap (ADR 1043): a row of five read-only numbers for the
 * last seven local days, then up to three matches worth picking up next. A calm
 * glance — no trends, no streaks, nothing sent. When the week is quiet and
 * there is nothing to act on, a useful empty state invites the first step.
 */
export const WeeklyCard: FC<{ weekly: WeeklySummary }> = ({ weekly }) => (
  <Card>
    <CardHeader
      title={t('weekly.title')}
      info={t('weekly.info', { from: dayLabel(weekly.rangeStart), to: dayLabel(weekly.today) })}
    />
    {weekly.empty ? (
      <Empty title={t('weekly.emptyTitle')} action={<Button href="/jobs">{t('weekly.emptyAction')}</Button>} bare>
        {t('weekly.emptyBody')}
      </Empty>
    ) : (
      <>
        <div class="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {weekly.stats.map((stat) => (
            <StatTile stat={stat} />
          ))}
        </div>
        {weekly.actions.length > 0 && (
          <div class="mt-4 border-t border-line pt-3">
            <div class="text-meta font-medium uppercase tracking-wide text-ink-faint">{t('weekly.actionsHeading')}</div>
            <ul class="mt-1 divide-y divide-line">
              {weekly.actions.map((entry) => (
                <ActionRow entry={entry} />
              ))}
            </ul>
          </div>
        )}
      </>
    )}
  </Card>
);
