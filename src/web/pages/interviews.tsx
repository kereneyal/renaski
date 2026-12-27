/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { InterviewRound, Offer } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { Badge, Button, Card, Checkbox, ConfirmAction, Empty, Field, Flash, Input, Notice, PageHeader, SectionTitle, Select, Table, Td, Textarea, Tr, When, Money } from '../ui';
import type { JobChoice, JobChoiceGroup } from '../interview-job-choices';
import { laneLabel } from '../board-labels';
import type { FlashMessage } from '../flash';
import { formatDate, type Tone } from '../format';
import { formatDateTime, formatNumber } from '../../i18n/format';
import { formatSalaryRange } from '../../currency';
import { OFFER_STATUSES, ROUND_KINDS, ROUND_OUTCOMES, WORK_MODES, utcToWallTime, type ComparedOffer, type RoundOutcome } from '../../interviews/model';
import { PREP_SECTIONS, type PrepSection } from '../../interviews/prep';
import { REVIEW_SECTIONS, type ReviewSection } from '../../interviews/rehearsal';
import type { InterviewPrepRecord, InterviewRehearsalRecord } from '../../interviews/store';
import type { PostInterviewActionCenter } from '../../interviews/post-interview';
import { SALARY_PERIODS } from '../../currency';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { employerKey } from '../../employer';
import { compareOfferToMarket, type CompanyCompSummary } from '../../compensation/model';
import { FeedbackWidget } from './feedback-widget';

/*
 * Interviews, STAR stories and offers on the dashboard (ADR 1016). The
 * person's own notes; nothing on these pages sends anything.
 */

const label = (prefix: string, v: string) => t(`${prefix}.${v}` as MessageKey);
const day = (d: Date) => formatDateTime(d, { dateStyle: 'medium', timeZone: 'UTC' });
const dayValue = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

const OUTCOME_TONE: Record<RoundOutcome, Tone> = { pending: 'info', passed: 'ok', failed: 'danger', withdrawn: 'neutral' };
const outcomeOf = (s: string): RoundOutcome => ((ROUND_OUTCOMES as readonly string[]).includes(s) ? (s as RoundOutcome) : 'pending');
const OutcomeBadge: FC<{ outcome: string }> = ({ outcome }) => <Badge tone={OUTCOME_TONE[outcomeOf(outcome)]}>{label('interviews.outcome', outcomeOf(outcome))}</Badge>;

type JobRef = { id: number; title: string; employer: string | null; company: { name: string; atsType: string } };

const JobOption: FC<{ job: JobChoice; selected?: number | null }> = ({ job, selected }) => (
  <option value={String(job.id)} selected={selected === job.id} translate="no">
    {job.company ? `${job.title} · ${job.company}` : job.title}
  </option>
);

/** The Jobs board's own jobs, by lane (`interview-job-choices.ts`). */
const JobSelect: FC<{ groups: JobChoiceGroup[]; selected?: number | null }> = ({ groups, selected }) => (
  <Select name="jobId" required>
    <option value="">{t('interviews.pickJob')}</option>
    {groups.map((g) =>
      g.lane === null ? (
        g.jobs.map((j) => <JobOption job={j} selected={selected} />)
      ) : (
        <optgroup label={laneLabel(g.lane)}>
          {g.jobs.map((j) => (
            <JobOption job={j} selected={selected} />
          ))}
        </optgroup>
      ),
    )}
  </Select>
);

const KindSelect: FC<{ value?: string }> = ({ value }) => (
  <Select name="kind">
    {ROUND_KINDS.map((k) => (
      <option value={k} selected={value === k}>
        {label('interviews.kind', k)}
      </option>
    ))}
  </Select>
);

