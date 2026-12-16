/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { idParam } from '../params';
import { onceGuard } from '../once-guard';
import { isRelocation, parseResidence } from '../../eligibility';
import { AtsType, CronRunStatus, JobStatus, type Profile } from '../../generated/prisma/client';
import { prisma } from '../../db';
import { config } from '../../config';
import {
  getAiKeys,
  getSettings,
  setAiEngineConfig,
  setAiKey,
  setFetchingEnabled,
  setLocalAiUrl,
  setOpenAiBaseUrl,
  setSchedule,
  setSetupCompleted,
  skipWelcomeStep,
} from '../../settings';
import { CareerError, confirmItem, createSource, listItems, listSources, rejectItem } from '../../career/store';
import { compareItems, isAchievedResult } from '../../career/model';
import { ALERT_MODES, ScheduleSchema, describeSchedule, parseSchedule } from '../../user-schedule';
import { readZone, timeZoneChoices } from '../time-zones';
import { getActiveProfile, listProfiles, updateProfile, type ProfileInput } from '../../profiles';
import { afterSearchChange, loadMarkets } from '../../source-catalog/store';
import { isCountryCode, resolveCountries } from '../../countries';
import { currencyOf, periodOf, salaryFloorUsd } from '../../currency';
import { isProfileWorkplace } from '../../location';
import { searchPlaces } from '../../fetchers/fetch-context';
import { isAggregator } from '../source-groups';
import { beginFetchNow } from '../fetch-now';
import { passesBaseFilter } from '../../filter';
import { parsePriorityRules } from '../../priority-rules';
import { hashShortId, parseLineList, parseTagList, toStringArray } from '../../text-utils';
import { forgetAiProbe, getAiEngineEnv, localAiBase } from '../../ai-runtime';
import {
  AI_PROVIDER_IDS,
  AI_PROVIDER_LABELS,
  adoptFoundEngine,
  aiEngineOrder,
  firstForEveryTask,
  isAiProviderId,
  parseAiEngineConfig,
  resolveAiEngine,
  withEngineFirst,
  type AiProviderId,
} from '../../ai-engine';
import { checkLocalAiUrl, checkOpenAiBaseUrl, isLocalUrl } from '../../ai-usage';
import { findLocalServers, listOllamaModels, listServerModels, preferredModel } from '../../server-models';
import { AI_KEY_ENV_VARS, MAX_AI_KEY_LENGTH, providerTakesKey } from '../../ai-keys';
import { createResume, getResume, listResumes, type ResumeSummary } from '../../resume/store';
import { scanResume } from '../../resume/scan';
import {
  buildProfileDraft,
  SENIORITY_LEVELS,
  type ProfileForDraft,
} from '../../resume/profile-draft';
import { createProfileFromResume, newProfileDraft, scanFields } from '../profile-from-resume';
import { SCORE_BATCH } from '../../jobs/reclassify-job';
import { beginScoreUnscored, liveScoreRun } from '../score-run';
import { activeFetchRun } from '../fetch-runs';
import { claimRun, startRun, updateRun } from '../target-runs';
import { testAiEngine } from '../ai-test';
import { clearFlashCookie, firstIssue, flashRedirect, parseFlashCookie } from '../flash';
import { nameFromFilename, readResumeUpload, resumeUploadLimit } from '../upload';
import { WelcomePage, type CareerOffer, type LastSearch, type ProfileDraftCard } from '../pages/welcome';
import { packOffers } from '../pack-offers';
import { loadWelcomeContext } from '../welcome-facts';
import {
  WELCOME_STEPS,
  CAREER_STEP_KINDS,
  currentStep,
  isSkippable,
  isWelcomeStep,
  nextStep,
  stepDone,
} from '../welcome-steps';
import { spendHint } from '../cost-hint';
import { currentLocale } from '../../i18n/locale';
import { countryChip } from '../../i18n/places';
import type { NextThing } from '../next-things';
import { t } from '../../i18n/t';
import { companyForPage, withoutMuted } from '../../employer';
import { mutedKeys } from '../../jobs/employer-store';
import { placeName, workplaceName } from '../../i18n/places';
import { readyRows } from '../welcome-ready';
import { loadNextThings } from './overview';

