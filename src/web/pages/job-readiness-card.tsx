/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Button, Card, CardHeader, TONE_TEXT } from '../ui';
import type { Tone } from '../format';
import { Icon, type IconName } from '../icons';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import type { Readiness, ReadinessKey, ReadinessState } from '../readiness';
import type { PrepTask } from '../routes/today';
import type { JobTab } from '../job-tabs';

export interface JobReadinessProps {
  jobId: number;
  tab: JobTab;
  /** The system-computed checklist (readiness.ts) — read-only. */
  readiness: Readiness;
  /** The person's own prep tasks (today.ts:prepTasksForJob) — the manual half, kept apart. */
  manual: PrepTask[];
}

/** How each computed state looks: a marker icon in its tone. */
const STATE_MARK: Record<ReadinessState, { icon: IconName; tone: Tone }> = {
  done: { icon: 'circle-check', tone: 'ok' },
  pending: { icon: 'circle', tone: 'neutral' },
  attention: { icon: 'triangle-alert', tone: 'warn' },
};

/** The label for each computed item. */
const ITEM_LABEL: Record<ReadinessKey, MessageKey> = {
  compared: 'readiness.item.compared',
  tailored: 'readiness.item.tailored',
  saved: 'readiness.item.saved',
  mustHaves: 'readiness.item.mustHaves',
};

/** The accessible word for a marker, so the state is never colour-only (DESIGN.md). */
const STATE_WORD: Record<ReadinessState, MessageKey> = {
  done: 'readiness.state.done',
  pending: 'readiness.state.pending',
  attention: 'readiness.state.attention',
};

const ComputedItem: FC<{ item: Readiness['items'][number] }> = ({ item }) => {
  const mark = STATE_MARK[item.state];
  return (
    <li class="flex items-start gap-2 py-1.5">
      <span class={`mt-0.5 ${TONE_TEXT[mark.tone]}`}>
        <Icon name={mark.icon} size={18} />
      </span>
      <span class="sr-only">{t(STATE_WORD[item.state])}</span>
      <div class="min-w-0">
        <div class="text-sm text-ink">{t(ITEM_LABEL[item.key])}</div>
        {item.key === 'mustHaves' && item.state === 'attention' && (
          // The posting's own words: data, not for translation.
          <div class="mt-0.5 text-meta text-ink-muted" translate="no">
            {item.terms.join(' · ')}
          </div>
        )}
      </div>
    </li>
  );
};

/**
 * A prep task as a check-off: open ones tick to done, done ones untick back to
 * open (POST /tasks/:id/reopen). Reversible, local, nothing sent; the adder and
 * the full manager stay the rail's Follow-ups card (criterion 4).
 */
const PrepRow: FC<{ task: PrepTask; jobId: number; tab: JobTab }> = ({ task, jobId, tab }) => (
  <li class="flex items-center justify-between gap-2 py-1.5">
    <div class="flex items-center gap-2">
      <span class={task.done ? TONE_TEXT.ok : TONE_TEXT.neutral}>
        <Icon name={task.done ? 'circle-check' : 'circle'} size={18} />
      </span>
      {/* The person's own words: data. */}
      <span class={`break-words text-sm ${task.done ? 'text-ink-muted line-through' : 'text-ink'}`} translate="no">
        {task.title}
      </span>
    </div>
    <form method="post" action={`/tasks/${task.id}/${task.done ? 'reopen' : 'done'}`}>
      <input type="hidden" name="from" value="job" />
      <input type="hidden" name="tab" value={tab} />
      <Button
        size="sm"
        variant="ghost"
        aria-label={t(task.done ? 'readiness.manual.reopenNamed' : 'readiness.manual.doneNamed', { title: task.title })}
      >
        {t(task.done ? 'readiness.manual.reopen' : 'readiness.manual.done')}
      </Button>
    </form>
  </li>
);

/**
 * Application readiness for one open posting (criteria 1–7): in one place, what
 * the system has already prepared and what is still missing, plus the person's
 * own reversible prep checks — and a single LOCAL next step. Hidden once the
 * job is applied to or dismissed; nothing here submits, sends, or links out.
 */
export const JobReadinessCard: FC<JobReadinessProps> = ({ jobId, tab, readiness, manual }) => {
  if (!readiness.show) return null;
  return (
    <Card class="mb-4">
      <CardHeader title={t('readiness.title')} info={t('readiness.info')} />
      <ul class="divide-y divide-line">
        {readiness.items.map((item) => (
          <ComputedItem item={item} />
        ))}
      </ul>
      {readiness.next && (
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span class="text-note text-ink-muted">{t('readiness.nextLabel')}</span>
          <Button href={readiness.next.href} size="sm" variant="secondary">
            {readiness.next.label}
          </Button>
        </div>
      )}
      <div class="mt-4 border-t border-line pt-3">
        <div class="text-meta font-medium uppercase tracking-wide text-ink-faint">{t('readiness.manual.heading')}</div>
        {manual.length > 0 ? (
          <ul class="mt-1 divide-y divide-line">
            {manual.map((task) => (
              <PrepRow task={task} jobId={jobId} tab={tab} />
            ))}
          </ul>
        ) : (
          <p class="mt-1 text-note text-ink-muted" data-ui="hint">
            {t('readiness.manual.empty')}
          </p>
        )}
      </div>
    </Card>
  );
};
