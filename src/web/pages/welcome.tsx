/** @jsxImportSource hono/jsx */
import type { Child, FC, PropsWithChildren } from 'hono/jsx';
import { Layout } from '../layout';
import {
  ActionForm,
  Badge,
  Button,
  Card,
  Code,
  Field,
  FILE_INPUT_CLASS,
  FitBadge,
  Flash,
  Hint,
  Input,
  MarkIcon,
  More,
  NEEDS_FILE_JS,
  PillCheckbox,
  Radio,
  Select,
  TagListInput,
} from '../ui';
import type { FlashMessage } from '../flash';
import { formatDuration } from '../format';
import { ACCEPTED_EXTENSIONS } from '../../resume/resume-text';
import { SENIORITY_LEVELS } from '../../resume/profile-draft';
import type { AiProviderId } from '../../ai-engine';
import { SCORE_BATCH } from '../../jobs/score-pick';
import { CAREER_GOAL, isSkippable, nextStep, previousStep, setupProgress, stepNumber, type WelcomeStep } from '../welcome-steps';
import type { EvidenceLevel, ItemKind } from '../../career/model';
import { FETCH_EVERY, describeCadence, type Schedule } from '../../user-schedule';
import { EVIDENCE_KEY, KIND_KEY } from './career';
import type { ReadyRow } from '../welcome-ready';
import type { NextThing } from '../next-things';
import type { SourceSuggestion } from '../../starter-packs/suggest';
import type { PackOffer } from '../pack-offers';
import { LanguageMenu } from '../language-menu';
import { PROFILE_WORKPLACES, type WorkplaceCode } from '../../location';
import { placeName, workplaceName } from '../../i18n/places';
import { COUNTRIES } from '../../countries';
import { currencyCodes } from '../../currency';
import { RELOCATION_CODES, RELOCATION_LABEL, type RelocationCode } from '../../eligibility';
import type { MessageKey } from '../../i18n/catalog';
import { t } from '../../i18n/t';
import { tRich } from '../rich';

/*
 * First-run wizard (docs/onboarding-plan.md §2). One screen, one action:
 * the checklist on top, the first undone step below it. Copy stays in plain
 * words — "match score", never "classifier" — the jargon lives in Settings.
 */

export interface EngineStatusRow {
  id: AiProviderId;
  label: string;
  ok: boolean;
  detail: string;
  /** The .env variable this engine's key mirrors; null = login-only (ADR 0027). */
  keyEnvVar: string | null;
}

export interface LastSearch {
  fetched: number;
  sources: number;
  failed: number;
  stored: number;
  durationMs: number;
}

export interface ProfileDraftCard {
  /** true = the card offers a second search; false = it fills the active profile. */
  asNew: boolean;
  /** What the search would be called — the resume's headline, usually. */
  profileName: string;
  resumeId: number;
  resumeName: string;
  title: string | null;
  primarySkills: string[];
  skillCount: number;
  seniority: string | null;
  roleTypes: string[];
  /** Editor-facing labels of the fields the draft fills. */
  changed: string[];
  warnings: string[];
}

/** Step 1's "A model on this computer" card (TASKS S1): the servers found at their default addresses. */
export interface LocalModelView {
  servers: { name: string; engine: 'local_api' | 'openai_api'; base: string; host: string; models: string[]; preferred: string | null }[];
  /** The address of the found server the engine already uses first, if any. */
  inUse: string | null;
}

export interface TopJob {
  id: number;
  title: string;
  companyName: string;
  fitScore: number | null;
}

export interface CareerOffer {
  id: number;
  version: number;
  kind: ItemKind;
  evidenceLevel: EvidenceLevel;
  /** The person's own words, as their document has them. */
  text: string;
}

export interface WelcomeProps {
  steps: { key: WelcomeStep; done: boolean }[];
  /** The expanded step; null when every step is done. */
  current: WelcomeStep | null;
  setupCompleted: boolean;
  fetchingEnabled: boolean;
  telegramEnabled: boolean;
  ai: { engines: EngineStatusRow[]; local: LocalModelView };
  search: {
    jobCount: number;
    last: LastSearch | null;
    runningRunId: string | null;
    /** The aggregators switched on — what the test search asks (docs/onboarding-sources.md, Decision B). */
    aggregators: number;
  };
  /** Where the primary search looks and on what terms (ADR 0032, 0033, 1008). */
  place: {
    /** The search's countries, as the chip editor shows them. */
    countries: string[];
    /** The arrangements it accepts: a fresh install's search starts at remote only, and says so here. */
    workplace: WorkplaceCode[];
    residence: string | null;
    relocation: RelocationCode;
    minSalaryAmount: number;
    minSalaryCurrency: string;
    minSalaryPeriod: string;
    dealBreakers: string[];
  };
  profile: {
    id: number;
    name: string;
    stackRequired: string[];
    roleTypes: string[];
    seniority: string[];
    resumes: { id: number; name: string }[];
    draft: ProfileDraftCard | null;
    /** What reading the resume costs, in one sentence (web/cost-hint.ts). */
    scanCost: string;
  };
  /** The Career Master step (ADR 1039): the latest version and the achievements it offers to confirm. */
  career: {
    sourceId: number | null;
    confirmed: number;
    /** Achieved-result drafts of the latest version, a few at a time. */
    offered: CareerOffer[];
  };
  /** The schedule as stored or its defaults, and the zones the runtime knows (user-schedule.ts). */
  routine: { schedule: Schedule; zones: readonly string[] };
  /** The boards that fit where the searches hunt, with their state here (#148). */
  sources: { suggestions: SourceSuggestion[]; packs: PackOffer[] };
  matches: {
    scoredCount: number;
    matchCount: number;
    minFitScore: number;
    top: TopJob[];
    /** Stored-unscored jobs that fit the profile's words — what one more "Score" press would take. */
    waiting: number;
    runningRunId: string | null;
    /** What one scoring call costs, in one sentence (web/cost-hint.ts). */
    scoreCost: string;
  };
  /** The last screen's rows and its first three things to do (welcome-ready.ts, next-things.ts). */
  ready: { rows: ReadyRow[]; next: NextThing[] | null };
  flash?: FlashMessage | null;
}

/** The step titles, as catalog keys: read at render, in the reader's language. */
const STEP_TITLES = {
  ai: 'welcome.step.ai',
  search: 'welcome.step.search',
  profile: 'welcome.step.profile',
  place: 'welcome.step.place',
  career: 'welcome.step.career',
  routine: 'welcome.step.routine',
  sources: 'welcome.step.sources',
  matches: 'welcome.step.matches',
} as const satisfies Record<WelcomeStep, MessageKey>;

