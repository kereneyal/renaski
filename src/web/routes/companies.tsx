/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { idParam } from '../params';
import { AtsType, JobStatus, type Prisma } from '../../generated/prisma/client';
import { z } from 'zod';
import { isUniqueViolation, prisma } from '../../db';
import { logger } from '../../logger';
import { probeAts } from '../../ats-probe';
import { classifyFetchCount, healthUpdate } from '../../fetchers/source-health';
import { declineSource, getMonitorSeenAt, getSettings, getSourceKeys, pausedFamilies, setMonitorSeenAt } from '../../settings';
import { catalogKeyOf } from '../../source-catalog/registry';
import { unlockedSources } from '../../source-keys';
import { toStringArray } from '../../text-utils';
import {
  companiesInSegments,
  countsBySegment,
  findCompany,
  segments as packSegments,
} from '../../starter-packs/catalog';
import { activeWatchlistRun } from '../watchlist-runs';
import { installAiTokens } from '../../watchlist/resolve';
import { currentSuggestions, waitingSuggestions } from '../source-suggestions';
import { clearFlashCookie, firstIssue, flashRedirect, parseFlashCookie, refusedField, safeBack } from '../flash';
import {
  boardUrl,
  buildPreview,
  allowedAttempt,
  catalogEntries,
  keyOf,
} from '../../starter-packs/resolve';
import { CompanyAddPage, CompanyDeletePage } from '../pages/companies';
import { CompanyMonitoringPage } from '../pages/company-monitoring';
import type { FolderSourceRow } from '../pages/folder-source';
import {
  activitySince,
  ADD_HREF,
  BULK_ACTIONS,
  companyKeyOf,
  companyLinks,
  isSource,
  planBulk,
  readBulkIds,
  shortHistory,
  monitorHref,
  monitorRow,
  needsAttention,
  overviewNumbers,
  parseSourcesQuery,
  parseView,
  parseWatchedQuery,
  recentActivity,
  sinceVisit,
  sinceWindow,
  sourceRows,
  watchedRows,
  type MonitorRow,
  type RowDetails,
  type SinceWindow,
} from '../company-monitoring';
import { loadRecentTicks } from '../../source-hub/store';
import { targetIdsByKey } from '../../targets/store';
import { researchCounts } from '../../research/store';
import { isFailureStatus, type FetchStatus } from '../../fetchers/source-health';
import { ALERT_POLICIES, CHECK_INTERVALS } from '../../watchlist/interval';
import { readBoardInput } from '../add-company';
import { sourceLabel } from '../source-names';
import type { WatchedRow } from '../pages/watchlist';
import {
  StarterPackPreviewPage,
  StarterPackResultPage,
  type PackOrigin,
} from '../pages/starter-pack';
import { employerRows, filterEmployers, parseEmployersQuery, worthAdding, EMPLOYER_DAYS, type EmployerRow } from '../monitor-employers';
import { listTargets } from '../../targets/store';
import { isPursued } from '../../targets/model';
import { findMute, listMutes, muteEmployer, unmuteEmployer } from '../../jobs/employer-store';
import { roleLines, titleWordsOf, type TitleWords } from '../../watchlist/paste';
import { listActiveProfiles } from '../../profiles';
import { packOffers } from '../pack-offers';
import { boardOffers } from '../board-offers';
import { isBlankProfile } from '../../profile-guards';
import { t } from '../../i18n/t';
import { config } from '../../config';
import { inboxRoots } from '../../datasets/folder-path';
import { readSourceConfig } from '../../datasets/map';
import { folderSummaries } from '../../jobs/source-file-store';
import { foldersReadAgainHint } from '../folder-words-io';
import { localInstall } from '../../local/install';

const NewCompanySchema = z.object({
  name: z.string().min(1).max(100),
  atsType: z.enum([
    AtsType.GREENHOUSE,
    AtsType.LEVER,
    AtsType.ASHBY,
    AtsType.WORKABLE,
    AtsType.SMARTRECRUITERS,
    AtsType.RECRUITEE,
    AtsType.BREEZY,
    AtsType.BAMBOOHR,
    AtsType.PINPOINT,
    AtsType.RIPPLING,
    AtsType.PERSONIO,
    AtsType.TEAMTAILOR,
    AtsType.DOU,
    AtsType.DJINNI,
    AtsType.JOBTECH,
    AtsType.ADZUNA,
    AtsType.FRANCETRAVAIL,
    AtsType.FEED,
    AtsType.CAREER_PAGE,
  ] as const),
  atsToken: z.string().min(1).max(120),
  careerUrl: z.string().url().optional().or(z.literal('')),
});

export const companiesRoute = new Hono();


/** Rows that are no source to monitor: a pasted job's home, a file the person imported (managed on /jobs/import). */
const NOT_MONITORED: AtsType[] = [AtsType.MANUAL, AtsType.IMPORT];

