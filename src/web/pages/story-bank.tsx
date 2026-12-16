/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { StarStory } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { Badge, Button, Card, ConfirmAction, Disclosure, Empty, Field, Flash, Hint, Input, Notice, PageHeader, PillCheckbox, SectionTitle, Select, Textarea, latinLang } from '../ui';
import type { FlashMessage } from '../flash';
import type { Tone } from '../format';
import type { FactCheckResult } from '../../resume/fact-check';
import { COMPETENCIES } from '../../stories/competencies';
import type { Clarification, StoryDisplay, StoryEvidence, VerifyBlocker } from '../../stories/model';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * The career story bank (ADR 1016, ADR 1057): the person's canonical stories,
 * each with its state, what it is missing, the evidence it rests on and the
 * few questions that would complete it. Verifying, archiving and editing are
 * the person's acts. Nothing here is sent.
 */

export const STATE_TONE: Record<StoryDisplay, Tone> = { verified: 'ok', draft: 'info', incomplete: 'warn', archived: 'neutral' };
const StateBadge: FC<{ display: StoryDisplay }> = ({ display }) => <Badge tone={STATE_TONE[display]}>{t(`stories.state.${display}` as MessageKey)}</Badge>;

export const competencyName = (c: string) => t(`stories.competency.${c}` as MessageKey);

export const CompetencyChips: FC<{ list: readonly string[] }> = ({ list }) =>
  list.length === 0 ? null : (
    <div class="flex flex-wrap gap-1.5">
      {list.map((c) => (
        <Badge tone="violet">{competencyName(c)}</Badge>
      ))}
    </div>
  );

export type StoryFilter = 'active' | 'verified' | 'draft' | 'archived';
export const STORY_FILTERS: readonly StoryFilter[] = ['active', 'verified', 'draft', 'archived'];

export interface StoryCardView {
  story: StarStory;
  display: StoryDisplay;
  linked: StoryEvidence[];
  blockers: VerifyBlocker[];
  questions: Clarification[];
  gate: FactCheckResult | null;
}

type ClaimChoice = { id: number; canonicalText: string };

function clarifyText(q: Clarification): string {
  return q.code === 'unbacked' ? t('stories.ask.unbacked', { number: q.number ?? '' }) : t(`stories.ask.${q.code}` as MessageKey);
}

function blockerText(b: VerifyBlocker): string {
  if (b.code === 'missing_part') return t('stories.blocker.missing', { part: t(`stories.part.${b.part}` as MessageKey) });
  if (b.code === 'no_evidence') return t('stories.blocker.noEvidence');
  return t('stories.blocker.unbacked', { number: b.number });
}

const PARTS = ['situation', 'challenge', 'task', 'action', 'result', 'lessons'] as const;