/** Plain-language setup cards for the "nothing detected" state, in the order a newcomer reads them. */
const ENGINE_CARDS: { id: AiProviderId; title: MessageKey; how: MessageKey; env: string | null }[] = [
  { id: 'claude_code', title: 'welcome.engine.claude_code.title', how: 'welcome.engine.claude_code.how', env: 'CLAUDE_CODE_OAUTH_TOKEN' },
  { id: 'anthropic_api', title: 'welcome.engine.anthropic_api.title', how: 'welcome.engine.anthropic_api.how', env: 'ANTHROPIC_API_KEY' },
  { id: 'gemini_cli', title: 'welcome.engine.gemini_cli.title', how: 'welcome.engine.gemini_cli.how', env: 'GEMINI_API_KEY' },
  { id: 'agy_cli', title: 'welcome.engine.agy_cli.title', how: 'welcome.engine.agy_cli.how', env: null },
  { id: 'openai_api', title: 'welcome.engine.openai_api.title', how: 'welcome.engine.openai_api.how', env: 'OPENAI_API_KEY' },
  { id: 'codex_cli', title: 'welcome.engine.codex_cli.title', how: 'welcome.engine.codex_cli.how', env: null },
];

/** What a source's badge says for its state here. */
const SOURCE_STATE = {
  on: 'welcome.sources.state.on',
  off: 'welcome.sources.state.off',
  missing: 'welcome.sources.state.missing',
} as const satisfies Record<SourceSuggestion['state'], MessageKey>;

const QUIET_LINK = 'font-medium text-link hover:text-link-hover';

/** A command or a variable's name inside a sentence: the message keeps it, the page sets it as code. */
const asCode = (words: Child[]): Child => <Code>{words}</Code>;

/** The guided local set-up on the AI tab (ADR 1072): where the step's "no model here" sentences send a person. */
const toLocalSetup = (words: Child[]): Child => (
  <a href="/settings?tab=ai#local-ai" class="underline underline-offset-2">
    {words}
  </a>
);

/** The part of a sentence the eye should land on: a count, a name. */
const bold = (words: Child[]): Child => <span class="font-medium">{words}</span>;