const TOP_MATCHES = 5;
const AI_STEP = '/welcome?step=ai';
const PROFILE_STEP = '/welcome?step=profile';
const PLACE_STEP = '/welcome?step=place';
const CAREER_STEP = '/welcome?step=career';
const ROUTINE_STEP = '/welcome?step=routine';
/** How many achievements the career step lists at once: a short list to answer, the rest on /career. */
const CAREER_OFFERED = 5;
/** The shortest paste Career Master reads (routes/career.tsx). */
const CAREER_PASTE_MIN = 50;
/** The largest salary floor the form takes — the Settings editor's bound. */
const MAX_SALARY_AMOUNT = 100_000_000;
const MATCHES_STEP = '/welcome?step=matches';

export const welcomeRoute = new Hono();

welcomeRoute.get('/welcome', async (c) => {
  const { facts, settings, statuses, profile, suggestions } = await loadWelcomeContext();
  const requested = c.req.query('step');
  const current = isWelcomeStep(requested) ? requested : currentStep(facts);

  const [resumes, lastSearch, aggregators, packs, matchCount, top, waiting, localServers] = await Promise.all([
    listResumes(),
    findLastSearch(),
    countAggregators(),
    packOffers(),
    profile
      ? prisma.job.count({
          where: { fitScore: { gte: profile.minFitScore }, status: { not: JobStatus.DISMISSED } },
        })
      : 0,
    prisma.job.findMany({
      where: { fitScore: { not: null }, status: { not: JobStatus.DISMISSED } },
      orderBy: [{ fitScore: 'desc' }, { fetchedAt: 'desc' }],
      take: TOP_MATCHES,
      select: { id: true, title: true, employer: true, fitScore: true, company: { select: { name: true, atsType: true } } },
    }),
    profile && facts.profileReady ? countWaitingUnscored(profile) : 0,
    // One local request per default address, on step 1 only — no other step asks.
    current === 'ai' ? findLocalServers() : [],
  ]);
  const first = aiEngineOrder(parseAiEngineConfig(settings.aiEngine), getAiEngineEnv().provider)[0];
  // The found server the engine at the top of the list already talks to, if any.
  const inUse = first === 'local_api' ? localAiBase(settings.localAiUrl) : first === 'openai_api' ? settings.openAiBaseUrl : null;

  const resumeId = idParam(c.req.query('resume'));
  const asNew = c.req.query('mode') === 'new';
  const draftResume = Number.isFinite(resumeId) && profile ? await getResume(resumeId) : null;
  const draft = draftResume && profile ? draftCard(profile, draftResume, asNew, asNew ? (await listProfiles()).map((p) => p.name) : []) : null;

  const career = current === 'career' ? await loadCareerStep() : { sourceId: null, offered: [] };
  const ready = current === null ? await loadReady(facts, settings.fetchingEnabled, statuses, first, profile, resumes.length, matchCount) : null;

  return c.html(
    <WelcomePage
      steps={WELCOME_STEPS.map((key) => ({ key, done: stepDone(key, facts) }))}
      current={current}
      setupCompleted={settings.setupCompletedAt !== null}
      fetchingEnabled={settings.fetchingEnabled}
      telegramEnabled={settings.telegramEnabled}
      ai={{
        engines: AI_PROVIDER_IDS.map((id) => ({
          id,
          label: AI_PROVIDER_LABELS[id],
          keyEnvVar: providerTakesKey(id) ? AI_KEY_ENV_VARS[id] : null,
          ...statuses[id],
        })),
        local: {
          servers: localServers.map((s) => ({ ...s, host: new URL(s.base).host, preferred: preferredModel(s.models) })),
          inUse,
        },
      }}
      search={{
        jobCount: facts.jobCount,
        last: lastSearch,
        runningRunId: activeFetchRun()?.id ?? null,
        aggregators,
      }}
      place={{
        countries: profile?.countries.map(countryChip) ?? [],
        workplace: profile?.workplace.filter(isProfileWorkplace) ?? [],
        residence: profile?.residence ?? null,
        relocation: profile && isRelocation(profile.relocation) ? profile.relocation : 'no',
        minSalaryAmount: profile?.minSalaryAmount ?? 0,
        minSalaryCurrency: profile?.minSalaryCurrency ?? 'USD',
        minSalaryPeriod: profile?.minSalaryPeriod ?? 'year',
        dealBreakers: profile?.dealBreakers ?? [],
      }}
      profile={{
        id: profile?.id ?? 0,
        name: profile?.name ?? '',
        stackRequired: profile?.stackRequired ?? [],
        roleTypes: profile?.roleTypes ?? [],
        seniority: profile?.seniority ?? [],
        resumes: resumes.map((r) => ({ id: r.id, name: r.name })),
        draft,
        scanCost: await spendHint('resume-scan'),
      }}
      career={{ ...career, confirmed: facts.confirmedAchievements }}
      routine={{ schedule: parseSchedule(settings.schedule, config.TZ), zones: current === 'routine' ? timeZoneChoices() : [] }}
      sources={{ suggestions, packs }}
      matches={{
        scoredCount: facts.scoredCount,
        matchCount,
        minFitScore: profile?.minFitScore ?? 0,
        top: top.map((j) => ({ id: j.id, title: j.title, companyName: companyForPage(j.employer, j.company), fitScore: j.fitScore })),
        waiting,
        runningRunId: liveScoreRun()?.id ?? null,
        scoreCost: await spendHint('classifier'),
      }}
      ready={ready ?? { rows: [], next: null }}
      flash={parseFlashCookie(c.req.header('cookie'))}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

welcomeRoute.post('/welcome/skip', async () => {
  await keepFoundEngine();
  await setSetupCompleted(currentLocale());
  return flashRedirect('/', 'ok', t('welcome.flash.skipped'));
});

/** Step 5's closing action: the hourly watch starts and the wizard stops greeting. */
welcomeRoute.post('/welcome/finish', async () => {
  await keepFoundEngine();
  await setFetchingEnabled(true);
  await setSetupCompleted(currentLocale());
  return flashRedirect('/', 'ok', t('welcome.flash.finished'));
});

/**
 * Step 1's paste-a-key path (ADR 0027): the credential lands in the database,
 * the probe cache is dropped so the page shows the engine as connected right
 * away, and the Test button next to it proves the connection for real.
 */
welcomeRoute.post('/welcome/ai/key', async (c) => {
  const form = await c.req.parseBody();
  const provider = typeof form.provider === 'string' ? form.provider : '';
  if (!isAiProviderId(provider) || !providerTakesKey(provider)) {
    return flashRedirect('/welcome?step=ai', 'err', t('welcome.flash.noKeyEngine'));
  }
  const key = typeof form.key === 'string' ? form.key.trim() : '';
  if (key.length === 0) {
    return flashRedirect('/welcome?step=ai', 'err', t('welcome.flash.keyEmpty'));
  }
  if (key.length > MAX_AI_KEY_LENGTH) {
    return flashRedirect('/welcome?step=ai', 'err', t('welcome.flash.keyTooLong', { n: key.length }));
  }
  await setAiKey(provider, key);
  forgetAiProbe();
  return flashRedirect('/welcome?step=ai', 'ok', t('welcome.flash.keySaved', { engine: AI_PROVIDER_LABELS[provider] }));
});

/**
 * Step 1's "Use it" on a model found on this computer (TASKS S1): the address
 * is stored for the engine that server is used through — Ollama's own API
 * (ADR 0057), or the OpenAI-compatible one for LM Studio — that engine goes
 * first with the model in every slot and scoring postings its one task (#411),
 * and whatever was in the list stays behind it as the fallback.
 */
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

/**
 * Leaving step 1 by Continue, or setup by Skip or Finish (#559): an engine found on this machine becomes the chosen
 * one when nothing in the list can run (`adoptFoundEngine`), so the AI tab shows the engine that answers as the one
 * picked. Calls go where they went.
 */
async function keepFoundEngine(): Promise<void> {
  const { statuses, settings } = await loadWelcomeContext();
  const env = getAiEngineEnv(await getAiKeys(), settings.openAiBaseUrl);
  const adopted = adoptFoundEngine(parseAiEngineConfig(settings.aiEngine), env, AI_PROVIDER_IDS.filter((id) => statuses[id].ok));
  if (adopted) {
    await setAiEngineConfig(adopted);
    forgetAiProbe();
  }
}

welcomeRoute.post('/welcome/ai/continue', async (c) => {
  await keepFoundEngine();
  return c.redirect(`/welcome?step=${nextStep('ai') ?? 'search'}`, 303);
});

/** Step 1's optional proof: one tiny live call through the engine that would serve the pipeline. */
welcomeRoute.post('/welcome/ai/test', async () => {
  const { statuses, settings } = await loadWelcomeContext();
  const chain = resolveAiEngine(settings.aiEngine, getAiEngineEnv(await getAiKeys(), settings.openAiBaseUrl)).chain;
  const provider = chain.find((id) => statuses[id].ok) ?? AI_PROVIDER_IDS.find((id) => statuses[id].ok);
  if (!provider) return flashRedirect('/welcome?step=ai', 'err', t('welcome.flash.noEngine'));
  const result = await testAiEngine(provider);
  return flashRedirect('/welcome?step=ai', result.ok ? 'ok' : 'err', result.text);
});

/**
 * Step 3, resume path: a new upload becomes a Resume row (first one turns
 * default), then the scan runs on the progress page and lands back here
 * with the draft. An already-scanned resume skips straight to the draft.
 */
welcomeRoute.post('/welcome/resume', resumeUploadLimit(PROFILE_STEP), onceGuard(() => 'welcome:resume', () => PROFILE_STEP), async (c) => {
  const form = await c.req.parseBody();
  // "A second search" (§4 stage A) drafts a new profile instead of filling
  // the active one; the flag rides through the scan run in the result URL.
  const back = form.mode === 'new' ? `${PROFILE_STEP}&mode=new` : PROFILE_STEP;
  let resume: ResumeSummary | null = null;
  if (form.file instanceof File && form.file.size > 0) {
    const upload = await readResumeUpload(form);
    if ('error' in upload) return flashRedirect(PROFILE_STEP, 'err', upload.error);
    resume = await createResume({ name: nameFromFilename(upload.sourceFilename), ...upload });
  } else {
    const id = idParam(form.resumeId);
    if (Number.isFinite(id)) resume = await getResume(id);
  }
  if (!resume || resume.hidden) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.pickResume'));
  if (resume.scannedAt && resume.primarySkills.length > 0) {
    return c.redirect(`${back}&resume=${resume.id}`, 303);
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
      resultUrl: `${back}&resume=${id}`,
      flash: t('welcome.scanRun.done', { name }),
    });
  });
  return c.redirect(`/target/runs/${run.id}`, 303);
});