/** Every monitored row in the shape company-monitoring.ts reads, with what it stored in the last week. */
async function loadMonitorRows(
  now: Date,
  since: SinceWindow,
): Promise<{ rows: MonitorRow[]; companies: CompanyForWatch[]; fetchingEnabled: boolean }> {
  const weekStart = activitySince(now);
  const weekBefore = activitySince(weekStart);
  const counted = async (where: Prisma.JobWhereInput) =>
    new Map(
      (await prisma.job.groupBy({ by: ['companyId'], where, _count: { _all: true } })).map((r) => [r.companyId, r._count._all]),
    );
  const [companies, settings, fresh, sinceMap, beforeMap] = await Promise.all([
    prisma.company.findMany({
      where: { atsType: { notIn: NOT_MONITORED } },
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
      include: { _count: { select: { jobs: true } } },
    }),
    getSettings(),
    // One grouped count, not one query per row.
    counted({ fetchedAt: { gte: weekStart } }),
    // Kept postings only, so the number agrees with the list its link opens.
    counted({ fetchedAt: { gte: since.from }, status: { not: JobStatus.DISMISSED } }),
    counted({ fetchedAt: { gte: weekBefore, lt: weekStart } }),
  ]);
  const freshMap = fresh;
  const paused = new Set<string>(pausedFamilies(settings));
  const rows = companies.map((c) =>
    monitorRow(
      {
        id: c.id,
        name: c.name,
        atsType: c.atsType,
        atsToken: c.atsToken,
        active: c.active,
        watched: c.watched,
        careerUrl: c.careerUrl,
        familyPaused: paused.has(c.atsType),
        createdAt: c.createdAt,
        lastFetchedAt: c.lastFetchedAt,
        lastOkAt: c.lastOkAt,
        lastFetchStatus: c.lastFetchStatus,
        consecutiveFailures: c.consecutiveFailures,
        checkEvery: c.checkEvery,
        alertPolicy: c.alertPolicy,
        nextCheckAt: c.nextCheckAt,
        changePending: c.pendingContentHash !== null,
        pendingContentChangedAt: c.pendingContentChangedAt,
        lastContentAlertAt: c.lastContentAlertAt,
        pastedAt: c.pastedAt,
        newJobs: freshMap.get(c.id) ?? 0,
        newSinceVisit: sinceMap.get(c.id) ?? 0,
        jobsWeekBefore: beforeMap.get(c.id) ?? 0,
        jobsTotal: c._count.jobs,
      },
      now,
      { fetchingPaused: !settings.fetchingEnabled },
    ),
  );
  return { rows, companies, fetchingEnabled: settings.fetchingEnabled };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Who hires (ADR 1055, stage 3b), derived from what is stored: the kept
 * postings of the last EMPLOYER_DAYS grouped by employer and source, the
 * sources that are an employer, the targets and the mutes. Nothing is written.
 */
async function loadEmployers(rows: readonly MonitorRow[], muted: readonly { key: string }[], now: Date): Promise<EmployerRow[]> {
  const [groups, targets] = await Promise.all([
    prisma.job.groupBy({
      by: ['employerKey', 'companyId'],
      where: { fetchedAt: { gte: new Date(now.getTime() - EMPLOYER_DAYS * DAY_MS) }, status: { not: JobStatus.DISMISSED }, employerKey: { not: null } },
      _count: { _all: true },
      _max: { employer: true },
    }),
    listTargets(),
  ]);
  const known = new Set(rows.map((r) => r.id));
  const others = [...new Set(groups.map((g) => g.companyId).filter((id) => !known.has(id)))];
  const otherNames =
    others.length === 0
      ? new Map<number, string>()
      : new Map((await prisma.company.findMany({ where: { id: { in: others } }, select: { id: true, name: true } })).map((co) => [co.id, co.name]));
  return employerRows({
    postings: groups.map((g) => ({ key: g.employerKey ?? '', companyId: g.companyId, postings: g._count._all, employer: g._max.employer })),
    rows,
    otherNames,
    targets: targets.map((tg) => ({ id: tg.id, employerKey: tg.employerKey, name: tg.name, pursued: isPursued(tg.interest) })),
    muted: new Set(muted.map((m) => m.key)),
  });
}

/** Each row's drawer (ADR 1055, stage 2): its latest answers, and the company's target and research where the source is the employer. */
async function loadDetails(rows: readonly MonitorRow[], now: Date): Promise<Map<number, RowDetails>> {
  const keys = [...new Set(rows.map(companyKeyOf).filter((k): k is string => k !== null))];
  const [ticks, targetByKey, research] = await Promise.all([loadRecentTicks(now), targetIdsByKey(), researchCounts(keys, now)]);
  const failed = (status: string) => isFailureStatus(status as FetchStatus);
  return new Map(
    rows.map((r) => [r.id, { history: shortHistory(ticks.get(r.id) ?? [], failed), company: companyLinks(r, targetByKey, research) }]),
  );
}

companiesRoute.get('/companies', async (c) => {
  const now = new Date();
  const view = parseView(c.req.query('view'));
  const since = sinceWindow(await getMonitorSeenAt(), now);
  const [{ rows, companies, fetchingEnabled }, muted] = await Promise.all([loadMonitorRows(now, since), listMutes()]);
  const get = (key: string) => c.req.query(key);
  const watchedQuery = parseWatchedQuery(get);
  const sourcesQuery = parseSourcesQuery(get);
  const employersQuery = parseEmployersQuery(get);
  // Only the Overview's card and the Employers view read who hires.
  const employers = view === 'overview' || view === 'employers' ? await loadEmployers(rows, muted, now) : [];

  // Only the view on screen reads what only it shows.
  const pastes =
    view === 'watched'
      ? watchedRowsForPaste(
          companies.filter((co) => co.watched && co.atsType === AtsType.BROWSER_PAGE),
          titleWordsOf((await listActiveProfiles()).filter((p) => !isBlankProfile(p))),
        )
      : [];
  const folders = view === 'sources' ? await folderRows(companies) : [];
  const details = view === 'watched' || view === 'sources' ? await loadDetails(rows, now) : new Map<number, RowDetails>();

  const flash = parseFlashCookie(c.req.header('cookie'));
  return c.html(
    <CompanyMonitoringPage
      view={view}
      flash={flash}
      fetchingEnabled={fetchingEnabled}
      counts={{ watched: rows.filter((r) => r.watched).length, sources: rows.filter(isSource).length, muted: muted.length }}
      numbers={overviewNumbers(rows)}
      attention={needsAttention(rows)}
      recent={recentActivity(rows)}
      since={sinceVisit(rows, since)}
      drawnAt={now}
      details={details}
      watched={{ rows: watchedRows(rows, watchedQuery), query: watchedQuery, pastes }}
      sources={{ rows: sourceRows(rows, sourcesQuery), query: sourcesQuery, folders }}
      muted={muted}
      employers={{ list: filterEmployers(employers, employersQuery), total: employers.length, query: employersQuery, worth: worthAdding(employers) }}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

/**
 * "Mark as seen" (ADR 1055, stage 3): the Overview's counts start again from
 * the moment the page was drawn, so a posting stored while it was open stays
 * new. Never later than now; a GET never writes it.
 */
companiesRoute.post('/companies/seen', async (c) => {
  const form = await c.req.parseBody();
  const now = new Date();
  const drawn = typeof form.at === 'string' ? new Date(form.at) : now;
  const at = Number.isNaN(drawn.getTime()) || drawn > now ? now : drawn;
  await setMonitorSeenAt(at);
  return flashRedirect(monitorHref('overview'), 'ok', t('monitor.since.marked'));
});

/** ADR 1055: the one way in to adding — paste, an advanced source, a pack, a folder, the suggested ones. */
companiesRoute.get('/companies/add', async (c) => {
  const counts = countsBySegment();
  const packs = packSegments().map((s) => ({ ...s, count: counts.get(s.id) ?? 0 }));
  const flash = parseFlashCookie(c.req.header('cookie'));
  const fitPacks = await packOffers();
  return c.html(
    <CompanyAddPage
      watchlistRun={activeWatchlistRun()}
      packs={packs}
      suggestions={await currentSuggestions()}
      fitPacks={fitPacks}
      fitBoards={await boardOffers(fitPacks.map((p) => p.id))}
      keyedUnlocked={unlockedSources(await getSourceKeys())}
      flash={flash}
      folderHost={{ launcher: localInstall(), roots: inboxRoots(config.APPLYPACK_INBOX_ROOTS) }}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

/**
 * The impact screen before a delete (ADR 1055): what the cascade would take,
 * counted. A delete is never offered in bulk, and never in one press.
 */
companiesRoute.get('/companies/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const company = await prisma.company.findUnique({ where: { id }, select: { id: true, name: true, atsType: true, active: true } });
  if (!company) return c.text(t('http.notFound'), 404);
  const ofJobs = { job: { companyId: id } };
  const [jobs, applications, comparisons, letters, documents, interviews, offers, packs] = await Promise.all([
    prisma.job.count({ where: { companyId: id } }),
    prisma.job.count({ where: { companyId: id, OR: [{ pipelineStage: { not: null } }, { status: JobStatus.APPLIED }] } }),
    prisma.resumeMatch.count({ where: ofJobs }),
    prisma.coverLetter.count({ where: ofJobs }),
    prisma.jobDocument.count({ where: ofJobs }),
    prisma.interviewRound.count({ where: ofJobs }),
    prisma.offer.count({ where: ofJobs }),
    prisma.applicationPack.count({ where: ofJobs }),
  ]);
  return c.html(
    <CompanyDeletePage
      id={company.id}
      name={company.name}
      atsType={company.atsType}
      active={company.active}
      impact={{ jobs, applications, comparisons, letters, documents, interviews, offers, packs }}
      back={monitorHref('sources')}
    />,
  );
});

const MUTED_HREF = monitorHref('muted');

const MuteFormSchema = z.object({
  name: z.string().trim().min(1).max(120),
  reason: z.string().optional().default(''),
  back: z.string().optional().default(MUTED_HREF),
});

/** ADR 0056: mute a company by name — from its posting, or from the Muted companies card. */
companiesRoute.post('/companies/mutes', async (c) => {
  const body = await c.req.parseBody();
  const back = safeBack(body.back, MUTED_HREF);
  const parsed = MuteFormSchema.safeParse(body);
  if (!parsed.success) return flashRedirect(back, 'err', t('mute.flash.invalid', { issue: firstIssue(parsed.error.issues) }), refusedField(c.req.path, parsed.error.issues));
  const mute = await muteEmployer(parsed.data.name, parsed.data.reason);
  if (!mute) return flashRedirect(back, 'err', t('mute.flash.noLetters'));
  const hidden = await prisma.job.count({ where: { employerKey: mute.key } });
  return flashRedirect(back, 'ok', t('mute.flash.muted', { name: mute.name, n: hidden }));
});

companiesRoute.post('/companies/mutes/delete', async (c) => {
  const body = await c.req.parseBody();
  const back = safeBack(body.back, MUTED_HREF);
  const mute = typeof body.key === 'string' ? await findMute(body.key) : null;
  if (!mute || !(await unmuteEmployer(mute.key))) return flashRedirect(back, 'err', t('mute.flash.notMuted'));
  // A feed serves the company's postings again on its next tick; a folder's file is read again where the mute turned rows away (#448).
  return flashRedirect(back, 'ok', [t('mute.flash.unmuted', { name: mute.name }), await foldersReadAgainHint()].filter(Boolean).join(' '));
});

/** The columns a page drawn in the browser is pasted from (TASKS N8). */
type CompanyForWatch = {
  id: number;
  name: string;
  atsType: AtsType;
  atsToken: string;
  active: boolean;
  careerUrl: string | null;
  checkEvery: string;
  alertPolicy: string;
  nextCheckAt: Date | null;
  lastContentAlertAt: Date | null;
  pendingContentHash: string | null;
  pendingContentChangedAt: Date | null;
  lastOkAt: Date | null;
  lastFetchStatus: string | null;
  pastedLines: string[];
  pastedNew: string[];
  pastedAt: Date | null;
  watched: boolean;
  consecutiveFailures: number;
  sourceConfig: Prisma.JsonValue;
  _count: { jobs: number };
};

/** The paste boxes of the pages drawn in the browser, each with what its last paste found. */
function watchedRowsForPaste(companies: readonly CompanyForWatch[], searches: readonly TitleWords[]): WatchedRow[] {
  return companies.map((c) => ({
    id: c.id,
    name: c.name,
    atsType: c.atsType,
    atsToken: c.atsToken,
    active: c.active,
    careerUrl: c.careerUrl,
    checkEvery: c.checkEvery,
    alertPolicy: c.alertPolicy,
    nextCheckAt: c.nextCheckAt,
    lastContentAlertAt: c.lastContentAlertAt,
    changePending: c.pendingContentHash !== null,
    pendingContentChangedAt: c.pendingContentChangedAt,
    lastOkAt: c.lastOkAt,
    lastFetchStatus: c.lastFetchStatus,
    jobsTotal: c._count.jobs,
    newJobs: 0,
    // The first paste has nothing to be new against, so its role lines are read off the whole page.
    paste:
      c.pastedAt === null
        ? null
        : {
            at: c.pastedAt,
            lines: c.pastedLines.length,
            added: c.pastedNew,
            roles: roleLines(c.pastedNew.length > 0 ? c.pastedNew : c.pastedLines, searches),
          },
  }));
}

/** ADR 0062: the folders among the sources, with what their files came to. */
async function folderRows(companies: readonly CompanyForWatch[]): Promise<FolderSourceRow[]> {
  const list = companies.filter((c) => c.atsType === AtsType.FOLDER);
  if (list.length === 0) return [];
  const summaries = await folderSummaries();
  return list.map((c) => {
    const kept = readSourceConfig(c.sourceConfig);
    return {
      id: c.id,
      name: c.name,
      path: c.atsToken,
      active: c.active,
      include: kept?.include ?? null,
      holds: kept?.holds ?? 'rows',
      summary: summaries.get(c.id),
      lastFetchStatus: c.lastFetchStatus,
      consecutiveFailures: c.consecutiveFailures,
    };
  });
}

// --- sources for the searches' countries (plan §4.3) -----------------------

/** What the running searches' places and stacks call for, against the rows tracked. */
const SuggestedAddSchema = z.object({ atsType: z.string(), atsToken: z.string().min(1).max(120) });

/**
 * Adds one suggested row, inactive like a pack import (ADR 0017). The pair is
 * recomputed here and must be among today's suggestions — the browser
 * round-trips it, so it is not trusted; and the feed is probed first, so a
 * category the board does not know never becomes a silent empty source.
 */
companiesRoute.post('/companies/suggested', async (c) => {
  const form = await c.req.parseBody();
  const parsed = SuggestedAddSchema.safeParse({ atsType: form.atsType, atsToken: form.atsToken });
  if (!parsed.success) {
    return flashRedirect(`${ADD_HREF}#suggested`, 'err', t('sources.flash.noSource'));
  }
  const wanted = (await currentSuggestions()).find(
    (s) => s.atsType === parsed.data.atsType && s.atsToken === parsed.data.atsToken && s.state === 'missing',
  );
  if (!wanted) {
    return flashRedirect(`${ADD_HREF}#suggested`, 'err', t('sources.flash.notSuggested'));
  }

  const probe = await probeAts(wanted.atsType, wanted.atsToken, { keys: await getSourceKeys() });
  if (!probe.ok) return flashRedirect(`${ADD_HREF}#suggested`, 'err', t('companies.flash.probeFailed', { reason: probe.error ?? t('companies.flash.noReason') }));

  try {
    await prisma.company.create({
      data: { name: wanted.name, atsType: wanted.atsType, atsToken: wanted.atsToken, careerUrl: wanted.careerUrl, active: false },
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    return flashRedirect(`${ADD_HREF}#suggested`, 'err', t('sources.flash.alreadyListed', { name: wanted.name }));
  }
  logger.info({ name: wanted.name, atsToken: wanted.atsToken, jobs: probe.jobsCount }, 'companies: suggested source added');
  return redirectWithFlash('ok', t('sources.flash.added', { name: wanted.name, n: probe.jobsCount ?? 0 }));
});

/**
 * Every fitting source in one press (#148): the missing ones are probed and
 * added ON, the switched-off ones are switched on. A feed that fails its probe
 * is named in the flash and left out — never a silent empty source.
 */
companiesRoute.post('/companies/suggested/all', async (c) => {
  const form = await c.req.parseBody();
  const back = form.next === 'welcome' ? '/welcome?step=sources' : monitorHref('sources');
  const keys = await getSourceKeys();
  const enabled: string[] = [];
  const failed: string[] = [];
  for (const s of waitingSuggestions(await currentSuggestions())) {
    if (s.state === 'off' && s.companyId !== null) {
      await prisma.company.update({ where: { id: s.companyId }, data: { active: true, manualOverride: true } });
      enabled.push(s.name);
      continue;
    }
    const probe = await probeAts(s.atsType, s.atsToken, { keys });
    if (!probe.ok) {
      failed.push(s.name);
      continue;
    }
    try {
      await prisma.company.create({
        data: { name: s.name, atsType: s.atsType, atsToken: s.atsToken, careerUrl: s.careerUrl, active: true },
      });
    } catch (err) {
      // Added from another tab between the listing and now — not a failure.
      if (!isUniqueViolation(err)) throw err;
      continue;
    }
    enabled.push(s.name);
  }
  logger.info({ enabled, failed }, 'companies: suggested sources enabled');
  // Two sentences at most: what was switched on, then what was left out and why.
  const said = [
    enabled.length === 0 ? t('sources.flash.nothingToEnable') : t('sources.flash.enabled', { n: enabled.length, list: enabled.join(', ') }),
    ...(failed.length > 0 ? [t('sources.flash.failed', { n: failed.length, list: failed.join(', ') })] : []),
  ];
  return flashRedirect(back, enabled.length === 0 && failed.length > 0 ? 'err' : 'ok', said.join(' '));
});

// --- starter packs ----------------------------------------------------------

/** Boards already tracked, as the `ATS:token` keys buildPreview dedupes on. */
async function trackedBoardKeys(): Promise<Set<string>> {
  const rows = await prisma.company.findMany({
    select: { atsType: true, atsToken: true },
  });
  return new Set(rows.map((r) => keyOf(r.atsType, r.atsToken)));
}

companiesRoute.post('/companies/starter-pack', async (c) => {
  // Repeated checkboxes collapse to the last value without `all` (gotcha 1).
  const form = await c.req.parseBody({ all: true });
  const chosen = toStringArray(form.segment);
  const next = packOrigin(form.next);
  const targets = companiesInSegments(chosen);
  if (targets.length === 0) {
    return flashRedirect(`${ADD_HREF}#packs`, 'err', t('packs.flash.pickSegment'));
  }

  // No request is made: every pinned board was verified when it joined the
  // catalog, so a pack of thousands previews as fast as a pack of ten.
  const preview = buildPreview(catalogEntries(targets), await trackedBoardKeys());
  logger.info(
    {
      segments: chosen,
      toAdd: preview.toAdd.length,
      alreadyAdded: preview.alreadyAdded.length,
    },
    'starter-pack: previewed',
  );

  const labels = packSegments()
    .filter((s) => chosen.includes(s.id))
    .map((s) => s.label);
  return c.html(
    <StarterPackPreviewPage preview={preview} segmentLabels={labels} next={next} />,
  );
});

companiesRoute.post('/companies/starter-pack/import', async (c) => {
  const form = await c.req.parseBody({ all: true });
  const picks = toStringArray(form.pick);
  const next = packOrigin(form.next);
  if (picks.length === 0) {
    return flashRedirect(`${ADD_HREF}#packs`, 'err', t('packs.flash.nonePicked'));
  }

  const added: Array<{
    id: number;
    name: string;
    atsType: string;
    atsToken: string;
  }> = [];
  let skipped = 0;

  for (const pick of picks) {
    const [segment, name, atsType, atsToken] = pick.split('|');
    if (!segment || !name || !atsType || !atsToken) {
      skipped++;
      continue;
    }
    // Only pairs the catalog's own resolve plan allows may be written — the
    // browser round-trips this value, so it is not trusted input. The match
    // also narrows `atsType` from a form string to a vendor we can probe.
    const entry = findCompany(segment, name);
    const attempt = entry && allowedAttempt(entry, atsType, atsToken);
    if (!attempt) {
      logger.warn({ pick }, 'starter-pack: rejected a pick outside the catalog');
      skipped++;
      continue;
    }

    try {
      const created = await prisma.company.create({
        data: {
          name,
          atsType: attempt.atsType,
          atsToken: attempt.atsToken,
          careerUrl: boardUrl(attempt.atsType, attempt.atsToken),
          // Inactive on purpose: a whole pack going live inside the next tick
          // would swamp the classifier (ADR 0017).
          active: false,
          sourceOrigin: 'starter_pack',
        },
        select: { id: true, name: true, atsType: true, atsToken: true },
      });
      added.push(created);
    } catch (err) {
      // Unique (atsType, atsToken) — someone added it between preview and now.
      // Anything else is a real failure and must not be counted as "skipped".
      if (!isUniqueViolation(err)) throw err;
      skipped++;
    }
  }

  logger.info({ added: added.length, skipped }, 'starter-pack: imported');
  return c.html(<StarterPackResultPage added={added} skipped={skipped} next={next} />);
});

companiesRoute.post('/companies/starter-pack/enable', async (c) => {
  const form = await c.req.parseBody({ all: true });
  const ids = toStringArray(form.id)
    .map(Number)
    .filter((n) => Number.isInteger(n));
  const back = packOrigin(form.next) === 'welcome' ? '/welcome?step=sources' : null;
  if (ids.length === 0) {
    const text = t('packs.flash.noneNamed');
    return back ? flashRedirect(back, 'err', text) : redirectWithFlash('err', text);
  }

  const { count } = await prisma.company.updateMany({
    where: { id: { in: ids }, active: false },
    data: { active: true, manualOverride: true },
  });
  const text = t('packs.flash.enabled', { n: count });
  return back ? flashRedirect(back, 'ok', text) : redirectWithFlash('ok', text);
});

/** The wizard's boards step threads `next=welcome` through preview → add → enable, so the flow returns to setup. */
function packOrigin(value: unknown): PackOrigin {
  return toStringArray(value).includes('welcome') ? 'welcome' : undefined;
}

const BulkSchema = z.object({
  do: z.enum(BULK_ACTIONS),
  checkEvery: z.enum(CHECK_INTERVALS).optional(),
  alertPolicy: z.enum(ALERT_POLICIES).optional(),
});

/**
 * Many ticked rows, one action (ADR 1055, stage 2): on, off, how often, what
 * to alert about, unwatch. Never a delete — that stays one row at a time,
 * behind the impact screen. Each row is held to the same rules its own
 * buttons are (company-monitoring.ts:planBulk), and the flash says how many
 * changed, how many already were so and how many the action cannot touch.
 */
companiesRoute.post('/companies/bulk', async (c) => {
  const body = await c.req.parseBody({ all: true });
  const back = safeBack(body.back, monitorHref('sources'));
  const one = (v: unknown) => (Array.isArray(v) ? v[v.length - 1] : v);
  const parsed = BulkSchema.safeParse({ do: one(body.do), checkEvery: one(body.checkEvery) || undefined, alertPolicy: one(body.alertPolicy) || undefined });
  if (!parsed.success) return flashRedirect(back, 'err', t('monitor.bulk.invalid'));
  const ids = readBulkIds(toStringArray(body.ids));
  if (ids.length === 0) return flashRedirect(back, 'err', t('monitor.bulk.none'));
  const { do: action } = parsed.data;
  const value = action === 'interval' ? (parsed.data.checkEvery ?? null) : action === 'policy' ? (parsed.data.alertPolicy ?? null) : null;
  if ((action === 'interval' || action === 'policy') && value === null) return flashRedirect(back, 'err', t('monitor.bulk.invalid'));

  const [found, settings] = await Promise.all([
    prisma.company.findMany({
      where: { id: { in: ids }, atsType: { notIn: NOT_MONITORED } },
      select: { id: true, atsType: true, active: true, watched: true, checkEvery: true, alertPolicy: true },
    }),
    getSettings(),
  ]);
  const paused = new Set<string>(pausedFamilies(settings));
  const plan = planBulk(
    found.map((r) => ({ ...r, atsType: r.atsType as string, familyPaused: paused.has(r.atsType) })),
    action,
    value,
  );
  const where = { id: { in: plan.change } };
  if (plan.change.length > 0) {
    switch (action) {
      case 'on':
      case 'off':
        await prisma.company.updateMany({ where, data: { active: action === 'on', manualOverride: true } });
        break;
      case 'interval':
        // As the row's own select does: a new interval takes effect on the next tick (watchlist.tsx).
        await prisma.company.updateMany({ where, data: { checkEvery: value!, nextCheckAt: null } });
        break;
      case 'policy':
        await prisma.company.updateMany({ where, data: { alertPolicy: value! } });
        break;
      case 'unwatch':
        // As the row's Unwatch does (#533): a change watch has no other use, so it stops being read.
        await prisma.$transaction([
          prisma.company.updateMany({ where, data: { watched: false, alertPolicy: 'matches', checkEvery: 'hour' } }),
          prisma.company.updateMany({ where: { ...where, atsType: AtsType.CAREER_PAGE }, data: { active: false } }),
        ]);
        break;
    }
  }
  logger.info({ action, asked: ids.length, changed: plan.change.length, unchanged: plan.unchanged, refused: plan.refused + (ids.length - found.length) }, 'companies: bulk');
  return flashRedirect(
    back,
    plan.change.length > 0 || plan.refused + (ids.length - found.length) === 0 ? 'ok' : 'err',
    t('monitor.bulk.done', { changed: plan.change.length, unchanged: plan.unchanged, refused: plan.refused + (ids.length - found.length) }),
  );
});

companiesRoute.post('/companies/:id/toggle-active', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);

  const body = await c.req.parseBody();
  const back = safeBack(body.back, monitorHref('sources'));
  // A button that says what it wants ("Turn on", "Turn off instead") sends it, so a second press or another tab cannot flip it back.
  const wanted = body.active === '1' ? true : body.active === '0' ? false : null;
  const current = await prisma.company.findUnique({
    where: { id },
    select: { active: true, name: true, atsType: true },
  });
  if (!current) return c.text(t('http.notFound'), 404);
  const next = wanted ?? !current.active;
  // TASKS N8: an active row would put a page nothing can read into every tick.
  if (next && current.atsType === AtsType.BROWSER_PAGE) {
    return flashRedirect(back, 'err', t('watchlist.flash.browserOnly', { name: current.name }));
  }
  // The same for a file the user imported: its rows are stored already, and the next ones come from the next file.
  if (next && current.atsType === AtsType.IMPORT) {
    return flashRedirect(back, 'err', t('companies.importedNoFetch', { name: current.name }));
  }

  // A press is the person's word on this row, whatever it changed: nothing switches it back (ADR 1056).
  await prisma.company.update({ where: { id }, data: { active: next, manualOverride: true } });
  return flashRedirect(back, 'ok', t(next ? 'companies.flash.enabled' : 'companies.flash.disabled', { name: current.name }));
});

/**
 * Repair path for a quiet source: re-run the same public probe the add form
 * uses. A probe that comes back clean clears the streak, so a source that
 * recovered stops nagging without waiting for the next tick.
 */
companiesRoute.post('/companies/:id/reprobe', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const back = safeBack((await c.req.parseBody()).back, monitorHref('sources'));
  const company = await prisma.company.findUnique({
    where: { id },
    select: { name: true, atsType: true, atsToken: true },
  });
  if (!company) return c.text(t('http.notFound'), 404);

  const probe = await probeAts(company.atsType, company.atsToken, {
    keys: await getSourceKeys(),
    aiTokens: await installAiTokens(),
  });
  if (!probe.ok) {
    return flashRedirect(
      back,
      'err',
      t('companies.flash.reprobeFailed', { name: company.name, reason: probe.error ?? t('companies.flash.noReason') }),
    );
  }

  const jobsCount = probe.jobsCount ?? 0;
  await prisma.company.update({
    where: { id },
    data: healthUpdate(classifyFetchCount(jobsCount), 0, null, new Date()),
  });
  return flashRedirect(back, 'ok', t('companies.flash.reprobeOk', { name: company.name, n: jobsCount }));
});

companiesRoute.post('/companies/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const back = safeBack((await c.req.parseBody()).back, monitorHref('sources'));
  const current = await prisma.company.findUnique({
    where: { id },
    select: { name: true, atsType: true, atsToken: true, sourceOrigin: true },
  });
  if (!current) return c.text(t('http.notFound'), 404);
  await prisma.company.delete({ where: { id } });
  // Deleting a catalog source is an answer: the reconciler must not put it back (ADR 1056).
  if (current.sourceOrigin === 'system') await declineSource(catalogKeyOf(current.atsType, current.atsToken));
  return flashRedirect(
    back,
    'ok',
    t(current.atsType === AtsType.BROWSER_PAGE ? 'watchlist.flash.removed' : 'companies.flash.deleted', { name: current.name }),
  );
});

/** The fields of "Add one company" a refusal hands back to it (#534). */
const ADD_FIELDS = ['name', 'atsType', 'atsToken', 'careerUrl'] as const;

companiesRoute.post('/companies/new', async (c) => {
  const form = await c.req.parseBody();
  // Every refusal puts the typed values back, so the form is not emptied (#534).
  const draft = { form: c.req.path, values: Object.fromEntries(ADD_FIELDS.map((k) => [k, typeof form[k] === 'string' ? form[k] : ''])) };
  const refuse = (text: string): Response => flashRedirect(`${ADD_HREF}#advanced`, 'err', text, { draft, field: { form: c.req.path, name: 'atsToken' } });
  const parsed = NewCompanySchema.safeParse({
    name: form.name,
    atsType: form.atsType,
    atsToken: form.atsToken,
    careerUrl: form.careerUrl,
  });
  if (!parsed.success) {
    logger.warn(
      { errors: parsed.error.flatten().fieldErrors },
      'companies/new: validation failed',
    );
    return flashRedirect(`${ADD_HREF}#advanced`, 'err', t('companies.flash.invalid', { issue: firstIssue(parsed.error.issues) }), {
      draft,
      ...refusedField(c.req.path, parsed.error.issues),
    });
  }
  const { name, careerUrl } = parsed.data;
  // A board's link names the board, whatever the select said.
  const board = readBoardInput(parsed.data.atsType, parsed.data.atsToken);
  if (!board.ok) return refuse(t('companies.flash.notABoardLink', { ats: sourceLabel(parsed.data.atsType) }));
  const { atsType, atsToken } = board;

  const probe = await probeAts(atsType, atsToken, {
    keys: await getSourceKeys(),
    aiTokens: await installAiTokens(),
  });
  if (!probe.ok) {
    return refuse(t('companies.flash.probeFailed', { reason: probe.error ?? t('companies.flash.noReason') }));
  }

  // Refuse silent overwrites — if the (atsType, atsToken) pair already
  // exists, send the user to the existing row with a hint.
  const existing = await prisma.company.findUnique({
    where: { atsType_atsToken: { atsType, atsToken } },
  });
  if (existing) {
    return refuse(t('companies.flash.exists', { ats: atsType, token: atsToken, name: existing.name }));
  }

  try {
    await prisma.company.create({
      data: {
        name: name.trim(),
        atsType,
        atsToken,
        careerUrl: careerUrl && careerUrl.length > 0 ? careerUrl : null,
        active: true,
      },
    });
  } catch (err) {
    // The findUnique above is a read; two tabs pass it together (ADR 0053).
    if (!isUniqueViolation(err)) throw err;
    return refuse(t('companies.flash.addedElsewhere', { ats: atsType, token: atsToken }));
  }

  const n = probe.jobsCount ?? 0;
  return redirectWithFlash(
    'ok',
    board.picked === null
      ? t('companies.flash.added', { name, n })
      : t('companies.flash.addedFromLink', { name, ats: sourceLabel(atsType), token: atsToken, picked: sourceLabel(board.picked), n }),
  );
});

// --- helpers ----------------------------------------------------------------

/** Back to the Sources view with a flash, in the cookie every page reads (flash.ts). */
function redirectWithFlash(kind: 'ok' | 'err', text: string): Response {
  return flashRedirect(monitorHref('sources'), kind, text);
}