export const WelcomePage: FC<WelcomeProps> = (p) => (
  <Layout title={t('welcome.title')}>
    <header class="mb-6">
      <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div>
          <h1 class="text-title text-ink">{t('welcome.heading')}</h1>
          <p data-ui="hint" class="mt-1 text-note leading-5 text-ink-faint">
            {t('welcome.editableLater')}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          {/* The language is the first choice of a first run (ADR 0061), on whichever step the wizard opens — an
              install with an engine already connected starts on step 2 (#358); later it lives in the menu and in Settings. */}
          {!p.setupCompleted && <LanguageMenu variant="inline" />}
          {!p.setupCompleted && (
            <ActionForm action="/welcome/skip">
              <Button size="sm" variant="ghost" title={t('welcome.skip.title')}>
                {t('welcome.skip')}
              </Button>
            </ActionForm>
          )}
        </div>
      </div>
    </header>
    <Flash flash={p.flash} />

    {p.current !== null && <ProgressLine steps={p.steps} />}
    {p.current !== null && (
      <ol class="mb-6 grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label={t('welcome.stepsLabel')}>
        {p.steps.map((s, i) => {
          const state = s.done ? 'done' : s.key === p.current ? 'active' : 'pending';
          return (
            <li>
              <a
                href={`/welcome?step=${s.key}`}
                aria-current={state === 'active' ? 'step' : undefined}
                class={`flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm transition-colors duration-150 ${
                  state === 'active'
                    ? 'border-accent/40 bg-accent/5 text-ink'
                    : state === 'done'
                      ? 'border-line bg-surface-raised text-ink'
                      : 'border-line bg-surface-raised text-ink-faint hover:text-ink'
                }`}
              >
                <span
                  class={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-meta font-medium ${
                    state === 'done'
                      ? 'bg-ok/10 text-ok'
                      : state === 'active'
                        ? 'bg-action text-on-action'
                        : 'bg-surface-overlay text-ink-faint'
                  }`}
                  aria-hidden="true"
                >
                  {state === 'done' ? <MarkIcon kind="check" /> : i + 1}
                </span>
                <span class="break-words">{t(STEP_TITLES[s.key])}</span>
                {state === 'done' && <span class="sr-only">{t('welcome.step.doneSr')}</span>}
              </a>
            </li>
          );
        })}
      </ol>
    )}

    {p.current === 'ai' && <AiStep {...p} />}
    {p.current === 'search' && <SearchStep {...p} />}
    {p.current === 'profile' && <ProfileStep {...p} />}
    {p.current === 'place' && <PlaceStep {...p} />}
    {p.current === 'career' && <CareerStep {...p} />}
    {p.current === 'sources' && <SourcesStep {...p} />}
    {p.current === 'matches' && <MatchesStep {...p} />}
    {p.current === 'routine' && <RoutineStep {...p} />}
    {p.current === null && <ReadyScreen {...p} />}
    <script type="module" dangerouslySetInnerHTML={{ __html: SEARCH_BOOT }} />
  </Layout>
);

const StepCard: FC<PropsWithChildren<{ step: WelcomeStep; done: boolean }>> = ({ step, done, children }) => {
  const back = previousStep(step);
  const next = nextStep(step);
  return (
    <Card>
      <div class="mb-1 flex flex-wrap items-center gap-2">
        <h2 class="text-entity text-ink">{t('welcome.step.heading', { n: stepNumber(step), title: t(STEP_TITLES[step]) })}</h2>
        {done && <Badge tone="ok">{t('welcome.step.doneBadge')}</Badge>}
      </div>
      {children}
      {/* Every step can be left both ways: back to the one before, or on without doing this one. */}
      {(back || (!done && (next || isSkippable(step)))) && (
        <nav class="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-note" aria-label={t('welcome.nav.label')}>
          {back ? (
            <a href={stepHref(back)} class={QUIET_LINK}>
              {t('welcome.nav.back')}
            </a>
          ) : (
            <span />
          )}
          {!done && isSkippable(step) ? (
            // Skipped for good: stored, so setup does not keep coming back to it.
            <ActionForm action="/welcome/step/skip" hidden={{ step }}>
              <button type="submit" class="text-ink-faint hover:text-ink">
                {t('welcome.nav.skipForGood')}
              </button>
            </ActionForm>
          ) : (
            next &&
            !done && (
              <a href={stepHref(next)} class="text-ink-faint hover:text-ink">
                {t('welcome.nav.skip')}
              </a>
            )
          )}
        </nav>
      )}
    </Card>
  );
};

const stepHref = (step: WelcomeStep): string => `/welcome?step=${step}`;

/** Where Continue leads from a step: the next one, or the wizard's first undone step after the last. */
const continueHref = (step: WelcomeStep): string => {
  const next = nextStep(step);
  return next ? stepHref(next) : '/welcome';
};

/** "2 of 5 steps done · about 5 min left", over a bar of the same. */
const ProgressLine: FC<{ steps: WelcomeProps['steps'] }> = ({ steps }) => {
  const { done, total, minutesLeft } = setupProgress(steps);
  return (
    <div class="mb-3">
      <p class="text-note text-ink-muted">{t('welcome.progress', { done, total, minutes: minutesLeft })}</p>
      <div class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-overlay" aria-hidden="true">
        <div class="h-full rounded-full bg-accent" style={`width:${Math.round((done / total) * 100)}%`} />
      </div>
    </div>
  );
};

/* ---------- step 1 ---------- */

/**
 * A model on this computer (TASKS S1): Ollama or LM Studio answering at its
 * default address, found by one local request each — or, when nothing is
 * running and nothing else is connected either, how to get one.
 */
const LocalModelCard: FC<{ local: LocalModelView; offerInstall: boolean }> = ({ local, offerInstall }) => {
  const servers = local.servers.filter((s) => s.base !== local.inUse && s.models.length > 0);
  const empty = local.servers.find((s) => s.models.length === 0);
  if (servers.length === 0 && !offerInstall) return null;
  return (
    <div class="mt-4 rounded-md border border-line px-4 py-3">
      <div class="text-sm font-medium text-ink">{t('welcome.local.title')}</div>
      {servers.length > 0 ? (
        servers.map((s) => (
          <form method="post" action="/welcome/ai/local" class="mt-2">
            <input type="hidden" name="engine" value={s.engine} />
            <input type="hidden" name="base" value={s.base} />
            <p data-ui="hint" class="text-note leading-5 text-ink-faint">
              {t('welcome.local.found', { name: s.name, host: s.host, n: s.models.length })}{' '}
              {s.engine === 'local_api'
                ? t('welcome.local.contextOllama')
                : t('welcome.local.contextOther')}
            </p>
            <div class="mt-2.5 flex flex-wrap items-end gap-2">
              <Select name="model" aria-label={t('welcome.local.modelOn', { name: s.name })} class="min-w-[12rem] flex-1">
                {s.models.map((m) => (
                  <option value={m} selected={m === s.preferred} translate="no">
                    {m}
                  </option>
                ))}
              </Select>
              <Button variant="secondary">
                {offerInstall ? t('welcome.local.use') : t('welcome.local.useFirst')}
              </Button>
            </div>
          </form>
        ))
      ) : empty ? (
        <p data-ui="hint" class="mt-1 text-note leading-5 text-ink-faint">
          {tRich('welcome.local.empty', { name: empty.name }, { link: toLocalSetup })}
        </p>
      ) : (
        <p data-ui="hint" class="mt-1 text-note leading-5 text-ink-faint">
          {tRich('welcome.local.install', {}, { link: toLocalSetup })}
        </p>
      )}
    </div>
  );
};

const AiStep: FC<WelcomeProps> = ({ ai, steps }) => {
  const connected = ai.engines.filter((e) => e.ok);
  const done = steps.find((s) => s.key === 'ai')?.done ?? false;
  return (
    <StepCard step="ai" done={done}>
      {connected.length > 0 ? (
        <>
          <p data-ui="hint" class="text-sm text-ink-muted">
            {t('welcome.ai.detected')}
          </p>
          <ul class="mt-3 space-y-1.5">
            {connected.map((e) => (
              <li class="flex items-center gap-2 text-sm text-ink">
                <MarkIcon kind="check" class="text-ok" />
                <span class="font-medium" translate="no">
                  {e.label}
                </span>
                <span class="text-ink-faint">— {e.detail}</span>
              </li>
            ))}
          </ul>
          <div class="mt-4 flex flex-wrap items-center gap-2">
            <ActionForm action="/welcome/ai/continue">
              <Button>{t('welcome.continue')}</Button>
            </ActionForm>
            <ActionForm action="/welcome/ai/test">
              <Button variant="violet" title={t('welcome.ai.test.title')}>
                {t('welcome.ai.test')}
              </Button>
            </ActionForm>
            <Hint>{t('welcome.ai.test.hint')}</Hint>
          </div>
          <LocalModelCard local={ai.local} offerInstall={false} />
        </>
      ) : (
        <>
          <p data-ui="hint" class="text-sm text-ink-muted">
            {t('welcome.ai.none')}
          </p>
          <LocalModelCard local={ai.local} offerInstall />
          <ul class="mt-4 grid gap-3 lg:grid-cols-2">
            {ENGINE_CARDS.map((card) => {
              const status = ai.engines.find((e) => e.id === card.id);
              return (
                <li class="rounded-md border border-line px-4 py-3">
                  <div class="text-sm font-medium text-ink">{t(card.title)}</div>
                  <p data-ui="hint" class="mt-1 text-note leading-5 text-ink-faint">{t(card.how)}</p>
                  {status?.keyEnvVar && (
                    <form
                      method="post"
                      action="/welcome/ai/key"
                      class="mt-2.5 flex flex-wrap items-end gap-2"
                    >
                      <input type="hidden" name="provider" value={card.id} />
                      <Input
                        type="password"
                        name="key"
                        required
                        autocomplete="off"
                        spellcheck="false"
                        aria-label={t('welcome.ai.keyLabel', { engine: status.label })}
                        placeholder={t('welcome.ai.keyPlaceholder')}
                        mono
                        class="min-w-[12rem] flex-1"
                      />
                      <Button variant="secondary">
                        {t('common.save')}
                      </Button>
                    </form>
                  )}
                  {status && (
                    <p data-ui="hint" class="mt-2 text-meta text-ink-faint">{t('welcome.ai.rightNow', { detail: status.detail })}</p>
                  )}
                  {card.env && (
                    <p data-ui="hint" class="mt-1 text-meta text-ink-faint">
                      {tRich('welcome.ai.envFile', { name: card.env }, { code: asCode })}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          <div class="mt-4 flex flex-wrap items-center gap-2">
            <Button href="/welcome">{t('welcome.ai.checkAgain')}</Button>
            <Hint>
              {tRich('welcome.ai.docs', {}, {
                link: (words) => (
                  <a href="https://github.com/kereneyal/renaski/blob/main/docs/ai-engines.md" class={QUIET_LINK}>
                    {words}
                  </a>
                ),
              })}
            </Hint>
          </div>
        </>
      )}
    </StepCard>
  );
};

/* ---------- step 2 ---------- */

const SearchStep: FC<WelcomeProps> = ({ search, steps }) => {
  const done = steps.find((s) => s.key === 'search')?.done ?? false;
  const last = search.last;
  return (
    <StepCard step="search" done={done}>
      {done ? (
        <>
          <p class="text-sm text-ink">
            <MarkIcon kind="check" class="me-1 inline text-ok" />
            {tRich('welcome.search.stored', { n: search.jobCount }, { b: bold })}
            {last && (
              <>
                {' '}
                {t('welcome.search.last', {
                  fetched: last.fetched,
                  sources: last.sources,
                  failed: last.failed,
                  duration: formatDuration(last.durationMs),
                  stored: last.stored,
                })}
              </>
            )}
          </p>
          <div class="mt-4 flex flex-wrap items-center gap-2">
            <Button href={continueHref('search')}>{t('welcome.continue')}</Button>
            <ActionForm action="/welcome/search">
              <Button variant="secondary">{t('welcome.search.again')}</Button>
            </ActionForm>
          </div>
        </>
      ) : (
        <>
          <p data-ui="hint" class="text-sm text-ink-muted">
            {t('welcome.search.intro', { n: search.aggregators })}
          </p>
          <More class="mt-1">
            {t('welcome.search.more')}
          </More>
          {last && last.fetched === 0 && (
            <p class="mt-2 text-note leading-5 text-warn">
              {t('welcome.search.nothing', { n: last.sources })}
            </p>
          )}
          {search.runningRunId ? (
            <div class="mt-4">
              <Button href={`/runs/fetch-now/${search.runningRunId}`}>{t('welcome.search.watch')}</Button>
            </div>
          ) : (
            <form method="post" action="/welcome/search" class="mt-4">
              <Button>{t('welcome.search.run')}</Button>
            </form>
          )}
        </>
      )}
    </StepCard>
  );
};

/* ---------- step 3 ---------- */

const ProfileStep: FC<WelcomeProps> = ({ profile, steps }) => {
  const done = steps.find((s) => s.key === 'profile')?.done ?? false;
  const d = profile.draft;
  return (
    <StepCard step="profile" done={done}>
      {d ? (
        <>
          <p data-ui="hint" class="text-sm text-ink-muted">{t('welcome.draft.from', { name: d.resumeName })}</p>
          <p class="mt-2 text-sm leading-6 text-ink">
            {/* Two sentences, each whole: who the resume says you are, then what the search will look for. */}
            {tRich(
              'welcome.draft.youAre',
              {
                titled: d.title ? 'yes' : 'no',
                title: d.title ?? '',
                tools: d.primarySkills.length > 0 ? 'yes' : 'no',
                skills: d.primarySkills.join(', '),
                more: d.skillCount,
              },
              { b: bold },
            )}{' '}
            {tRich(
              d.asNew ? 'welcome.draft.huntNew' : 'welcome.draft.hunt',
              {
                name: d.profileName,
                level: d.seniority ? 'yes' : 'no',
                seniority: d.seniority ?? '',
                typed: d.roleTypes.length > 0 ? 'yes' : 'no',
                roles: d.roleTypes.join(' / '),
              },
              { b: bold },
            )}
          </p>
          {d.warnings.length > 0 && (
            <p class="mt-2 text-note leading-5 text-warn">{t('welcome.draft.note', { warnings: d.warnings.join('; ') })}</p>
          )}
          <div class="mt-4 flex flex-wrap items-center gap-2">
            {d.asNew ? (
              <>
                <ActionForm action="/welcome/profile/create" hidden={{ resumeId: d.resumeId }}>
                  <Button>{t('welcome.draft.create')}</Button>
                </ActionForm>
                <Button href="/welcome?step=profile" variant="secondary">
                  {t('ui.cancel')}
                </Button>
              </>
            ) : (
              <>
                {d.changed.length > 0 ? (
                  <ActionForm action="/welcome/profile/apply" hidden={{ resumeId: d.resumeId }}>
                    <Button>{t('welcome.draft.apply')}</Button>
                  </ActionForm>
                ) : (
                  <Button href={continueHref('profile')}>{t('welcome.continue')}</Button>
                )}
                <ActionForm
                  action={`/settings/profiles/${profile.id}/fill-from-resume`}
                  hidden={{ resumeId: d.resumeId }}
                >
                  <Button variant="secondary">{t('welcome.draft.adjust')}</Button>
                </ActionForm>
              </>
            )}
          </div>
          <Hint class="mt-3">
            {d.asNew
              ? t('welcome.draft.hintNew')
              : t('welcome.draft.hint')}
          </Hint>
        </>
      ) : done ? (
        <>
          <p class="text-sm text-ink">
            <MarkIcon kind="check" class="me-1 inline text-ok" />
            {tRich(
              'welcome.profile.done',
              {
                name: profile.name,
                typed: profile.roleTypes.length > 0 ? 'yes' : 'no',
                roles: profile.roleTypes.join(' / '),
                stacked: profile.stackRequired.length > 0 ? 'yes' : 'no',
                stack: profile.stackRequired.join(', '),
              },
              { b: bold },
            )}
          </p>
          <div class="mt-4 flex flex-wrap items-center gap-2">
            <Button href={continueHref('profile')}>{t('welcome.continue')}</Button>
            <Button href="/settings?tab=profile" variant="secondary">
              {t('welcome.profile.adjust')}
            </Button>
          </div>
          <details class="mt-5 rounded-md border border-line">
            <summary class="cursor-pointer select-none px-4 py-2.5 text-note font-medium text-ink hover:text-accent-strong">
              {t('welcome.profile.another.summary')}
            </summary>
            <div class="space-y-3 border-t border-line px-4 py-4">
              <Hint class="!mt-0">
                {t('welcome.profile.another.hint')}
              </Hint>
              <form
                method="post"
                action="/welcome/resume"
                enctype="multipart/form-data"
                class="flex flex-wrap items-end gap-3"
              >
                <input type="hidden" name="mode" value="new" />
                <Field label={t('welcome.profile.another.file')} class="min-w-0 flex-1">
                  <input
                    type="file"
                    name="file"
                    accept={ACCEPTED_EXTENSIONS.join(',')}
                    required
                    class={`block w-full text-sm text-ink-muted ${FILE_INPUT_CLASS}`}
                  />
                </Field>
                <Button variant="secondary">{t('welcome.profile.another.upload')}</Button>
              </form>
              {profile.resumes.length > 0 && (
                <form method="post" action="/welcome/resume" class="flex flex-wrap items-end gap-3">
                  <input type="hidden" name="mode" value="new" />
                  <Field label={t('welcome.profile.another.existing')} class="min-w-0 flex-1">
                    <Select name="resumeId">
                      {profile.resumes.map((r) => (
                        <option value={r.id} translate="no">
                          {r.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button variant="secondary">{t('welcome.profile.useResume')}</Button>
                </form>
              )}
            </div>
          </details>
        </>
      ) : (
        <>
          <p data-ui="hint" class="text-sm text-ink-muted">
            {t('welcome.profile.intro', { cost: profile.scanCost })}
          </p>
          <form
            method="post"
            action="/welcome/resume"
            enctype="multipart/form-data"
            class="mt-4 flex flex-wrap items-end gap-3"
            data-needs-file
          >
            <Field label={t('welcome.profile.file')} hint={t('welcome.profile.file.hint', { formats: ACCEPTED_EXTENSIONS.join(', ') })} class="min-w-0 flex-1">
              <input
                type="file"
                name="file"
                accept={ACCEPTED_EXTENSIONS.join(',')}
                required
                class={`block w-full text-sm text-ink-muted ${FILE_INPUT_CLASS}`}
              />
            </Field>
            <Button>{t('welcome.profile.upload')}</Button>
          </form>
          <script dangerouslySetInnerHTML={{ __html: NEEDS_FILE_JS }} />
          {profile.resumes.length > 0 && (
            <form method="post" action="/welcome/resume" class="mt-3 flex flex-wrap items-end gap-3">
              <Field label={t('welcome.profile.existing')} class="min-w-0 flex-1">
                <Select name="resumeId">
                  {profile.resumes.map((r) => (
                    <option value={r.id} translate="no">
                      {r.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button variant="secondary">{t('welcome.profile.useResume')}</Button>
            </form>
          )}
          <details class="mt-5 rounded-md border border-line">
            <summary class="cursor-pointer select-none px-4 py-2.5 text-note font-medium text-ink hover:text-accent-strong">
              {t('welcome.profile.questions')}
            </summary>
            <form method="post" action="/welcome/profile" class="space-y-4 border-t border-line px-4 py-4">
              <Field
                label={t('welcome.profile.stack')}
                hint={t('welcome.profile.stack.hint')}
              >
                <Input
                  type="text"
                  name="stackRequired"
                  placeholder={t('welcome.profile.stack.placeholder')}
                  value={profile.stackRequired.join(', ')}
                />
              </Field>
              <Field label={t('welcome.profile.roles')} hint={t('welcome.profile.roles.hint')}>
                <Input
                  type="text"
                  name="roleTypes"
                  placeholder={t('welcome.profile.roles.placeholder')}
                  value={profile.roleTypes.join(', ')}
                />
              </Field>
              <fieldset>
                <legend class="text-label text-ink">{t('welcome.profile.seniority')}</legend>
                <div class="mt-2 flex flex-wrap gap-1.5">
                  {SENIORITY_LEVELS.map((s) => (
                    <PillCheckbox name="seniority" value={s} checked={profile.seniority.includes(s)}>
                      {/* The level as the profile stores it and postings write it: a term, in every language. */}
                      <span translate="no">{s}</span>
                    </PillCheckbox>
                  ))}
                </div>
              </fieldset>
              <Button>{t('welcome.profile.save')}</Button>
            </form>
          </details>
        </>
      )}
    </StepCard>
  );
};

/* ---------- where and on what terms ---------- */

const PlaceStep: FC<WelcomeProps> = ({ place, steps }) => {
  const done = steps.find((s) => s.key === 'place')?.done ?? false;
  return (
    <StepCard step="place" done={done}>
      <p data-ui="hint" class="text-sm text-ink-muted">
        {t('welcome.place.intro')}
      </p>
      <form method="post" action="/welcome/place" class="mt-4 space-y-5">
        <Field label={t('settings.iLiveIn')} hint={t('settings.notAPlaceThisSearch')}>
          <Select name="residence" required>
            <option value="" selected={!place.residence}>
              {t('settings.notSet')}
            </option>
            {COUNTRIES.map((c) => (
              <option value={c.code} selected={place.residence === c.code}>
                {c.flag} {placeName(c.code)}
              </option>
            ))}
          </Select>
        </Field>
        <fieldset>
          <legend class="text-label text-ink">{t('settings.ifTheRoleIsSomewhere')}</legend>
          <div class="mt-1.5 grid gap-2 sm:grid-cols-3">
            {RELOCATION_CODES.map((r) => (
              <Radio name="relocation" value={r} checked={place.relocation === r} title={t(RELOCATION_LABEL[r])}>
                {t(RELOCATION_HINT[r])}
              </Radio>
            ))}
          </div>
        </fieldset>
        <TagListInput
          label={t('welcome.place.where')}
          hint={t('welcome.place.where.hint')}
          more={t('welcome.place.where.more')}
          name="countries"
          values={place.countries}
          placeholder={t('welcome.place.where.placeholder')}
          rows={1}
          picker="countries"
        />
        <fieldset>
          <legend class="text-label text-ink">{t('welcome.place.how')}</legend>
          <Hint>{t('welcome.place.how.hint')}</Hint>
          <div class="mt-1.5 flex flex-wrap gap-1.5">
            {PROFILE_WORKPLACES.map((w) => (
              <PillCheckbox name="workplace" value={w} checked={place.workplace.includes(w)}>
                {workplaceName(w)}
              </PillCheckbox>
            ))}
          </div>
        </fieldset>
        <fieldset class="space-y-4">
          <legend class="text-label text-ink">{t('welcome.place.terms')}</legend>
          {/* ADR 1008: the floor in the person's own money; the save derives the USD a year it compares. */}
          <Field label={t('settings.minSalary')} hint={t('settings.n0NoSalaryFilter')}>
            <div class="flex gap-2">
              <Input type="number" name="minSalaryAmount" min="0" step="100" value={place.minSalaryAmount} class="min-w-0 flex-1" />
              <Select name="minSalaryCurrency" aria-label={t('settings.minSalaryCurrency')} class="!w-24 shrink-0">
                {currencyCodes().map((code) => (
                  <option value={code} selected={code === place.minSalaryCurrency} translate="no">
                    {code}
                  </option>
                ))}
              </Select>
              <Select name="minSalaryPeriod" aria-label={t('settings.minSalaryPeriod')} class="!w-32 shrink-0">
                <option value="year" selected={place.minSalaryPeriod === 'year'}>
                  {t('settings.salaryPer.year')}
                </option>
                <option value="month" selected={place.minSalaryPeriod === 'month'}>
                  {t('settings.salaryPer.month')}
                </option>
              </Select>
            </div>
          </Field>
          <TagListInput
            label={t('settings.dealBreakers')}
            hint={t('settings.dealBreakersHint')}
            more={t('settings.dealBreakersMore')}
            name="dealBreakers"
            values={place.dealBreakers}
            split="lines"
            placeholder={t('settings.dealBreakersPlaceholder')}
          />
        </fieldset>
        <div class="flex flex-wrap items-center gap-2">
          <Button>{t('welcome.place.save')}</Button>
          {done && (
            <Button href={continueHref('place')} variant="secondary">
              {t('welcome.continue')}
            </Button>
          )}
        </div>
      </form>
    </StepCard>
  );
};

/** One line under each relocation choice, as catalog keys (the same lines Settings shows). */
const RELOCATION_HINT = {
  no: 'relocation.hint.no',
  yes: 'relocation.hint.yes',
  sponsorship: 'relocation.hint.sponsorship',
} as const satisfies Record<RelocationCode, MessageKey>;

/* ---------- proven achievements (Career Master) ---------- */

const CareerStep: FC<WelcomeProps> = ({ career, steps }) => {
  const done = steps.find((s) => s.key === 'career')?.done ?? false;
  return (
    <StepCard step="career" done={done}>
      <p data-ui="hint" class="text-sm text-ink-muted">
        {t('welcome.career.intro')}
      </p>
      {career.sourceId === null ? (
        <>
          <form
            method="post"
            action="/welcome/career/import"
            enctype="multipart/form-data"
            class="mt-4 flex flex-wrap items-end gap-3"
            data-needs-file
          >
            <Field label={t('welcome.career.file')} hint={t('welcome.career.file.hint', { formats: ACCEPTED_EXTENSIONS.join(', ') })} class="min-w-0 flex-1">
              <input
                type="file"
                name="file"
                accept={ACCEPTED_EXTENSIONS.join(',')}
                required
                class={`block w-full text-sm text-ink-muted ${FILE_INPUT_CLASS}`}
              />
            </Field>
            <Button>{t('welcome.career.import')}</Button>
          </form>
          <script dangerouslySetInnerHTML={{ __html: NEEDS_FILE_JS }} />
          <details class="mt-5 rounded-md border border-line">
            <summary class="cursor-pointer select-none px-4 py-2.5 text-note font-medium text-ink hover:text-accent-strong">
              {t('welcome.career.paste.summary')}
            </summary>
            <form method="post" action="/welcome/career/paste" class="space-y-3 border-t border-line px-4 py-4">
              <Field label={t('welcome.career.paste.label')}>
                <textarea
                  name="text"
                  rows={8}
                  required
                  minlength={CAREER_PASTE_MIN}
                  class="block w-full rounded-md border border-control bg-surface-raised px-3 py-2 text-sm text-ink"
                />
              </Field>
              <Button variant="secondary">{t('welcome.career.paste.save')}</Button>
            </form>
          </details>
        </>
      ) : (
        <>
          <p class="mt-3 text-sm text-ink">
            {tRich('welcome.career.progress', { confirmed: career.confirmed, goal: CAREER_GOAL }, { b: bold })}
          </p>
          {career.offered.length > 0 ? (
            <>
              <p class="mt-3 text-label text-ink">{t('welcome.career.offered')}</p>
              <ul class="mt-2 divide-y divide-line rounded-md border border-line">
                {career.offered.map((item) => (
                  <li class="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                    <div class="min-w-0 flex-1">
                      <p class="text-sm text-ink" translate="no" dir="auto">
                        {item.text}
                      </p>
                      <div class="mt-1 flex flex-wrap gap-1.5">
                        <Badge tone="neutral">{t(KIND_KEY[item.kind])}</Badge>
                        <Badge tone="ok">{t(EVIDENCE_KEY[item.evidenceLevel])}</Badge>
                      </div>
                    </div>
                    <div class="flex shrink-0 flex-wrap gap-2">
                      <ActionForm action={`/welcome/career/items/${item.id}/confirm`} hidden={{ version: item.version }}>
                        <Button size="sm">{t('welcome.career.confirm')}</Button>
                      </ActionForm>
                      <ActionForm action={`/welcome/career/items/${item.id}/reject`} hidden={{ version: item.version }}>
                        <Button size="sm" variant="secondary">
                          {t('welcome.career.reject')}
                        </Button>
                      </ActionForm>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p data-ui="hint" class="mt-3 text-sm text-ink-muted">
              {t('welcome.career.noneLeft')}
            </p>
          )}
          <Hint class="mt-3">{t('welcome.career.why')}</Hint>
          <div class="mt-4 flex flex-wrap items-center gap-2">
            {done && <Button href={continueHref('career')}>{t('welcome.continue')}</Button>}
            <Button href={`/career?source=${career.sourceId}`} variant="secondary">
              {t('welcome.career.open')}
            </Button>
          </div>
        </>
      )}
    </StepCard>
  );
};

/* ---------- your routine ---------- */

/** The two ways the wizard offers; "only during these hours" lives in Settings, with its window. */
const ROUTINE_ALERT_MODES = ['instant', 'digest'] as const;
const DAY_HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number): string => `${String(h).padStart(2, '0')}:00`;

const HourPick: FC<{ name: string; value: number; label: string }> = ({ name, value, label }) => (
  <Field label={label} class="w-32">
    <Select name={name}>
      {DAY_HOURS.map((h) => (
        <option value={String(h)} selected={h === value}>
          {hourLabel(h)}
        </option>
      ))}
    </Select>
  </Field>
);

const RoutineStep: FC<WelcomeProps> = ({ routine, steps }) => {
  const done = steps.find((s) => s.key === 'routine')?.done ?? false;
  const s = routine.schedule;
  // A schedule set in Settings as "only during these hours" stays so unless the person picks here.
  const mode = s.alerts.mode === 'digest' ? 'digest' : 'instant';
  return (
    <StepCard step="routine" done={done}>
      <p data-ui="hint" class="text-sm text-ink-muted">
        {t('welcome.routine.intro')}
      </p>
      <form method="post" action="/welcome/routine" class="mt-4 space-y-5">
        {/* What this step does not ask keeps its stored value: the days and the alert window. */}
        {s.fetch.days.map((d) => (
          <input type="hidden" name="fetchDays" value={String(d)} />
        ))}
        <Field label={t('settings.timeZone')} hint={t('settings.timeZoneHint')} class="w-full max-w-sm">
          {/* IANA zone ids: data, in every language. */}
          <Input type="text" name="timezone" value={s.timezone} list="welcome-zones" autocomplete="off" spellcheck="false" translate="no" required />
          <datalist id="welcome-zones">
            {routine.zones.map((z) => (
              <option value={z} />
            ))}
          </datalist>
        </Field>
        <fieldset>
          <legend class="text-label text-ink">{t('settings.checkForJobs')}</legend>
          <div class="mt-1.5 flex flex-wrap items-end gap-3">
            <Field label={t('settings.howOften')} class="w-44">
              <Select name="fetchEvery">
                {FETCH_EVERY.map((e) => (
                  <option value={e} selected={e === s.fetch.every}>
                    {describeCadence(e)}
                  </option>
                ))}
              </Select>
            </Field>
            <HourPick name="fetchFrom" value={s.fetch.from} label={t('settings.from')} />
            <HourPick name="fetchTo" value={s.fetch.to} label={t('settings.toInclusive')} />
          </div>
        </fieldset>
        <fieldset>
          <legend class="text-label text-ink">{t('welcome.routine.matches')}</legend>
          <div class="mt-1.5 grid gap-2 sm:grid-cols-2">
            {ROUTINE_ALERT_MODES.map((m) => (
              <Radio name="alertMode" value={m} checked={m === mode} title={t(`settings.alertMode.${m}`)}>
                {t(`settings.alertMode.${m}.body`)}
              </Radio>
            ))}
          </div>
          <div class="mt-3">
            <HourPick name="digestAt" value={s.alerts.digestAt[0] ?? DEFAULT_DIGEST_HOUR} label={t('welcome.routine.digestAt')} />
          </div>
        </fieldset>
        <div class="flex flex-wrap items-center gap-2">
          <Button>{t('welcome.place.save')}</Button>
          {done && (
            <Button href={continueHref('routine')} variant="secondary">
              {t('welcome.continue')}
            </Button>
          )}
        </div>
      </form>
    </StepCard>
  );
};

/** The recap's hour when none is stored (user-schedule.ts:defaultSchedule). */
const DEFAULT_DIGEST_HOUR = 9;

/** The shortest paste the career step reads — Career Master's own floor (routes/career.tsx). */
const CAREER_PASTE_MIN = 50;

/* ---------- step 4 ---------- */

const SourcesStep: FC<WelcomeProps> = ({ sources, steps }) => {
  const done = steps.find((s) => s.key === 'sources')?.done ?? false;
  const waiting = sources.suggestions.filter((s) => s.state !== 'on').length;
  return (
    <StepCard step="sources" done={done}>
      {sources.suggestions.length === 0 ? (
        <p data-ui="hint" class="text-sm text-ink-muted">
          {sources.packs.length > 0
            ? t('welcome.sources.onlyPacks')
            : t('welcome.sources.nothing')}
        </p>
      ) : (
        <>
          <p data-ui="hint" class="text-sm text-ink-muted">
            {t('welcome.sources.intro')}
          </p>
          <ul class="mt-3 divide-y divide-line rounded-md border border-line">
            {sources.suggestions.map((s) => (
              <li class="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                <span class="min-w-0">
                  <span class="block truncate font-medium text-ink" translate="no">
                    {s.name}
                  </span>
                  <span class="block truncate text-note text-ink-faint">{s.reason}</span>
                </span>
                <Badge tone={s.state === 'on' ? 'ok' : 'neutral'}>{t(SOURCE_STATE[s.state])}</Badge>
              </li>
            ))}
          </ul>
        </>
      )}
      {sources.packs.length > 0 && (
        <div class="mt-4">
          <p class="text-label text-ink">{t('welcome.packs.title')}</p>
          <Hint>
            {t('welcome.packs.hint')}
          </Hint>
          <More summary={t('welcome.packs.more')} class="mt-1">
            {/* A pack's name and blurb are the catalog's own (starter-packs/catalog.json), in English. */}
            {sources.packs.map((pack) => (
              <p lang="en">
                <span class="font-medium text-ink-muted">{pack.label}:</span> {pack.blurb}
              </p>
            ))}
          </More>
          <ul class="mt-2 divide-y divide-line rounded-md border border-line">
            {sources.packs.map((p) => (
              <li class="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                <span class="min-w-0">
                  <span class="block font-medium text-ink">
                    <span lang="en">{p.label}</span>{' '}
                    <span class="font-normal text-ink-faint tabular-nums">
                      {t('welcome.packs.count', { count: p.count, tracked: p.tracked })}
                    </span>
                  </span>
                </span>
                <ActionForm action="/companies/starter-pack" hidden={{ segment: p.id, next: 'welcome' }}>
                  <Button size="sm" variant="secondary">
                    {t('welcome.packs.preview')}
                  </Button>
                </ActionForm>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div class="mt-4 flex flex-wrap items-center gap-2">
        {waiting > 0 && (
          <ActionForm action="/companies/suggested/all" hidden={{ next: 'welcome' }} once>
            <Button>{t('welcome.sources.enableAll', { n: waiting })}</Button>
          </ActionForm>
        )}
        <Button href={continueHref('sources')} variant={waiting > 0 ? 'secondary' : 'primary'}>
          {waiting > 0 ? t('welcome.sources.skip') : t('welcome.continue')}
        </Button>
      </div>
    </StepCard>
  );
};

/* ---------- step 5 ---------- */

const MatchesStep: FC<WelcomeProps> = (p) => {
  const { matches, steps } = p;
  // A pass in flight already scored a few rows — show the running copy, not "0 of 3".
  const done = (steps.find((s) => s.key === 'matches')?.done ?? false) && !matches.runningRunId;
  return (
    <StepCard step="matches" done={done}>
      {done ? (
        <>
          <p class="text-sm text-ink">
            <MarkIcon kind="check" class="me-1 inline text-ok" />
            {tRich('welcome.matches.summary', { matches: matches.matchCount, scored: matches.scoredCount, min: matches.minFitScore }, { b: bold })}
            {matches.top.length > 0 && <> {t('welcome.matches.top')}</>}
          </p>
          {matches.top.length > 0 && (
            <ul class="mt-3 divide-y divide-line rounded-md border border-line">
              {matches.top.map((j) => (
                <li>
                  <a
                    href={`/jobs/${j.id}`}
                    class="flex items-center justify-between gap-4 px-4 py-2.5 text-sm transition-colors duration-150 hover:bg-surface-overlay/50"
                  >
                    <span class="min-w-0">
                      <span class="block truncate font-medium text-ink" translate="no">
                        {j.title}
                      </span>
                      <span class="block truncate text-note text-ink-faint" translate="no">
                        {j.companyName}
                      </span>
                    </span>
                    <FitBadge score={j.fitScore} label={t('welcome.matches.badge')} />
                  </a>
                </li>
              ))}
            </ul>
          )}
          {matches.waiting > 0 && (
            <p data-ui="hint" class="mt-3 text-note leading-5 text-ink-faint">
              {t('welcome.matches.waiting', { n: matches.waiting, batch: SCORE_BATCH, cost: matches.scoreCost })}
            </p>
          )}
          <div class="mt-4 flex flex-wrap items-center gap-2">
            <ScoreOrWatch {...p} />
          </div>
        </>
      ) : (
        <>
          <p data-ui="hint" class="text-sm text-ink-muted">
            {t('welcome.matches.intro', { batch: SCORE_BATCH, cost: matches.scoreCost })}
          </p>
          {matches.waiting === 0 && (
            <p class="mt-2 text-note leading-5 text-warn">
              {t('welcome.matches.noneWaiting')}
            </p>
          )}
          <div class="mt-4 flex flex-wrap items-center gap-2">
            <ScoreOrWatch {...p} />
          </div>
        </>
      )}
    </StepCard>
  );
};

/** The score button (or the live-run link), plus the closing "Start the hourly watch". */
const ScoreOrWatch: FC<WelcomeProps> = ({ matches, fetchingEnabled, telegramEnabled, steps }) => {
  const done = steps.find((s) => s.key === 'matches')?.done ?? false;
  return (
    <>
      {matches.runningRunId ? (
        <Button href={`/target/runs/${matches.runningRunId}`} variant="secondary">
          {t('welcome.matches.watch')}
        </Button>
      ) : matches.waiting > 0 ? (
        <ActionForm action="/welcome/score">
          <Button variant="violet">
            {done ? t('welcome.matches.scoreMore', { n: SCORE_BATCH }) : t('welcome.matches.score')}
          </Button>
        </ActionForm>
      ) : null}
      <ActionForm action="/welcome/finish">
        <Button variant={done || matches.waiting === 0 ? 'primary' : 'secondary'}>
          {fetchingEnabled ? t('welcome.finish') : t('welcome.startWatch')}
        </Button>
      </ActionForm>
      {!telegramEnabled && (
        <Hint>
          {tRich('welcome.matches.phone', {}, {
            link: (words) => (
              <a href="/settings?tab=notifications" class={QUIET_LINK}>
                {words}
              </a>
            ),
          })}
        </Hint>
      )}
    </>
  );
};

/* ---------- ready to work ---------- */

/**
 * The wizard's last screen: what setup produced, a row each with the page
 * that changes it, the closing action, and the first three things to do.
 */
const ReadyScreen: FC<WelcomeProps> = ({ setupCompleted, fetchingEnabled, matches, ready }) => (
  <div class="space-y-4">
    <Card>
      <h2 class="text-entity text-ink">{t('welcome.ready.title')}</h2>
      <p data-ui="hint" class="mt-1 text-sm text-ink-muted">
        {t('welcome.ready.intro')}
      </p>
      <ul class="mt-3 divide-y divide-line rounded-md border border-line">
        {ready.rows.map((row) => (
          <li class="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
            <span class="flex min-w-0 items-center gap-2.5">
              <span
                class={`grid h-5 w-5 shrink-0 place-items-center rounded-full ${row.ok ? 'bg-ok/10 text-ok' : 'bg-surface-overlay text-ink-faint'}`}
                aria-hidden="true"
              >
                {row.ok ? <MarkIcon kind="check" /> : '·'}
              </span>
              <span class="min-w-0">
                <span class="block text-label text-ink">
                  {row.label}
                  <span class="sr-only"> {row.ok ? t('welcome.ready.okSr') : t('welcome.ready.todoSr')}</span>
                </span>
                <span class="block truncate text-note text-ink-muted" translate={row.key === 'profile' ? 'no' : undefined}>
                  {row.value}
                </span>
              </span>
            </span>
            <a href={row.href} class={`shrink-0 text-note ${QUIET_LINK}`}>
              {row.ok ? t('welcome.ready.edit') : t('welcome.ready.setUp')}
            </a>
          </li>
        ))}
      </ul>
      <div class="mt-4 flex flex-wrap items-center gap-2">
        {setupCompleted && fetchingEnabled ? (
          <Button href="/">{t('welcome.done.overview')}</Button>
        ) : (
          <ActionForm action="/welcome/finish">
            <Button>{fetchingEnabled ? t('welcome.finish') : t('welcome.startWatch')}</Button>
          </ActionForm>
        )}
        {matches.waiting > 0 && (
          <ActionForm action="/welcome/score">
            <Button variant="violet">{t('welcome.matches.scoreMore', { n: SCORE_BATCH })}</Button>
          </ActionForm>
        )}
      </div>
    </Card>
    {ready.next && (
      <Card>
        <h2 class="text-entity text-ink">{t('welcome.ready.next')}</h2>
        <ol class="mt-3 space-y-3">
          {ready.next.map((thing, i) => (
            <li class="flex gap-3 text-sm">
              <span
                class="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-surface-overlay text-meta font-medium text-ink-faint"
                aria-hidden="true"
              >
                {i + 1}
              </span>
              <span class="min-w-0">
                {thing.href ? (
                  <a href={thing.href} class={`block ${QUIET_LINK}`}>
                    {thing.title}
                  </a>
                ) : (
                  <span class="block font-medium text-ink">{thing.title}</span>
                )}
                <span class="block text-note leading-5 text-ink-muted">{thing.body}</span>
              </span>
            </li>
          ))}
        </ol>
      </Card>
    )}
    <p data-ui="hint" class="text-note leading-5 text-ink-faint">
      {tRich('welcome.ready.later', {}, {
        career: (words) => (
          <a href="/career" class={QUIET_LINK}>
            {words}
          </a>
        ),
        alerts: (words) => (
          <a href="/settings?tab=notifications" class={QUIET_LINK}>
            {words}
          </a>
        ),
        backup: (words) => (
          <a href="/settings/data" class={QUIET_LINK}>
            {words}
          </a>
        ),
      })}
    </p>
  </div>
);

/** Step 2's country field: the chip editor, then the gazetteer suggestions on top of it. */
const SEARCH_BOOT = `
import { mountChipEditors } from '/static/chips.mjs';
mountChipEditors();
import { mountCountryPickers } from '/static/countries.mjs';
mountCountryPickers();
`;