/** "Yes, that's me": the draft the summary card showed becomes the profile. */
welcomeRoute.post('/welcome/profile/apply', async (c) => {
  const form = await c.req.parseBody();
  const { profile } = await loadWelcomeContext();
  const resume = await getResume(idParam(form.resumeId));
  if (!profile) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.noPrimary'));
  if (!resume || !resume.scannedAt) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.notScanned'));
  const draft = buildProfileDraft(profile, scanFields(resume));
  // The search is built from this resume, so it hunts with it (#158) — the
  // same link the settings route proposes when it fills from a resume.
  await updateProfile(profile.id, { ...profileInput(profile), ...draft.changes, resumeId: resume.id });
  await afterSearchChange('welcome-draft');
  const changed = profile.resumeId === resume.id ? draft.changed : [...draft.changed, t('welcome.flash.changedResume')];
  // No step named: the wizard lands on the first undone one — the sources
  // step when the new countries call for boards, the matches otherwise.
  return flashRedirect(
    '/welcome',
    'ok',
    changed.length > 0
      ? t('welcome.flash.profileFilled', { name: resume.name, changed: changed.join(', ') })
      : t('welcome.flash.profileSame', { name: resume.name }),
  );
});

/**
 * Step 3's second-resume action: the card above it showed the whole draft,
 * so one press creates the search (ADR 0015). It is born inactive — the
 * search the wizard just set up keeps running.
 */
