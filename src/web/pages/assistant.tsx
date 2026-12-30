/** @jsxImportSource hono/jsx */
import type { Child, FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, Hint, Notice, PageHeader, Textarea } from '../ui';
import { t } from '../../i18n/t';
import { formatDateTime, formatList } from '../../i18n/format';
import { formatDate, statusLabel } from '../format';
import { workplaceName } from '../../i18n/places';
import { formatSalaryRange } from '../../currency';
import { displayZoneLabel } from '../display-zone';
import { eventText, eventWhen, label } from '../casefile-view';
import { jobSources, safeSourceHref, type Source } from '../../assistant/answer';
import type { Body, JobAnswer, OptionsAnswer, Reply, SavedAnswer, Understood } from '../assistant-run';
import type { ConversationContext, WaitingView } from '../../assistant/answer';
import type { JobRow, RoundRow, TaskRow } from '../../assistant/tools';
import type { WorkplaceCode } from '../../location';
import type { JobStatus } from '../../generated/prisma/client';
import type { MessageKey } from '../../i18n/catalog';

/*
 * The assistant's page (ADR 1084): a question box, the conversation, and
 * each answer with what it understood, the stored facts apart from what was
 * worked out, and links to the records it came from. A browser that runs the
 * script keeps the conversation in this tab (public/assistant.mjs); one that
 * runs none shows the last exchange, and the form carries the context.
 */

const EXAMPLES: MessageKey[] = [
  'assistant.example.call',
  'assistant.example.timeline',
  'assistant.example.prep',
  'assistant.example.upcoming',
  'assistant.example.waiting',
  'assistant.example.followUps',
  'assistant.example.saved',
  'assistant.example.period',
];

