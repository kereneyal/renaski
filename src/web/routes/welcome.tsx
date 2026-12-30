import { stepNumber } from '../welcome-steps';
import { emitOnboardingTelemetry } from '../../telemetry/hooks';
import { resolveInstallCohort } from '../../telemetry/runtime';
import { getTelemetryConsent } from '../../settings';
/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { idParam } from '../params';
import { onceGuard } from '../once-guard';
import { isRelocation, parseResidence } from '../../eligibility';
import { readTitleForm } from '../../job-titles/form';
import { catalogTitle, nameIn } from '../../job-titles/catalog';
import { titleMatchingOf, workableTitleMatching } from '../../job-titles/gate';
import { AtsType, CronRunStatus, JobStatus, type Profile } from '../../generated/prisma/client';
import { isUniqueViolation, prisma } from '../../db';
import { config } from '../../config';
import {
  SETTINGS_ID,
  getAiKeys,
  getSettings,
  setAiEngineConfig,
  setAiKey,
  setAutoScoring,
  setFetchingEnabled,
  setLocalAiUrl,
  setOpenAiBaseUrl,
  setPreferredName,
  setSchedule,
  setSetupCompleted,
  skipWelcomeStep,
} from '../../settings';
import { parseSchedule, ScheduleSchema } from '../../user-schedule';
import { getActiveProfile, updateProfile, type ProfileInput } from '../../profiles';
import { deriveUserMarkets } from '../../source-catalog/markets';
import { planReconcile } from '../../source-catalog/reconcile';
import { definitionFor } from '../../source-catalog/registry';
import { parseRolloutStage } from '../../source-catalog/rollout';
import { CATALOG_ROW } from '../../source-catalog/store';
import { isCountryCode, resolveCountries } from '../../countries';
import { currencyOf, periodOf, salaryFloorUsd } from '../../currency';
import { isProfileWorkplace } from '../../location';
import { searchPlaces } from '../../fetchers/fetch-context';
import { beginFetchNow } from '../fetch-now';
import { passesBaseFilter } from '../../filter';
import { parsePriorityRules } from '../../priority-rules';
import { hashShortId, parseLineList, parseTagList, toStringArray } from '../../text-utils';
import { forgetAiProbe, getAiEngineEnv } from '../../ai-runtime';
import {
  AI_PROVIDER_IDS,
  AI_PROVIDER_LABELS,
  firstForEveryTask,
  isAiProviderId,
  parseAiEngineConfig,
  resolveAiEngine,
  withEngineFirst,
} from '../../ai-engine';
import { checkLocalAiUrl, checkOpenAiBaseUrl, isLocalUrl } from '../../ai-usage';
import { listOllamaModels, listServerModels } from '../../server-models';
import { AI_KEY_ENV_VARS, MAX_AI_KEY_LENGTH, providerTakesKey } from '../../ai-keys';
import { createResume, getResume, listResumes, type ResumeSummary } from '../../resume/store';
import { scanResume } from '../../resume/scan';
import {
  buildProfileDraft,
  type ProfileForDraft,
} from '../../resume/profile-draft';
import { scanFields } from '../profile-from-resume';
import { activeFetchRun, getFetchRun } from '../fetch-runs';
import { claimRun, startRun, updateRun } from '../target-runs';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { nameFromFilename, readResumeUpload, resumeUploadLimit } from '../upload';
import { WelcomePage, type LastSearch, type ProfileDraftCard, type SearchResultJob } from '../pages/welcome';
import { packOffers } from '../pack-offers';
import { loadWelcomeContext } from '../welcome-facts';
import { boardOffers } from '../board-offers';
import { firstSearchFunnel } from '../welcome-funnel';
import { boardPick, boardReasonText } from '../pages/board-offers';
import { searchFamilies } from '../../starter-packs/board-suggest';
import { findCompany } from '../../starter-packs/catalog';
import { allowedAttempt, boardUrl } from '../../starter-packs/resolve';
import { formatList } from '../../i18n/format';
import type { CatalogRow } from '../../source-catalog/reconcile';
import type { RecommendedSource } from '../welcome-sources';
import {
  WELCOME_STEPS,
  currentStep,
  isSkippable,
  isWelcomeStep,
  nextStep,
  stepDone,
} from '../welcome-steps';
import { buildRecommendedSources, filterApprovedSources } from '../welcome-sources';
import { cleanTypedName } from '../greeting';
import { spendHint } from '../cost-hint';
import { currentLocale } from '../../i18n/locale';
import { countryChip, placeName } from '../../i18n/places';
import { companyForPage } from '../../employer';
import { loadLocalSetup } from '../../local-ai/store';
import { t } from '../../i18n/t';