welcomeRoute.post('/welcome/profile/create', async (c) => {
  const form = await c.req.parseBody();
  const resume = await getResume(idParam(form.resumeId));
  if (!resume || resume.hidden || !resume.scannedAt) {
    return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.notScanned'));
  }
  const profile = await createProfileFromResume(resume);
  return flashRedirect(PROFILE_STEP, 'ok', t('welcome.flash.secondCreated', { profile: profile.name, resume: resume.name }));
});

/** Step 3, no-resume path: three answers write the same fields. */
welcomeRoute.post('/welcome/profile', async (c) => {
  const form = await c.req.parseBody({ all: true });
  const { profile } = await loadWelcomeContext();
  if (!profile) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.noPrimary'));
  const stackRequired = parseTagList(String(form.stackRequired ?? ''));
  const roleTypes = parseTagList(String(form.roleTypes ?? ''));
  const seniority = toStringArray(form.seniority).filter((s) =>
    (SENIORITY_LEVELS as readonly string[]).includes(s),
  );
  if (stackRequired.length === 0 && roleTypes.length === 0) {
    return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.profileEmpty'));
  }
  await updateProfile(profile.id, { ...profileInput(profile), stackRequired, roleTypes, seniority });
  return flashRedirect('/welcome', 'ok', t('welcome.flash.profileSaved'));
});

