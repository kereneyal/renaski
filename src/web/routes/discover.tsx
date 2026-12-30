/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { prisma } from '../../db';
import { recordEvent } from '../../audit/store';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { parseLineList, parseTagList, toStringArray } from '../../text-utils';
import { t } from '../../i18n/t';
import {
  approveDiscoverProfileTitles,
  createDiscoverProfile,
  deleteDiscoverProfile,
  dismissDiscoverResult,
  getDiscoverProfile,
  latestDiscoverRun,
  listDiscoverProfiles,
  listDiscoverResults,
  loadDailyReview,
  markDiscoverResultSeen,
  recoverStaleDiscoverRunsForProfile,
  restoreDiscoverResult,
  updateDiscoverProfile,
} from '../../discover/store';
import {
  DISCOVER_STATES,
  type DiscoverResultState,
} from '../../discover/lifecycle';
import {
  suggestTitleVariationsDeterministic,
} from '../../discover/titles';
import { suggestTitleVariations } from '../../discover/title-suggestions';
import {
  DiscoverRunGuardError,
  runManualDiscovery,
} from '../../discover/runner';
import { saveDiscoveredListingToPipeline } from '../../discover/save-to-pipeline';
import { scoreDiscoverResultsForProfile } from '../../discover/fit-service';
import {
  loadLatestDeepEvaluations,
  previewDeepEval,
  runDeepEvalForResult,
} from '../../discover/deep-eval-service';
import {
  getDiscoverSchedule,
  getLatestDiscoverDigest,
  previewNextScheduledRun,
  setDiscoverSchedulePaused,
  upsertDiscoverSchedule,
} from '../../discover/schedule-service';
import {
  SCHEDULE_FREQUENCIES,
  MISSED_POLICIES,
  type MissedPolicy,
  type ScheduleFrequency,
} from '../../discover/schedule';
import {
  decideProfileSuggestion,
  generateProfileSuggestions,
  listProfileSuggestions,
} from '../../discover/adaptive-service';
import {
  DiscoverPage,
  DiscoverProfileFormPage,
} from '../pages/discover';
import { isProfileWorkplace } from '../../location';
import { occupationFilterActive, readOccupationFilter } from '../../discover/occupation-filter';
import { titlesForOccupations } from '../../discover/occupation-fit';
import { occupationProfileName, readSeekerForm } from '../discover-seeker-form';
import { loadGreetingNames } from '../greeting-source';
import { dayPart, greeting, greetingName, hourIn } from '../greeting';
import { displayZone } from '../display-zone';

export const discoverRoute = new Hono();

export async function loadDiscoverLatestRun(
  profileId: number,
  deps: {
    getLatest?: typeof latestDiscoverRun;
    recoverStale?: typeof recoverStaleDiscoverRunsForProfile;
  } = {},
) {
  const getLatest = deps.getLatest ?? latestDiscoverRun;
  const recoverStale = deps.recoverStale ?? recoverStaleDiscoverRunsForProfile;

  const latest = await getLatest(profileId);
  if (!latest || latest.status !== 'RUNNING') {
    return latest;
  }
  const rec = await recoverStale(profileId);
  if (rec.recoveredCount > 0) {
    return getLatest(profileId);
  }
  return latest;
}

