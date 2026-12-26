import type { TelemetryConsentState } from '../../telemetry/consent';
import { PreOnboardingConsentDisclosure } from './telemetry-consent-card';
/** @jsxImportSource hono/jsx */
import type { FC, PropsWithChildren } from 'hono/jsx';
import { Layout } from '../layout';
import {
  ActionForm,
  Button,
  Card,
  Checkbox,
  Code,
  Disclosure,
  Field,
  FILE_INPUT_CLASS,
  FitBadge,
  Flash,
  Hint,
  Input,
  MarkIcon,
  NEEDS_FILE_JS,
  Notice,
  PillCheckbox,
  Radio,
  Select,
  TagListInput,
} from '../ui';
import type { FlashMessage } from '../flash';
import { ACCEPTED_EXTENSIONS } from '../../resume/resume-text';
import type { AiProviderId } from '../../ai-engine';
import { previousStep, setupProgress, stepNumber, type WelcomeStep } from '../welcome-steps';
import type { LocalSetupView } from '../../local-ai/store';
import { LocalAiSetup } from './local-ai-card';
import { TitleFields } from './title-picker';
import { LanguageMenu } from '../language-menu';
import { PROFILE_WORKPLACES, type WorkplaceCode } from '../../location';
import { placeName } from '../../i18n/places';
import { COUNTRIES } from '../../countries';
import { currencyCodes } from '../../currency';
import { RELOCATION_CODES, RELOCATION_LABEL, type RelocationCode } from '../../eligibility';
import type { TitleSettings } from '../../job-titles/gate';
import type { MessageKey } from '../../i18n/catalog';
import type { RecommendedSource } from '../welcome-sources';
import type { FirstSearchFunnel } from '../welcome-funnel';
import type { PackOffer } from '../pack-offers';
import type { FetchRun } from '../fetch-runs';
import { t } from '../../i18n/t';
import { tRich } from '../rich';

export interface EngineStatusRow {
  id: AiProviderId;
  label: string;
  ok: boolean;
  detail: string;
  keyEnvVar: string | null;
}

export interface LastSearch {
  fetched: number;
  sources: number;
  failed: number;
  stored: number;
  durationMs: number;
  abortedReason: string | null;
  failedSources: string[];
  /** The run's stages, read off its counters (welcome-funnel.ts). */
  funnel: FirstSearchFunnel;
}

export interface ProfileDraftCard {
  resumeId: number;
  resumeName: string;
  title: string | null;
  primarySkills: string[];
  skillCount: number;
  seniority: string | null;
  roleTypes: string[];
  changed: string[];
  warnings: string[];
}

export interface SearchResultJob {
  id: number;
  title: string;
  companyName: string;
  location: string;
  fitScore: number | null;
}

export interface WelcomeProps {
  steps: { key: WelcomeStep; done: boolean }[];
  /** Active step: one of WELCOME_STEPS, 'ai' for optional AI setup, or null when finished. */
  current: WelcomeStep | 'ai' | null;
  setupCompleted: boolean;
  fetchingEnabled: boolean;
  aiReady: boolean;
  preferredName: string;
  telemetryConsent?: TelemetryConsentState;
  ai: {
    engines: EngineStatusRow[];
    selectedProvider: AiProviderId | null;
    localSetup: LocalSetupView;
  };
  profile: {
    id: number;
    name: string;
    titleSettings: TitleSettings;
    stackRequired: string[];
    roleTypes: string[];
    resumes: { id: number; name: string }[];
    draft: ProfileDraftCard | null;
    scanCost: string;
  };
  place: {
    countries: string[];
    worldwideRemote: boolean;
    workplace: WorkplaceCode[];
    residence: string | null;
    relocation: RelocationCode;
    minSalaryAmount: number;
    minSalaryCurrency: string;
    minSalaryPeriod: string;
    dealBreakers: string[];
  };
  sources: {
    recommended: RecommendedSource[];
    packs: PackOffer[];
    summaryRoles: string[];
    summaryPlaces: string[];
  };
  search: {
    jobCount: number;
    searchAttempted: boolean;
    last: LastSearch | null;
    runningRun: FetchRun | null;
    matchingJobs: SearchResultJob[];
    jobsRelevantCount: number;
    existingCadence: 'daily' | 'hourly' | 'manual';
    /** ADR 1079: as stored; off on a new install. */
    autoScoring: boolean;
    defaultHour: number;
  };
  flash?: FlashMessage | null;
}

const STEP_TITLES = {
  profile: 'qs.profile.title',
  place: 'qs.location.title',
  sources: 'qs.sources.title',
  search: 'qs.search.complete',
} as const satisfies Record<WelcomeStep, MessageKey>;