/** Step 5: score the stored-unscored jobs on the progress page; one pass at a time. */
/**
 * Where and on what terms: where the candidate lives and would move (ADR 0033),
 * where the search looks (ADR 0032), the salary floor in their own money and
 * the phrases that turn a posting away (ADR 1008) — the same columns the
 * Settings editor writes, parsed the same way. The residence is the one
 * answer the step needs: it is what makes the step done.
 */
welcomeRoute.post('/welcome/place', async (c) => {
  const form = await c.req.parseBody({ all: true });
  const profile = await getActiveProfile();
  if (!profile) return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.noPrimary'));
  const typed = resolveCountries(toStringArray(form.countries).flatMap(parseTagList));
  if (typed.unknown.length > 0) {
    return flashRedirect(PLACE_STEP, 'err', t('welcome.flash.countryUnknown', { names: typed.unknown.join(', ') }));
  }
  const residence = parseResidence(form.residence, isCountryCode);
  if (residence === null) return flashRedirect(PLACE_STEP, 'err', t('welcome.flash.residenceMissing'));
  const amount = Math.trunc(Number(form.minSalaryAmount));
  const minSalaryAmount = Number.isFinite(amount) ? Math.min(Math.max(amount, 0), MAX_SALARY_AMOUNT) : 0;
  const currency = currencyOf(String(form.minSalaryCurrency ?? ''));
  const period = periodOf(String(form.minSalaryPeriod ?? ''));
  await updateProfile(profile.id, {
    ...profileInput(profile),
    residence,
    relocation: isRelocation(form.relocation) ? form.relocation : 'no',
    countries: typed.codes,
    workplace: toStringArray(form.workplace).filter(isProfileWorkplace),
    minSalaryUsd: salaryFloorUsd(minSalaryAmount, currency, period),
    minSalaryAmount,
    minSalaryCurrency: currency,
    minSalaryPeriod: period,
    dealBreakers: parseLineList(toStringArray(form.dealBreakers).join('\n')),
  });
  await afterSearchChange('welcome-place');
  return flashRedirect(`/welcome?step=${nextStep('place') ?? 'search'}`, 'ok', t('welcome.flash.placeSaved'));
});

