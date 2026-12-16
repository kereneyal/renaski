/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, CardHeader, ConfirmAction, Empty, Field, Flash, Hint, Input, Notice, PageHeader, Select } from '../ui';
import type { FlashMessage } from '../flash';
import { addDays } from '../today';
import { dayLabel } from './today';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import {
  followUpsHref,
  PRIORITIES,
  QUIET_DAYS,
  type FollowUp,
  type FollowUpFilters,
  type FollowUpGroups,
  type Priority,
  type Suggestion,
  type WeekDay,
} from '../../followups/model';

const PRIORITY_TONE = { high: 'danger', normal: 'neutral', low: 'info' } as const;

const PriorityBadge: FC<{ priority: Priority }> = ({ priority }) => <Badge tone={PRIORITY_TONE[priority]}>{t(`followups.priority.${priority}`)}</Badge>;

const Links: FC<{ item: FollowUp }> = ({ item }) => (
  <>
    {item.job && (
      <>
        {' · '}
        <a href={`/jobs/${item.job.id}`} class="text-accent hover:underline" translate="no">
          {item.job.title}
        </a>
      </>
    )}
    {item.contact && (
      <>
        {' · '}
        <a href={`/contacts/${item.contact.id}`} class="text-accent hover:underline" translate="no">
          {item.contact.name}
        </a>
      </>
    )}
  </>
);

const PrioritySelect: FC<{ value: Priority }> = ({ value }) => (
  <Select name="priority">
    {PRIORITIES.map((p) => (
      <option value={p} selected={p === value}>
        {t(`followups.priority.${p}`)}
      </option>
    ))}
  </Select>
);

/** One follow-up: what, when, about whom; Done, a move to another day or priority, Delete. */
const Row: FC<{ item: FollowUp; today: string; back: string }> = ({ item, today, back }) => (
  <li class="py-2" data-follow-up={item.id}>
    <div class="flex flex-wrap items-center gap-2">
      <PriorityBadge priority={item.priority} />
      {/* The person's own words: data. */}
      <span class={`min-w-0 break-words text-sm ${item.done ? 'text-ink-muted line-through' : 'text-ink'}`} translate="no">
        {item.title}
      </span>
    </div>
    <div class={`text-meta ${!item.done && item.dueOn < today ? 'text-danger' : 'text-ink-muted'}`}>
      {item.done
        ? t('followups.doneOn', { day: dayLabel(item.dueOn) })
        : item.dueOn < today
          ? t('today.overdueSince', { day: dayLabel(item.dueOn) })
          : item.dueOn === today
            ? t('today.dueToday')
            : t('today.dueOn', { day: dayLabel(item.dueOn) })}
      <Links item={item} />
    </div>
    {!item.done && (
      <div class="mt-1 flex flex-wrap items-end gap-1">
        <ActionForm action={`/tasks/${item.id}/done`} hidden={{ back }}>
          <Button size="sm" variant="secondary">
            {t('today.done')}
          </Button>
        </ActionForm>
        <form method="post" action={`/tasks/${item.id}/edit`} class="flex flex-wrap items-end gap-1">
          <input type="hidden" name="back" value={back} />
          <Input type="date" name="dueOn" required value={item.dueOn} aria-label={t('followups.moveTo')} />
          <PrioritySelect value={item.priority} />
          <Button size="sm" variant="ghost">
            {t('followups.save')}
          </Button>
        </form>
        <ConfirmAction action={`/tasks/${item.id}/delete`} hidden={{ back }} label={t('today.delete')} confirm={t('today.deleteConfirm')} variant="ghost" size="sm" ariaLabel={t('today.deleteNamed', { title: item.title })} />
      </div>
    )}
  </li>
);

const GROUPS: { key: keyof FollowUpGroups; title: MessageKey }[] = [
  { key: 'overdue', title: 'followups.group.overdue' },
  { key: 'today', title: 'followups.group.today' },
  { key: 'thisWeek', title: 'followups.group.thisWeek' },
  { key: 'later', title: 'followups.group.later' },
  { key: 'done', title: 'followups.group.done' },
];