export const InterviewsPage: FC<{ rounds: (InterviewRound & { job: JobRef })[]; jobs: JobChoiceGroup[]; preselect: number | null; flash?: FlashMessage | null }> = ({ rounds, jobs, preselect, flash }) => (
  <Layout title={t('interviews.title')} active="interviews">
    <PageHeader title={t('interviews.title')} help="interview-practice">{t('interviews.intro')}</PageHeader>
    <Flash flash={flash} />
    {rounds.length === 0 ? (
      <Empty title={t('interviews.none')}>{t('interviews.noneHint')}</Empty>
    ) : (
      <Card flush class="mb-4">
        <Table columns={[t('interviews.column.when'), t('interviews.column.round'), t('interviews.column.job'), t('interviews.column.outcome')]} caption={t('interviews.title')}>
          {rounds.map((r) => (
            <Tr>
              <Td>{r.scheduledAt ? formatDate(r.scheduledAt) : t('interviews.notScheduled')}</Td>
              <Td>
                <a href={`/interviews/${r.id}`} class="text-ink hover:underline" translate="no" dir="auto">
                  {r.name}
                </a>
                <div class="text-note text-ink-muted">{label('interviews.kind', r.kind)}</div>
              </Td>
              <Td>
                <a href={`/jobs/${r.job.id}`} class="hover:underline" translate="no" dir="auto">
                  {r.job.title}
                </a>
              </Td>
              <Td>
                <OutcomeBadge outcome={r.outcome} />
                <div class="mt-1">
                  <ConfirmAction
                    action={`/interviews/${r.id}/delete`}
                    label={t('interviews.delete')}
                    ariaLabel={t('interviews.deleteRound', { name: r.name })}
                    confirm={t('interviews.deleteConfirm')}
                    variant="ghost"
                    size="sm"
                  />
                </div>
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>
    )}
    <Card>
      <SectionTitle>{t('interviews.add')}</SectionTitle>
      <form method="post" action="/interviews" class="grid gap-3 sm:grid-cols-2">
        <Field label={t('interviews.column.job')} class="sm:col-span-2">
          <JobSelect groups={jobs} selected={preselect} />
        </Field>
        <Field label={t('interviews.field.name')}>
          <Input name="name" required maxlength={300} dir="auto" />
        </Field>
        <Field label={t('interviews.field.kind')}>
          <KindSelect />
        </Field>
        <Field label={t('interviews.field.scheduledAt')}>
          <Input name="scheduledAt" type="datetime-local" />
        </Field>
        <Field label={t('interviews.field.interviewers')}>
          <Input name="interviewers" maxlength={300} dir="auto" />
        </Field>
        <div class="sm:col-span-2">
          <Checkbox name="thankYouTask" value="1" checked>
            {t('interviews.field.thankYouTask')}
          </Checkbox>
        </div>
        <div>
          <Button>{t('interviews.add')}</Button>
        </div>
      </form>
    </Card>
  </Layout>
);

export interface FollowUpView {
  /** The approved follow-up lines the person may turn into tasks. */
  candidates: string[];
  /** The follow-up tasks already made from this round. */
  tasks: { id: number; title: string; dueOn: string; done: boolean }[];
  /** Today, YYYY-MM-DD in the dashboard's zone, for the due-date default. */
  today: string;
}

const dayString = (d: string) => day(new Date(`${d}T00:00:00Z`));

/**
 * The follow-up plan (ADR 1047): the person ticks the approved follow-up lines
 * they want as tasks and picks one due date; the tasks they made are listed
 * with done / reopen / delete. Local only — nothing here sends or changes an
 * outcome, and only lines already stored on the round are offered.
 */
const FollowUpPlan: FC<{ round: InterviewRound; followUp: FollowUpView }> = ({ round, followUp }) => (
  <Card class="mt-5">
    <SectionTitle>{t('interviews.followUps.title')}</SectionTitle>
    <p class="text-sm text-ink-muted" data-ui="hint">{t('interviews.followUps.hint')}</p>
    {followUp.candidates.length === 0 ? (
      <Empty title={t('interviews.followUps.noneTitle')} bare>
        {t('interviews.followUps.noneBody')}
      </Empty>
    ) : (
      <form method="post" action={`/interviews/${round.id}/follow-ups`} class="mt-3 grid gap-3">
        <div class="grid gap-2">
          {followUp.candidates.map((line) => (
            <label class="flex items-start gap-2 text-sm">
              <input type="checkbox" name="line" value={line} class="mt-1" />
              <span dir="auto" translate="no">{line}</span>
            </label>
          ))}
        </div>
        <Field label={t('interviews.followUps.dueOn')}>
          <Input type="date" name="dueOn" value={followUp.today} class="max-w-xs" />
        </Field>
        <div>
          <Button>{t('interviews.followUps.create')}</Button>
        </div>
      </form>
    )}
    {followUp.tasks.length > 0 ? (
      <div class="mt-4 grid min-w-0 grid-cols-1 gap-2 border-t border-line pt-4">
        <SectionTitle>{t('interviews.followUps.tasksTitle')}</SectionTitle>
        {followUp.tasks.map((task) => (
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2">
            <div class="min-w-0">
              <span class={`block truncate text-sm${task.done ? ' text-ink-muted line-through' : ''}`} dir="auto" translate="no">
                {task.title}
              </span>
              <span class="text-meta text-ink-muted">{t('interviews.followUps.due', { date: dayString(task.dueOn) })}</span>
            </div>
            <div class="flex items-center gap-2">
              <form method="post" action={`/tasks/${task.id}/${task.done ? 'reopen' : 'done'}`}>
                <input type="hidden" name="from" value="round" />
                <input type="hidden" name="roundId" value={String(round.id)} />
                <Button variant="ghost" size="sm">{task.done ? t('interviews.followUps.reopen') : t('interviews.followUps.done')}</Button>
              </form>
              <ConfirmAction
                action={`/tasks/${task.id}/delete`}
                label={t('interviews.followUps.delete')}
                confirm={t('interviews.followUps.deleteConfirm')}
                variant="ghost"
                size="sm"
                hidden={{ from: 'round', roundId: round.id }}
              />
            </div>
          </div>
        ))}
      </div>
    ) : null}
  </Card>
);

const PREP_SECTION_LABEL: Record<PrepSection, MessageKey> = {
  roleSummary: 'interviews.prep.roleSummary',
  fitPoints: 'interviews.prep.fitPoints',
  likelyQuestions: 'interviews.prep.likelyQuestions',
  suggestedStories: 'interviews.prep.suggestedStories',
  gapsRisks: 'interviews.prep.gapsRisks',
  questionsToAsk: 'interviews.prep.questionsToAsk',
};

/**
 * The interview preparation pack (ADR 1048): the person generates an
 * evidence-backed draft on explicit click, then reviews and edits its sections.
 * The draft is AI-written English the person may edit; it is never sent, never
 * becomes a verified fact, and candidate-specific points rest only on verified
 * Career Master evidence. Likely questions and questions to ask are generated
 * prompts, kept in their own sections.
 */
const PrepPack: FC<{ round: InterviewRound; prep: InterviewPrepRecord | null; feedbackAllowed?: boolean }> = ({ round, prep, feedbackAllowed = true }) => (
  <Card class="mt-5">
    <SectionTitle>{t('interviews.prep.title')}</SectionTitle>
    <p class="text-sm text-ink-muted" data-ui="hint">{t('interviews.prep.hint')}</p>
    {prep === null ? (
      <form method="post" action={`/interviews/${round.id}/prep`} class="mt-3 grid gap-3">
        <Notice tone="ok">{t('interviews.prep.evidenceNote')}</Notice>
        <div>
          <Button>{t('interviews.prep.prepare')}</Button>
        </div>
      </form>
    ) : (
      <div class="mt-3 grid gap-3">
        <p class="text-meta text-ink-muted">
          {t('interviews.prep.meta', { version: prep.version, evidence: prep.evidenceRefs.careerItemIds.length, research: prep.evidenceRefs.researchIds.length })}
          {' · '}
          <span translate="no">{prep.model}</span>
        </p>
        <Notice tone="warn">{t('interviews.prep.reviewNote')}</Notice>
        <form method="post" action={`/interviews/${round.id}/prep/${prep.id}`} class="grid gap-3">
          <input type="hidden" name="rev" value={String(prep.rev)} />
          {PREP_SECTIONS.map((section) => (
            <Field label={t(PREP_SECTION_LABEL[section])}>
              <Textarea name={section} rows={5} maxlength={4000} dir="auto" lang="en">
                {prep[section]}
              </Textarea>
            </Field>
          ))}
          <div class="flex flex-wrap items-center gap-2">
            <Button>{t('interviews.prep.save')}</Button>
          </div>
        </form>
        <div class="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <form method="post" action={`/interviews/${round.id}/prep`}>
            <Button variant="secondary" size="sm">{t('interviews.prep.regenerate')}</Button>
          </form>
          <ConfirmAction
            action={`/interviews/${round.id}/prep/${prep.id}/delete`}
            label={t('interviews.prep.delete')}
            confirm={t('interviews.prep.deleteConfirm')}
            variant="ghost"
            size="sm"
          />
        </div>
        <FeedbackWidget
          artifactType="interview_prep"
          artifactRefId={prep.id}
          returnTo={`/interviews/${round.id}`}
          promptAllowed={feedbackAllowed}
        />
      </div>
    )}
  </Card>
);

const REVIEW_SECTION_LABEL: Record<ReviewSection, MessageKey> = {
  structure: 'interviews.rehearsal.structure',
  relevance: 'interviews.rehearsal.relevance',
  strengths: 'interviews.rehearsal.strengths',
  risky: 'interviews.rehearsal.risky',
  missing: 'interviews.rehearsal.missing',
  improved: 'interviews.rehearsal.improved',
};

export interface RehearsalView {
  attempts: InterviewRehearsalRecord[];
  questions: string[];
  prefill: { question: string; answer: string };
  hasEvidence: boolean;
}

/** Group attempts (already ordered by question, newest version first) into one block per question. */
function groupAttempts(attempts: InterviewRehearsalRecord[]): { key: string; question: string; items: InterviewRehearsalRecord[] }[] {
  const groups: { key: string; question: string; items: InterviewRehearsalRecord[] }[] = [];
  for (const a of attempts) {
    const last = groups[groups.length - 1];
    if (last && last.key === a.questionKey) last.items.push(a);
    else groups.push({ key: a.questionKey, question: a.question, items: [a] });
  }
  return groups;
}

/**
 * Interview answer rehearsal (ADR 1049): the person picks a likely question,
 * writes an answer, and reviews it on one explicit click. The review is
 * AI-written advice (rendered lang="en"); its factual claims about the
 * candidate rest only on verified Career Master evidence, and claims the answer
 * makes that the evidence does not support are flagged, never promoted to fact.
 * Attempts are versioned per question so progress can be compared. Nothing is
 * sent and nothing becomes a verified claim.
 */
const RehearsalCard: FC<{ round: InterviewRound; rehearsal: RehearsalView }> = ({ round, rehearsal }) => {
  const groups = groupAttempts(rehearsal.attempts);
  return (
    <Card class="mt-5" id="rehearse">
      <SectionTitle>{t('interviews.rehearsal.title')}</SectionTitle>
      <p class="text-sm text-ink-muted" data-ui="hint">{t('interviews.rehearsal.hint')}</p>
      <Notice tone={rehearsal.hasEvidence ? 'ok' : 'warn'}>{rehearsal.hasEvidence ? t('interviews.rehearsal.evidenceNote') : t('interviews.rehearsal.noEvidenceNote')}</Notice>
      {rehearsal.questions.length > 0 ? (
        <div class="mt-3">
          <p class="text-meta text-ink-muted" data-ui="hint">{t('interviews.rehearsal.pickQuestion')}</p>
          <div class="mt-1 flex flex-wrap gap-2">
            {rehearsal.questions.map((q) => (
              <a
                href={`/interviews/${round.id}?q=${encodeURIComponent(q)}#rehearse`}
                class="rounded-md border border-line px-2 py-1 text-note hover:bg-surface-2"
                lang="en"
                dir="auto"
              >
                {q}
              </a>
            ))}
          </div>
        </div>
      ) : null}
      <form method="post" action={`/interviews/${round.id}/rehearsal`} class="mt-3 grid gap-3">
        <Field label={t('interviews.rehearsal.question')}>
          <Input name="question" value={rehearsal.prefill.question} required maxlength={2000} dir="auto" />
        </Field>
        <Field label={t('interviews.rehearsal.answer')} hint={t('interviews.rehearsal.answerHint')}>
          <Textarea name="answer" rows={6} required maxlength={12000} dir="auto">
            {rehearsal.prefill.answer}
          </Textarea>
        </Field>
        <div>
          <Button>{t('interviews.rehearsal.review')}</Button>
        </div>
      </form>
      {groups.length > 0 ? (
        <div class="mt-5 grid gap-5 border-t border-line pt-4">
          <SectionTitle>{t('interviews.rehearsal.attemptsTitle')}</SectionTitle>
          {groups.map((group) => (
            <div class="grid gap-3">
              <p class="text-entity" lang="en" dir="auto" translate="no">
                {group.question}
              </p>
              {group.items.map((a) => (
                <div class="rounded-lg border border-line p-3">
                  <p class="text-meta text-ink-muted">
                    {t('interviews.rehearsal.attemptMeta', { version: a.version, evidence: a.evidenceRefs.careerItemIds.length })}
                    {' · '}
                    <When at={a.createdAt} />
                    {' · '}
                    <span translate="no">{a.model}</span>
                  </p>
                  <details class="mt-2">
                    <summary class="cursor-pointer text-note text-ink-muted">{t('interviews.rehearsal.yourAnswer')}</summary>
                    <p class="mt-1 whitespace-pre-wrap text-sm" dir="auto" translate="no">{a.answer}</p>
                  </details>
                  <div class="mt-2 grid gap-2" lang="en">
                    {REVIEW_SECTIONS.filter((s) => a[s].trim().length > 0).map((s) => (
                      <div>
                        <p class="text-label" translate="no">{t(REVIEW_SECTION_LABEL[s])}</p>
                        <p class="whitespace-pre-wrap text-sm" dir="auto">{a[s]}</p>
                      </div>
                    ))}
                  </div>
                  <div class="mt-3 flex flex-wrap items-center gap-2">
                    <Button href={`/interviews/${round.id}?rehearseFrom=${a.id}#rehearse`} variant="secondary" size="sm">
                      {t('interviews.rehearsal.tryAgain')}
                    </Button>
                    <ConfirmAction
                      action={`/interviews/${round.id}/rehearsal/${a.id}/delete`}
                      label={t('interviews.rehearsal.delete')}
                      confirm={t('interviews.rehearsal.deleteConfirm')}
                      variant="ghost"
                      size="sm"
                    />
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  );
};

const ActionCenter: FC<{ round: InterviewRound; view: PostInterviewActionCenter }> = ({ round, view }) => (
  <Card class="mt-5" id="post-interview-actions">
    <SectionTitle>{t('interviews.actions.title')}</SectionTitle>
    <p class="text-sm text-ink-muted" data-ui="hint">{t('interviews.actions.hint')}</p>
    {!view.ready ? (
      <Notice tone="warn">{t('interviews.actions.notReady')}</Notice>
    ) : (
      <div class="mt-3 grid gap-4">
        <div class="rounded-lg border border-line p-3">
          <p class="text-label">{t('interviews.actions.thankYou')}</p>
          <p class="mt-1 text-note text-ink-muted">{t('interviews.actions.draftOnly')}</p>
          <Textarea id={`thank-you-${round.id}`} rows={7} dir="auto" lang="en">{view.thankYouDraft}</Textarea>
          <div class="mt-2">
            <Button type="button" size="sm" variant="secondary" data-copy-target={`thank-you-${round.id}`}>{t('interviews.actions.copy')}</Button>
          </div>
        </div>
        <div class="rounded-lg border border-line p-3">
          <p class="text-label">{t('interviews.actions.improve')}</p>
          <p class="mt-1 text-note text-ink-muted">{t('interviews.actions.verbatim')}</p>
          {view.improvementPoints.length > 0 ? (
            <ul class="mt-2 list-disc ps-5 text-sm" dir="auto">
              {view.improvementPoints.map((point) => <li translate="no">{point}</li>)}
            </ul>
          ) : <p class="mt-2 text-sm text-ink-muted">{t('interviews.actions.noImprovement')}</p>}
        </div>
        <Notice tone={view.hasFollowUps ? 'ok' : 'warn'}>
          {view.hasFollowUps ? t('interviews.actions.followUpsReady') : t('interviews.actions.noFollowUps')}
        </Notice>
        <Notice tone="ok">{t('interviews.actions.careerMaster')}</Notice>
      </div>
    )}
    <script type="module" dangerouslySetInnerHTML={{ __html: "import { wireCopy } from '/static/copy.mjs'; wireCopy(document);" }} />
  </Card>
);

export interface StoryPackSummary {
  version: number;
  stories: number;
  audience: string;
}

/** ADR 1057: the round's way into its personalized story pack. */
const StoryPackLink: FC<{ round: InterviewRound; summary: StoryPackSummary | null; verified: number }> = ({ round, summary, verified }) => (
  <Card class="mt-5" id="story-pack">
    <SectionTitle>{t('storyPack.title')}</SectionTitle>
    <p class="text-sm text-ink-muted" data-ui="hint">
      {summary
        ? t('storyPack.round.ready', { version: summary.version, stories: summary.stories, audience: t(`storyPack.audience.${summary.audience}` as MessageKey) })
        : t('storyPack.round.none', { count: verified })}
    </p>
    <div class="mt-3">
      <Button href={`/interviews/${round.id}/stories`} variant={summary ? 'secondary' : 'primary'}>
        {summary ? t('storyPack.round.open') : t('storyPack.round.prepare')}
      </Button>
      <Button href={`/interviews/${round.id}/practice`} variant="ghost" class="ms-2">
        {t('practice.ctaLink')}
      </Button>
    </div>
  </Card>
);

export const RoundPage: FC<{ round: InterviewRound & { job: JobRef }; zone: string; followUp: FollowUpView; prep: InterviewPrepRecord | null; rehearsal: RehearsalView; actionCenter: PostInterviewActionCenter; storyPack: StoryPackSummary | null; verifiedStories: number; flash?: FlashMessage | null; prepFeedbackAllowed?: boolean; debriefFeedbackAllowed?: boolean }> = ({ round, zone, followUp, prep, rehearsal, actionCenter, storyPack, verifiedStories, flash, prepFeedbackAllowed = true, debriefFeedbackAllowed = true }) => (
  <Layout title={round.name} titleIsData active="interviews">
    <PageHeader title={round.name} titleIsData back={{ href: '/interviews', label: t('interviews.title') }} meta={<OutcomeBadge outcome={round.outcome} />}>
      <a href={`/jobs/${round.job.id}`} class="hover:underline" translate="no" dir="auto">
        {round.job.title}
      </a>
    </PageHeader>
    <Flash flash={flash} />
    <Card>
      <form method="post" action={`/interviews/${round.id}`} class="grid gap-3 sm:grid-cols-2">
        <Field label={t('interviews.field.name')}>
          <Input name="name" value={round.name} required maxlength={300} dir="auto" />
        </Field>
        <Field label={t('interviews.field.kind')}>
          <KindSelect value={round.kind} />
        </Field>
        <Field label={t('interviews.field.scheduledAt')}>
          <Input name="scheduledAt" type="datetime-local" value={round.scheduledAt ? utcToWallTime(round.scheduledAt, zone) : ''} />
        </Field>
        <Field label={t('interviews.field.interviewers')}>
          <Input name="interviewers" value={round.interviewers ?? ''} maxlength={300} dir="auto" />
        </Field>
        <Field label={t('interviews.field.prep')} hint={t('interviews.field.prepHint')} class="sm:col-span-2">
          <Textarea name="prep" rows={5} maxlength={8000} dir="auto">
            {round.prep ?? ''}
          </Textarea>
        </Field>
        <Field label={t('interviews.field.questionsAsked')} class="sm:col-span-2">
          <Textarea name="questionsAsked" rows={4} maxlength={8000} dir="auto">
            {round.questionsAsked ?? ''}
          </Textarea>
        </Field>
        <Field label={t('interviews.field.feedback')} hint={t('interviews.field.feedbackHint')} class="sm:col-span-2">
          <Textarea name="feedback" rows={4} maxlength={8000} dir="auto">
            {round.feedback ?? ''}
          </Textarea>
        </Field>
        <Field label={t('interviews.field.followUps')} hint={t('interviews.field.followUpsHint')} class="sm:col-span-2">
          <Textarea name="followUps" rows={4} maxlength={8000} dir="auto">
            {round.followUps ?? ''}
          </Textarea>
        </Field>
        <Field label={t('interviews.column.outcome')}>
          <Select name="outcome">
            {ROUND_OUTCOMES.map((o) => (
              <option value={o} selected={round.outcome === o}>
                {label('interviews.outcome', o)}
              </option>
            ))}
          </Select>
        </Field>
        <div class="self-end">
          <Button>{t('interviews.save')}</Button>
        </div>
      </form>
      <div class="mt-4">
        <ConfirmAction action={`/interviews/${round.id}/delete`} label={t('interviews.deleteThisRound')} confirm={t('interviews.deleteConfirm')} yes={t('interviews.delete')} />
      </div>
    </Card>
    <ActionCenter round={round} view={actionCenter} />
    {(round.feedback || round.questionsAsked || round.followUps) && (
      <FeedbackWidget
        artifactType="debrief"
        artifactRefId={round.id}
        returnTo={`/interviews/${round.id}`}
        promptAllowed={debriefFeedbackAllowed}
      />
    )}
    <StoryPackLink round={round} summary={storyPack} verified={verifiedStories} />
    <PrepPack round={round} prep={prep} feedbackAllowed={prepFeedbackAllowed} />
    <RehearsalCard round={round} rehearsal={rehearsal} />
    <FollowUpPlan round={round} followUp={followUp} />
  </Layout>
);

type OfferRow = Offer & { job: JobRef; company: string | null };

const OfferForm: FC<{ offer?: Offer; jobs: JobChoiceGroup[]; jobId: number | null }> = ({ offer, jobs, jobId }) => (
  <form method="post" action="/offers" class="grid gap-3 sm:grid-cols-2">
    <Field label={t('interviews.column.job')} class="sm:col-span-2">
      <JobSelect groups={jobs} selected={offer?.jobId ?? jobId} />
    </Field>
    <Field label={t('interviews.offer.baseSalary')}>
      <Input name="baseSalary" inputmode="decimal" value={offer?.baseSalary != null ? String(offer.baseSalary) : ''} maxlength={20} />
    </Field>
    <Field label={t('interviews.offer.currency')}>
      <Input name="currency" value={offer?.currency ?? 'USD'} maxlength={3} class="uppercase" />
    </Field>
    <Field label={t('interviews.offer.period')}>
      <Select name="period">
        {SALARY_PERIODS.map((p) => (
          <option value={p} selected={(offer?.period ?? 'year') === p}>
            {label('interviews.period', p)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('interviews.offer.bonusAnnual')}>
      <Input name="bonusAnnual" inputmode="decimal" value={offer?.bonusAnnual != null ? String(offer.bonusAnnual) : ''} maxlength={20} />
    </Field>
    <Field label={t('interviews.offer.equity')}>
      <Input name="equity" value={offer?.equity ?? ''} maxlength={300} dir="auto" />
    </Field>
    <Field label={t('interviews.offer.workMode')}>
      <Select name="workMode">
        <option value="">—</option>
        {WORK_MODES.map((m) => (
          <option value={m} selected={offer?.workMode === m}>
            {label('interviews.workMode', m)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('interviews.offer.startDate')}>
      <Input name="startDate" type="date" value={dayValue(offer?.startDate ?? null)} />
    </Field>
    <Field label={t('interviews.offer.decisionBy')}>
      <Input name="decisionBy" type="date" value={dayValue(offer?.decisionBy ?? null)} />
    </Field>
    <Field label={t('interviews.offer.benefits')} class="sm:col-span-2">
      <Textarea name="benefits" rows={3} maxlength={8000} dir="auto">
        {offer?.benefits ?? ''}
      </Textarea>
    </Field>
    <Field label={t('interviews.offer.notes')} class="sm:col-span-2">
      <Textarea name="notes" rows={3} maxlength={8000} dir="auto">
        {offer?.notes ?? ''}
      </Textarea>
    </Field>
    <Field label={t('interviews.offer.status')}>
      <Select name="status">
        {OFFER_STATUSES.map((s) => (
          <option value={s} selected={(offer?.status ?? 'open') === s}>
            {label('interviews.offerStatus', s)}
          </option>
        ))}
      </Select>
    </Field>
    <div class="self-end">
      <Button>{t('interviews.offer.save')}</Button>
    </div>
  </form>
);

const Deadline: FC<{ days: number | null; at: Date | null }> = ({ days, at }) => {
  if (days === null || !at) return <>—</>;
  return (
    <>
      {day(at)}
      <div class={`text-note ${days < 0 ? 'text-danger' : days <= 3 ? 'text-warn' : 'text-ink-muted'}`}>
        {days < 0 ? t('interviews.offer.past') : t('interviews.offer.daysLeft', { n: days })}
      </div>
    </>
  );
};

export const OffersPage: FC<{
  rows: ComparedOffer<OfferRow>[];
  jobs: JobChoiceGroup[];
  editJob: number | null;
  market?: ReadonlyMap<string, CompanyCompSummary>;
  flash?: FlashMessage | null;
}> = ({ rows, jobs, editJob, market, flash }) => {
  const editing = rows.find((r) => r.offer.jobId === editJob)?.offer;
  return (
    <Layout title={t('interviews.tab.offers')} active="offers">
      <PageHeader title={t('interviews.tab.offers')}>{t('interviews.offer.intro')}</PageHeader>
      <Flash flash={flash} />
      {rows.length === 0 ? (
        <Empty title={t('interviews.offer.none')}>{t('interviews.offer.noneHint')}</Empty>
      ) : (
        <Card flush class="mb-4">
          <Table
            columns={[t('interviews.column.job'), t('interviews.offer.base'), t('interviews.offer.cashUsd'), t('interviews.offer.other'), t('interviews.offer.decisionBy'), t('interviews.offer.status')]}
            caption={t('interviews.tab.offers')}
          >
            {rows.map(({ offer, cashUsd, bestCash, daysToDecide }) => (
              <Tr>
                <Td>
                  <a href={`/jobs/${offer.job.id}`} class="text-ink hover:underline" translate="no" dir="auto">
                    {offer.job.title}
                  </a>
                  {offer.company && (
                    <div class="text-note text-ink-muted" translate="no" dir="auto">
                      {offer.company}
                    </div>
                  )}
                  <div class="mt-1 flex gap-2">
                    <a href={`/offers?job=${offer.jobId}#offer-form`} class="text-note text-link hover:underline">
                      {t('interviews.offer.edit')}
                    </a>
                  </div>
                </Td>
                <Td><Money>{formatSalaryRange(offer.baseSalary, null, offer.currency, offer.period)}</Money></Td>
                <Td>
                  <Money>{cashUsd === null ? '—' : formatSalaryRange(cashUsd, null, 'USD', 'year')}</Money>
                  {bestCash && (
                    <div>
                      <Badge tone="ok">{t('interviews.offer.bestCash')}</Badge>
                    </div>
                  )}
                  {(() => {
                    const key = offer.company ? employerKey(offer.company) : '';
                    const summary = key ? (market?.get(key) ?? null) : null;
                    const cmp = compareOfferToMarket(cashUsd, summary);
                    if (!cmp) return null;
                    return (
                      <div class="mt-1 space-y-0.5 text-note text-ink-muted">
                        <div>
                          {t('comp.offer.marketLine', {
                            n: formatNumber(cmp.sampleSize),
                            base: formatSalaryRange(cmp.medianBaseUsd, null, 'USD', 'year'),
                            stock: formatSalaryRange(cmp.medianStockUsd, null, 'USD', 'year'),
                            bonus: formatSalaryRange(cmp.medianBonusUsd, null, 'USD', 'year'),
                            total: formatSalaryRange(cmp.medianTotalUsd, null, 'USD', 'year'),
                          })}
                        </div>
                        {cmp.cashVsMedianBasePct !== null && (
                          <div>
                            <Badge tone={cmp.cashVsMedianBasePct >= 0 ? 'ok' : 'warn'}>
                              {t('comp.offer.vsMarket', {
                                pct: `${cmp.cashVsMedianBasePct >= 0 ? '+' : ''}${cmp.cashVsMedianBasePct}`,
                              })}
                            </Badge>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </Td>
                <Td>
                  <div class="text-note" translate="no" dir="auto">
                    {[offer.workMode ? label('interviews.workMode', offer.workMode) : null, offer.equity, offer.startDate ? t('interviews.offer.starts', { day: day(offer.startDate) }) : null].filter(Boolean).join(' · ')}
                  </div>
                </Td>
                <Td>
                  <Deadline days={offer.status === 'open' ? daysToDecide : null} at={offer.decisionBy} />
                </Td>
                <Td>
                  {label('interviews.offerStatus', offer.status)}
                  <div class="mt-1">
                    <ConfirmAction action={`/offers/${offer.id}/delete`} label={t('interviews.delete')} confirm={t('interviews.offer.deleteConfirm')} variant="ghost" size="sm" />
                  </div>
                </Td>
              </Tr>
            ))}
          </Table>
        </Card>
      )}
      <p class="mb-4 text-note text-ink-muted" data-ui="hint">
        {t('interviews.offer.cashNote')}
      </p>
      <Card id="offer-form">
        <SectionTitle>{editing ? t('interviews.offer.edit') : t('interviews.offer.add')}</SectionTitle>
        <OfferForm offer={editing} jobs={jobs} jobId={editJob} />
      </Card>
    </Layout>
  );
};