/** Skips a step for good (SKIPPABLE_STEPS only): stored, so setup does not keep returning to it. */
welcomeRoute.post('/welcome/step/skip', async (c) => {
  const form = await c.req.parseBody();
  const step = form.step;
  if (!isSkippable(step)) return c.text(t('http.badId'), 400);
  await skipWelcomeStep(step);
  const next = nextStep(step);
  return flashRedirect(next ? `/welcome?step=${next}` : '/welcome', 'ok', t('welcome.flash.stepSkipped'));
});

/*
 * The career step (ADR 1039): Career Master's own writes, landing back on the
 * wizard. An import is a new version whose items are all drafts; only the
 * person's press confirms one. No AI, nothing sent, the file's bytes not kept.
 */
welcomeRoute.post('/welcome/career/import', resumeUploadLimit(CAREER_STEP), async (c) => {
  const form = await c.req.parseBody();
  const upload = await readResumeUpload(form);
  if ('error' in upload) return flashRedirect(CAREER_STEP, 'err', upload.error);
  await createSource(upload.text, upload.sourceFilename);
  return flashRedirect(CAREER_STEP, 'ok', t('welcome.flash.careerImported'));
});

welcomeRoute.post('/welcome/career/paste', async (c) => {
  const form = await c.req.parseBody();
  const text = typeof form.text === 'string' ? form.text.trim() : '';
  if (text.length < CAREER_PASTE_MIN) return flashRedirect(CAREER_STEP, 'err', t('career.flash.pasteTooShort', { n: CAREER_PASTE_MIN }));
  await createSource(text, null);
  return flashRedirect(CAREER_STEP, 'ok', t('welcome.flash.careerImported'));
});

welcomeRoute.post('/welcome/career/items/:id/:move{confirm|reject}', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.text(t('http.badId'), 400);
  const confirm = c.req.param('move') === 'confirm';
  const form = await c.req.parseBody();
  const version = Number(form.version);
  try {
    await (confirm ? confirmItem : rejectItem)(id, Number.isInteger(version) ? version : -1);
  } catch (err) {
    if (!(err instanceof CareerError)) throw err;
    return flashRedirect(CAREER_STEP, 'err', t(err.code === 'not_found' ? 'career.refused.gone' : 'career.refused.stale'));
  }
  return flashRedirect(CAREER_STEP, 'ok', t(confirm ? 'welcome.flash.careerConfirmed' : 'welcome.flash.careerSetAside'));
});

/**
 * The routine: the zone, when the search runs and how matches arrive — the
 * same AppSettings.schedule the Settings forms write, checked by the same
 * schema. What the step does not ask (the days, the alert window, the other
 * recap hours) keeps its stored value. Nothing here sends anything: a match
 * leaves this computer only through a chat the person connects in Settings.
 */