const ENGINE_CARDS: { id: AiProviderId; title: MessageKey; how: MessageKey; env: string | null }[] = [
  { id: 'claude_code', title: 'welcome.engine.claude_code.title', how: 'welcome.engine.claude_code.how', env: 'CLAUDE_CODE_OAUTH_TOKEN' },
  { id: 'anthropic_api', title: 'welcome.engine.anthropic_api.title', how: 'welcome.engine.anthropic_api.how', env: 'ANTHROPIC_API_KEY' },
  { id: 'gemini_cli', title: 'welcome.engine.gemini_cli.title', how: 'welcome.engine.gemini_cli.how', env: 'GEMINI_API_KEY' },
  { id: 'agy_cli', title: 'welcome.engine.agy_cli.title', how: 'welcome.engine.agy_cli.how', env: null },
  { id: 'openai_api', title: 'welcome.engine.openai_api.title', how: 'welcome.engine.openai_api.how', env: 'OPENAI_API_KEY' },
  { id: 'codex_cli', title: 'welcome.engine.codex_cli.title', how: 'welcome.engine.codex_cli.how', env: null },
];

const RELOCATION_HINT = {
  no: 'relocation.hint.no',
  yes: 'relocation.hint.yes',
  sponsorship: 'relocation.hint.sponsorship',
} as const satisfies Record<RelocationCode, MessageKey>;

const WORKPLACE_LABEL: Record<WorkplaceCode, MessageKey> = {
  ONSITE: 'qs.location.onsite',
  HYBRID: 'qs.location.hybrid',
  REMOTE: 'qs.location.remote',
  UNKNOWN: 'workplace.UNKNOWN',
};

const DAY_HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number): string => `${String(h).padStart(2, '0')}:00`;
const QUIET_LINK = 'font-medium text-link hover:text-link-hover';
const stepHref = (step: WelcomeStep): string => `/welcome?step=${step}`;