const PROFILE_STEP = '/welcome?step=profile';
const PLACE_STEP = '/welcome?step=place';
const SOURCES_STEP = '/welcome?step=sources';
const SEARCH_STEP = '/welcome?step=search';
const AI_STEP = '/welcome?step=ai';
const MAX_SALARY_AMOUNT = 100_000_000;
const RESULTS_SHOWN = 12;

export const welcomeRoute = new Hono();

welcomeRoute.get('/welcome', async (c) => {
  const { facts, settings, statuses, profile, suggestions } = await loadWelcomeContext();
  const requested = c.req.query('step');
  const current = requested === 'ai' ? 'ai' : isWelcomeStep(requested) ? requested : currentStep(facts);
  const cohort = resolveInstallCohort(facts.setupCompletedAt, current ?? 'done');
  if (current === 'profile') {
    void emitOnboardingTelemetry('onboarding.started', { is_resumed: cohort === 'resumed_onboarding' }, cohort);
  }
  void emitOnboardingTelemetry('onboarding.step_viewed', {
    step: current ?? 'profile',
    step_number: !current || current === 'ai' ? 4 : stepNumber(current),
  }, cohort);
  const runIdParam = c.req.query('run') ?? null;

  const selectedProviderParam = c.req.query('provider');
  const selectedProvider = isAiProviderId(selectedProviderParam) ? selectedProviderParam : null;

  const [resumes, lastSearch, packs, catalogRows, localSetup, settingsRow, telemetryConsent] = await Promise.all([
    listResumes(),
    current === 'search' ? findLastSearch(runIdParam) : Promise.resolve(null),
    packOffers(),
    current === 'sources' ? prisma.company.findMany({ select: CATALOG_ROW, orderBy: { id: 'asc' } }) : Promise.resolve([]),
    current === 'ai' ? loadLocalSetup() : Promise.resolve(null),
    prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { preferredName: true } }),
    getTelemetryConsent(),
  ]);

  const recentJobs =
    current === 'search' && lastSearch
      ? await prisma.job.findMany({
          where: {
            status: { not: JobStatus.DISMISSED },
            fetchedAt: {
              gte: lastSearch.startedAt,
              ...(lastSearch.finishedAt ? { lte: lastSearch.finishedAt } : {}),
            },
            ...(lastSearch.companyIds.length > 0 ? { companyId: { in: lastSearch.companyIds } } : {}),
          },
          orderBy: [{ fitScore: { sort: 'desc', nulls: 'last' } }, { fetchedAt: 'desc' }],
          select: {
            id: true,
            title: true,
            location: true,
            workplace: true,
            countries: true,
            regions: true,
            employer: true,
            fitScore: true,
            company: { select: { name: true, atsType: true } },
          },
        })
      : [];

  const resumeId = idParam(c.req.query('resume'));
  const draftResume = Number.isFinite(resumeId) && profile ? await getResume(resumeId) : null;
  const draft = draftResume && profile ? draftCard(profile, draftResume) : null;

  const markets = profile ? deriveUserMarkets([profile]) : deriveUserMarkets([]);
  const plan =
    current === 'sources'
      ? planReconcile(catalogRows, markets, parseRolloutStage(settings.sourceRollout), { declined: settings.sourceDeclined })
      : { create: [], enable: [], disable: [] };
  const recommended = current === 'sources' && profile ? await recommendedSources(catalogRows, plan, suggestions, profile, settings.disabledSources) : [];

  const locale = currentLocale();
  const summaryRoles = profile
    ? [
        ...profile.titleIds.map((id) => {
          const cat = catalogTitle(id);
          return cat ? nameIn(cat.names, locale) : id;
        }),
        ...profile.roleTypes,
      ]
    : [];
  const summaryPlaces = profile ? [...profile.countries, ...profile.regions.filter((r) => r !== 'WORLDWIDE')].map(placeName) : [];

  const filteredJobs = recentJobs.filter((j) => (profile ? passesBaseFilter(j, profile) : true));
  const jobsRelevantCount = filteredJobs.length;
  const matchingJobs: SearchResultJob[] = filteredJobs.slice(0, RESULTS_SHOWN).map((j) => ({
    id: j.id,
    title: j.title,
    companyName: companyForPage(j.employer, j.company),
    location: j.location,
    fitScore: j.fitScore,
  }));

  const schedule = parseSchedule(settings.schedule, config.TZ);
  const existingCadence: 'daily' | 'hourly' | 'manual' = !settings.fetchingEnabled
    ? 'manual'
    : schedule.fetch.every === 'day'
      ? 'daily'
      : 'hourly';
  const runningRun = runIdParam ? getFetchRun(runIdParam) : activeFetchRun();

  return c.html(
    <WelcomePage
      steps={WELCOME_STEPS.map((key) => ({ key, done: stepDone(key, facts) }))}
      current={current}
      setupCompleted={settings.setupCompletedAt !== null}
      fetchingEnabled={settings.fetchingEnabled}
      aiReady={facts.aiReady}
      preferredName={settingsRow?.preferredName ?? ''}
      telemetryConsent={telemetryConsent}
      ai={{
        engines: AI_PROVIDER_IDS.map((id) => ({
          id,
          label: AI_PROVIDER_LABELS[id],
          keyEnvVar: providerTakesKey(id) ? AI_KEY_ENV_VARS[id] : null,
          ...statuses[id],
        })),
        selectedProvider,
        localSetup: localSetup ?? {
          state: 'absent',
          downloadPage: 'https://ollama.com/download',
          existing: null,
          ramGb: 16,
          freeDiskBytes: 50_000_000_000,
          preflight: { model: 'qwen3:4b', downloadBytes: 2_500_000_000, neededBytes: 4_500_000_000, blockers: [], warnings: [] },
          run: null,
        },
      }}
      profile={{
        id: profile?.id ?? 0,
        name: profile?.name ?? '',
        titleSettings: {
          titleMatching: profile?.titleMatching ?? 'strict',
          titleIds: profile?.titleIds ?? [],
          titleVariationsOff: profile?.titleVariationsOff ?? [],
          titleVariationsOn: profile?.titleVariationsOn ?? [],
          titleVariationsExtra: profile?.titleVariationsExtra ?? [],
          titleCatalogVersion: profile?.titleCatalogVersion ?? 1,
          roleTypes: profile?.roleTypes ?? [],
          stackRequired: profile?.stackRequired ?? [],
        },
        stackRequired: profile?.stackRequired ?? [],
        roleTypes: profile?.roleTypes ?? [],
        resumes: resumes.map((r) => ({ id: r.id, name: r.name })),
        draft,
        scanCost: await spendHint('resume-scan'),
      }}
      place={{
        countries: profile?.countries.map(countryChip) ?? [],
        worldwideRemote: profile?.regions.includes('WORLDWIDE') ?? false,
        workplace: profile?.workplace.filter(isProfileWorkplace) ?? [],
        residence: profile?.residence ?? null,
        relocation: profile && isRelocation(profile.relocation) ? profile.relocation : 'no',
        minSalaryAmount: profile?.minSalaryAmount ?? 0,
        minSalaryCurrency: profile?.minSalaryCurrency ?? 'USD',
        minSalaryPeriod: profile?.minSalaryPeriod ?? 'year',
        dealBreakers: profile?.dealBreakers ?? [],
      }}
      sources={{
        recommended,
        packs,
        summaryRoles: [...new Set(summaryRoles)],
        summaryPlaces,
      }}
      search={{
        jobCount: facts.jobCount,
        searchAttempted: facts.searchAttempted,
        last: lastSearch,
        runningRun,
        matchingJobs,
        jobsRelevantCount,
        existingCadence,
        autoScoring: settings.autoScoring,
        defaultHour: schedule.fetch.from,
      }}
      flash={parseFlashCookie(c.req.header('cookie'))}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

/** Finish later / skip setup: preserves saved data, does NOT enable automatic searching or AI. */
welcomeRoute.post('/welcome/skip', async () => {
  void emitOnboardingTelemetry('onboarding.skipped', { last_step: 'profile' }, 'first_use');
  await setSetupCompleted(currentLocale());
  return flashRedirect('/', 'ok', t('qs.navigation.saved'));
});

/** Screen 4 completion: saves explicit schedule choice, preserves existing schedule if unchanged, opens /jobs. */
welcomeRoute.post('/welcome/finish', async (c) => {
  const form = await c.req.parseBody();
  const cadence = typeof form.cadence === 'string' ? form.cadence : null;
  const hourRaw = Number(form.dailyHour);
  const dailyHour = Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : 9;

  const [settings, resumeCount, lastSearch, firstProfile] = await Promise.all([
    getSettings(),
    prisma.resume.count(),
    findLastSearch(null),
    prisma.profile.findFirst({ orderBy: { id: 'asc' }, select: { createdAt: true } }),
  ]);
  const current = parseSchedule(settings.schedule, config.TZ);

  // D5: no choice is made for the person. Without one the routine stays as it is and setup stays open.
  if (cadence !== 'daily' && cadence !== 'hourly' && cadence !== 'manual' && cadence !== 'custom') {
    return flashRedirect(SEARCH_STEP, 'err', t('qs.routine.required'));
  }
  // ADR 1079: automatic AI scoring is the box the page showed, as the person left it; a page that did not
  // show it (no engine set up) changes nothing.
  if (form.autoScoringShown === '1') {
    const wanted = form.autoScoring === 'on';
    if (wanted !== settings.autoScoring) await setAutoScoring(wanted);
  }
  // Reported once, after setup is saved: never for a refused form, a failed save or a second press.
  const firstCompletion = settings.setupCompletedAt === null;
  const firstValueAt = firstCompletion ? await firstSetupValueAt() : null;
  const reportCompleted = (): void => {
    if (!firstCompletion) return;
    // TTFV: from onboarding start (profile creation) to the first value, the end of the first setup search
    // that stored jobs; not the press of Finish, which can come long after (distinct from `search.durationMs`).
    const zeroResults = firstValueAt === null;
    const startedAtMs = firstProfile?.createdAt.getTime() ?? lastSearch?.startedAt.getTime() ?? Date.now();
    const elapsedMs = Math.max(0, (firstValueAt?.getTime() ?? Date.now()) - startedAtMs);
    const ttfvBucket = zeroResults
      ? 'none'
      : elapsedMs < 120_000
        ? '<2m'
        : elapsedMs < 300_000
          ? '2-5m'
          : elapsedMs < 900_000
            ? '5-15m'
            : '>15m';
    void emitOnboardingTelemetry(
      'onboarding.completed',
      {
        schedule_choice: cadence,
        has_ai: Boolean(settings.aiEngine),
        has_resume: resumeCount > 0,
        ttfv_bucket: ttfvBucket,
        zero_results: zeroResults,
      },
      'first_use',
    );
  };
  if (cadence === 'custom') {
    // The Settings scheduler holds the hours and the days; automatic search stays off until the person switches it on there.
    await setSetupCompleted(currentLocale());
    reportCompleted();
    return flashRedirect('/settings?tab=profile#schedule', 'ok', t('qs.routine.customFlash'));
  }
  if (cadence === 'daily' || cadence === 'hourly') {
    const candidate = {
      ...current,
      fetch: {
        ...current.fetch,
        every: cadence === 'daily' ? ('day' as const) : ('hour' as const),
        from: cadence === 'daily' ? dailyHour : 0,
        to: cadence === 'daily' ? dailyHour : 23,
      },
    };
    const parsed = ScheduleSchema.safeParse(candidate);
    if (parsed.success) {
      await setSchedule(parsed.data);
    }
    await setFetchingEnabled(true);
  } else if (cadence === 'manual') {
    await setFetchingEnabled(false);
  }

  await setSetupCompleted(currentLocale());
  reportCompleted();
  return flashRedirect('/jobs', 'ok', t('qs.completion.title'));
});

/** Local AI endpoint configuration (reused by optional AI step and route smoke). */
welcomeRoute.post('/welcome/ai/local', async (c) => {
  const form = await c.req.parseBody();
  const engine = form.engine === 'local_api' ? 'local_api' : 'openai_api';
  const checked = engine === 'local_api' ? checkLocalAiUrl(typeof form.base === 'string' ? form.base : '') : checkOpenAiBaseUrl(typeof form.base === 'string' ? form.base : '');
  if (!checked.ok || !isLocalUrl(checked.url)) return flashRedirect(AI_STEP, 'err', t('welcome.flash.notLocal'));
  const listed = engine === 'local_api' ? await listOllamaModels(checked.url) : await listServerModels(checked.url, undefined);
  if ('reason' in listed) return flashRedirect(AI_STEP, 'err', t('welcome.flash.localUnlisted', { reason: listed.reason }));
  const model = typeof form.model === 'string' ? form.model.trim() : '';
  if (!listed.models.includes(model)) {
    return flashRedirect(AI_STEP, 'err', t('welcome.flash.modelUnknown', { model }));
  }
  await (engine === 'local_api' ? setLocalAiUrl(checked.url) : setOpenAiBaseUrl(checked.url));
  const [settings, keys] = await Promise.all([getSettings(), getAiKeys()]);
  const env = getAiEngineEnv(keys, settings.openAiBaseUrl);
  const next = withEngineFirst(parseAiEngineConfig(settings.aiEngine), engine, env, model);
  await setAiEngineConfig(next);
  forgetAiProbe();
  const alone = firstForEveryTask(resolveAiEngine(next, env), engine);
  return flashRedirect(AI_STEP, 'ok', t(alone ? 'welcome.flash.localAlone' : 'welcome.flash.localFirst', { model }));
});

/** Optional AI key save. */
welcomeRoute.post('/welcome/ai/key', async (c) => {
  const form = await c.req.parseBody();
  const provider = typeof form.provider === 'string' ? form.provider : '';
  if (!isAiProviderId(provider) || !providerTakesKey(provider)) {
    return flashRedirect(AI_STEP, 'err', t('welcome.flash.noKeyEngine'));
  }
  const key = typeof form.key === 'string' ? form.key.trim() : '';
  if (key.length === 0) {
    return flashRedirect(`${AI_STEP}&provider=${provider}`, 'err', t('welcome.flash.keyEmpty'));
  }
  if (key.length > MAX_AI_KEY_LENGTH) {
    return flashRedirect(`${AI_STEP}&provider=${provider}`, 'err', t('welcome.flash.keyTooLong', { n: key.length }));
  }
  await setAiKey(provider, key);
  forgetAiProbe();
  return flashRedirect(AI_STEP, 'ok', t('welcome.flash.keySaved', { engine: AI_PROVIDER_LABELS[provider] }));
});

/** Save resume locally without AI (never transmits externally). */
welcomeRoute.post('/welcome/resume/save', resumeUploadLimit(PROFILE_STEP), async (c) => {
  const form = await c.req.parseBody();
  if (!(form.file instanceof File) || form.file.size === 0) {
    return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.pickResume'));
  }
  const upload = await readResumeUpload(form);
  if ('error' in upload) {
    void emitOnboardingTelemetry('onboarding.recoverable_error', { step: 'profile', error_code: 'fetch_parse' }, 'first_use');
    return flashRedirect(PROFILE_STEP, 'err', upload.error);
  }
  await createResume({ name: nameFromFilename(upload.sourceFilename), ...upload });
  return flashRedirect(PROFILE_STEP, 'ok', t('qs.resume.savedLocally'));
});

/** Analyze resume with AI when available, showing suggestions for review before applying. */
welcomeRoute.post('/welcome/resume', resumeUploadLimit(PROFILE_STEP), onceGuard(() => 'welcome:resume', () => PROFILE_STEP), async (c) => {
  const form = await c.req.parseBody();
  let resume: ResumeSummary | null = null;
  if (form.file instanceof File && form.file.size > 0) {
    const upload = await readResumeUpload(form);
    if ('error' in upload) {
    void emitOnboardingTelemetry('onboarding.recoverable_error', { step: 'profile', error_code: 'fetch_parse' }, 'first_use');
    return flashRedirect(PROFILE_STEP, 'err', upload.error);
  }
    resume = await createResume({ name: nameFromFilename(upload.sourceFilename), ...upload });
  } else {
    const id = idParam(form.resumeId);
    if (Number.isFinite(id)) resume = await getResume(id);
  }
  if (!resume || resume.hidden) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.pickResume'));
  if (resume.scannedAt && resume.primarySkills.length > 0) {
    return c.redirect(`${PROFILE_STEP}&resume=${resume.id}`, 303);
  }

  const { id, name, text } = resume;
  const { run, joined } = claimRun(`scan:${id}:${hashShortId(text)}`, {
    steps: ['scan'],
    jobTitle: '',
    resumeName: name,
    heading: { running: t('welcome.scanRun.running'), failed: t('welcome.scanRun.failed') },
    subtitle: t('welcome.scanRun.subtitle', { name }),
    backUrl: PROFILE_STEP,
    backLabel: t('fetch.backToSetup'),
  });
  if (joined) return c.redirect(`/target/runs/${run.id}`, 303);
  startRun(run.id, async () => {
    const scan = await scanResume({ id, text });
    if (!scan) {
      updateRun(run.id, {
        stage: 'error',
        error: t('welcome.scanRun.error', { name }),
      });
      return;
    }
    updateRun(run.id, {
      stage: 'done',
      resultUrl: `${PROFILE_STEP}&resume=${id}`,
      flash: t('welcome.scanRun.done', { name }),
    });
  });
  return c.redirect(`/target/runs/${run.id}`, 303);
});

/** Apply reviewed AI resume suggestions to the search profile. */
welcomeRoute.post('/welcome/profile/apply', async (c) => {
  const form = await c.req.parseBody();
  const { profile } = await loadWelcomeContext();
  const resume = await getResume(idParam(form.resumeId));
  if (!profile) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.noPrimary'));
  if (!resume || !resume.scannedAt) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.notScanned'));
  const draft = buildProfileDraft(profile, scanFields(resume));
  await updateProfile(profile.id, { ...profileInput(profile), ...draft.changes, resumeId: resume.id });
  return flashRedirect(PLACE_STEP, 'ok', t('welcome.flash.profileSaved'));
});

/** Screen 1 save: preferred name (optional), Job Title Catalog + custom titles, skills. Seniority lives in Settings (ONB-003). */
welcomeRoute.post('/welcome/profile', async (c) => {
  const form = await c.req.parseBody({ all: true });
  const { profile } = await loadWelcomeContext();
  if (!profile) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.noPrimary'));

  if (typeof form.preferredName === 'string') {
    await setPreferredName(cleanTypedName(form.preferredName));
  }

  const stored = profileInput(profile);
  const titles = readTitleForm(form as Readonly<Record<string, unknown>>, profile);
  const stackRequired = parseTagList(toStringArray(form.stackRequired).join('\n'));

  if (titles.titleIds.length === 0 && titles.roleTypes.length === 0 && stackRequired.length === 0) {
    void emitOnboardingTelemetry('onboarding.validation_failed', { step: 'profile', field_group: 'roles' }, 'first_use');
    return flashRedirect(PROFILE_STEP, 'err', t('qs.profile.rolesRequired'));
  }

  const titleMatching = workableTitleMatching(titles.titleMatching, {
    roleTypes: titles.roleTypes,
    titleIds: titles.titleIds,
  });

  await updateProfile(profile.id, {
    ...stored,
    ...titles,
    titleMatching,
    stackRequired,
    // ONB-003: the first screen asks no seniority, and keeps whatever the search holds.
    seniority: stored.seniority,
  });
  void emitOnboardingTelemetry('onboarding.step_completed', {
    step: 'profile',
    used_catalog_picker: titles.titleIds.length > 0,
    used_custom_title: titles.roleTypes.length > 0,
    sources_selected_bucket: '0',
    duration_bucket: '30-120s',
  }, 'first_use');
  return c.redirect(PLACE_STEP, 303);
});

/** Screen 2 save: residence, target markets, workplace, worldwide remote, and additional preferences. */
welcomeRoute.post('/welcome/place', async (c) => {
  const form = await c.req.parseBody({ all: true });
  const profile = await getActiveProfile();
  if (!profile) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.noPrimary'));

  const typed = resolveCountries(toStringArray(form.countries).flatMap(parseTagList));
  if (typed.unknown.length > 0) {
    return flashRedirect(PLACE_STEP, 'err', t('welcome.flash.countryUnknown', { names: typed.unknown.join(', ') }));
  }

  const residence = parseResidence(form.residence, isCountryCode);
  const worldwideRemote = form.worldwideRemote === '1' || form.worldwideRemote === 'on';
  const regions = profile.regions.filter((r) => r !== 'WORLDWIDE');
  if (worldwideRemote) regions.push('WORLDWIDE');

  const amount = Math.trunc(Number(form.minSalaryAmount));
  const minSalaryAmount = Number.isFinite(amount) ? Math.min(Math.max(amount, 0), MAX_SALARY_AMOUNT) : 0;
  const currency = currencyOf(String(form.minSalaryCurrency ?? ''));
  const period = periodOf(String(form.minSalaryPeriod ?? ''));

  await updateProfile(profile.id, {
    ...profileInput(profile),
    residence,
    relocation: isRelocation(form.relocation) ? form.relocation : 'no',
    countries: typed.codes,
    regions,
    workplace: toStringArray(form.workplace).filter(isProfileWorkplace),
    minSalaryUsd: salaryFloorUsd(minSalaryAmount, currency, period),
    minSalaryAmount,
    minSalaryCurrency: currency,
    minSalaryPeriod: period,
    dealBreakers: parseLineList(toStringArray(form.dealBreakers).join('\n')),
  });
  return c.redirect(SOURCES_STEP, 303);
});

/** Skips a step for good (SKIPPABLE_STEPS only). */
welcomeRoute.post('/welcome/step/skip', async (c) => {
  const form = await c.req.parseBody();
  const step = form.step;
  if (!isSkippable(step)) return c.text(t('http.badId'), 400);
  await skipWelcomeStep(step);
  const next = nextStep(step);
  return c.redirect(next ? `/welcome?step=${next}` : '/welcome', 303);
});

/**
 * Screen 3 -> Screen 4: activates ONLY the user-approved sources (preserving
 * manually configured, pinned, disabled, and declined sources) and starts a
 * bounded background search on those approved sources.
 */
welcomeRoute.post('/welcome/search', async (c) => {
  const inFlight = activeFetchRun();
  if (inFlight) {
    return c.redirect(`${SEARCH_STEP}&run=${inFlight.id}`, 303);
  }

  const form = await c.req.parseBody({ all: true });
  const { settings, profile, suggestions } = await loadWelcomeContext();
  if (!profile) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.noPrimary'));

  const selectedKeys = toStringArray(form.sourceKey);
  if (selectedKeys.length === 0) {
    return flashRedirect(SOURCES_STEP, 'err', t('qs.sources.noneSelected'));
  }

  const catalogRows = await prisma.company.findMany({ select: CATALOG_ROW, orderBy: { id: 'asc' } });
  const markets = deriveUserMarkets([profile]);
  const plan = planReconcile(catalogRows, markets, parseRolloutStage(settings.sourceRollout), {
    declined: settings.sourceDeclined,
  });
  const eligible = await recommendedSources(catalogRows, plan, suggestions, profile, settings.disabledSources);
  const { approved, rejectedKeys } = filterApprovedSources(selectedKeys, eligible);
  if (rejectedKeys.length > 0 || approved.length === 0) {
    return flashRedirect(SOURCES_STEP, 'err', t('qs.sources.noneSelected'));
  }

  const approvedCompanyIds: number[] = [];
  // D2: a source the screen showed switched on and the person unticked is switched off now, as their own choice.
  const unticked = eligible.filter((e) => e.wasActive && e.companyId !== null && !approved.some((a) => a.key === e.key));
  const pinned = new Set(catalogRows.filter((r) => r.pinned).map((r) => r.id));
  const offIds = unticked.map((e) => e.companyId!).filter((id) => !pinned.has(id));
  if (offIds.length > 0) await prisma.company.updateMany({ where: { id: { in: offIds } }, data: { active: false, manualOverride: true } });
  for (const item of approved) {
    if (item.boardPick !== null) {
      const id = await addCatalogBoard(item.boardPick);
      if (id !== null) approvedCompanyIds.push(id);
    } else if (item.companyId !== null) {
      await prisma.company.updateMany({ where: { id: item.companyId }, data: { active: true } });
      approvedCompanyIds.push(item.companyId);
    } else if (item.catalogKey) {
      const split = item.catalogKey.indexOf(':');
      if (split > 0) {
        const atsType = item.catalogKey.slice(0, split) as AtsType;
        const atsToken = item.catalogKey.slice(split + 1);
        const def = definitionFor(atsType, atsToken);
        const existing = await prisma.company.findFirst({
          where: { atsType, atsToken },
          select: { id: true },
        });
        if (existing) {
          await prisma.company.update({ where: { id: existing.id }, data: { active: true } });
          approvedCompanyIds.push(existing.id);
        } else if (def.install) {
          const created = await prisma.company.create({
            data: {
              name: def.install.name,
              atsType,
              atsToken,
              careerUrl: def.install.careerUrl,
              active: true,
              catalogKey: def.catalogKey,
              sourceOrigin: 'system',
              locationManaged: true,
            },
            select: { id: true },
          });
          approvedCompanyIds.push(created.id);
        }
      }
    }
  }

  if (approvedCompanyIds.length === 0) {
    return flashRedirect(SOURCES_STEP, 'err', t('qs.sources.noneSelected'));
  }

  const run = await beginFetchNow({
    backUrl: '/welcome',
    scope: { companyIds: approvedCompanyIds },
    places: searchPlaces([profile]),
  });
  return c.redirect(`${SEARCH_STEP}&run=${run.id}`, 303);
});

/* ---------- helpers ---------- */

/**
 * Screen 3's list, the same on the page and on Find jobs: the geography
 * engine's rows and suggestions, then the single catalog boards the Companies
 * page offers, each with what was measured (ADR 1078, Windows acceptance ONB-001).
 */
async function recommendedSources(
  rows: CatalogRow[],
  plan: ReturnType<typeof planReconcile>,
  suggestions: Awaited<ReturnType<typeof loadWelcomeContext>>['suggestions'],
  profile: Profile,
  disabledSources: readonly string[],
): Promise<RecommendedSource[]> {
  const boards = (await boardOffers([])).map((suggestion) => ({
    suggestion,
    pick: boardPick(suggestion),
    reason: formatList(suggestion.reasons.map(boardReasonText)),
  }));
  return buildRecommendedSources({
    rows,
    plan,
    suggestions,
    markets: deriveUserMarkets([profile]),
    disabledSources,
    boards,
    families: searchFamilies(profile),
  });
}

/** A catalog board picked on Screen 3, held to the catalog's own pair and added switched on; null when refused. */
async function addCatalogBoard(pick: string): Promise<number | null> {
  const [segment, name, atsType, atsToken] = pick.split('|');
  if (!segment || !name || !atsType || !atsToken) return null;
  const entry = findCompany(segment, name);
  const attempt = entry && allowedAttempt(entry, atsType, atsToken);
  if (!attempt) return null;
  const existing = await prisma.company.findFirst({ where: { atsType: attempt.atsType, atsToken: attempt.atsToken }, select: { id: true } });
  if (existing) {
    await prisma.company.update({ where: { id: existing.id }, data: { active: true, manualOverride: true } });
    return existing.id;
  }
  try {
    const created = await prisma.company.create({
      data: {
        name,
        atsType: attempt.atsType,
        atsToken: attempt.atsToken,
        careerUrl: boardUrl(attempt.atsType, attempt.atsToken),
        active: true,
        manualOverride: true,
        sourceOrigin: 'starter_pack',
      },
      select: { id: true },
    });
    return created.id;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return null;
  }
}

/** When the first setup search that stored a job ended: the person's first value (TTFV). */
async function firstSetupValueAt(): Promise<Date | null> {
  const rows = await prisma.cronRun.findMany({
    where: { name: 'fetch-now', status: CronRunStatus.OK },
    orderBy: { startedAt: 'asc' },
    take: 50,
    select: { finishedAt: true, stats: true },
  });
  for (const row of rows) {
    const s = row.stats as Record<string, unknown> | null;
    if (s?.onboarding === true && typeof s.persisted === 'number' && s.persisted > 0 && row.finishedAt) return row.finishedAt;
  }
  return null;
}

async function findLastSearch(
  runId: string | null,
): Promise<(LastSearch & { startedAt: Date; finishedAt: Date | null; companyIds: number[] }) | null> {
  const rows = await prisma.cronRun.findMany({
    where: { name: 'fetch-now', status: { in: [CronRunStatus.OK, CronRunStatus.FAILED] } },
    orderBy: { startedAt: 'desc' },
    take: 20,
    select: { startedAt: true, finishedAt: true, stats: true },
  });
  for (const row of rows) {
    const s = row.stats as Record<string, unknown> | null;
    if (!s || s.onboarding !== true) continue;
    if (runId && s.runId !== runId) continue;
    if (typeof s.fetched === 'number' || typeof s.reason === 'string') {
      const n = (key: string): number => (typeof s[key] === 'number' ? (s[key] as number) : 0);
      const bySource = Array.isArray(s.bySource) ? (s.bySource as { name?: string; status?: string }[]) : [];
      const failedSources = bySource
        .filter((x) => x.status && x.status !== 'ok' && x.status !== 'not_modified' && x.name)
        .map((x) => x.name!);
      const companyIds =
        typeof s.companyIdsCsv === 'string' && s.companyIdsCsv.length > 0
          ? s.companyIdsCsv.split(',').map(Number).filter((id) => Number.isInteger(id) && id > 0)
          : [];
      return {
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        companyIds,
        fetched: n('fetched'),
        sources: n('sources'),
        failed: n('sourcesFailed'),
        stored: n('persisted'),
        durationMs: n('durationMs'),
        abortedReason: typeof s.reason === 'string' ? s.reason : null,
        failedSources,
        funnel: firstSearchFunnel(s),
      };
    }
  }
  return null;
}

function draftCard(profile: ProfileForDraft, resume: ResumeSummary): ProfileDraftCard | null {
  if (!resume.scannedAt || resume.hidden) return null;
  const draft = buildProfileDraft(profile, scanFields(resume));
  const primary = draft.changes.stackRequired ?? resume.primarySkills;
  return {
    resumeId: resume.id,
    resumeName: resume.name,
    title: resume.title,
    primarySkills: primary,
    skillCount: Math.max(0, resume.skills.length - primary.length),
    seniority: resume.seniority,
    roleTypes: draft.changes.roleTypes ?? resume.roleTypes,
    changed: draft.changed,
    warnings: draft.warnings,
  };
}

function profileInput(p: Profile): ProfileInput {
  return {
    residence: p.residence,
    relocation: isRelocation(p.relocation) ? p.relocation : 'no',
    name: p.name,
    stackRequired: p.stackRequired,
    roleTypes: p.roleTypes,
    stackNiceToHave: p.stackNiceToHave,
    stackExclude: p.stackExclude,
    notes: p.notes,
    seniority: p.seniority,
    countries: p.countries,
    regions: p.regions,
    workplace: p.workplace,
    onsiteCities: p.onsiteCities,
    minSalaryUsd: p.minSalaryUsd,
    minSalaryAmount: p.minSalaryAmount,
    minSalaryCurrency: p.minSalaryCurrency,
    minSalaryPeriod: p.minSalaryPeriod,
    dealBreakers: p.dealBreakers,
    titleMatching: titleMatchingOf(p.titleMatching),
    titleIds: p.titleIds,
    titleVariationsOff: p.titleVariationsOff,
    titleVariationsOn: p.titleVariationsOn,
    titleVariationsExtra: p.titleVariationsExtra,
    titleCatalogVersion: p.titleCatalogVersion,
    minFitScore: p.minFitScore,
    notificationTargetId: p.notificationTargetId,
    resumeId: p.resumeId,
    priorityRules: parsePriorityRules(p.priorityRules),
  };
}