welcomeRoute.post('/welcome/routine', async (c) => {
  const form = await c.req.parseBody({ all: true });
  const current = parseSchedule((await getSettings()).schedule, config.TZ);
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const hourOf = (v: unknown, fallback: number): number => {
    const n = Number(text(v));
    return text(v) !== '' && Number.isInteger(n) ? n : fallback;
  };
  const mode = text(form.alertMode);
  const digest = hourOf(form.digestAt, current.alerts.digestAt[0] ?? 9);
  const days = toStringArray(form.fetchDays).map(Number);
  const candidate = {
    timezone: readZone(text(form.timezone)) || current.timezone,
    fetch: {
      every: text(form.fetchEvery),
      from: hourOf(form.fetchFrom, current.fetch.from),
      to: hourOf(form.fetchTo, current.fetch.to),
      days: days.length > 0 ? days : current.fetch.days,
    },
    alerts: {
      ...current.alerts,
      mode: (ALERT_MODES as readonly string[]).includes(mode) ? mode : current.alerts.mode,
      digestAt: [digest, ...current.alerts.digestAt.slice(1)],
    },
  };
  const parsed = ScheduleSchema.safeParse(candidate);
  if (!parsed.success) {
    return flashRedirect(ROUTINE_STEP, 'err', t('settingsRoute.schedule.notSaved', { issue: firstIssue(parsed.error.issues) }));
  }
  await setSchedule(parsed.data);
  return flashRedirect('/welcome', 'ok', t('welcome.flash.routineSaved', { schedule: describeSchedule(parsed.data) }));
});

/**
 * The test search: the aggregators alone — they need no company row and
 * answer with hundreds of postings each, while the company boards cost most
 * of the requests and add little to a first impression (measured in
 * docs/onboarding-sources.md; Decision B). It asks where the primary search
 * looks, which the step before it set, so the boards that narrow by place do.
 */
welcomeRoute.post('/welcome/search', async (c) => {
  const profile = await getActiveProfile();
  // A first run has no sources until a place is said (ADR 1056): a search with nothing to read would only look broken.
  if (!(await prisma.company.count({ where: { active: true } })) && !(await loadMarkets()).hasLocation) {
    return flashRedirect(PLACE_STEP, 'err', t('welcome.flash.placeFirst'));
  }
  const run = await beginFetchNow({
    backUrl: '/welcome',
    scope: 'aggregators',
    places: profile ? searchPlaces([profile]) : undefined,
  });
  return c.redirect(`/runs/fetch-now/${run.id}`, 303);
});

welcomeRoute.post('/welcome/score', async (c) => {
  const { facts } = await loadWelcomeContext();
  if (!facts.profileReady) {
    return flashRedirect(PROFILE_STEP, 'err', t('welcome.flash.profileFirst'));
  }
  // Step 1 can be skipped, and then every call in this pass fails one by one:
  // a minute of watching a progress bar to be told nothing could be scored.
  // The wizard already knows whether an engine answers — ask it first.
  if (!facts.aiReady) {
    return flashRedirect(AI_STEP, 'err', t('welcome.flash.noAi'));
  }
  const { run } = beginScoreUnscored({
    limit: SCORE_BATCH,
    heading: { running: t('welcome.scoreRun.running'), failed: t('welcome.scoreRun.failed') },
    subtitle: t('welcome.scoreRun.subtitle', { n: SCORE_BATCH }),
    backUrl: MATCHES_STEP,
    backLabel: t('fetch.backToSetup'),
    resultUrl: MATCHES_STEP,
  });
  return c.redirect(`/target/runs/${run.id}`, 303);
});

/* ---------- helpers ---------- */

/** Kinds that are rows the user brought, not sources the tick reads (source-groups.ts:NOT_FETCHED). */
const NOT_A_SOURCE = [AtsType.MANUAL, AtsType.BROWSER_PAGE, AtsType.IMPORT];