export const WelcomePage: FC<WelcomeProps> = (p) => (
  <Layout title={t('qs.welcome.title')}>
    <header class="mb-6 min-w-0">
      <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div class="min-w-0">
          <h1 class="break-words text-title text-ink">{t('qs.welcome.title')}</h1>
          <p data-ui="hint" class="mt-1 break-words text-note leading-5 text-ink-muted">
            {t('qs.welcome.intro')} {t('qs.welcome.editLater')}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          {!p.setupCompleted && <LanguageMenu variant="inline" />}
          {!p.setupCompleted && (
            <ActionForm action="/welcome/skip">
              <Button size="sm" variant="ghost" title={t('qs.navigation.saved')}>
                {t('qs.navigation.finishLater')}
              </Button>
            </ActionForm>
          )}
        </div>
      </div>
    </header>
    <Flash flash={p.flash} />

    {p.current !== null && p.current !== 'ai' && (
      <>
        <ProgressLine steps={p.steps} current={p.current} />
        <ol class="mb-6 grid gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label={t('welcome.stepsLabel')}>
          {p.steps.map((s, i) => {
            const state = s.done ? 'done' : s.key === p.current ? 'active' : 'pending';
            return (
              <li>
                <a
                  href={stepHref(s.key)}
                  aria-current={state === 'active' ? 'step' : undefined}
                  class={`flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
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
      </>
    )}

    {p.current === 'profile' && <ProfileStep {...p} />}
    {p.current === 'profile' && p.telemetryConsent && <PreOnboardingConsentDisclosure consent={p.telemetryConsent} />}
    {p.current === 'place' && <PlaceStep {...p} />}
    {p.current === 'sources' && <SourcesStep {...p} />}
    {p.current === 'search' && <SearchStep {...p} />}
    {p.current === 'ai' && <OptionalAiStep {...p} />}
    {p.current === null && <CompletionStep {...p} />}
    <script type="module" dangerouslySetInnerHTML={{ __html: WELCOME_BOOT }} />
  </Layout>
);

const ProgressLine: FC<{ steps: WelcomeProps['steps']; current: WelcomeStep }> = ({ steps, current }) => {
  const { total } = setupProgress(steps);
  const currentNum = stepNumber(current);
  const pct = Math.round((currentNum / total) * 100);
  return (
    <div class="mb-3">
      <p class="text-note text-ink-muted">{t('qs.navigation.progress', { current: currentNum, total })}</p>
      <div class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-overlay" aria-hidden="true">
        <div class="h-full rounded-full bg-accent" style={`width:${pct}%`} />
      </div>
    </div>
  );
};

const StepShell: FC<PropsWithChildren<{ step: WelcomeStep; title: string; intro?: string }>> = ({ step, title, intro, children }) => {
  const back = previousStep(step);
  return (
    <Card>
      <h2 id="welcome-step-heading" tabindex={-1} class="text-entity text-ink focus:outline-none">
        {title}
      </h2>
      {intro && (
        <p data-ui="hint" class="mt-1 text-sm text-ink-muted">
          {intro}
        </p>
      )}
      <div class="mt-4 min-w-0">{children}</div>
      {back && (
        <nav class="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-note" aria-label={t('welcome.nav.label')}>
          <a href={stepHref(back)} class={QUIET_LINK}>
            {t('qs.navigation.back')}
          </a>
        </nav>
      )}
    </Card>
  );
};

/* ---------- Screen 1: Role and profile selection ---------- */

const ProfileStep: FC<WelcomeProps> = ({ profile, preferredName, aiReady }) => {
  const d = profile.draft;
  return (
    <StepShell step="profile" title={t('qs.profile.title')} intro={t('qs.profile.intro')}>
      {d && (
        <div class="mb-5 rounded-md border border-accent/30 bg-surface-selected/50 p-4">
          <div class="text-label text-ink">{t('qs.resume.review')}</div>
          <p class="mt-1 text-sm text-ink">
            {d.title && <span class="font-medium" translate="no">{d.title}</span>}
            {d.roleTypes.length > 0 && (
              <span class="ms-2 text-ink-muted" translate="no">
                ({d.roleTypes.join(', ')})
              </span>
            )}
          </p>
          {d.warnings.length > 0 && <p class="mt-1 text-note text-warn">{d.warnings.join('; ')}</p>}
          <div class="mt-3 flex flex-wrap gap-2">
            <ActionForm action="/welcome/profile/apply" hidden={{ resumeId: d.resumeId }}>
              <Button size="sm">{t('qs.navigation.continue')}</Button>
            </ActionForm>
            <Button href="/welcome?step=profile" size="sm" variant="secondary">
              {t('qs.resume.manual')}
            </Button>
          </div>
        </div>
      )}

      <form method="post" action="/welcome/profile" class="space-y-5">
        <Field label={t('qs.profile.name')} hint={t('qs.profile.nameOptional')} class="w-full max-w-sm min-w-0">
          <Input type="text" name="preferredName" value={preferredName} maxlength={40} autocomplete="given-name" />
        </Field>

        <TitleFields profile={profile.titleSettings} compact />

        <TagListInput
          label={t('qs.profile.skills')}
          hint={t('qs.profile.skillsOptional')}
          name="stackRequired"
          values={profile.stackRequired}
          placeholder={t('welcome.profile.stack.placeholder')}
        />

        <div class="flex flex-wrap items-center gap-3">
          <Button>{t('qs.navigation.continue')}</Button>
        </div>
      </form>

      <div class="mt-6 border-t border-line pt-5">
        <h3 class="text-label text-ink">{t('qs.resume.title')}</h3>
        <p data-ui="hint" class="mt-1 text-note text-ink-muted">
          {t('qs.resume.intro')}
        </p>
        <form
          method="post"
          action={aiReady ? '/welcome/resume' : '/welcome/resume/save'}
          enctype="multipart/form-data"
          class="mt-3 flex flex-wrap items-end gap-3"
          data-needs-file
        >
          <Field label={t('qs.resume.upload')} hint={t('welcome.profile.file.hint', { formats: ACCEPTED_EXTENSIONS.join(', ') })} class="min-w-0 flex-1">
            <input
              type="file"
              name="file"
              accept={ACCEPTED_EXTENSIONS.join(',')}
              required
              class={`block w-full text-sm text-ink-muted ${FILE_INPUT_CLASS}`}
            />
          </Field>
          <Button variant="secondary">{aiReady ? t('qs.resume.analyze') : t('qs.resume.upload')}</Button>
        </form>
        <script dangerouslySetInnerHTML={{ __html: NEEDS_FILE_JS }} />
        {!aiReady && (
          <p class="mt-2 text-meta text-ink-faint">
            <a href="/welcome?step=ai" class={QUIET_LINK}>
              {t('qs.ai.connect')}
            </a>
          </p>
        )}
      </div>
    </StepShell>
  );
};

/* ---------- Screen 2: Location and work preferences ---------- */

const PlaceStep: FC<WelcomeProps> = ({ place }) => (
  <StepShell step="place" title={t('qs.location.title')}>
    <form method="post" action="/welcome/place" class="space-y-5">
      <Field label={t('qs.location.residence')} hint={t('settings.notAPlaceThisSearch')} class="w-full max-w-sm min-w-0">
        <Select name="residence">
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

      <TagListInput
        label={t('qs.location.markets')}
        hint={t('welcome.place.where.hint')}
        name="countries"
        values={place.countries}
        placeholder={t('welcome.place.where.placeholder')}
        rows={1}
        picker="countries"
      />

      <fieldset>
        <legend class="text-label text-ink">{t('qs.location.workplace')}</legend>
        <div class="mt-2 flex flex-wrap gap-1.5">
          {PROFILE_WORKPLACES.map((w) => (
            <PillCheckbox name="workplace" value={w} checked={place.workplace.includes(w)}>
              {t(WORKPLACE_LABEL[w])}
            </PillCheckbox>
          ))}
          <PillCheckbox name="worldwideRemote" value="1" checked={place.worldwideRemote}>
            {t('qs.location.worldwide')}
          </PillCheckbox>
        </div>
        <Hint class="mt-1.5">{t('qs.location.remoteHint')}</Hint>
      </fieldset>

      <Disclosure summary={t('qs.location.more')} variant="quiet">
        <div class="mt-3 space-y-5">
          <fieldset>
            <legend class="text-label text-ink">{t('qs.location.relocation')}</legend>
            <div class="mt-1.5 grid gap-2 sm:grid-cols-3">
              {RELOCATION_CODES.map((r) => (
                <Radio name="relocation" value={r} checked={place.relocation === r} title={t(RELOCATION_LABEL[r])}>
                  {t(RELOCATION_HINT[r])}
                </Radio>
              ))}
            </div>
          </fieldset>

          <Field label={t('qs.location.salary')} hint={t('settings.n0NoSalaryFilter')}>
            <div class="flex flex-wrap gap-2">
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
            label={t('qs.location.exclusions')}
            hint={t('settings.dealBreakersHint')}
            name="dealBreakers"
            values={place.dealBreakers}
            split="lines"
            placeholder={t('settings.dealBreakersPlaceholder')}
          />
        </div>
      </Disclosure>

      <div class="flex flex-wrap items-center gap-3">
        <Button>{t('qs.navigation.continue')}</Button>
        <ActionForm action="/welcome/step/skip" hidden={{ step: 'place' }}>
          <Button variant="ghost" type="submit">
            {t('qs.navigation.skip')}
          </Button>
        </ActionForm>
      </div>
    </form>
  </StepShell>
);

/* ---------- Screen 3: Source review and consent ---------- */

const SourcesStep: FC<WelcomeProps> = ({ sources }) => {
  const initialSelected = sources.recommended.filter((s) => s.selected).length;
  return (
    <StepShell step="sources" title={t('qs.sources.title')} intro={t('qs.sources.intro')}>
      <div class="mb-4 rounded-md border border-line bg-surface-overlay/50 px-4 py-3 text-sm">
        <div class="flex flex-wrap gap-x-6 gap-y-1">
          {sources.summaryRoles.length > 0 && (
            <div>
              <span class="font-medium text-ink">{t('qs.profile.roles')}: </span>
              <span class="text-ink-muted" translate="no">{sources.summaryRoles.join(', ')}</span>
            </div>
          )}
          <div>
            <span class="font-medium text-ink">{t('qs.location.markets')}: </span>
            <span class="text-ink-muted">{sources.summaryPlaces.length > 0 ? sources.summaryPlaces.join(', ') : t('qs.location.worldwide')}</span>
          </div>
        </div>
      </div>

      {sources.recommended.length === 0 ? (
        <Notice tone="warn" role="status" class="mb-4">
          {t('qs.sources.none')}
        </Notice>
      ) : (
        <form method="post" action="/welcome/search" class="space-y-4" data-sources-form>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-label text-ink">{t('qs.sources.recommended')}</h3>
            <span class="text-note text-ink-muted" data-sources-count aria-live="polite">
              {t('qs.sources.selectedCount', { n: initialSelected })}
            </span>
          </div>

          <ul class="divide-y divide-line rounded-md border border-line">
            {sources.recommended.map((s) => (
              <li class="px-4 py-2.5">
                <label class="flex cursor-pointer items-start gap-3">
                  <input
                    type="checkbox"
                    name="sourceKey"
                    value={s.key}
                    checked={s.selected}
                    disabled={s.needsConnection}
                    class="mt-1 h-4 w-4 accent-accent"
                    data-source-checkbox
                  />
                  <span class="min-w-0 flex-1">
                    <span class="block text-sm font-medium text-ink" translate="no">
                      {s.name}
                    </span>
                    {s.reason && <span class="block text-note text-ink-muted">{s.reason}</span>}
                    {s.needsConnection && (
                      <span class="mt-0.5 inline-block text-meta text-warn">{t('qs.sources.needsConnection')}</span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>

          <Disclosure summary={t('qs.sources.advancedDetails')} variant="quiet">
            <ul class="mt-2 space-y-1 text-meta text-ink-faint">
              {sources.recommended.map((s) => (
                <li translate="no">
                  {s.name}: {s.techDetail}
                </li>
              ))}
            </ul>
          </Disclosure>

          <Hint>{t('qs.sources.why')}</Hint>
          <Hint>{t('qs.sources.untickOff')}</Hint>

          <div class="flex flex-wrap items-center gap-3 pt-1">
            <Button>{t('qs.sources.findJobs')}</Button>
            <ActionForm action="/welcome/step/skip" hidden={{ step: 'sources' }}>
              <Button variant="ghost" type="submit">
                {t('qs.navigation.skip')}
              </Button>
            </ActionForm>
          </div>
        </form>
      )}

      {sources.packs.length > 0 && (
        <div class="mt-5 border-t border-line pt-4">
          <div class="text-label text-ink">{t('welcome.packs.title')}</div>
          <Hint>{t('welcome.packs.hint')}</Hint>
          <ul class="mt-2 divide-y divide-line rounded-md border border-line">
            {sources.packs.map((pack) => (
              <li class="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                <span class="min-w-0">
                  <span class="block font-medium text-ink" lang="en">{pack.label}</span>
                  <span class="block text-note text-ink-faint">{t('welcome.packs.count', { count: pack.count, tracked: pack.tracked })}</span>
                </span>
                <ActionForm action="/companies/starter-pack" hidden={{ segment: pack.id, next: 'welcome' }}>
                  <Button size="sm" variant="secondary">
                    {t('welcome.packs.preview')}
                  </Button>
                </ActionForm>
              </li>
            ))}
          </ul>
        </div>
      )}

      {sources.recommended.length === 0 && (
        <div class="mt-4 flex flex-wrap items-center gap-3">
          <Button href="/welcome?step=place" variant="secondary">
            {t('qs.search.edit')}
          </Button>
          <Button href="/companies" variant="secondary">
            {t('qs.sources.review')}
          </Button>
          <ActionForm action="/welcome/step/skip" hidden={{ step: 'sources' }}>
            <Button variant="ghost" type="submit">
              {t('qs.navigation.skip')}
            </Button>
          </ActionForm>
        </div>
      )}
    </StepShell>
  );
};

/* ---------- Screen 4: Search progress, first results, and schedule ---------- */

const SearchStep: FC<WelcomeProps> = ({ search, aiReady }) => {
  const run = search.runningRun;
  if (run && (run.stage === 'fetch' || run.stage === 'store')) {
    const pct = run.sourcesTotal && run.sourcesTotal > 0 ? Math.min(100, Math.round((run.sourcesDone / run.sourcesTotal) * 100)) : null;
    return (
      <StepShell step="search" title={t('qs.search.running')} intro={t('qs.search.runningDescription')}>
        <div class="space-y-4" data-qs-search-run data-state-url={`/runs/fetch-now/${run.id}/state`}>
          <progress class="h-2 w-full" max={100} {...(pct !== null ? { value: pct } : {})} aria-label={t('qs.search.running')} />
          <div class="grid gap-3 sm:grid-cols-2" role="status" aria-live="polite">
            <div class="rounded-md border border-line px-4 py-3">
              <div class="text-meta text-ink-muted">{t('qs.search.sourcesChecked')}</div>
              <div class="mt-0.5 text-entity tabular-nums text-ink" data-qs-sources>
                {run.sourcesTotal !== null ? `${run.sourcesDone} / ${run.sourcesTotal}` : String(run.sourcesDone)}
              </div>
            </div>
            <div class="rounded-md border border-line px-4 py-3">
              <div class="text-meta text-ink-muted">{t('qs.search.jobsFound')}</div>
              <div class="mt-0.5 text-entity tabular-nums text-ink" data-qs-jobs>
                {String(run.jobsFetched)}
              </div>
            </div>
          </div>
          <ActionForm action={`/runs/fetch-now/${run.id}/cancel`}>
            <Button variant="secondary">{t('qs.search.stop')}</Button>
          </ActionForm>
        </div>
      </StepShell>
    );
  }

  const last = search.last;
  if (!last) {
    return (
      <StepShell step="search" title={t('qs.sources.title')}>
        <Notice tone="warn" role="status" class="mb-4">
          {t('qs.sources.noneSelected')}
        </Notice>
        <div class="flex flex-wrap items-center gap-3">
          <Button href="/welcome?step=sources">{t('qs.sources.review')}</Button>
        </div>
      </StepShell>
    );
  }

  const cancelled = last.abortedReason === 'cancelled';
  const fullFailure = last.sources > 0 && last.failed >= last.sources && last.fetched === 0;
  const partialFailure = !fullFailure && last.failed > 0;
  const hasJobs = search.matchingJobs.length > 0;

  return (
    <StepShell step="search" title={t('qs.search.complete')}>
      {cancelled && (
        <Notice tone="warn" role="status" class="mb-4">
          {t('qs.search.cancelled')}
        </Notice>
      )}
      {fullFailure && (
        <Notice tone="danger" role="alert" class="mb-4">
          {t('qs.search.failed')}
        </Notice>
      )}
      {partialFailure && (
        <Notice tone="warn" role="status" class="mb-4">
          {t('qs.search.partial')}
          {last.failedSources.length > 0 && (
            <span class="block text-meta" translate="no">
              {last.failedSources.join(', ')}
            </span>
          )}
        </Notice>
      )}

      {/* ONB-002: the stages as the run counted them; postings read are never called matches. */}
      <p class="mb-2 text-note text-ink-muted">{t('qs.funnel.sources', { n: last.sources })}</p>
      <ol class="mb-4 grid gap-2 sm:grid-cols-5" data-qs-funnel>
        {(
          [
            ['fetched', t('qs.funnel.fetched'), last.funnel.fetched],
            ['passed', t('qs.funnel.passed'), last.funnel.passed],
            ['stored', t('qs.funnel.stored'), last.funnel.stored],
            ['scored', t('qs.funnel.scored'), last.funnel.scored],
            ['matches', t('qs.funnel.matches'), last.funnel.matches],
          ] as const
        ).map(([key, label, count]) => (
          <li class="rounded-md border border-line px-3 py-2.5" data-stage={key}>
            <div class="text-meta text-ink-muted">{label}</div>
            <div class={`mt-0.5 tabular-nums ${count === null ? 'text-note text-ink-faint' : 'text-entity text-ink'}`}>
              {count === null ? t('qs.funnel.notRun') : count}
            </div>
          </li>
        ))}
      </ol>
      {last.funnel.scored === null && last.funnel.stored > 0 && <Hint class="mb-3">{t('qs.funnel.notRunHint')}</Hint>}
      {last.funnel.alreadyStored > 0 && <Hint class="mb-3">{t('qs.funnel.alreadyStored', { n: last.funnel.alreadyStored })}</Hint>}
      {last.funnel.placeUnverified > 0 && <Hint class="mb-3">{t('qs.funnel.placeUnverified', { n: last.funnel.placeUnverified })}</Hint>}

      {hasJobs ? (
        <div class="space-y-2">
          <p class="text-sm text-ink">{t('qs.search.storedList')}</p>
          <ul class="divide-y divide-line rounded-md border border-line">
            {search.matchingJobs.map((j) => (
              <li>
                <a
                  href={`/jobs/${j.id}`}
                  class="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm transition-colors duration-150 hover:bg-surface-overlay/50"
                >
                  <span class="min-w-0 flex-1">
                    <span class="block truncate font-medium text-ink" translate="no">{j.title}</span>
                    <span class="block truncate text-note text-ink-muted" translate="no">
                      {j.companyName}{j.location ? ` · ${j.location}` : ''}
                    </span>
                  </span>
                  <FitBadge score={j.fitScore} label={t('welcome.matches.badge')} />
                </a>
              </li>
            ))}
          </ul>
          {!aiReady && <Hint>{t('qs.ai.noAiDescription')}</Hint>}
        </div>
      ) : !fullFailure && !cancelled ? (
        <div class="rounded-md border border-line px-4 py-4">
          <div class="text-label text-ink">{t('qs.search.empty')}</div>
          <p class="mt-1 text-note text-ink-muted">
            {last.funnel.emptyBecause ? t(last.funnel.emptyBecause.key, last.funnel.emptyBecause.params) : t('qs.search.emptyDescription')}
          </p>
          <div class="mt-3 flex flex-wrap gap-2">
            {last.funnel.emptyBecause?.key === 'qs.zero.allKnown' && (
              <Button href="/jobs" size="sm">
                {t('qs.search.viewJobs')}
              </Button>
            )}
            <Button href="/companies/add" variant="secondary" size="sm">
              {t('qs.zero.addSources')}
            </Button>
            <Button href="/welcome?step=sources" variant="secondary" size="sm">
              {t('qs.search.retry')}
            </Button>
            <Button href="/welcome?step=profile" variant="secondary" size="sm">
              {t('qs.search.edit')}
            </Button>
          </div>
        </div>
      ) : (
        <div class="flex flex-wrap gap-2">
          <Button href="/welcome?step=sources" variant="secondary" size="sm">
            {t('qs.search.retry')}
          </Button>
          <Button href="/welcome?step=profile" variant="secondary" size="sm">
            {t('qs.search.edit')}
          </Button>
        </div>
      )}

      <form method="post" action="/welcome/finish" class="mt-6 space-y-4 border-t border-line pt-5">
        <fieldset>
          <legend class="text-label text-ink">{t('qs.routine.title')}</legend>
          {/* D5: nothing is chosen for the person; the form asks until one is picked. */}
          <div class="mt-2 grid gap-2 sm:grid-cols-2">
            <Radio name="cadence" value="manual" required title={t('qs.routine.manual')} />
            <Radio name="cadence" value="daily" title={t('qs.routine.daily')} />
            <Radio name="cadence" value="hourly" title={t('qs.routine.hourly')} />
            <Radio name="cadence" value="custom" title={t('qs.routine.custom')}>
              <span class="mt-0.5 block text-note text-ink-muted">{t('qs.routine.customHint')}</span>
            </Radio>
          </div>
          {search.existingCadence !== 'manual' && <Hint class="mt-2">{t('qs.routine.current', { cadence: t(search.existingCadence === 'daily' ? 'qs.routine.daily' : 'qs.routine.hourly') })}</Hint>}
        </fieldset>
        <p class="rounded-md border border-line px-4 py-3 text-note text-ink-muted">{t('qs.routine.explain')}</p>
        {/* ADR 1079: scoring with AI is its own choice, shown as stored; nothing ticks it for the person. */}
        {aiReady && (
          <div data-qs-auto-scoring>
            <input type="hidden" name="autoScoringShown" value="1" />
            <Checkbox name="autoScoring" value="on" checked={search.autoScoring}>
              {t('qs.routine.autoScoring')}
            </Checkbox>
            <Hint class="mt-1">{t('qs.routine.autoScoringHint')}</Hint>
          </div>
        )}

        <Field label={t('qs.routine.hour')} class="w-36">
          <Select name="dailyHour">
            {DAY_HOURS.map((h) => (
              <option value={String(h)} selected={h === search.defaultHour}>
                {hourLabel(h)}
              </option>
            ))}
          </Select>
        </Field>
        <Hint>{t('qs.routine.hint')}</Hint>

        <div class="flex flex-wrap items-center gap-3 pt-1">
          <Button>{t('qs.search.viewJobs')}</Button>
        </div>
      </form>
    </StepShell>
  );
};

/* ---------- Optional AI setup (/welcome?step=ai) ---------- */

const OptionalAiStep: FC<WelcomeProps> = ({ ai }) => {
  const selected = ai.selectedProvider;
  const selectedCard = ENGINE_CARDS.find((c) => c.id === selected) ?? null;
  const selectedStatus = ai.engines.find((e) => e.id === selected) ?? null;

  return (
    <Card>
      <h2 id="welcome-step-heading" tabindex={-1} class="text-entity text-ink focus:outline-none">
        {t('qs.ai.title')}
      </h2>
      <p data-ui="hint" class="mt-1 text-sm text-ink-muted">
        {t('qs.ai.intro')}
      </p>

      <div class="mt-5 space-y-4">
        <div class="rounded-md border border-line p-4">
          <h3 class="text-label text-ink">{t('qs.ai.localTitle')}</h3>
          <p class="mt-1 text-note text-ink-muted">{t('qs.ai.localDescription')}</p>
          <div class="mt-3">
            <LocalAiSetup view={ai.localSetup} />
          </div>
        </div>

        <div class="rounded-md border border-line p-4">
          <h3 class="text-label text-ink">{t('qs.ai.onlineTitle')}</h3>
          <p class="mt-1 text-note text-ink-muted">{t('qs.ai.onlineDescription')}</p>
          <p class="mt-1 text-meta text-ink-faint">{t('qs.ai.externalPrivacy')}</p>

          <div class="mt-3 flex flex-wrap gap-2">
            {ENGINE_CARDS.map((card) => {
              const status = ai.engines.find((e) => e.id === card.id);
              return (
                <Button
                  href={`/welcome?step=ai&provider=${card.id}`}
                  size="sm"
                  variant={selected === card.id ? 'primary' : 'secondary'}
                >
                  <span translate="no">{status?.label ?? card.id}</span>
                </Button>
              );
            })}
          </div>

          {selectedCard && (
            <div class="mt-4 rounded-md border border-line bg-surface-overlay/40 p-3">
              <div class="text-sm font-medium text-ink">{t(selectedCard.title)}</div>
              <p class="mt-1 text-note text-ink-muted">{t(selectedCard.how)}</p>
              {selectedStatus?.keyEnvVar && (
                <form method="post" action="/welcome/ai/key" class="mt-3 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="provider" value={selectedCard.id} />
                  <Input
                    type="password"
                    name="key"
                    required
                    autocomplete="off"
                    spellcheck="false"
                    aria-label={t('welcome.ai.keyLabel', { engine: selectedStatus.label })}
                    placeholder={t('welcome.ai.keyPlaceholder')}
                    mono
                    class="min-w-[12rem] flex-1"
                  />
                  <Button variant="secondary">{t('common.save')}</Button>
                </form>
              )}
              {selectedCard.env && (
                <p class="mt-2 text-meta text-ink-faint">
                  {tRich('welcome.ai.envFile', { name: selectedCard.env }, { code: (w) => <Code>{w}</Code> })}
                </p>
              )}
            </div>
          )}
        </div>

        <div class="rounded-md border border-line p-4">
          <h3 class="text-label text-ink">{t('qs.ai.noAiTitle')}</h3>
          <p class="mt-1 text-note text-ink-muted">{t('qs.ai.noAiDescription')}</p>
          <div class="mt-3 flex flex-wrap gap-2">
            <Button href="/welcome" variant="secondary">
              {t('qs.navigation.continue')}
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
};

/* ---------- Completion screen ---------- */

const CompletionStep: FC<WelcomeProps> = () => (
  <Card>
    <h2 id="welcome-step-heading" tabindex={-1} class="text-entity text-ink focus:outline-none">
      {t('qs.completion.title')}
    </h2>
    <p data-ui="hint" class="mt-1 text-sm text-ink-muted">
      {t('qs.completion.description')}
    </p>
    <div class="mt-4 flex flex-wrap gap-2">
      <Button href="/jobs">{t('qs.completion.action')}</Button>
      <Button href="/welcome?step=profile" variant="secondary">
        {t('qs.search.edit')}
      </Button>
    </div>
  </Card>
);

const WELCOME_BOOT = `
import { mountChipEditors } from '/static/chips.mjs';
mountChipEditors();
import { mountCountryPickers } from '/static/countries.mjs';
mountCountryPickers();
import { mountTitlePickers } from '/static/title-picker.mjs';
mountTitlePickers();

if (window.location.search.includes('step=')) {
  const h = document.getElementById('welcome-step-heading');
  if (h) h.focus({ preventScroll: true });
}

const form = document.querySelector('[data-sources-form]');
const countEl = document.querySelector('[data-sources-count]');
if (form && countEl) {
  const update = () => {
    const n = form.querySelectorAll('[data-source-checkbox]:checked').length;
    if (countEl.textContent && /\d+/.test(countEl.textContent)) {
      countEl.textContent = countEl.textContent.replace(/\d+/, String(n));
    } else {
      countEl.textContent = String(n);
    }
  };
  form.addEventListener('change', (e) => {
    if (e.target && e.target.matches('[data-source-checkbox]')) update();
  });
}

const runBox = document.querySelector('[data-qs-search-run]');
if (runBox) {
  const url = runBox.getAttribute('data-state-url');
  const sourcesEl = runBox.querySelector('[data-qs-sources]');
  const jobsEl = runBox.querySelector('[data-qs-jobs]');
  const prog = runBox.querySelector('progress');
  const poll = async () => {
    try {
      const r = await fetch(url);
      if (!r.ok) { window.location.reload(); return; }
      const s = await r.json();
      if (s.stage === 'done' || s.stage === 'error') { window.location.reload(); return; }
      if (sourcesEl) sourcesEl.textContent = s.sourcesTotal !== null ? s.sourcesDone + ' / ' + s.sourcesTotal : String(s.sourcesDone);
      if (jobsEl) jobsEl.textContent = String(s.jobsFetched);
      if (prog && s.sourcesTotal > 0) prog.value = Math.min(100, Math.round((s.sourcesDone / s.sourcesTotal) * 100));
    } catch {}
    setTimeout(poll, 1000);
  };
  setTimeout(poll, 1000);
}
`;
