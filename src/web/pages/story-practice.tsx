/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, ConfirmAction, Empty, Field, Flash, Hint, Notice, PageHeader, Select, Textarea } from '../ui';
import type { FlashMessage } from '../flash';
import { formatDateTime } from '../../i18n/format';
import { AUDIENCES } from '../../stories/audiences';
import { PACK_LANGUAGES } from '../../stories/pack';
import { FEEDBACK_AREAS, MAX_QUESTIONS, awaitingAnswer, questionsAsked, type PracticeTurn } from '../../stories/practice';
import type { QualityIssue } from '../../stories/quality';
import type { PracticeRecord } from '../../stories/store';
import type { StoryPackContext } from './story-pack';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * Text interview practice (ADR 1058): start a session for the round's
 * interviewer, answer one question at a time, see the code's reading of each
 * answer at once, and get the coach's feedback when you finish. Past sessions
 * stay as history. The interviewer's and the coach's words are model-written,
 * in the language the session was started in.
 */

const audienceName = (a: string) => t(`storyPack.audience.${a}` as MessageKey);
const issueText = (i: QualityIssue) => t(`storyPack.issue.${i.code}` as MessageKey, { detail: i.detail ?? '' });
const when = (d: Date) => formatDateTime(d, { dateStyle: 'medium', timeStyle: 'short' });