function sanitizeReturnTo(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (trimmed.startsWith('/discover') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  return fallback;
}

async function loadCareerRolesForSource(careerSourceId: number | null): Promise<{
  roles: string[];
  summary: string;
}> {
  if (!careerSourceId) return { roles: [], summary: '' };
  const items = await prisma.careerItem.findMany({
    where: {
      sourceId: careerSourceId,
      status: { not: 'rejected' },
    },
    orderBy: { id: 'asc' },
    take: 40,
  });
  const roles = [
    ...new Set(
      items
        .map((i) => i.role?.trim() ?? '')
        .filter((r) => r.length > 0),
    ),
  ];
  const summary = items
    .slice(0, 12)
    .map((i) => [i.role, i.employer, i.text.slice(0, 120)].filter(Boolean).join(' — '))
    .join('\n');
  return { roles, summary };
}

discoverRoute.get('/discover', async (c) => {
  const profiles = await listDiscoverProfiles();
  const requestedProfileId = Number(c.req.query('profileId'));
  const activeProfile =
    (Number.isFinite(requestedProfileId)
      ? profiles.find((p) => p.id === requestedProfileId)
      : null) ??
    profiles[0] ??
    null;

  const rawState = (c.req.query('state') ?? 'ACTIVE').toUpperCase();
  const state: 'ACTIVE' | DiscoverResultState =
    rawState === 'ACTIVE'
      ? 'ACTIVE'
      : (DISCOVER_STATES as readonly string[]).includes(rawState)
        ? (rawState as DiscoverResultState)
        : 'ACTIVE';

  const query = (c.req.query('q') ?? '').trim();
  const rawWorkplace = (c.req.query('workplace') ?? '').toUpperCase();
  const workplace = isProfileWorkplace(rawWorkplace) ? rawWorkplace : '';
  const provider = (c.req.query('provider') ?? '').toUpperCase();
  const rawSort = c.req.query('sort') ?? 'newest';
  const sort: 'newest' | 'posted' | 'company' =
    rawSort === 'posted' || rawSort === 'company' ? rawSort : 'newest';
  const page = Math.max(Number(c.req.query('page')) || 1, 1);
  const occupation = readOccupationFilter((name) => c.req.query(name));

  const filterArgs = activeProfile
    ? {
        profileId: activeProfile.id,
        state,
        query: query || undefined,
        workplace: isProfileWorkplace(workplace) ? workplace : undefined,
        provider: provider || undefined,
        occupation,
        sort,
        page,
      }
    : null;

  const latestRun = activeProfile ? await loadDiscoverLatestRun(activeProfile.id) : null;
  let resultsPage = filterArgs ? await listDiscoverResults(filterArgs) : null;

  if (activeProfile && filterArgs && resultsPage && resultsPage.items.length > 0) {
    const pageListingIds = resultsPage.items.map((item) => item.listingId);
    const fitSummary = await scoreDiscoverResultsForProfile(activeProfile.id, {
      listingIds: pageListingIds,
      limit: 25,
    }).catch(() => ({ scored: 0, reused: 0, failed: 1 }));
    if (fitSummary.scored > 0) {
      resultsPage = await listDiscoverResults(filterArgs);
    }
  }

  // The daily review sits above the default view only: no tab, filter or page asked for.
  const showReview =
    activeProfile !== null && state === 'ACTIVE' && page === 1 && !query && !workplace && !provider && !occupationFilterActive(occupation);
  let dailyReview = showReview ? await loadDailyReview(activeProfile.id).catch(() => null) : null;
  const unscored = dailyReview?.review.cards.filter((card) => card.fitScore == null) ?? [];
  if (activeProfile && dailyReview && unscored.length > 0) {
    // The same deterministic score the list computes on view; no AI.
    const fitSummary = await scoreDiscoverResultsForProfile(activeProfile.id, {
      listingIds: unscored.map((card) => card.listingId),
      limit: 25,
    }).catch(() => ({ scored: 0, reused: 0, failed: 1 }));
    if (fitSummary.scored > 0) dailyReview = await loadDailyReview(activeProfile.id).catch(() => null);
  }
  const reviewGreeting = dailyReview
    ? await loadGreetingNames()
        .then((names) => greeting(dayPart(hourIn(new Date(), displayZone())), greetingName(names.typed, names.fromResume)))
        .catch(() => greeting(dayPart(hourIn(new Date(), displayZone())), null))
    : null;

  const rawPreviewId = Number(c.req.query('deepEvalPreviewId'));
  const deepEvalPreviewId = Number.isInteger(rawPreviewId) && rawPreviewId > 0 ? rawPreviewId : null;
  const sessionContext = (c.req.header('host') ?? 'default').trim().toLowerCase() || 'default';

  const [deepEvaluations, deepEvalPreview, appSettings, schedule, latestDigest, suggestions] = await Promise.all([
    resultsPage && resultsPage.items.length > 0
      ? loadLatestDeepEvaluations(resultsPage.items.map((item) => item.id)).catch(() => new Map())
      : Promise.resolve(new Map()),
    deepEvalPreviewId
      ? previewDeepEval(deepEvalPreviewId, { sessionContext }).catch(() => null)
      : Promise.resolve(null),
    prisma.appSettings
      .findUnique({ where: { id: 1 }, select: { discoverComeetEnabled: true } })
      .catch(() => null),
    activeProfile ? getDiscoverSchedule(activeProfile.id).catch(() => null) : Promise.resolve(null),
    activeProfile ? getLatestDiscoverDigest(activeProfile.id).catch(() => null) : Promise.resolve(null),
    activeProfile ? listProfileSuggestions(activeProfile.id).catch(() => []) : Promise.resolve([]),
  ]);
  const nextScheduledRunAt = previewNextScheduledRun(schedule);

  const flash = parseFlashCookie(c.req.header('cookie'));
  return c.html(
    <DiscoverPage
      profiles={profiles}
      activeProfile={activeProfile}
      latestRun={latestRun}
      resultsPage={resultsPage}
      filter={{ state, query, workplace, provider, sort, occupation }}
      flash={flash}
      deepEvaluations={deepEvaluations}
      deepEvalPreview={deepEvalPreview}
      deepEvalPreviewId={deepEvalPreviewId}
      comeetEnabled={appSettings?.discoverComeetEnabled ?? false}
      schedule={schedule}
      nextScheduledRunAt={nextScheduledRunAt}
      latestDigest={latestDigest}
      suggestions={suggestions}
      dailyReview={dailyReview}
      reviewGreeting={reviewGreeting}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

discoverRoute.get('/discover/profiles/new', async (c) => {
  const careerSources = await prisma.careerSource.findMany({
    orderBy: { version: 'desc' },
    include: { _count: { select: { items: true } } },
  });
  const flash = parseFlashCookie(c.req.header('cookie'));
  return c.html(
    <DiscoverProfileFormPage
      profile={null}
      careerSources={careerSources}
      flash={flash}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

discoverRoute.get('/discover/profiles/:id/edit', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const [profile, careerSources] = await Promise.all([
    getDiscoverProfile(id),
    prisma.careerSource.findMany({
      orderBy: { version: 'desc' },
      include: { _count: { select: { items: true } } },
    }),
  ]);
  if (!profile) {
    return flashRedirect('/discover', 'err', t('discover.flash.notFound'));
  }

  const flash = parseFlashCookie(c.req.header('cookie'));
  return c.html(
    <DiscoverProfileFormPage
      profile={profile}
      careerSources={careerSources}
      flash={flash}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

discoverRoute.post('/discover/profiles', async (c) => {
  const body = await c.req.parseBody({ all: true });
  const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
  const seedRole = typeof body['seedRole'] === 'string' ? body['seedRole'].trim() : '';
  const careerSourceIdRaw =
    typeof body['careerSourceId'] === 'string' && body['careerSourceId'].trim()
      ? Number(body['careerSourceId'])
      : null;
  const careerSourceId =
    careerSourceIdRaw !== null && Number.isFinite(careerSourceIdRaw)
      ? careerSourceIdRaw
      : null;

  let includedTitles = parseLineList(
    typeof body['includedTitles'] === 'string' ? body['includedTitles'] : '',
  );
  let excludedTerms = parseLineList(
    typeof body['excludedTerms'] === 'string' ? body['excludedTerms'] : '',
  );

  const seeker = readSeekerForm(body);

  // ADR 1083: occupations picked and no titles typed: start from the taxonomy's names, for review.
  if (includedTitles.length === 0 && seeker.occupationIds.length > 0) {
    includedTitles = titlesForOccupations(seeker.occupationIds);
  }

  // If the user provided a seedRole or careerSourceId without typing titles yet, seed deterministic suggestions
  if (includedTitles.length === 0 && (seedRole || careerSourceId)) {
    const { roles } = await loadCareerRolesForSource(careerSourceId);
    const det = suggestTitleVariationsDeterministic(seedRole || (roles[0] ?? ''), roles);
    includedTitles = det.included;
    if (excludedTerms.length === 0) excludedTerms = det.excluded;
  }

  const countries = parseTagList(
    typeof body['countries'] === 'string' ? body['countries'] : 'IL',
  );
  const cities = parseLineList(
    typeof body['cities'] === 'string' ? body['cities'] : '',
  );
  const workplace = toStringArray(body['workplace']);
  const titlesApproved = body['titlesApproved'] === '1' && includedTitles.length > 0;

  const created = await createDiscoverProfile({
    ...seeker,
    name: name || seedRole || occupationProfileName(seeker.occupationIds) || 'Israel Tech Discovery',
    seedRole: seedRole || null,
    careerSourceId,
    includedTitles,
    excludedTerms,
    titlesApproved,
    countries: countries.length > 0 ? countries : ['IL'],
    cities,
    workplace,
  });

  return flashRedirect(
    `/discover?profileId=${created.id}`,
    'ok',
    t('discover.flash.profileCreated'),
  );
});

discoverRoute.post('/discover/profiles/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const body = await c.req.parseBody({ all: true });
  const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
  const seedRole = typeof body['seedRole'] === 'string' ? body['seedRole'].trim() : '';
  const careerSourceIdRaw =
    typeof body['careerSourceId'] === 'string' && body['careerSourceId'].trim()
      ? Number(body['careerSourceId'])
      : null;
  const careerSourceId =
    careerSourceIdRaw !== null && Number.isFinite(careerSourceIdRaw)
      ? careerSourceIdRaw
      : null;

  const seeker = readSeekerForm(body);
  let includedTitles = parseLineList(
    typeof body['includedTitles'] === 'string' ? body['includedTitles'] : '',
  );
  if (includedTitles.length === 0 && seeker.occupationIds.length > 0) {
    includedTitles = titlesForOccupations(seeker.occupationIds);
  }
  const excludedTerms = parseLineList(
    typeof body['excludedTerms'] === 'string' ? body['excludedTerms'] : '',
  );
  const countries = parseTagList(
    typeof body['countries'] === 'string' ? body['countries'] : 'IL',
  );
  const cities = parseLineList(
    typeof body['cities'] === 'string' ? body['cities'] : '',
  );
  const workplace = toStringArray(body['workplace']);
  const titlesApproved = body['titlesApproved'] === '1' && includedTitles.length > 0;

  const updated = await updateDiscoverProfile(id, {
    ...seeker,
    name,
    seedRole: seedRole || null,
    careerSourceId,
    includedTitles,
    excludedTerms,
    titlesApproved,
    countries: countries.length > 0 ? countries : ['IL'],
    cities,
    workplace,
  });

  if (!updated) {
    return flashRedirect('/discover', 'err', t('discover.flash.notFound'));
  }

  return flashRedirect(
    `/discover?profileId=${updated.id}`,
    'ok',
    t('discover.flash.profileUpdated'),
  );
});

discoverRoute.post('/discover/profiles/:id/approve-titles', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const profile = await getDiscoverProfile(id);
  if (!profile) {
    return flashRedirect('/discover', 'err', t('discover.flash.notFound'));
  }
  if (profile.includedTitles.length === 0) {
    return flashRedirect(
      `/discover/profiles/${id}/edit`,
      'warn',
      t('discover.flash.titlesRequired'),
    );
  }

  await approveDiscoverProfileTitles(id, {
    includedTitles: profile.includedTitles,
    excludedTerms: profile.excludedTerms,
  });

  return flashRedirect(
    `/discover?profileId=${id}`,
    'ok',
    t('discover.flash.titlesApproved'),
  );
});

discoverRoute.post('/discover/profiles/:id/suggest-titles', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const profile = await getDiscoverProfile(id);
  if (!profile) {
    return flashRedirect('/discover', 'err', t('discover.flash.notFound'));
  }

  const { roles, summary } = await loadCareerRolesForSource(profile.careerSourceId);
  const seed =
    profile.seedRole ??
    profile.includedTitles[0] ??
    roles[0] ??
    profile.name;

  const suggestions = await suggestTitleVariations({
    seedRole: seed,
    careerRoles: roles,
    careerSummary: summary || null,
  });

  // Store the suggested titles as unapproved so the user must explicitly review and approve them
  await prisma.discoverProfile.update({
    where: { id: profile.id },
    data: {
      includedTitles: suggestions.included,
      excludedTerms:
        profile.excludedTerms.length > 0
          ? [...new Set([...profile.excludedTerms, ...suggestions.excluded])]
          : suggestions.excluded,
      titlesApproved: false,
      titlesApprovedAt: null,
    },
  });

  return flashRedirect(
    `/discover/profiles/${profile.id}/edit`,
    'ok',
    t('discover.flash.suggestionsReady', {
      count: suggestions.included.length,
      source: suggestions.source,
    }),
  );
});

discoverRoute.post('/discover/profiles/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const ok = await deleteDiscoverProfile(id);
  if (!ok) {
    return flashRedirect('/discover', 'err', t('discover.flash.notFound'));
  }
  return flashRedirect('/discover', 'ok', t('discover.flash.profileDeleted'));
});

discoverRoute.post('/discover/profiles/:id/run', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  try {
    const run = await runManualDiscovery(id);
    if (run.status === 'FAILED') {
      return flashRedirect(
        `/discover?profileId=${id}`,
        'err',
        t('discover.flash.runFailed'),
      );
    }
    if (run.status === 'PARTIAL') {
      return flashRedirect(
        `/discover?profileId=${id}`,
        'warn',
        t('discover.flash.runPartial', {
          matched: run.jobsMatched,
          newCount: run.jobsNew,
          failed: run.sourcesFailed,
        }),
      );
    }
    return flashRedirect(
      `/discover?profileId=${id}`,
      'ok',
      t('discover.flash.runCompleted', {
        matched: run.jobsMatched,
        newCount: run.jobsNew,
        sources: run.sourcesQueried,
      }),
    );
  } catch (err) {
    if (err instanceof DiscoverRunGuardError && err.code === 'titles_not_approved') {
      return flashRedirect(
        `/discover/profiles/${id}/edit`,
        'warn',
        t('discover.flash.titlesRequired'),
      );
    }
    if (err instanceof DiscoverRunGuardError && err.code === 'run_in_progress') {
      return flashRedirect(
        `/discover?profileId=${id}`,
        'warn',
        t('discover.flash.runInProgress'),
      );
    }
    return flashRedirect('/discover', 'err', t('discover.flash.notFound'));
  }
});

discoverRoute.post('/discover/results/:id/state', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const body = await c.req.parseBody();
  const action = typeof body['action'] === 'string' ? body['action'] : '';
  const returnTo = sanitizeReturnTo(body['returnTo'], '/discover');

  if (action === 'seen') {
    const updated = await markDiscoverResultSeen(id);
    if (!updated) return flashRedirect(returnTo, 'err', t('discover.flash.notFound'));
    return flashRedirect(returnTo, 'ok', t('discover.flash.markedSeen'));
  }

  if (action === 'dismiss') {
    const reason = typeof body['reason'] === 'string' ? body['reason'] : '';
    const updated = await dismissDiscoverResult(id, reason);
    if (!updated) {
      return flashRedirect(returnTo, 'warn', t('discover.flash.dismissReasonRequired'));
    }
    return flashRedirect(returnTo, 'ok', t('discover.flash.dismissed'));
  }

  if (action === 'restore') {
    const updated = await restoreDiscoverResult(id);
    if (!updated) return flashRedirect(returnTo, 'err', t('discover.flash.notFound'));
    return flashRedirect(returnTo, 'ok', t('discover.flash.restored'));
  }

  return flashRedirect(returnTo, 'err', t('discover.flash.notFound'));
});

discoverRoute.post('/discover/results/:id/deep-eval', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const body = await c.req.parseBody();
  const returnTo = sanitizeReturnTo(body['returnTo'], '/discover');
  const confirmed = body['confirmed'] === '1' || body['confirmed'] === 'true';
  const consentToken = typeof body['consentToken'] === 'string' ? body['consentToken'].trim() : '';
  const idempotencyKey = typeof body['idempotencyKey'] === 'string' ? body['idempotencyKey'].trim() : '';
  const rerun = body['rerun'] === '1' || body['rerun'] === 'true';
  const sessionContext = (c.req.header('host') ?? 'default').trim().toLowerCase() || 'default';

  if (!confirmed || consentToken.length < 32 || idempotencyKey.length < 8) {
    return flashRedirect(returnTo, 'err', t('discover.deepEval.flash.consentRequired'));
  }

  const res = await runDeepEvalForResult(id, {
    confirmed: true,
    consentToken,
    idempotencyKey,
    rerun,
    sessionContext,
  });
  if (res.ok) {
    return flashRedirect(
      returnTo,
      'ok',
      res.cached ? t('discover.deepEval.flash.cached') : t('discover.deepEval.flash.completed'),
    );
  }

  if (
    res.reason === 'consent_required' ||
    res.reason === 'invalid_consent' ||
    res.reason === 'consent_expired' ||
    res.reason === 'consent_result_mismatch' ||
    res.reason === 'consent_stale' ||
    res.reason === 'consent_envelope_exceeded' ||
    res.reason === 'consent_reused'
  ) {
    return flashRedirect(returnTo, 'err', t('discover.deepEval.flash.consentRequired'));
  }

  if (res.reason === 'already_in_progress') {
    return flashRedirect(returnTo, 'err', t('discover.deepEval.flash.inProgress'));
  }
  if (res.reason === 'ai_disabled') {
    return flashRedirect(returnTo, 'err', t('discover.deepEval.aiDisabled'));
  }
  if (res.reason === 'budget_exhausted') {
    return flashRedirect(returnTo, 'err', t('discover.deepEval.budgetExhausted'));
  }
  if (res.reason === 'not_found') {
    return flashRedirect(returnTo, 'err', t('discover.flash.notFound'));
  }
  return flashRedirect(returnTo, 'err', t('discover.deepEval.failed'));
});

discoverRoute.post('/discover/listings/:id/save', async (c) => {
  const listingId = idParam(c.req.param('id'));
  if (!Number.isFinite(listingId)) return c.text(t('http.badId'), 400);

  const body = await c.req.parseBody();
  const profileIdRaw =
    typeof body['profileId'] === 'string' ? Number(body['profileId']) : null;
  const profileId =
    profileIdRaw !== null && Number.isFinite(profileIdRaw) ? profileIdRaw : null;
  const returnTo = sanitizeReturnTo(body['returnTo'], '/discover');

  // The daily review's "Interested" stays on the page and spends no AI: the
  // job is saved unscored, and its page offers the classifier on request.
  const fromReview = body['stay'] === '1';
  const saved = await saveDiscoveredListingToPipeline(listingId, { profileId, classify: !fromReview });
  if (!saved.ok) {
    return flashRedirect(returnTo, 'err', t('discover.flash.notFound'));
  }
  if (fromReview) {
    return flashRedirect(returnTo, 'ok', t('discover.review.flash.interested'));
  }

  return flashRedirect(
    `/jobs/${saved.jobId}`,
    'ok',
    t('discover.flash.savedToPipeline'),
  );
});

discoverRoute.post('/discover/comeet', async (c) => {
  const body = await c.req.parseBody();
  const returnTo = sanitizeReturnTo(body['returnTo'], '/discover');
  const enabled = body['enabled'] === '1' || body['enabled'] === 'true';

  await prisma.appSettings.upsert({
    where: { id: 1 },
    update: { discoverComeetEnabled: enabled },
    create: { id: 1, discoverComeetEnabled: enabled },
  });
  await recordEvent({
    actor: 'user',
    action: 'discover.comeet.toggled',
    entityType: 'settings',
    entityId: 1,
    details: { discoverComeetEnabled: enabled },
  }).catch(() => undefined);

  return flashRedirect(
    returnTo,
    'ok',
    enabled ? t('discover.comeet.flash.enabled') : t('discover.comeet.flash.disabled'),
  );
});

discoverRoute.post('/discover/profiles/:id/schedule', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const body = await c.req.parseBody({ all: true });
  const returnTo = sanitizeReturnTo(body['returnTo'], `/discover?profileId=${id}`);

  if (body['togglePause'] === '1' || body['togglePause'] === '0') {
    await setDiscoverSchedulePaused(id, body['togglePause'] === '1');
    return flashRedirect(returnTo, 'ok', t('discover.schedule.flash.saved'));
  }

  const enabled = body['enabled'] === '1' || body['enabled'] === 'true';
  const freqRaw = typeof body['frequency'] === 'string' ? body['frequency'] : 'daily';
  const frequency: ScheduleFrequency = (SCHEDULE_FREQUENCIES as readonly string[]).includes(freqRaw)
    ? (freqRaw as ScheduleFrequency)
    : 'daily';
  const rawWeekdays = Array.isArray(body['weekdays'])
    ? body['weekdays']
    : typeof body['weekdays'] === 'string'
      ? [body['weekdays']]
      : ['1', '2', '3', '4', '5'];
  const weekdays = rawWeekdays.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7);
  const runHour = Math.min(23, Math.max(0, Number(body['runHour']) || 9));
  const runMinute = Math.min(59, Math.max(0, Number(body['runMinute']) || 0));
  const timezone = typeof body['timezone'] === 'string' && body['timezone'].trim() ? body['timezone'].trim() : 'UTC';
  const quietStartRaw = typeof body['quietStartHour'] === 'string' && body['quietStartHour'] !== '' ? Number(body['quietStartHour']) : null;
  const quietEndRaw = typeof body['quietEndHour'] === 'string' && body['quietEndHour'] !== '' ? Number(body['quietEndHour']) : null;
  const missedRaw = typeof body['missedPolicy'] === 'string' ? body['missedPolicy'] : 'skip_to_next';
  const missedPolicy: MissedPolicy = (MISSED_POLICIES as readonly string[]).includes(missedRaw)
    ? (missedRaw as MissedPolicy)
    : 'skip_to_next';

  try {
    await upsertDiscoverSchedule(id, {
      enabled,
      paused: false,
      frequency,
      weekdays: weekdays.length > 0 ? weekdays : [1, 2, 3, 4, 5],
      runHour,
      runMinute,
      timezone,
      quietStartHour: quietStartRaw !== null && Number.isInteger(quietStartRaw) && quietStartRaw >= 0 && quietStartRaw <= 23 ? quietStartRaw : null,
      quietEndHour: quietEndRaw !== null && Number.isInteger(quietEndRaw) && quietEndRaw >= 0 && quietEndRaw <= 23 ? quietEndRaw : null,
      missedPolicy,
    });
    return flashRedirect(returnTo, 'ok', t('discover.schedule.flash.saved'));
  } catch {
    return flashRedirect(returnTo, 'err', t('discover.schedule.flash.invalid'));
  }
});

discoverRoute.post('/discover/profiles/:id/suggestions/refresh', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const body = await c.req.parseBody();
  const returnTo = sanitizeReturnTo(body['returnTo'], `/discover?profileId=${id}`);
  await generateProfileSuggestions(id);
  return flashRedirect(returnTo, 'ok', t('discover.suggestions.flash.refreshed'));
});

discoverRoute.post('/discover/suggestions/:id/decide', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const body = await c.req.parseBody();
  const returnTo = sanitizeReturnTo(body['returnTo'], '/discover');
  const raw = typeof body['decision'] === 'string' ? body['decision'] : '';
  if (raw !== 'accept' && raw !== 'reject' && raw !== 'snooze' && raw !== 'undo') {
    return flashRedirect(returnTo, 'err', t('discover.flash.notFound'));
  }
  const res = await decideProfileSuggestion(id, raw);
  if (!res.ok) return flashRedirect(returnTo, 'err', t('discover.flash.notFound'));
  return flashRedirect(returnTo, 'ok', t('discover.suggestions.flash.updated'));
});