/** The last screen's facts (welcome-ready.ts): read only once every step is done. */
async function loadReady(
  facts: Awaited<ReturnType<typeof loadWelcomeContext>>['facts'],
  watchOn: boolean,
  statuses: Awaited<ReturnType<typeof loadWelcomeContext>>['statuses'],
  first: AiProviderId | undefined,
  profile: Profile | null,
  resumes: number,
  matches: number,
): Promise<{ rows: ReturnType<typeof readyRows>; next: NextThing[] | null }> {
  const usable = AI_PROVIDER_IDS.filter((id) => statuses[id].ok);
  const engine = first && statuses[first].ok ? first : usable[0];
  const [sourcesOn, next] = await Promise.all([
    prisma.company.count({ where: { active: true, atsType: { notIn: NOT_A_SOURCE } } }),
    loadNextThings(withoutMuted(await mutedKeys()) ?? {}),
  ]);
  const rows = readyRows({
    engine: engine ? AI_PROVIDER_LABELS[engine] : null,
    profile: profile
      ? { name: profile.name, roles: profile.roleTypes, stack: profile.stackRequired, ready: facts.profileReady }
      : null,
    places: [...profile?.countries ?? [], ...profile?.regions ?? []].map(placeName),
    workplace: (profile?.workplace ?? []).filter(isProfileWorkplace).map(workplaceName),
    resumes,
    achievements: facts.confirmedAchievements,
    sourcesOn,
    scored: facts.scoredCount,
    matches,
    watchOn,
  });
  return { rows, next };
}

/** The latest Career Master version and the achieved-result drafts the step offers, best first. */
async function loadCareerStep(): Promise<{ sourceId: number | null; offered: CareerOffer[] }> {
  const [latest] = await listSources();
  if (!latest) return { sourceId: null, offered: [] };
  const kinds: readonly string[] = CAREER_STEP_KINDS;
  const offered = (await listItems(latest.id))
    .filter((i) => i.status === 'draft' && kinds.includes(i.kind) && isAchievedResult(i.evidenceLevel))
    .sort(compareItems)
    .slice(0, CAREER_OFFERED)
    .map((i) => ({ id: i.id, version: i.version, kind: i.kind, evidenceLevel: i.evidenceLevel, text: i.text }));
  return { sourceId: latest.id, offered };
}

/** The aggregators switched on — what step 2 asks. */
async function countAggregators(): Promise<number> {
  const rows = await prisma.company.findMany({ where: { active: true }, select: { atsType: true } });
  return rows.filter(isAggregator).length;
}

/** The last search that actually ran — a paused-skip row carries no counts. */
async function findLastSearch(): Promise<LastSearch | null> {
  const rows = await prisma.cronRun.findMany({
    where: { name: { in: ['fetch-now', 'fetch'] }, status: CronRunStatus.OK },
    orderBy: { startedAt: 'desc' },
    take: 5,
    select: { stats: true },
  });
  for (const row of rows) {
    const s = row.stats as Record<string, unknown> | null;
    if (s && typeof s.fetched === 'number') {
      const n = (key: string): number => (typeof s[key] === 'number' ? (s[key] as number) : 0);
      return { fetched: n('fetched'), sources: n('sources'), failed: n('sourcesFailed'), stored: n('persisted'), durationMs: n('durationMs') };
    }
  }
  return null;
}

/** Stored-unscored jobs that pass the profile's words — what one "Score" press would read. */
async function countWaitingUnscored(profile: Profile): Promise<number> {
  const rows = await prisma.job.findMany({
    where: { fitScore: null, status: JobStatus.NEW },
    select: { title: true, location: true, workplace: true, countries: true, regions: true },
  });
  return rows.filter((j) => passesBaseFilter(j, profile)).length;
}

/** asNew drafts a second search off a blank base; otherwise it fills `profile`. */
function draftCard(
  profile: ProfileForDraft,
  resume: ResumeSummary,
  asNew: boolean,
  /** The searches' names, which a new one's must not repeat. */
  taken: readonly string[],
): ProfileDraftCard | null {
  if (!resume.scannedAt || resume.hidden) return null;
  const draft = asNew ? newProfileDraft(resume, taken) : buildProfileDraft(profile, scanFields(resume));
  const primary = draft.changes.stackRequired ?? resume.primarySkills;
  return {
    asNew,
    profileName: draft.changes.name ?? profile.name,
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

/** A stored Profile row as the input shape updateProfile takes. */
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
    minFitScore: p.minFitScore,
    notificationTargetId: p.notificationTargetId,
    resumeId: p.resumeId,
    priorityRules: parsePriorityRules(p.priorityRules),
  };
}
