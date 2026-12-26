/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { InterviewRound, StarStory } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, ConfirmAction, Disclosure, Empty, Field, Flash, Hint, Input, Notice, PageHeader, Select, Textarea, latinLang } from '../ui';
import type { FlashMessage } from '../flash';
import type { Tone } from '../format';
import { formatDateTime } from '../../i18n/format';
import { AUDIENCES, type Audience } from '../../stories/audiences';
import type { Competency } from '../../stories/competencies';
import type { MatchReason, StoryMatch } from '../../stories/match';
import type { StoryEvidence } from '../../stories/model';
import { DELIVERIES, INSIGHT_PARTS, PACK_LANGUAGES, type PackLanguage, type PackStory, type PackVariant } from '../../stories/pack';
import { textDir } from '../bidi';
import { Mixed } from './mixed-text';
import { packHygiene, type HygieneFinding } from '../../stories/hygiene';
import { supportOf } from '../../stories/pack';
import { ANSWER_LENGTHS, QUALITY_DIMENSIONS, QUALITY_WEIGHTS, wordRange, type AnswerLength, type QualityIssue, type QualityReport } from '../../stories/quality';
import type { HiringBriefRecord, StoryPackRecord } from '../../stories/store';
import { HiringBriefCard } from './hiring-brief';
import { CompetencyChips, competencyName } from './story-bank';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { FeedbackWidget } from './feedback-widget';

/*
 * The interview story pack page (ADR 1057). Four cards in the order the work
 * goes: the interview context (facts from Renaski apart from hypotheses about
 * the interviewer's function), the recommended stories and why, the pack, and
 * its quality readout. Model-written text is rendered in the language the
 * person asked for it in; a blocked variant names the number nothing backs.
 */

type JobRef = { id: number; title: string; employer: string | null; company: { name: string; atsType: string } };

export interface StoryPackContext {
  round: InterviewRound & { job: JobRef };
  companyName: string | null;
  audience: Audience;
  audienceInferred: boolean;
  interviewerName: string | null;
  interviewerRole: string | null;
  language: PackLanguage;
  answerLength: AnswerLength;
  terms: string[];
  rewarded: Competency[];
  ranked: StoryMatch<StarStory>[];
  evidence: StoryEvidence[];
  bankSize: number;
}

const audienceName = (a: string) => t(`storyPack.audience.${a}` as MessageKey);
const RECOMMEND_SHOWN = 6;

function reasonText(r: MatchReason): string {
  switch (r.code) {
    case 'competencies':
      return t('storyPack.reason.competencies', { list: r.competencies.map(competencyName).join(', ') });
    case 'terms':
      return t('storyPack.reason.terms', { list: r.terms.join(', ') });
    default:
      return t(`storyPack.reason.${r.code}` as MessageKey);
  }
}

const FactRow: FC<{ label: string; value: string | null; source: 'renaski' | 'you' | 'hypothesis' }> = ({ label, value, source }) =>
  value ? (
    <div class="flex flex-wrap items-baseline justify-between gap-2 border-b border-line py-1.5 last:border-b-0">
      <span class="text-note text-ink-muted">{label}</span>
      <span class="flex items-center gap-2 text-sm text-ink">
        <span translate="no" dir="auto">
          {value}
        </span>
        <Badge tone={source === 'hypothesis' ? 'warn' : source === 'you' ? 'info' : 'ok'} size="sm">
          {t(`storyPack.source.${source}` as MessageKey)}
        </Badge>
      </span>
    </div>
  ) : null;