const StoryForm: FC<{ story?: StarStory; evidence: StoryEvidence[]; claims: ClaimChoice[] }> = ({ story, evidence, claims }) => {
  const items = evidence.filter((e) => e.source === 'career');
  return (
    <form method="post" action={story ? `/interviews/stories/${story.id}` : '/interviews/stories'} class="grid gap-3">
      {story ? <input type="hidden" name="version" value={String(story.version)} /> : null}
      <Field label={t('stories.part.title')}>
        <Input name="title" value={story?.title ?? ''} required maxlength={300} dir="auto" />
      </Field>
      {PARTS.map((part) => (
        <Field label={t(`stories.part.${part}` as MessageKey)} hint={t(`stories.partHint.${part}` as MessageKey)}>
          <Textarea name={part} rows={3} maxlength={8000} dir="auto">
            {story?.[part] ?? ''}
          </Textarea>
        </Field>
      ))}
      <fieldset>
        <legend class="text-label text-ink">{t('stories.competencies')}</legend>
        <Hint class="mt-0.5">{t('stories.competenciesHint')}</Hint>
        <div class="mt-1.5 flex flex-wrap gap-1.5">
          {COMPETENCIES.map((c) => (
            <PillCheckbox name="competencies" value={c} checked={story?.competencies.includes(c) ?? false}>
              {competencyName(c)}
            </PillCheckbox>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend class="text-label text-ink">{t('stories.evidence.items')}</legend>
        <Hint class="mt-0.5">{t('stories.evidence.itemsHint')}</Hint>
        {items.length === 0 ? (
          <Notice tone="warn" class="mt-1.5">
            {t('stories.evidence.noItems')}{' '}
            <a href="/career" class="underline">
              {t('stories.evidence.openCareer')}
            </a>
          </Notice>
        ) : (
          <div class="mt-1.5 grid max-h-64 gap-1 overflow-y-auto rounded-md border border-line p-2">
            {items.map((e) => (
              <label class="flex items-start gap-2 text-note text-ink">
                <input type="checkbox" name="careerItemIds" value={String(e.id)} checked={story?.careerItemIds.includes(e.id) ?? false} class="mt-0.5 h-4 w-4 accent-accent" />
                <span translate="no" dir="auto">
                  {e.text.slice(0, 220)}
                </span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      {claims.length > 0 ? (
        <Field label={t('stories.evidence.claims')} hint={t('interviews.story.claimsHint')}>
          <Select name="claimIds" multiple size={Math.min(6, Math.max(2, claims.length))} class="h-auto">
            {claims.map((cl) => (
              <option value={String(cl.id)} selected={story?.claimIds.includes(cl.id) ?? false} translate="no">
                {cl.canonicalText.slice(0, 120)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {story?.status === 'verified' ? <Notice tone="warn">{t('stories.editVerifiedNote')}</Notice> : null}
      <div>
        <Button variant={story ? 'secondary' : 'primary'}>{story ? t('stories.save') : t('stories.add')}</Button>
      </div>
    </form>
  );
};

const GateLine: FC<{ gate: FactCheckResult | null }> = ({ gate }) => {
  if (!gate || gate.verdict === 'pass') return null;
  return (
    <div class="text-note text-ink-muted">
      <p>{t(gate.verdict === 'block' ? 'interviews.story.gateBlock' : 'interviews.story.gateWarn')}</p>
      <ul class="mt-1 list-disc ps-5" lang="en">
        {gate.reasons.map((r) => (
          <li>{r}</li>
        ))}
      </ul>
    </div>
  );
};

const StateActions: FC<{ view: StoryCardView }> = ({ view }) => {
  const { story, display, blockers } = view;
  const state = (to: string, label: string, variant: 'primary' | 'secondary' | 'ghost') => (
    <form method="post" action={`/interviews/stories/${story.id}/state`}>
      <input type="hidden" name="to" value={to} />
      <input type="hidden" name="version" value={String(story.version)} />
      <Button variant={variant} size="sm">
        {label}
      </Button>
    </form>
  );
  return (
    <div class="flex flex-wrap items-center gap-2">
      {display === 'draft' ? state('verified', t('stories.verify'), 'primary') : null}
      {display === 'verified' ? state('draft', t('stories.unverify'), 'ghost') : null}
      {display === 'archived' ? state('draft', t('stories.restore'), 'secondary') : state('archived', t('stories.archive'), 'ghost')}
      <ConfirmAction action={`/interviews/stories/${story.id}/delete`} label={t('interviews.delete')} confirm={t('interviews.story.deleteConfirm')} variant="ghost" size="sm" />
      {display === 'incomplete' && blockers.length > 0 ? <Hint>{t('stories.verifyBlocked')}</Hint> : null}
    </div>
  );
};

const StoryCard: FC<{ view: StoryCardView; evidence: StoryEvidence[]; claims: ClaimChoice[] }> = ({ view, evidence, claims }) => {
  const { story, display, linked, blockers, questions } = view;
  return (
    <Card class="mb-4" id={`story-${story.id}`}>
      <div class="flex flex-wrap items-start justify-between gap-2">
        <h2 class="min-w-0 break-words text-entity text-ink" translate="no" dir="auto" lang={latinLang(story.title)}>
          {story.title}
        </h2>
        <div class="flex flex-wrap items-center gap-1.5">
          <StateBadge display={display} />
          {story.origin === 'career' ? <Badge tone="neutral">{t('stories.origin.career')}</Badge> : null}
          {story.origin === 'generated' ? <Badge tone="info">{t('stories.origin.generated')}</Badge> : null}
        </div>
      </div>
      {story.result ? (
        <p class="mt-2 line-clamp-3 text-sm text-ink-muted" translate="no" dir="auto">
          {story.result}
        </p>
      ) : null}
      <div class="mt-3 grid gap-2">
        <CompetencyChips list={story.competencies} />
        <p class="text-meta text-ink-muted">{t('stories.evidence.count', { count: linked.length })}</p>
        {blockers.length > 0 && display !== 'archived' ? (
          <ul class="list-disc ps-5 text-note text-ink-muted">
            {blockers.map((b) => (
              <li>{blockerText(b)}</li>
            ))}
          </ul>
        ) : null}
        <GateLine gate={view.gate} />
      </div>
      {questions.length > 0 && display !== 'archived' ? (
        <div class="mt-3 rounded-md border border-line bg-surface-overlay p-3">
          <p class="text-label text-ink">{t('stories.ask.title')}</p>
          <ul class="mt-1 list-disc ps-5 text-note text-ink-muted">
            {questions.map((q) => (
              <li>{clarifyText(q)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {linked.length > 0 ? (
        <Disclosure summary={t('stories.evidence.show', { count: linked.length })} class="mt-3">
          <ul class="mt-2 grid gap-1 text-note text-ink-muted">
            {linked.map((e) => (
              <li translate="no" dir="auto">
                <Badge tone={e.source === 'career' ? 'ok' : 'info'}>{t(e.source === 'career' ? 'stories.evidence.careerTag' : 'stories.evidence.claimTag')}</Badge> {e.text}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      <Disclosure summary={t('stories.edit')} class="mt-3">
        <div class="mt-3">
          <StoryForm story={story} evidence={evidence} claims={claims} />
        </div>
      </Disclosure>
      <div class="mt-3 border-t border-line pt-3">
        <StateActions view={view} />
      </div>
    </Card>
  );
};

export const StoryBankPage: FC<{
  views: StoryCardView[];
  counts: Record<StoryFilter, number>;
  filter: StoryFilter;
  evidence: StoryEvidence[];
  claims: ClaimChoice[];
  draftable: number;
  generateHint: 'ok' | 'no-items' | 'no-confirmed';
  flash?: FlashMessage | null;
}> = ({ views, counts, filter, evidence, claims, draftable, generateHint, flash }) => (
  <Layout title={t('interviews.tab.stories')} active="stories">
    <PageHeader title={t('interviews.tab.stories')} help="storytelling-star">{t('stories.intro')}</PageHeader>
    <Flash flash={flash} />
    {generateHint === 'ok' ? (
      <Card class="mb-4">
        <SectionTitle>{t('stories.generate.title')}</SectionTitle>
        <p class="text-sm text-ink-muted">{t('stories.generate.body')}</p>
        <form method="post" action="/interviews/stories/generate" class="mt-3">
          <Button>{t('stories.generate.button')}</Button>
        </form>
      </Card>
    ) : (
      <Card class="mb-4">
        <SectionTitle>{t('stories.generate.title')}</SectionTitle>
        <Notice tone="warn" class="mt-2">
          {generateHint === 'no-items' ? t('stories.generate.hintNoItems') : t('stories.generate.hintNoConfirmed')}
          {' '}
          <a href="/career" class="underline">{t('stories.generate.hintLink')}</a>
        </Notice>
      </Card>
    )}
    {draftable > 0 ? (
      <Card class="mb-4">
        <SectionTitle>{t('stories.draft.title')}</SectionTitle>
        <p class="text-sm text-ink-muted">{t('stories.draft.body', { count: draftable })}</p>
        <form method="post" action="/interviews/stories/draft" class="mt-3">
          <Button>{t('stories.draft.button', { count: draftable })}</Button>
        </form>
      </Card>
    ) : null}
    <nav class="mb-4 flex flex-wrap gap-2" aria-label={t('stories.filterLabel')}>
      {STORY_FILTERS.map((f) => (
        <a
          href={f === 'active' ? '/interviews/stories' : `/interviews/stories?state=${f}`}
          aria-current={f === filter ? 'page' : undefined}
          class={`rounded-md border px-3 py-1.5 text-note ${f === filter ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-muted hover:bg-surface-overlay'}`}
        >
          {t(`stories.filter.${f}` as MessageKey)} · {counts[f]}
        </a>
      ))}
    </nav>
    {views.length === 0 ? (
      <Empty title={t('stories.none')}>{evidence.length === 0 ? t('stories.noneNoEvidence') : t('stories.noneHint')}</Empty>
    ) : (
      views.map((view) => <StoryCard view={view} evidence={evidence} claims={claims} />)
    )}
    <Card class="mt-4">
      <Disclosure summary={t('stories.add')} open={views.length === 0 && draftable === 0} variant="quiet">
        <div class="mt-3">
          <StoryForm evidence={evidence} claims={claims} />
        </div>
      </Disclosure>
    </Card>
  </Layout>
);