const Turn: FC<{ turn: PracticeTurn; lang: string; n: number }> = ({ turn, lang, n }) =>
  turn.role === 'interviewer' ? (
    <li class="max-w-[85%] self-start rounded-lg rounded-ss-sm border border-line bg-surface-overlay p-3">
      <p class="text-meta text-ink-faint">{t(turn.kind === 'follow_up' ? 'practice.turn.followUp' : turn.kind === 'wrap_up' ? 'practice.turn.wrapUp' : 'practice.turn.interviewer')}</p>
      <p class="mt-1 text-sm text-ink" lang={lang} dir="auto">
        {turn.text}
      </p>
    </li>
  ) : (
    <li class="max-w-[85%] self-end rounded-lg rounded-se-sm border border-accent bg-accent-soft p-3">
      <p class="text-meta text-ink-faint">{t('practice.turn.you', { n })}</p>
      <p class="mt-1 whitespace-pre-line text-sm text-ink" dir="auto">
        {turn.text}
      </p>
      {turn.quality && turn.quality.issues.length > 0 ? (
        <ul class="mt-2 grid gap-1 border-t border-line pt-2">
          {turn.quality.issues.map((i) => (
            <li class="flex items-start gap-1.5 text-note text-ink-muted">
              <Badge tone={i.severity === 'block' ? 'danger' : 'warn'} size="sm">
                {t(i.severity === 'block' ? 'storyPack.quality.block' : 'storyPack.quality.warn')}
              </Badge>
              <span>{issueText(i)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );

const SessionView: FC<{ session: PracticeRecord }> = ({ session }) => {
  const asked = questionsAsked(session.turns);
  let answerNo = 0;
  const waiting = session.status === 'open' && awaitingAnswer(session.turns);
  const stuck = session.status === 'open' && session.turns[session.turns.length - 1]?.role === 'candidate';
  const closed = session.turns[session.turns.length - 1]?.kind === 'wrap_up';
  const answered = session.turns.some((x) => x.role === 'candidate');
  return (
    <Card class="mb-5" id="turns">
      <CardHeader title={t('practice.session.title', { when: when(session.createdAt) })} info={t('practice.session.info')}>
        <Badge tone={session.status === 'finished' ? 'ok' : 'info'}>{t(`practice.status.${session.status}` as MessageKey)}</Badge>
      </CardHeader>
      <p class="text-meta text-ink-muted">{t('practice.session.meta', { audience: audienceName(session.audience), asked, max: MAX_QUESTIONS })}</p>
      <ol class="mt-4 flex flex-col gap-3" aria-live="polite">
        {session.turns.map((turn) => (
          <Turn turn={turn} lang={session.language} n={turn.role === 'candidate' ? ++answerNo : 0} />
        ))}
      </ol>
      {waiting ? (
        <form method="post" action={`/interviews/${session.roundId}/practice/${session.id}/answer`} class="mt-4 grid gap-2">
          <input type="hidden" name="rev" value={String(session.rev)} />
          <Field label={t('practice.answer.label')} hint={t('practice.answer.hint')}>
            <Textarea name="answer" rows={6} required maxlength={8000} dir="auto" />
          </Field>
          <div class="flex flex-wrap items-center gap-2">
            <Button>{t('practice.answer.send')}</Button>
            <Hint>{t('practice.answer.sendHint')}</Hint>
          </div>
        </form>
      ) : null}
      {stuck ? (
        <Notice tone="warn" class="mt-4">
          <p>{t('practice.stuck')}</p>
          <form method="post" action={`/interviews/${session.roundId}/practice/${session.id}/next`} class="mt-2">
            <Button variant="secondary" size="sm">
              {t('practice.retry')}
            </Button>
          </form>
        </Notice>
      ) : null}
      <div class="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {session.status === 'open' && answered ? (
          <form method="post" action={`/interviews/${session.roundId}/practice/${session.id}/finish`}>
            <Button variant={closed ? 'primary' : 'secondary'} size="sm">
              {t('practice.finish')}
            </Button>
          </form>
        ) : null}
        <ConfirmAction action={`/interviews/${session.roundId}/practice/${session.id}/delete`} label={t('practice.delete')} confirm={t('practice.deleteConfirm')} variant="ghost" size="sm" />
      </div>
    </Card>
  );
};

const FeedbackView: FC<{ session: PracticeRecord }> = ({ session }) => {
  const fb = session.feedback;
  if (!fb) return null;
  const answers = session.turns.filter((x) => x.role === 'candidate');
  return (
    <Card class="mb-5" id="feedback">
      <CardHeader title={t('practice.feedback.title')} info={t('practice.feedback.info')} />
      {fb.unbacked.length > 0 ? <Notice tone="danger">{t('practice.feedback.unbacked', { list: fb.unbacked.join(', ') })}</Notice> : null}
      {fb.summary ? (
        <p class="mt-3 text-sm text-ink" lang={session.language} dir="auto">
          {fb.summary}
        </p>
      ) : null}
      <div class="mt-4 grid gap-3 md:grid-cols-2">
        {FEEDBACK_AREAS.map((area) =>
          fb.areas[area].note || fb.areas[area].suggestion ? (
            <div class="rounded-md border border-line p-3">
              <p class="text-label text-ink">{t(`practice.area.${area}` as MessageKey)}</p>
              {fb.areas[area].note ? (
                <p class="mt-1 text-note text-ink-muted" lang={session.language} dir="auto">
                  {fb.areas[area].note}
                </p>
              ) : null}
              {fb.areas[area].suggestion ? (
                <p class="mt-1 text-note text-ink" lang={session.language} dir="auto">
                  <span class="font-medium">{t('practice.feedback.try')} </span>
                  {fb.areas[area].suggestion}
                </p>
              ) : null}
            </div>
          ) : null,
        )}
      </div>
      {fb.rewrites.length > 0 ? (
        <div class="mt-4">
          <p class="text-label text-ink">{t('practice.feedback.rewrites')}</p>
          <Hint>{t('practice.feedback.rewritesHint')}</Hint>
          <ul class="mt-2 grid gap-3">
            {fb.rewrites.map((r) => (
              <li class="rounded-md border border-line p-3">
                <p class="text-meta text-ink-faint">{t('practice.turn.you', { n: r.answer + 1 })}</p>
                <p class="mt-1 text-note text-ink-muted line-through decoration-ink-faint/40" dir="auto">
                  {answers[r.answer]?.text.slice(0, 400)}
                </p>
                <p class="mt-2 text-sm text-ink" lang={session.language} dir="auto">
                  {r.suggestion}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
};

export const StoryPracticePage: FC<{ context: StoryPackContext; sessions: PracticeRecord[]; session: PracticeRecord | null; flash?: FlashMessage | null }> = ({ context, sessions, session, flash }) => {
  const { round } = context;
  const usable = context.ranked.filter((m) => m.parts.evidence > 0).length;
  return (
    <Layout title={t('practice.title')} active="interviews">
      <PageHeader title={t('practice.title')} back={{ href: `/interviews/${round.id}/stories`, label: t('storyPack.title') }} help="interview-practice">
        <span translate="no" dir="auto">
          {round.name} · {round.job.title}
        </span>
      </PageHeader>
      <Flash flash={flash} />
      {session ? (
        <>
          <FeedbackView session={session} />
          <SessionView session={session} />
        </>
      ) : null}
      <Card class="mb-5">
        <CardHeader title={t('practice.start.title')} info={t('practice.start.info')} />
        {usable === 0 ? <Notice tone="warn">{t('practice.start.noStories')}</Notice> : null}
        <form method="post" action={`/interviews/${round.id}/practice`} class="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label={t('storyPack.form.audience')}>
            <Select name="audience">
              {AUDIENCES.map((a) => (
                <option value={a} selected={a === context.audience}>
                  {audienceName(a)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('storyPack.form.language')}>
            <Select name="language">
              {PACK_LANGUAGES.map((l) => (
                <option value={l} selected={l === context.language}>
                  {t(`storyPack.language.${l}` as MessageKey)}
                </option>
              ))}
            </Select>
          </Field>
          <div class="self-end">
            <Button variant={session ? 'secondary' : 'primary'}>{t('practice.start.button')}</Button>
          </div>
        </form>
        <Hint class="mt-2">{t('practice.start.hint', { max: MAX_QUESTIONS })}</Hint>
      </Card>
      <Card>
        <CardHeader title={t('practice.history.title')} />
        {sessions.length === 0 ? (
          <Empty bare title={t('practice.history.none')}>
            {t('practice.history.noneHint')}
          </Empty>
        ) : (
          <ul class="grid gap-2">
            {sessions.map((s) => (
              <li class="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-b-0">
                <a href={`/interviews/${round.id}/practice?session=${s.id}`} aria-current={session?.id === s.id ? 'true' : undefined} class="text-sm text-link hover:underline">
                  {t('practice.session.title', { when: when(s.createdAt) })}
                </a>
                <span class="flex items-center gap-2 text-meta text-ink-muted">
                  {audienceName(s.audience)} · {t('practice.history.answers', { count: s.turns.filter((x) => x.role === 'candidate').length })}
                  <Badge tone={s.status === 'finished' ? 'ok' : 'info'} size="sm">
                    {t(`practice.status.${s.status}` as MessageKey)}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Layout>
  );
};
