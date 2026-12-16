/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Button, Card, CardHeader, Empty, Hint, PageHeader } from '../ui';
import { DIGEST_WINDOWS, type Digest, type DigestWindow } from '../digest';
import type { TaskItem } from '../today';
import { dayLabel } from './today';
import { t } from '../../i18n/t';

/** One follow-up line: its day in words, red when it is late. */
const TaskLines: FC<{ tasks: TaskItem[]; today: string }> = ({ tasks, today }) => (
  <ul class="divide-y divide-line">
    {tasks.map((task) => (
      <li class="py-2">
        {/* The person's own words: data. */}
        <div class="break-words text-sm text-ink" translate="no">
          {task.title}
        </div>
        <div class={`text-meta ${task.dueOn < today ? 'text-danger' : 'text-ink-muted'}`}>
          {task.dueOn < today
            ? t('today.overdueSince', { day: dayLabel(task.dueOn) })
            : task.dueOn === today
              ? t('today.dueToday')
              : t('today.dueOn', { day: dayLabel(task.dueOn) })}
        </div>
      </li>
    ))}
  </ul>
);

/** The dashboard's preview of the local digest. It shows what the digest would say and sends nothing (ADR 1023). */
export const DigestPage: FC<{ digest: Digest; days: DigestWindow; today: string }> = ({ digest, days, today }) => {
  const dueNow = [...digest.overdue, ...digest.dueToday];
  return (
    <Layout title={t('localDigest.title')} active="digest">
      <PageHeader title={t('localDigest.title')} meta={dayLabel(today)}>
        {t('localDigest.intro')}
      </PageHeader>
      <div class="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label={t('localDigest.windowLabel')}>
        {DIGEST_WINDOWS.map((window) => (
          <Button href={`/digest?days=${window}`} variant={window === days ? 'primary' : 'secondary'} size="sm">
            {window === 1 ? t('localDigest.window.1') : t('localDigest.window.7')}
          </Button>
        ))}
      </div>
      <Hint class="mb-4">{t('localDigest.preview')}</Hint>
      {digest.isEmpty && (
        <Empty title={t('localDigest.empty')} bare={false} />
      )}
      <div class="space-y-4">
        <Card>
          <CardHeader title={t('localDigest.matches')} />
          {digest.matches.length > 0 ? (
            <ul class="divide-y divide-line">
              {digest.matches.map((m) => (
                <li class="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div class="min-w-0">
                    <a href={`/jobs/${m.id}`} class="break-words text-sm text-accent hover:underline" translate="no">
                      {m.title}
                    </a>
                    <div class="text-meta text-ink-muted" translate="no">
                      {m.company}
                      {m.location ? ` · ${m.location}` : ''}
                    </div>
                  </div>
                  <span class="text-meta text-ink-muted">{t('localDigest.fit', { n: m.fitScore })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Hint>{t('localDigest.matchesNone')}</Hint>
          )}
          {digest.matchCount > digest.matches.length && (
            <Hint class="mt-2">{t('localDigest.matchesShown', { shown: digest.matches.length, total: digest.matchCount })}</Hint>
          )}
          {digest.unscored > 0 && <Hint class="mt-2">{t('localDigest.unscored', { n: digest.unscored })}</Hint>}
        </Card>
        <Card>
          <CardHeader title={t('today.followUps')} />
          {dueNow.length + digest.upcoming.length > 0 ? (
            <TaskLines tasks={[...dueNow, ...digest.upcoming]} today={today} />
          ) : (
            <Hint>{t('localDigest.tasksNone')}</Hint>
          )}
        </Card>
        <Card>
          <CardHeader title={t('localDigest.companies')} />
          {digest.companies.length > 0 ? (
            <ul class="divide-y divide-line">
              {digest.companies.map((c) => (
                <li class="flex items-center justify-between gap-2 py-2">
                  <span class="break-words text-sm text-ink" translate="no">
                    {c.name}
                  </span>
                  <span class="text-meta text-ink-muted">{t('localDigest.companyNew', { n: c.newCount })}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Hint>{t('localDigest.companiesNone')}</Hint>
          )}
        </Card>
      </div>
    </Layout>
  );
};
