/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Card, Empty, Hint, PageHeader } from '../ui';
import type { TimelineDay } from '../today';
import { dayLabel } from './today';
import { t } from '../../i18n/t';

/** A stage key as its column's name; null for a cleared stage. */
type StageName = (key: string | null) => string | null;

/** ADR 1010: every move on the board, newest day first — the ledger of ADR 0024 read as a story. */
export const TimelinePage: FC<{ days: TimelineDay[]; stageName: StageName; limited: boolean }> = ({ days, stageName, limited }) => (
  <Layout title={t('timeline.title')} active="applications">
    <PageHeader title={t('timeline.title')} back={{ href: '/applications', label: t('applications.applications') }}>
      {t('timeline.intro')}
    </PageHeader>
    {days.length === 0 ? (
      <Empty title={t('timeline.empty')}>{t('timeline.emptyBody')}</Empty>
    ) : (
      <div class="space-y-4">
        {days.map((day) => (
          <Card>
            <h2 class="mb-2 text-entity text-ink">{dayLabel(day.day)}</h2>
            <ul class="divide-y divide-line">
              {day.events.map((event) => {
                const to = stageName(event.toStage);
                const from = stageName(event.fromStage);
                return (
                  <li class="py-2 text-sm text-ink-muted">
                    <a href={`/jobs/${event.jobId}`} class="font-medium text-ink hover:text-accent" translate="no">
                      {event.jobTitle}
                    </a>
                    {' · '}
                    <span translate="no">{event.company}</span>
                    <div class="text-meta">
                      {to === null
                        ? t('timeline.cleared', { from: from ?? '' })
                        : from === null
                          ? t('timeline.entered', { to })
                          : t('timeline.moved', { from, to })}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        ))}
        {limited && <Hint>{t('timeline.limited')}</Hint>}
      </div>
    )}
  </Layout>
);