const ListView: FC<{ groups: FollowUpGroups; today: string; back: string }> = ({ groups, today, back }) => {
  const shown = GROUPS.filter((g) => groups[g.key].length > 0);
  if (shown.length === 0)
    return (
      <Card>
        <Empty title={t('followups.none')} bare>
          {t('followups.noneBody')}
        </Empty>
      </Card>
    );
  return (
    <>
      {shown.map((g) => (
        <Card>
          <CardHeader title={`${t(g.title)} · ${groups[g.key].length}`} />
          <ul class="divide-y divide-line">
            {groups[g.key].map((item) => (
              <Row item={item} today={today} back={back} />
            ))}
          </ul>
        </Card>
      ))}
    </>
  );
};

const WeekGrid: FC<{ week: WeekDay[]; today: string; back: string; filters: FollowUpFilters }> = ({ week, today, back, filters }) => (
  <Card>
    <div class="flex flex-wrap items-center gap-2">
      <Button href={followUpsHref(filters, { week: filters.week - 1 })} variant="secondary" size="sm">
        {t('followups.prevWeek')}
      </Button>
      <span class="text-label text-ink">{t('followups.weekOf', { from: dayLabel(week[0]!.day), to: dayLabel(week[6]!.day) })}</span>
      <Button href={followUpsHref(filters, { week: filters.week + 1 })} variant="secondary" size="sm">
        {t('followups.nextWeek')}
      </Button>
      {filters.week !== 0 && (
        <a href={followUpsHref(filters, { week: 0 })} class="text-meta text-accent hover:underline">
          {t('followups.thisWeek')}
        </a>
      )}
    </div>
    <ol class="mt-3 divide-y divide-line">
      {week.map((d) => (
        <li class="py-2" data-day={d.day}>
          <div class={`text-label ${d.day === today ? 'text-accent' : 'text-ink'}`}>
            {dayLabel(d.day)}
            {d.day === today && ` · ${t('followups.todayMark')}`}
          </div>
          {d.items.length === 0 ? (
            <div class="text-meta text-ink-muted">{t('followups.dayEmpty')}</div>
          ) : (
            <ul class="divide-y divide-line">
              {d.items.map((item) => (
                <Row item={item} today={today} back={back} />
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  </Card>
);

/** An offer, never a task until the person presses Add; a draft is a skeleton on the contact's page, never sent. */
const Suggestions: FC<{ suggestions: Suggestion[]; today: string; back: string }> = ({ suggestions, today, back }) => (
  <Card>
    <CardHeader title={t('followups.suggestions')} info={t('followups.suggestionsInfo', { days: QUIET_DAYS })} />
    <ul class="divide-y divide-line">
      {suggestions.map((s) => {
        const title = s.kind === 'job' ? t('followups.suggest.jobTitle', { title: s.title, company: s.company }) : t('followups.suggest.contactTitle', { name: s.name });
        return (
          <li class="flex flex-wrap items-center justify-between gap-2 py-2" data-suggestion={s.kind}>
            <div class="min-w-0 text-sm">
              <div class="break-words text-ink" translate="no">
                {s.kind === 'job' ? (
                  <a href={`/jobs/${s.jobId}`} class="hover:text-accent">{`${s.title} · ${s.company}`}</a>
                ) : (
                  <a href={`/contacts/${s.contactId}`} class="hover:text-accent">{s.name}</a>
                )}
              </div>
              <div class="text-meta text-ink-muted">
                {s.kind === 'job' ? t('followups.suggest.jobWhy', { day: dayLabel(s.quietSince) }) : t('followups.suggest.contactWhy', { day: dayLabel(s.sentOn) })}
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-1">
              <ActionForm
                action="/tasks"
                hidden={{
                  back,
                  title,
                  dueOn: addDays(today, 1),
                  priority: 'normal',
                  ...(s.kind === 'job' ? { jobId: s.jobId } : { contactId: s.contactId, ...(s.jobId !== null ? { jobId: s.jobId } : {}) }),
                }}
              >
                <Button size="sm" variant="secondary">
                  {t('followups.suggest.add')}
                </Button>
              </ActionForm>
              {s.kind === 'contact' && (
                <ActionForm action={`/contacts/${s.contactId}/drafts`} hidden={{ purpose: 'follow_up', ...(s.jobId !== null ? { jobId: s.jobId } : {}) }}>
                  <Button size="sm" variant="ghost">
                    {t('followups.suggest.draft')}
                  </Button>
                </ActionForm>
              )}
            </div>
          </li>
        );
      })}
    </ul>
    <Hint>{t('followups.suggestionsHint')}</Hint>
  </Card>
);

const AddForm: FC<{ today: string; back: string; jobs: { id: number; title: string }[]; contacts: { id: number; name: string }[] }> = ({ today, back, jobs, contacts }) => (
  <Card>
    <CardHeader title={t('followups.add')} />
    <form method="post" action="/tasks" class="flex flex-wrap items-end gap-2">
      <input type="hidden" name="back" value={back} />
      <Field label={t('today.whatToDo')} class="min-w-0 flex-1">
        <Input type="text" name="title" required maxlength={200} placeholder={t('today.whatToDoExample')} />
      </Field>
      <Field label={t('today.by')}>
        <Input type="date" name="dueOn" required value={addDays(today, 1)} />
      </Field>
      <Field label={t('followups.priority')}>
        <PrioritySelect value="normal" />
      </Field>
      <Field label={t('followups.job')}>
        <Select name="jobId">
          <option value="">{t('followups.noLink')}</option>
          {jobs.map((j) => (
            <option value={String(j.id)} translate="no">
              {j.title}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('followups.contact')}>
        <Select name="contactId">
          <option value="">{t('followups.noLink')}</option>
          {contacts.map((c) => (
            <option value={String(c.id)} translate="no">
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Button variant="secondary">{t('today.add')}</Button>
    </form>
  </Card>
);

const FilterForm: FC<{ filters: FollowUpFilters }> = ({ filters }) => (
  <Card>
    <form method="get" action="/follow-ups" class="flex flex-wrap items-end gap-2">
      <input type="hidden" name="view" value={filters.view} />
      <Field label={t('followups.filter.status')}>
        <Select name="status">
          {(['open', 'done', 'all'] as const).map((v) => (
            <option value={v} selected={filters.status === v}>
              {t(`followups.status.${v}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('followups.priority')}>
        <Select name="priority">
          <option value="all" selected={filters.priority === 'all'}>
            {t('followups.any')}
          </option>
          {PRIORITIES.map((p) => (
            <option value={p} selected={filters.priority === p}>
              {t(`followups.priority.${p}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('followups.filter.link')}>
        <Select name="link">
          {(['all', 'job', 'contact', 'none'] as const).map((v) => (
            <option value={v} selected={filters.link === v}>
              {t(`followups.link.${v}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t('followups.filter.q')} class="min-w-0 flex-1">
        <Input type="search" name="q" value={filters.q} maxlength={100} />
      </Field>
      <Button variant="secondary">{t('followups.filter.apply')}</Button>
    </form>
  </Card>
);

/** ADR 1033: the follow-up planner. Local tasks only; nothing on this page sends a message or books a calendar event. */
export const FollowUpsPage: FC<{
  filters: FollowUpFilters;
  today: string;
  total: number;
  groups: FollowUpGroups;
  week: WeekDay[] | null;
  suggestions: Suggestion[];
  jobs: { id: number; title: string }[];
  contacts: { id: number; name: string }[];
  flash: FlashMessage | null;
}> = ({ filters, today, total, groups, week, suggestions, jobs, contacts, flash }) => {
  const back = followUpsHref(filters);
  return (
    <Layout title={t('followups.title')} active="followUps">
      <PageHeader
        title={t('followups.title')}
        meta={t('followups.count', { n: total })}
        actions={
          <div class="flex gap-1">
            <Button href={followUpsHref(filters, { view: 'list', week: 0 })} variant={filters.view === 'list' ? 'primary' : 'secondary'} size="sm">
              {t('followups.view.list')}
            </Button>
            <Button href={followUpsHref(filters, { view: 'week' })} variant={filters.view === 'week' ? 'primary' : 'secondary'} size="sm">
              {t('followups.view.week')}
            </Button>
          </div>
        }
      >
        {t('followups.intro')}
      </PageHeader>
      <Flash flash={flash} />
      <Notice tone="ok">{t('followups.safety')}</Notice>
      <div class="mt-4 space-y-4">
        {suggestions.length > 0 && <Suggestions suggestions={suggestions} today={today} back={back} />}
        <FilterForm filters={filters} />
        {week ? <WeekGrid week={week} today={today} back={back} filters={filters} /> : <ListView groups={groups} today={today} back={back} />}
        <AddForm today={today} back={back} jobs={jobs} contacts={contacts} />
      </div>
    </Layout>
  );
};