const ContextCard: FC<{ ctx: StoryPackContext }> = ({ ctx }) => {
  const { round } = ctx;
  const [lo, hi] = wordRange(ctx.answerLength);
  return (
    <Card class="mb-5" id="context">
      <CardHeader title={t('storyPack.context.title')} info={t('storyPack.context.info')} />
      <div>
        <FactRow label={t('storyPack.context.role')} value={round.job.title} source="renaski" />
        <FactRow label={t('storyPack.context.company')} value={ctx.companyName} source="renaski" />
        <FactRow label={t('storyPack.context.stage')} value={t(`interviews.kind.${round.kind}` as MessageKey)} source="renaski" />
        <FactRow label={t('storyPack.context.when')} value={round.scheduledAt ? formatDateTime(round.scheduledAt, { dateStyle: 'medium', timeStyle: 'short' }) : null} source="renaski" />
        <FactRow label={t('storyPack.context.interviewer')} value={ctx.interviewerName} source="you" />
        <FactRow label={t('storyPack.context.function')} value={audienceName(ctx.audience)} source={ctx.audienceInferred ? 'hypothesis' : 'you'} />
      </div>
      <Notice tone="warn" class="mt-3">
        <p>{t('storyPack.context.weighs', { audience: audienceName(ctx.audience) })}</p>
        <div class="mt-1.5">
          <CompetencyChips list={ctx.rewarded} />
        </div>
        <p class="mt-1.5 text-meta">{t('storyPack.context.hypothesisNote')}</p>
      </Notice>
      <form method="post" action={`/interviews/${round.id}/stories`} class="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label={t('storyPack.form.audience')} hint={ctx.audienceInferred ? t('storyPack.form.audienceGuess') : undefined}>
          <Select name="audience">
            {AUDIENCES.map((a) => (
              <option value={a} selected={a === ctx.audience}>
                {audienceName(a)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('storyPack.form.interviewerRole')} hint={t('storyPack.form.interviewerRoleHint')}>
          <Input name="interviewerRole" value={ctx.interviewerRole ?? ''} maxlength={200} dir="auto" />
        </Field>
        <Field label={t('storyPack.form.interviewerName')} hint={t('storyPack.form.interviewerNameHint')}>
          <Input name="interviewerName" value={ctx.interviewerName ?? ''} maxlength={200} dir="auto" />
        </Field>
        <Field label={t('storyPack.form.language')}>
          <Select name="language">
            {PACK_LANGUAGES.map((l) => (
              <option value={l} selected={l === ctx.language}>
                {t(`storyPack.language.${l}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('storyPack.form.length')} hint={t('storyPack.form.lengthHint', { lo, hi })}>
          <Select name="answerLength">
            {ANSWER_LENGTHS.map((l) => (
              <option value={l} selected={l === ctx.answerLength}>
                {t(`storyPack.length.${l}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('storyPack.form.delivery')}>
          <Select name="delivery">
            {DELIVERIES.map((d) => (
              <option value={d}>{t(`storyPack.delivery.${d}` as MessageKey)}</option>
            ))}
          </Select>
        </Field>
        <div class="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button>{t('storyPack.form.generate')}</Button>
          <Hint>{t('storyPack.form.generateHint')}</Hint>
        </div>
      </form>
    </Card>
  );
};

const RecommendCard: FC<{ ctx: StoryPackContext; chosen: Set<number> }> = ({ ctx, chosen }) => {
  const shown = ctx.ranked.slice(0, RECOMMEND_SHOWN);
  const usable = ctx.ranked.filter((m) => m.parts.evidence > 0).length;
  return (
    <Card class="mb-5" id="recommended">
      <CardHeader
        title={t('storyPack.recommend.title')}
        info={t('storyPack.recommend.info')}
        action={
          <a href="/interviews/stories" class="text-note text-link hover:underline">
            {t('storyPack.recommend.openBank')}
          </a>
        }
      />
      {shown.length === 0 ? (
        <Empty bare title={t('storyPack.recommend.none')} action={<Button href="/interviews/stories">{t('storyPack.recommend.openBank')}</Button>}>
          {ctx.evidence.length === 0 ? t('storyPack.recommend.noEvidence') : t('storyPack.recommend.noneHint')}
        </Empty>
      ) : (
        <>
          {usable === 0 ? <Notice tone="warn">{t('storyPack.recommend.noUsable')}</Notice> : null}
          <ol class="grid list-decimal gap-3 ps-5 marker:text-ink-faint">
            {shown.map((m) => (
              <li class="rounded-md border border-line p-3">
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <span class="min-w-0 text-sm font-medium text-ink" translate="no" dir="auto">
                    {m.story.title}
                  </span>
                  <span class="flex items-center gap-1.5">
                    {chosen.has(m.story.id) ? <Badge tone="ok">{t('storyPack.recommend.inPack')}</Badge> : null}
                    <Badge tone={m.parts.evidence === 0 ? 'warn' : 'neutral'}>{t('storyPack.recommend.score', { score: m.score })}</Badge>
                  </span>
                </div>
                <ul class="mt-1.5 list-disc ps-5 text-note text-ink-muted">
                  {m.reasons.map((r) => (
                    <li>{reasonText(r)}</li>
                  ))}
                </ul>
                <p class="mt-1 text-meta text-ink-faint">
                  {t('storyPack.recommend.parts', { relevance: Math.round(m.parts.relevance * 100), evidence: Math.round(m.parts.evidence * 100), impact: Math.round(m.parts.impact * 100) })}
                </p>
              </li>
            ))}
          </ol>
        </>
      )}
    </Card>
  );
};

const ISSUE_TONE = (i: QualityIssue): Tone => (i.severity === 'block' ? 'danger' : 'warn');

function issueText(i: QualityIssue): string {
  return t(`storyPack.issue.${i.code}` as MessageKey, { detail: i.detail ?? '' });
}

const QualityLine: FC<{ quality: QualityReport }> = ({ quality }) => (
  <div class="mt-2 grid gap-1.5">
    <div class="flex flex-wrap items-center gap-1.5">
      {quality.blocked ? <Badge tone="danger">{t('storyPack.quality.blocked')}</Badge> : <Badge tone={quality.overall >= 70 ? 'ok' : 'warn'}>{t('storyPack.quality.overall', { score: quality.overall })}</Badge>}
      {QUALITY_DIMENSIONS.map((d) => (
        <span class="text-meta text-ink-muted">
          {t(`storyPack.quality.dim.${d}` as MessageKey)} {quality.dims[d]}
        </span>
      ))}
    </div>
    {quality.issues.length > 0 ? (
      <ul class="grid gap-1">
        {quality.issues.map((i) => (
          <li class="flex items-start gap-1.5 text-note text-ink-muted">
            <Badge tone={ISSUE_TONE(i)} size="sm">
              {t(i.severity === 'block' ? 'storyPack.quality.block' : 'storyPack.quality.warn')}
            </Badge>
            <span>{issueText(i)}</span>
          </li>
        ))}
      </ul>
    ) : null}
  </div>
);

const Variant: FC<{ variant: PackVariant; lang: string }> = ({ variant, lang }) =>
  variant.text ? (
    <div>
      <p class={`whitespace-pre-line text-sm leading-6 ${variant.quality.blocked ? 'text-ink-muted line-through decoration-danger/40' : 'text-ink'}`} lang={lang} dir={textDir(lang)}>
        <Mixed text={variant.text} lang={lang} />
      </p>
      <QualityLine quality={variant.quality} />
    </div>
  ) : (
    <Hint>{t('storyPack.variant.empty')}</Hint>
  );

const PackStoryCard: FC<{ pack: StoryPackRecord; item: PackStory; story: StarStory | undefined; evidence: StoryEvidence[]; editable: boolean }> = ({ pack, item, story, evidence, editable }) => {
  const linked = story ? evidence.filter((e) => (e.source === 'career' ? story.careerItemIds.includes(e.id) : story.claimIds.includes(e.id))) : [];
  const first: AnswerLength = pack.answerLength;
  return (
    <div class="rounded-lg border border-line p-4" id={`pack-story-${item.storyId}`}>
      <div class="flex flex-wrap items-start justify-between gap-2">
        <h3 class="min-w-0 text-entity text-ink" translate="no" dir="auto" lang={latinLang(story?.title ?? t('storyPack.story.deleted'))}>
          {story?.title ?? t('storyPack.story.deleted')}
        </h3>
        <div class="flex flex-wrap gap-1.5">
          <Badge tone="violet">{t(`storyPack.framework.${item.framework}` as MessageKey)}</Badge>
          {item.edited ? <Badge tone="info">{t('storyPack.story.edited')}</Badge> : null}
        </div>
      </div>
      {item.why ? (
        <p class="mt-2 text-note text-ink-muted" lang={pack.language} dir={textDir(pack.language)}>
          <span class="font-medium text-ink">{t('storyPack.story.why')} </span>
          {item.why}
        </p>
      ) : null}
      {item.emphasis ? (
        <p class="mt-1 text-note text-ink-muted" lang={pack.language} dir={textDir(pack.language)}>
          <span class="font-medium text-ink">{t('storyPack.story.emphasis')} </span>
          {item.emphasis}
        </p>
      ) : null}
      {item.insight ? (
        <dl class="mt-3 grid gap-2 rounded-md border border-line bg-surface-overlay p-3 sm:grid-cols-2">
          {INSIGHT_PARTS.filter((k) => item.insight![k]).map((k) => (
            <div>
              <dt class="text-label text-ink">{t(`storyPack.insight.${k}` as MessageKey)}</dt>
              <dd class="mt-0.5 text-note text-ink-muted" lang={pack.language} dir={textDir(pack.language)}>
                {item.insight![k]}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div class="mt-3 grid gap-2">
        {[first, ...ANSWER_LENGTHS.filter((l) => l !== first)].map((l) => (
          <Disclosure summary={t(`storyPack.length.${l}` as MessageKey)} open={l === first} variant="quiet">
            <div class="mt-2">
              <Variant variant={item.variants[l]} lang={pack.language} />
            </div>
          </Disclosure>
        ))}
      </div>
      {linked.length > 0 ? (
        <Disclosure summary={t('storyPack.story.evidence', { count: linked.length })} class="mt-3">
          <ul class="mt-2 grid gap-1 text-note text-ink-muted">
            {linked.map((e) => (
              <li translate="no" dir="auto">
                • {e.text}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {editable ? (
        <Disclosure summary={t('storyPack.story.edit')} class="mt-3">
          <form method="post" action={`/interviews/${pack.roundId}/stories/${pack.id}/story/${item.storyId}`} class="mt-2 grid gap-3">
            <input type="hidden" name="rev" value={String(pack.rev)} />
            <Hint>{t('storyPack.story.editHint')}</Hint>
            {ANSWER_LENGTHS.map((l) => (
              <Field label={t(`storyPack.length.${l}` as MessageKey)}>
                <Textarea name={l} rows={l === 'deep' ? 8 : 4} maxlength={8000} dir={textDir(pack.language)} lang={pack.language}>
                  {item.variants[l].text}
                </Textarea>
              </Field>
            ))}
            <div>
              <Button variant="secondary" size="sm">
                {t('storyPack.story.save')}
              </Button>
            </div>
          </form>
        </Disclosure>
      ) : null}
    </div>
  );
};

const List: FC<{ title: string; items: string[]; lang: string }> = ({ title, items, lang }) =>
  items.length === 0 ? null : (
    <div>
      <p class="text-label text-ink">{title}</p>
      <ul class="mt-1 list-disc ps-5 text-sm text-ink" lang={lang} dir={textDir(lang)}>
        {items.map((i) => (
          <li><Mixed text={i} lang={lang} /></li>
        ))}
      </ul>
    </div>
  );

/** What the counts found in the pack: a reason to read it again before rehearsing, never a verdict on its Hebrew. */
const HygieneNotice: FC<{ findings: HygieneFinding[] }> = ({ findings }) =>
  findings.length === 0 ? null : (
    <Notice tone="warn" class="mt-3">
      <p>{t('storyPack.hygiene.title')}</p>
      <ul class="mt-1 list-disc ps-5 text-note">
        {findings.slice(0, 8).map((f) => (
          <li>
            <span translate="no" dir="auto">{f.where}</span>: {t(`storyPack.hygiene.${f.code}` as MessageKey, { n: f.detail ?? '', phrase: f.detail ?? '', min: 5, max: 8 })}
            {f.code === 'stock_phrase' ? <> <bdi translate="no" dir="auto">{f.detail}</bdi></> : null}
          </li>
        ))}
      </ul>
      {findings.length > 8 ? <p class="mt-1 text-meta">{t('storyPack.hygiene.more', { count: findings.length - 8 })}</p> : null}
    </Notice>
  );

const PackCard: FC<{ pack: StoryPackRecord; ctx: StoryPackContext; latestId: number | null; versions: { id: number; version: number; createdAt: Date }[] }> = ({ pack, ctx, latestId, versions }) => {
  const byId = new Map(ctx.ranked.map((m) => [m.story.id, m.story]));
  const { brief } = pack;
  const lang = pack.language;
  const title = (id: number | null) => (id !== null ? (byId.get(id)?.title ?? null) : null);
  const editable = pack.id === latestId;
  const blocked = pack.pack.stories.some((s) => ANSWER_LENGTHS.some((l) => s.variants[l].quality.blocked)) || pack.pack.introduction.quality.blocked;
  return (
    <Card class="mb-5" id="pack">
      <CardHeader title={t('storyPack.pack.title')} info={t('storyPack.pack.info')}>
        <Badge tone="neutral">{t('storyPack.pack.version', { version: pack.version })}</Badge>
      </CardHeader>
      <p class="text-meta text-ink-muted">
        {t('storyPack.pack.meta', { audience: audienceName(pack.audience), stories: pack.pack.stories.length })} · <span translate="no">{pack.model}</span>
      </p>
      {!editable ? <Notice tone="ok" class="mt-2">{t('storyPack.pack.olderVersion')}</Notice> : null}
      <Notice tone={blocked ? 'danger' : 'warn'} class="mt-3">
        {blocked ? t('storyPack.pack.blockedNote') : t('storyPack.pack.reviewNote')}
      </Notice>
      <HygieneNotice findings={packHygiene(pack.pack, lang, [ctx.companyName ?? '', ctx.round.job.title], ctx.ranked.map((m) => supportOf(m.story as never, ctx.evidence)).join('\n'))} />

      <section class="mt-5 grid gap-3" aria-labelledby="brief-h">
        <h3 id="brief-h" class="text-entity text-ink">
          {t('storyPack.brief.title')}
        </h3>
        {brief.winningPoint ? (
          <div class="rounded-md border border-accent bg-accent-soft p-3">
            <p class="text-label text-ink">{t('storyPack.brief.winningPoint')}</p>
            <p class="mt-1 text-sm text-ink" lang={lang} dir={textDir(lang)}>
              <Mixed text={brief.winningPoint} lang={lang} />
            </p>
          </div>
        ) : null}
        {brief.competencies.length > 0 ? (
          <div>
            <p class="text-label text-ink">{t('storyPack.brief.competencies')}</p>
            <div class="mt-1">
              <CompetencyChips list={brief.competencies} />
            </div>
          </div>
        ) : null}
        <div class="grid gap-3 md:grid-cols-2">
          {brief.interviewerPriorities.length > 0 ? (
            <div>
              <p class="flex items-center gap-2 text-label text-ink">
                {t('storyPack.brief.priorities')} <Badge tone="warn">{t('storyPack.source.hypothesis')}</Badge>
              </p>
              <ul class="mt-1 list-disc ps-5 text-sm text-ink" lang={lang} dir={textDir(lang)}>
                {brief.interviewerPriorities.map((p) => (
                  <li><Mixed text={p} lang={lang} /></li>
                ))}
              </ul>
            </div>
          ) : null}
          {brief.strengths.length > 0 ? (
            <div>
              <p class="text-label text-ink">{t('storyPack.brief.strengths')}</p>
              <ul class="mt-1 list-disc ps-5 text-sm text-ink">
                {brief.strengths.map((s) => (
                  <li>
                    <span lang={lang} dir={textDir(lang)}>
                      <Mixed text={s.text} lang={lang} />
                    </span>
                    {title(s.storyId) ? (
                      <span class="text-meta text-ink-faint" translate="no">
                        {' '}
                        — {title(s.storyId)}
                      </span>
                    ) : (
                      <Badge tone="warn" size="sm">
                        {t('storyPack.brief.noStory')}
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <List title={t('storyPack.brief.gaps')} items={brief.gaps} lang={lang} />
          <List title={t('storyPack.brief.likelyQuestions')} items={brief.likelyQuestions} lang={lang} />
        </div>
      </section>

      {pack.pack.introduction.text ? (
        <section class="mt-5">
          <h3 class="text-entity text-ink">{t('storyPack.intro.title')}</h3>
          <Hint>{t('storyPack.intro.hint')}</Hint>
          <div class="mt-2">
            <Variant variant={pack.pack.introduction} lang={lang} />
          </div>
        </section>
      ) : null}

      <section class="mt-5 grid gap-3">
        <h3 class="text-entity text-ink">{t('storyPack.stories.title')}</h3>
        {pack.pack.stories.map((item) => (
          <PackStoryCard pack={pack} item={item} story={byId.get(item.storyId)} evidence={ctx.evidence} editable={editable} />
        ))}
      </section>

      {pack.pack.questionMap.length > 0 ? (
        <section class="mt-5">
          <h3 class="text-entity text-ink">{t('storyPack.questionMap.title')}</h3>
          <ul class="mt-2 grid gap-1.5">
            {pack.pack.questionMap.map((q) => (
              <li class="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-1.5 text-sm">
                <span lang={lang} dir={textDir(lang)} class="text-ink">
                  <Mixed text={q.question} lang={lang} />
                </span>
                {title(q.storyId) ? (
                  <a href={`#pack-story-${q.storyId}`} class="text-note text-link hover:underline" translate="no" dir="auto">
                    → {title(q.storyId)}
                  </a>
                ) : (
                  <Badge tone="warn" size="sm">
                    {t('storyPack.questionMap.noStory')}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section class="mt-5 grid gap-4 md:grid-cols-2">
        <List title={t('storyPack.talkingPoints')} items={pack.pack.talkingPoints} lang={lang} />
        {pack.pack.objections.length > 0 ? (
          <div>
            <p class="text-label text-ink">{t('storyPack.objections')}</p>
            <ul class="mt-1 grid gap-2 text-sm" lang={lang} dir={textDir(lang)}>
              {pack.pack.objections.map((o) => (
                <li>
                  <p class="font-medium text-ink"><Mixed text={o.objection} lang={lang} /></p>
                  {o.response ? <p class="mt-0.5 text-ink-muted"><Mixed text={o.response} lang={lang} /></p> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <List title={t('storyPack.questionsToAsk')} items={pack.pack.questionsToAsk} lang={lang} />
      </section>

      {pack.pack.cheatSheet.length > 0 ? (
        <section class="mt-5 rounded-md border border-line bg-surface-overlay p-4">
          <h3 class="text-entity text-ink">{t('storyPack.cheatSheet')}</h3>
          <ul class="mt-2 list-disc ps-5 text-sm text-ink" lang={lang} dir={textDir(lang)}>
            {pack.pack.cheatSheet.map((c) => (
              <li><Mixed text={c} lang={lang} /></li>
            ))}
          </ul>
        </section>
      ) : null}

      <Disclosure summary={t('storyPack.quality.about')} class="mt-5">
        <p class="mt-2 text-note text-ink-muted">{t('storyPack.quality.aboutBody')}</p>
        <ul class="mt-1 list-disc ps-5 text-note text-ink-muted">
          {QUALITY_DIMENSIONS.map((d) => (
            <li>
              {t(`storyPack.quality.dim.${d}` as MessageKey)} — {QUALITY_WEIGHTS[d]}%
            </li>
          ))}
        </ul>
      </Disclosure>

      <div class="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {versions.length > 1 ? (
          <form method="get" action={`/interviews/${pack.roundId}/stories`} class="flex items-center gap-2">
            <label class="text-note text-ink-muted" for="pack-version">
              {t('storyPack.pack.versions')}
            </label>
            <Select id="pack-version" name="version" class="w-auto">
              {versions.map((v) => (
                <option value={String(v.id)} selected={v.id === pack.id}>
                  {t('storyPack.pack.versionOption', { version: v.version, when: formatDateTime(v.createdAt, { dateStyle: 'medium', timeStyle: 'short' }) })}
                </option>
              ))}
            </Select>
            <Button variant="ghost" size="sm">
              {t('storyPack.pack.open')}
            </Button>
          </form>
        ) : null}
        <ConfirmAction action={`/interviews/${pack.roundId}/stories/${pack.id}/delete`} label={t('storyPack.pack.delete')} confirm={t('storyPack.pack.deleteConfirm')} variant="ghost" size="sm" />
      </div>
    </Card>
  );
};

export const StoryPackPage: FC<{
  context: StoryPackContext;
  pack: StoryPackRecord | null;
  latestId: number | null;
  versions: { id: number; version: number; createdAt: Date }[];
  hiringBrief: HiringBriefRecord | null;
  flash?: FlashMessage | null;
  feedbackAllowed?: boolean;
}> = ({ context, pack, latestId, versions, hiringBrief, flash, feedbackAllowed = true }) => {
  const { round } = context;
  const chosen = new Set(pack?.pack.stories.map((s) => s.storyId) ?? []);
  return (
    <Layout title={t('storyPack.title')} active="interviews">
      <PageHeader title={t('storyPack.title')} back={{ href: `/interviews/${round.id}`, label: round.name, labelIsData: true }}>
        <span translate="no" dir="auto">
          {round.job.title}
          {context.companyName ? ` · ${context.companyName}` : ''}
        </span>
      </PageHeader>
      <Flash flash={flash} />
      {pack ? (
        <Notice tone="ok" class="mb-5">
          <span>{t('practice.cta')} </span>
          <a href={`/interviews/${round.id}/practice`} class="font-medium underline">
            {t('practice.ctaLink')}
          </a>
        </Notice>
      ) : null}
      <ContextCard ctx={context} />
      <HiringBriefCard roundId={round.id} record={hiringBrief} language={context.language} evidence={context.evidence} />
      <RecommendCard ctx={context} chosen={chosen} />
      {pack ? (
        <>
          <PackCard pack={pack} ctx={context} latestId={latestId} versions={versions} />
          <FeedbackWidget
            artifactType="story"
            artifactRefId={pack.id}
            returnTo={`/interviews/${round.id}/stories`}
            promptAllowed={feedbackAllowed}
          />
        </>
      ) : (
        <Card class="mb-5">
          <Empty bare title={t('storyPack.pack.none')}>
            {t('storyPack.pack.noneHint')}
          </Empty>
        </Card>
      )}
    </Layout>
  );
};