/** A day the calendar or the zone gave, as the reader's language writes it. */
function dayWords(day: string): string {
  return formatDateTime(new Date(`${day}T00:00:00Z`), { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
}

const Data: FC<{ children: Child }> = ({ children }) => <bdi translate="no">{children}</bdi>;

const Kind: FC<{ computed?: boolean }> = ({ computed }) => (
  <Badge tone={computed ? 'info' : 'neutral'} size="sm">
    {t(computed ? 'assistant.computed' : 'assistant.stored')}
  </Badge>
);

const Fact: FC<{ name: string; computed?: boolean; children: Child }> = ({ name, computed, children }) => (
  <div class="py-1.5">
    <dt class="flex items-center gap-2 text-label text-ink-muted">
      {name} <Kind computed={computed} />
    </dt>
    <dd class="mt-0.5 break-words text-sm text-ink">{children}</dd>
  </div>
);

const Missing: FC<{ children: Child }> = ({ children }) => <span class="text-ink-muted">{children}</span>;

const UnderstoodLine: FC<{ understood: Understood; via: JobAnswer['via'] | null }> = ({ understood, via }) => {
  const lines: Child[] = [];
  for (const m of understood.companies.slice(0, 3)) {
    const key = `assistant.understood.company.${m.how}` as MessageKey;
    lines.push(
      <li>
        {t(key, { name: m.name, word: m.word })}
      </li>,
    );
  }
  if (understood.period) lines.push(<li>{t('assistant.understood.period', { from: dayWords(understood.period.from), to: dayWords(understood.period.to) })}</li>);
  if (via === 'context') lines.push(<li>{t('assistant.understood.context')}</li>);
  if (via === 'pick') lines.push(<li>{t('assistant.understood.pick')}</li>);
  if (via === 'page') lines.push(<li>{t('assistant.understood.page')}</li>);
  if (lines.length === 0) return null;
  return (
    <div class="mb-3 rounded-md bg-surface-raised px-3 py-2 text-note text-ink-muted" data-assistant-understood>
      <div class="font-medium">{t('assistant.understoodLabel')}</div>
      <ul class="list-disc ps-5">{lines}</ul>
    </div>
  );
};

const JobHeading: FC<{ id: number; title: string; company: string }> = ({ id, title, company }) => (
  <h3 class="text-entity text-ink">
    <Data>{title}</Data>{" · "}<Data>{company}</Data>
    {' '}
    <a href={`/jobs/${id}`} class="text-note text-accent hover:underline">
      {t('assistant.openJob')}
    </a>
  </h3>
);

function stepIsStored(text: { title: string | null; href: string }): boolean {
  return text.title !== null || text.href === '/offers';
}

const StatusFacts: FC<{ a: JobAnswer }> = ({ a }) => {
  const { view } = a;
  const stored = view.steps.filter(stepIsStored);
  const suggested = view.steps.filter((s) => !stepIsStored(s));
  const last = view.file.input.interactions[0];
  return (
    <dl class="divide-y divide-line">
      <Fact name={t('assistant.fact.status')}>{view.statusText}</Fact>
      <Fact name={t('assistant.fact.stage')}>{view.stageText ? <Data>{view.stageText}</Data> : <Missing>{t('assistant.fact.noStage')}</Missing>}</Fact>
      <Fact name={t('assistant.fact.applied')}>{a.appliedDay ? dayWords(a.appliedDay) : <Missing>{t('assistant.fact.noApplied')}</Missing>}</Fact>
      <Fact name={t('assistant.fact.next')}>
        {stored.length === 0 ? (
          <Missing>{t('assistant.fact.noNext')}</Missing>
        ) : (
          <ul class="list-disc ps-5">
            {stored.map((s) => (
              <li>
                {s.text}
                {s.title && (
                  <>
                    {': '}
                    <a href={s.href} class="text-accent hover:underline">
                      <Data>{s.title}</Data>
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Fact>
      {suggested.length > 0 && (
        <Fact name={t('assistant.fact.suggested')} computed>
          <ul class="list-disc ps-5">
            {suggested.map((s) => (
              <li>
                <a href={s.href} class="text-accent hover:underline">
                  {s.text}
                </a>
              </li>
            ))}
          </ul>
        </Fact>
      )}
      {a.recruiterContact && a.recruiterContact.trim() && (
        <Fact name={t('assistant.fact.recruiter')}>
          <Data>{a.recruiterContact}</Data>
        </Fact>
      )}
      <Fact name={t('assistant.fact.lastTalk')}>
        {last ? (
          <>
            <a href={`/contacts/${last.contactId}`} class="text-accent hover:underline">
              <Data>{last.contactName}</Data>
            </a>
            {' · '}
            {label('contacts.channel', last.channel)}, {label('contacts.direction', last.direction)} · {dayWords(last.at)}
            {last.summary.trim() && (
              <p class="mt-1 whitespace-pre-line text-note text-ink-muted">
                <Data>{last.summary.slice(0, 400)}</Data>
              </p>
            )}
          </>
        ) : (
          <Missing>{t('assistant.fact.noTalk')}</Missing>
        )}
      </Fact>
      <Fact name={t('assistant.fact.people')}>
        {a.people.length === 0 ? (
          <Missing>{t('assistant.fact.noPeople')}</Missing>
        ) : (
          <ul class="list-disc ps-5">
            {a.people.slice(0, 6).map((p) => (
              <li>
                <a href={`/contacts/${p.id}`} class="text-accent hover:underline">
                  <Data>{p.name}</Data>
                </a>
                {p.title && (
                  <>
                    {', '}
                    <Data>{p.title}</Data>
                  </>
                )}{' '}
                ({label('contacts.kind', p.kind)})
              </li>
            ))}
          </ul>
        )}
      </Fact>
    </dl>
  );
};

const TimelineFacts: FC<{ a: JobAnswer }> = ({ a }) => {
  const appliedAt = a.view.file.job.appliedAt;
  const after = appliedAt ? a.view.events.filter((e) => e.at.getTime() > appliedAt.getTime() && e.kind !== 'applied').length : null;
  return (
    <dl class="divide-y divide-line">
      <Fact name={t('assistant.timeline.applied')}>{a.appliedDay ? dayWords(a.appliedDay) : <Missing>{t('assistant.fact.noApplied')}</Missing>}</Fact>
      <Fact name={t('assistant.timeline.found')}>{dayWords(a.foundDay)}</Fact>
      <Fact name={t('assistant.timeline.status')}>
        {a.statusEvents.length === 0 ? (
          <Missing>{t('assistant.timeline.noStatus')}</Missing>
        ) : (
          <ul class="list-disc ps-5">
            {a.statusEvents.map((e) => (
              <li>
                {t('assistant.timeline.statusLine', { from: statusLabel(e.from as JobStatus), to: statusLabel(e.to as JobStatus) })} · {formatDate(e.at)} · {t(e.manual ? 'assistant.timeline.byYou' : 'assistant.timeline.auto')}
              </li>
            ))}
          </ul>
        )}
      </Fact>
      {after !== null && (
        <Fact name={t('assistant.timeline.since')} computed>
          {after === 0 ? t('assistant.timeline.nothingSince') : t('assistant.timeline.sinceApplied', { n: after })}
        </Fact>
      )}
      <Fact name={t('assistant.timeline.events')}>
        <ul class="list-disc ps-5">
          {a.view.events.slice(0, 15).map((e) => (
            <li>
              {eventWhen(e)} · {eventText(e, a.stageName)}
            </li>
          ))}
        </ul>
      </Fact>
    </dl>
  );
};

const PrepFacts: FC<{ a: JobAnswer }> = ({ a }) => {
  const rounds = a.view.file.rounds;
  const openTasks = a.view.file.input.tasks.filter((x) => x.doneAt === null);
  return (
    <dl class="divide-y divide-line">
      <Fact name={t('assistant.prep.requirements')}>
        {a.requirements.length === 0 ? (
          <Missing>{t('assistant.prep.noRequirements')}</Missing>
        ) : (
          <>
            <Hint>{t('assistant.prep.requirementsNote')}</Hint>
            <ul class="mt-1 list-disc ps-5" data-assistant-quoted>
              {a.requirements.map((line) => (
                <li>
                  <Data>{line}</Data>
                </li>
              ))}
            </ul>
          </>
        )}
      </Fact>
      <Fact name={t('assistant.prep.notes')}>
        {a.notes && a.notes.trim() ? (
          <p class="whitespace-pre-line">
            <Data>{a.notes.slice(0, 2000)}</Data>
          </p>
        ) : (
          <Missing>{t('assistant.prep.noNotes')}</Missing>
        )}
      </Fact>
      <Fact name={t('assistant.prep.rounds')}>
        {rounds.length === 0 ? (
          <Missing>{t('assistant.prep.noRounds')}</Missing>
        ) : (
          <ul class="space-y-2">
            {rounds.map((r) => (
              <li>
                <a href={`/interviews/${r.id}`} class="text-accent hover:underline">
                  <Data>{r.name}</Data>
                </a>
                {' · '}
                {r.scheduledAt ? formatDate(r.scheduledAt) : t('assistant.prep.unscheduled')} · {label('interviews.outcome', r.outcome)}
                <div class="mt-0.5 text-note">
                  <span class="text-ink-muted">{t('assistant.prep.roundPrep')}: </span>
                  {r.prep && r.prep.trim() ? <Data>{r.prep.slice(0, 1500)}</Data> : <Missing>{t('assistant.prep.noRoundPrep')}</Missing>}
                </div>
                {r.questionsAsked && r.questionsAsked.trim() && (
                  <div class="mt-0.5 whitespace-pre-line text-note">
                    <span class="text-ink-muted">{t('assistant.prep.roundQuestions')}: </span>
                    <Data>{r.questionsAsked.slice(0, 1500)}</Data>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Fact>
      {openTasks.length > 0 && (
        <Fact name={t('assistant.prep.tasks')}>
          <ul class="list-disc ps-5">
            {openTasks.map((x) => (
              <li>
                <Data>{x.title}</Data> · {dayWords(x.dueOn)}
              </li>
            ))}
          </ul>
        </Fact>
      )}
    </dl>
  );
};

const JobBody: FC<{ a: JobAnswer }> = ({ a }) => (
  <div data-assistant-job={a.view.file.job.id}>
    <JobHeading id={a.view.file.job.id} title={a.view.file.job.title} company={a.view.company} />
    {a.intent === 'status' && <StatusFacts a={a} />}
    {a.intent === 'timeline' && <TimelineFacts a={a} />}
    {a.intent === 'prep' && <PrepFacts a={a} />}
    {a.siblings.length > 0 && (
      <div class="mt-2 text-note text-ink-muted">
        {t('assistant.fact.siblings', { n: a.siblings.length })}{' '}
        {a.siblings.slice(0, 4).map((j, i) => (
          <>
            {i > 0 && ', '}
            <a href={`/jobs/${j.id}`} class="text-accent hover:underline">
              <Data>{j.title}</Data>
            </a>
          </>
        ))}
      </div>
    )}
  </div>
);

function optionStatus(j: JobRow): string {
  return j.engaged ? statusLabel(j.status as JobStatus) : t('assistant.notAnApplication');
}

const ACTIVITY_KEY = {
  interaction: 'assistant.activity.interaction',
  applied: 'assistant.activity.applied',
  stage: 'assistant.activity.stage',
  interview: 'assistant.activity.interview',
  task: 'assistant.activity.task',
  status: 'assistant.activity.status',
} as const;

const OptionsBody: FC<{ o: OptionsAnswer; understood: Understood; question: string; context: ConversationContext }> = ({ o, understood, question, context }) => {
  const companies = formatList([...new Set(understood.companies.map((m) => m.name))]);
  return (
    <div>
      <p class="text-sm text-ink">
        {o.reason === 'several' ? t('assistant.options.several', { companies }) : o.reason === 'onlyFound' ? t('assistant.options.onlyFound', { companies }) : t('assistant.options.period')}
      </p>
      <ol class="mt-2 space-y-2 ps-0" data-assistant-options>
        {o.jobs.map((j, i) => (
          <li class="rounded-md border border-line px-3 py-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="min-w-0">
                <span class="text-ink-muted">{i + 1}. </span>
                <a href={`/jobs/${j.id}`} class="text-accent hover:underline">
                  <Data>{j.title}</Data>
                </a>
                {' · '}
                <Data>{j.company}</Data>
                <div class="text-note text-ink-muted">
                  {optionStatus(j)}
                  {j.appliedAt && ` · ${t('assistant.fact.applied')} ${formatDate(j.appliedAt)}`}
                  {j.activity && j.activity.length > 0 && (
                    <>
                      {' · '}
                      {j.activity.slice(0, 3).map((x, k) => (
                        <>
                          {k > 0 && '; '}
                          {dayWords(x.day)} {t(ACTIVITY_KEY[x.kind], { name: x.detail ?? '' })}
                        </>
                      ))}
                    </>
                  )}
                </div>
              </div>
              <form method="post" action="/assistant" data-assistant-form>
                <input type="hidden" name="question" value={String(i + 1)} />
                <input type="hidden" name="context" value={JSON.stringify(context)} />
                <Button size="sm" variant="secondary" aria-label={t('assistant.options.pickNamed', { title: j.title })}>
                  {t('assistant.options.pick')}
                </Button>
              </form>
            </div>
          </li>
        ))}
      </ol>
      {o.more > 0 && <p class="mt-1 text-note text-ink-muted">{t('assistant.options.more', { n: o.more })}</p>}
      <Hint class="mt-1">{t('assistant.options.hint')}</Hint>
      {/* The question is kept so a pick answers it, not a new one. */}
      <span hidden data-assistant-question={question} />
    </div>
  );
};

const WaitingBody: FC<{ v: WaitingView }> = ({ v }) => (
  <div>
    <Hint>{t('assistant.waiting.rule', { n: v.days })}</Hint>
    {!v.stated && <Hint>{t('assistant.waiting.defaultDays')}</Hint>}
    {v.waiting.length === 0 ? (
      <p class="mt-2 text-sm text-ink">{t('assistant.waiting.none')}</p>
    ) : (
      <ul class="mt-2 space-y-1.5">
        {v.waiting.map((w) => (
          <li class="text-sm">
            <a href={`/jobs/${w.row.id}`} class="text-accent hover:underline">
              <Data>{w.row.title}</Data>
            </a>
            {' · '}
            <Data>{w.row.company}</Data>
            <div class="text-note text-ink-muted">
              {t('assistant.waiting.line', { n: w.days, what: t(`assistant.waiting.since.${w.sinceWhat}`), day: dayWords(w.since) })} <Kind computed />
            </div>
          </li>
        ))}
      </ul>
    )}
    {v.undated.length > 0 && (
      <div class="mt-3">
        <p class="text-note text-ink">{t('assistant.waiting.undated')}</p>
        <ul class="list-disc ps-5 text-note">
          {v.undated.map((r) => (
            <li>
              <a href={`/jobs/${r.id}`} class="text-accent hover:underline">
                <Data>{r.title}</Data>
              </a>
              {' · '}
              <Data>{r.company}</Data>
              {r.markedAppliedAt && ` · ${t('assistant.waiting.markedOn', { day: formatDate(r.markedAppliedAt) })}`}
            </li>
          ))}
        </ul>
      </div>
    )}
    {v.recent > 0 && <p class="mt-2 text-note text-ink-muted">{t('assistant.waiting.recent', { n: v.recent })}</p>}
  </div>
);

/** One job in a list: its title, company, status, and what the list is about (an arrangement, a salary as written). */
const JobLine: FC<{ j: JobRow; index: number; context: ConversationContext; showPick: boolean; extra?: Child }> = ({ j, index, context, showPick, extra }) => (
  <li class="rounded-md border border-line px-3 py-2">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <span class="text-ink-muted">{index + 1}. </span>
        <a href={`/jobs/${j.id}`} class="text-accent hover:underline">
          <Data>{j.title}</Data>
        </a>
        {' · '}
        <Data>{j.company}</Data>
        <div class="text-note text-ink-muted">
          {statusLabel(j.status as JobStatus)}
          {j.appliedAt && ` · ${t('assistant.fact.applied')} ${formatDate(j.appliedAt)}`}
          {extra}
        </div>
      </div>
      {showPick && (
        <form method="post" action="/assistant" data-assistant-form>
          <input type="hidden" name="question" value={String(index + 1)} />
          <input type="hidden" name="context" value={JSON.stringify(context)} />
          <Button size="sm" variant="secondary" aria-label={t('assistant.options.pickNamed', { title: j.title })}>
            {t('assistant.options.pick')}
          </Button>
        </form>
      )}
    </div>
  </li>
);

function salaryText(j: JobRow): string {
  return j.salary.min === null && j.salary.max === null ? t('assistant.saved.noSalary') : formatSalaryRange(j.salary.min, j.salary.max, j.salary.currency, j.salary.period);
}

const SavedBody: FC<{ a: SavedAnswer; context: ConversationContext }> = ({ a, context }) => (
  <div>
    <p class="text-sm text-ink">{t('assistant.saved.title')}</p>
    {a.workplace && <Hint>{t('assistant.saved.workplace', { workplace: workplaceName(a.workplace as WorkplaceCode) })}</Hint>}
    {a.salary === 'listed' && <Hint>{t('assistant.saved.salaryListed')}</Hint>}
    {a.salary === 'threshold' && <Hint>{t('assistant.saved.salaryThreshold')}</Hint>}
    {a.jobs.length === 0 ? (
      <p class="mt-2 text-sm text-ink">{t('assistant.saved.none')}</p>
    ) : (
      <ol class="mt-2 space-y-2 ps-0" data-assistant-options>
        {a.jobs.map((j, i) => (
          <JobLine
            j={j}
            index={i}
            context={context}
            showPick={i < context.options.length}
            extra={
              <>
                {' · '}
                {workplaceName(j.workplace as WorkplaceCode)}
                {' · '}
                <Data>{salaryText(j)}</Data>
              </>
            }
          />
        ))}
      </ol>
    )}
    {a.more > 0 && <p class="mt-1 text-note text-ink-muted">{t('assistant.options.more', { n: a.more })}</p>}
    {a.unknownWorkplace > 0 && <p class="mt-1 text-note text-ink-muted">{t('assistant.saved.unknownWorkplace', { n: a.unknownWorkplace })}</p>}
  </div>
);

const CompanyJobsBody: FC<{ jobs: JobRow[]; more: number; understood: Understood; context: ConversationContext }> = ({ jobs, more, understood, context }) => (
  <div>
    <p class="text-sm text-ink">{t('assistant.list.company', { companies: formatList([...new Set(understood.companies.map((m) => m.name))]) })}</p>
    <ol class="mt-2 space-y-2 ps-0" data-assistant-options>
      {jobs.map((j, i) => (
        <JobLine j={j} index={i} context={context} showPick={i < context.options.length} extra={j.pipelineStage ? <> · <Data>{j.pipelineStage}</Data></> : null} />
      ))}
    </ol>
    {more > 0 && <p class="mt-1 text-note text-ink-muted">{t('assistant.options.more', { n: more })}</p>}
    <Hint class="mt-1">{t('assistant.options.hint')}</Hint>
  </div>
);

const RoundLine: FC<{ r: RoundRow }> = ({ r }) => (
  <li class="rounded-md border border-line px-3 py-2 text-sm">
    <div>
      {r.scheduledAt && <span class="font-medium">{formatDate(r.scheduledAt)} · </span>}
      <a href={`/interviews/${r.id}`} class="text-accent hover:underline">
        <Data>{r.name}</Data>
      </a>
      {' · '}
      <a href={`/jobs/${r.jobId}`} class="text-accent hover:underline">
        <Data>{r.jobTitle}</Data>
      </a>
      {' · '}
      <Data>{r.company}</Data>
    </div>
    {r.interviewers && r.interviewers.trim() && (
      <div class="text-note text-ink-muted">
        {t('assistant.upcoming.with')}: <Data>{r.interviewers}</Data>
      </div>
    )}
    <div class="text-note">
      <span class="text-ink-muted">{t('assistant.upcoming.prep')}: </span>
      {r.prep && r.prep.trim() ? <Data>{r.prep.slice(0, 400)}</Data> : <Missing>{t('assistant.upcoming.noPrep')}</Missing>}
    </div>
  </li>
);

const UpcomingBody: FC<{ items: RoundRow[]; undated: RoundRow[]; scope: 'all' | 'companies' | 'job' }> = ({ items, undated, scope }) => (
  <div>
    <p class="text-sm text-ink">{t(scope === 'all' ? 'assistant.upcoming.title.all' : 'assistant.upcoming.title.scoped')}</p>
    {items.length === 0 ? <p class="mt-2 text-sm text-ink">{t('assistant.upcoming.none')}</p> : <ul class="mt-2 space-y-2">{items.map((r) => <RoundLine r={r} />)}</ul>}
    {undated.length > 0 && (
      <div class="mt-3">
        <p class="text-note text-ink">{t('assistant.upcoming.undated')}</p>
        <ul class="mt-1 space-y-2">{undated.slice(0, 6).map((r) => <RoundLine r={r} />)}</ul>
      </div>
    )}
    <Hint class="mt-1">{t('assistant.dateZone', { zone: displayZoneLabel() })}</Hint>
  </div>
);

const TasksBody: FC<{ items: TaskRow[]; today: string }> = ({ items, today }) => (
  <div>
    <p class="text-sm text-ink">{t('assistant.tasks.title')}</p>
    {items.length === 0 ? (
      <p class="mt-2 text-sm text-ink">{t('assistant.tasks.none')}</p>
    ) : (
      <ul class="mt-2 space-y-1.5">
        {items.map((x) => (
          <li class="text-sm">
            <Data>{x.title}</Data>
            {x.jobId !== null && x.jobTitle && (
              <>
                {' · '}
                <a href={`/jobs/${x.jobId}`} class="text-accent hover:underline">
                  <Data>{x.jobTitle}</Data>
                </a>
                {x.company && (
                  <>
                    {' · '}
                    <Data>{x.company}</Data>
                  </>
                )}
              </>
            )}
            {x.contactId !== null && x.contactName && (
              <>
                {' · '}
                <a href={`/contacts/${x.contactId}`} class="text-accent hover:underline">
                  <Data>{x.contactName}</Data>
                </a>
              </>
            )}
            <div class={`text-note ${x.dueOn < today ? 'text-danger' : 'text-ink-muted'}`}>
              {x.dueOn < today ? t('assistant.tasks.overdue', { day: dayWords(x.dueOn) }) : x.dueOn === today ? t('assistant.tasks.today') : t('assistant.tasks.due', { day: dayWords(x.dueOn) })}
            </div>
          </li>
        ))}
      </ul>
    )}
    <Hint class="mt-2">{t('assistant.tasks.waitingHint')}</Hint>
  </div>
);

const RefusedBody: FC<{ jobId: number | null }> = ({ jobId }) => (
  <div>
    <p class="text-sm text-ink">{t('assistant.refused')}</p>
    <ul class="mt-1 list-disc ps-5 text-sm">
      {jobId !== null && (
        <li>
          <a href={`/jobs/${jobId}`} class="text-accent hover:underline">
            {t('assistant.refused.job')}
          </a>
        </li>
      )}
      <li>
        <a href="/contacts" class="text-accent hover:underline">
          {t('assistant.refused.contacts')}
        </a>
      </li>
      <li>
        <a href="/applications" class="text-accent hover:underline">
          {t('assistant.refused.board')}
        </a>
      </li>
    </ul>
  </div>
);

function sourcesOf(body: Body): Source[] {
  switch (body.kind) {
    case 'job': {
      const job = body.view.file.job;
      const out = jobSources(job.id, job.title);
      for (const r of body.intent === 'prep' ? body.view.file.rounds : []) out.push({ kind: 'interview', href: `/interviews/${r.id}`, label: r.name });
      const last = body.view.file.input.interactions[0];
      if (body.intent === 'status' && last) out.push({ kind: 'contact', href: `/contacts/${last.contactId}`, label: last.contactName });
      return out;
    }
    case 'options':
      return body.jobs.map((j) => ({ kind: 'job', href: `/jobs/${j.id}`, label: j.title }));
    case 'waiting':
      return [{ kind: 'applications', href: '/applications', label: null }];
    case 'saved':
    case 'companyJobs':
      return body.jobs.map((j) => ({ kind: 'job', href: `/jobs/${j.id}`, label: j.title }));
    case 'upcoming':
      return [...body.items, ...body.undated].slice(0, 8).map((r) => ({ kind: 'interview', href: `/interviews/${r.id}`, label: r.name }));
    case 'tasks':
      return [{ kind: 'followUps', href: '/follow-ups', label: null }];
    default:
      return [];
  }
}

const SOURCE_LABEL = {
  job: 'assistant.source.job',
  casefile: 'assistant.source.casefile',
  contact: 'assistant.source.contact',
  interview: 'assistant.source.interview',
  applications: 'assistant.source.applications',
  followUps: 'assistant.source.followUps',
  jobs: 'assistant.source.jobs',
  board: 'assistant.source.board',
} as const;

const Sources: FC<{ body: Body }> = ({ body }) => {
  const sources = sourcesOf(body).filter((s) => safeSourceHref(s.href));
  if (sources.length === 0) return null;
  return (
    <div class="mt-3 border-t border-line pt-2" data-assistant-sources>
      <div class="text-label text-ink-muted">{t('assistant.sources')}</div>
      <ul class="flex flex-wrap gap-x-3 gap-y-1 text-note">
        {sources.map((s) => (
          <li>
            <a href={s.href} class="text-accent hover:underline">
              {t(SOURCE_LABEL[s.kind])}
              {s.label && (
                <>
                  {': '}
                  <Data>{s.label}</Data>
                </>
              )}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
};

const How: FC<{ reply: Reply }> = ({ reply }) => (
  <details class="mt-2 text-note text-ink-muted">
    <summary class="cursor-pointer">{t('assistant.how')}</summary>
    <p>{t('assistant.how.body')}</p>
    <p>{t('assistant.dateZone', { zone: displayZoneLabel() })}</p>
    <ul class="list-disc ps-5">
      {reply.trace.map((c) => (
        <li>
          <code translate="no">{c.tool}</code> {t('assistant.how.rows', { n: c.rows })}
        </li>
      ))}
    </ul>
  </details>
);

const BodyView: FC<{ reply: Reply }> = ({ reply }) => {
  const { body } = reply;
  switch (body.kind) {
    case 'job':
      return <JobBody a={body} />;
    case 'options':
      return <OptionsBody o={body} understood={reply.understood} question={reply.question} context={reply.context} />;
    case 'waiting':
      return <WaitingBody v={body.view} />;
    case 'periodEmpty':
      return <p class="text-sm text-ink">{t('assistant.periodEmpty')}</p>;
    case 'noCompany':
      return (
        <p class="text-sm text-ink">
          {t(body.sector ? 'assistant.noCompany.sector' : 'assistant.noCompany')}{' '}
          <a href="/jobs" class="text-accent hover:underline">
            {t('assistant.noCompany.searchJobs')}
          </a>
        </p>
      );
    case 'onlyDismissed':
      return (
        <p class="text-sm text-ink">
          {t('assistant.onlyDismissed', { company: body.company, n: body.count })}{' '}
          <a href={`/jobs?status=DISMISSED&employer=${encodeURIComponent(body.key)}`} class="text-accent hover:underline">
            {t('assistant.onlyDismissed.open')}
          </a>
        </p>
      );
    case 'saved':
      return <SavedBody a={body} context={reply.context} />;
    case 'companyJobs':
      return <CompanyJobsBody jobs={body.jobs} more={body.more} understood={reply.understood} context={reply.context} />;
    case 'upcoming':
      return <UpcomingBody items={body.items} undated={body.undated} scope={body.scope} />;
    case 'tasks':
      return <TasksBody items={body.items} today={body.today} />;
    case 'refused':
      return <RefusedBody jobId={body.jobId} />;
    case 'unsupported':
      return <p class="text-sm text-ink">{t('assistant.unsupported')}</p>;
    case 'language':
      return <p class="text-sm text-ink">{t('assistant.language', { language: body.language })}</p>;
    case 'gone':
      return <p class="text-sm text-ink">{t('assistant.gone')}</p>;
    case 'unclear':
      return <p class="text-sm text-ink">{t('assistant.unclear')}</p>;
  }
};

/** One exchange: the question as asked, the answer under it. The fragment the script appends. */
export const Exchange: FC<{ reply: Reply }> = ({ reply }) => (
  <article class="space-y-2" data-assistant-exchange aria-label={t('assistant.exchange')}>
    <div class="flex justify-end">
      <p class="max-w-[85%] whitespace-pre-line break-words rounded-lg bg-surface-selected px-3 py-2 text-sm text-ink" dir="auto">
        <span class="sr-only">{t('assistant.you')}: </span>
        <bdi translate="no">{reply.question}</bdi>
      </p>
    </div>
    <div class="rounded-lg border border-line bg-surface px-3 py-3 shadow-sm" role="region" aria-label={t('assistant.renaski')}>
      <UnderstoodLine understood={reply.understood} via={reply.body.kind === 'job' ? reply.body.via : null} />
      <BodyView reply={reply} />
      <Sources body={reply.body} />
      <How reply={reply} />
    </div>
  </article>
);

const AssistantForm: FC<{ context: ConversationContext; pageJob: number | null }> = ({ context, pageJob }) => (
  <form
    method="post"
    action="/assistant"
    class="flex flex-col gap-2"
    data-assistant-form
    data-assistant-main
    data-asking={t('assistant.asking')}
    data-failed={t('assistant.error')}
    data-empty={t('assistant.empty')}
  >
    <label for="assistant-question" class="text-label text-ink">
      {t('assistant.label')}
    </label>
    <Textarea id="assistant-question" name="question" rows={2} maxlength={500} required dir="auto" placeholder={t('assistant.placeholder')} />
    <input type="hidden" name="context" value={JSON.stringify(context)} data-assistant-context />
    {pageJob !== null && <input type="hidden" name="job" value={String(pageJob)} />}
    <div class="flex flex-wrap items-center gap-2">
      <Button>{t('assistant.ask')}</Button>
      <span class="text-note text-ink-muted" role="status" aria-live="polite" data-assistant-status />
    </div>
  </form>
);

export const AssistantPage: FC<{ reply: Reply | null; failed: boolean; empty: boolean; context: ConversationContext; pageJob: number | null }> = ({ reply, failed, empty, context, pageJob }) => (
  <Layout title={t('assistant.title')} active="assistant">
    <PageHeader title={t('assistant.title')} actions={<Button href="/assistant" variant="ghost" size="sm" data-assistant-clear>{t('assistant.clear')}</Button>}>
      {t('assistant.intro')}
    </PageHeader>
    <div class="mx-auto flex max-w-3xl flex-col gap-4">
      <Notice tone="ok">
        {t('assistant.privacy')} {t('assistant.scope')}
      </Notice>
      <section aria-label={t('assistant.conversation')} class="flex flex-col gap-4" data-assistant-log aria-live="polite">
        {reply && <Exchange reply={reply} />}
      </section>
      {failed && (
        <Notice tone="danger" role="alert">
          {t('assistant.error')}
        </Notice>
      )}
      {empty && (
        <Notice tone="warn" role="alert">
          {t('assistant.empty')}
        </Notice>
      )}
      <Card>
        <AssistantForm context={context} pageJob={pageJob} />
        <Hint class="mt-2">{t('assistant.clearHint')}</Hint>
      </Card>
      <Card>
        <CardHeader title={t('assistant.examples')} />
        <ul class="flex flex-col gap-1.5">
          {EXAMPLES.map((key) => (
            <li>
              <form method="post" action="/assistant" data-assistant-form>
                <input type="hidden" name="question" value={t(key)} />
                <button type="submit" class="text-start text-sm text-accent hover:underline">
                  {t(key)}
                </button>
              </form>
            </li>
          ))}
        </ul>
      </Card>
    </div>
    <script type="module" src="/static/assistant.mjs" />
  </Layout>
);
