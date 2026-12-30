import { JobStatus } from '../generated/prisma/client';
import { companyForMessage } from '../employer';
import { prisma } from '../db';
import { logger } from '../logger';
import { sendDigest, type QuietSourceAlert } from '../notifier';
import { sourceLine } from '../web/pages/attribution';
import { alertsOff } from '../datasets/map';
import { QUIET_STREAK } from '../fetchers/source-health';
import { getSettings, pausedFamilies } from '../settings';
import { lastStatsWith, lastSuccessfulRunAt } from './cron-run';
import { quietSourcesKey, quietSourcesReport } from '../notify/repeat-policy';
import { summarizeSearches, type DigestSearch } from './digest-search';
import { comeetSkipped } from '../fetchers/comeet';
import { comeetSwitchedOn } from '../fetchers';
import type { AlertJob } from '../types';

/** The reach of the very first recap, before there is a previous one to measure from. */
const DIGEST_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function runDigestJob() {
  const started = Date.now();
  // The recap covers what arrived since the last recap, not a fixed day. The
  // digest hours are the user's now (TASKS §16) and there may be several: with
  // 09:00 and 19:00 a fixed 24-hour window would make the evening message
  // repeat the morning's in full. A failed run does not move the mark, so
  // nothing is skipped either; `digest-once.js` does move it, which is right —
  // asking for the recap now means the next one starts from here.
  const previous = await lastSuccessfulRunAt('digest');
  const since = previous ?? new Date(Date.now() - DIGEST_WINDOW_MS);
  logger.info({ since: since.toISOString(), firstEver: previous === null }, 'digest-job: start');

  const found = await prisma.job.findMany({
    where: {
      // Never sent: a match already alerted on its own is counted, not listed again (2026-12-27).
      status: JobStatus.NEW,
      fetchedAt: { gte: since },
      // A held match is delivered on its own a few minutes from now (TASKS
      // §16); listing it here too would show the user the same posting twice.
      alertHeldAt: null,
    },
    // The fields the message carries — not the description, the original or
    // the source payload the row also holds (DATA-5).
    select: {
      id: true,
      title: true,
      employer: true,
      location: true,
      countries: true,
      workplace: true,
      url: true,
      fitScore: true,
      salaryMin: true,
      salaryMax: true,
      salaryCurrency: true,
      salaryPeriod: true,
      techMatch: true,
      redFlags: true,
      summary: true,
      fetchedAt: true,
      sourceFile: true,
      company: { select: { name: true, atsType: true, atsToken: true, sourceConfig: true } },
      // The search that scored each posting best, so a reader running several
      // can tell the hunts apart in one list (ADR 0028).
      scores: {
        select: { profile: { select: { name: true } } },
        orderBy: { fitScore: 'desc' },
        take: 2,
      },
    },
    orderBy: [{ fitScore: 'desc' }, { fetchedAt: 'desc' }],
  });
  // A folder set to "No alerts" is left out here as well: its match was never
  // sent and never held, which made it exactly the row this query finds (#391).
  const loud = found.filter((j) => !alertsOff(j.company));
  // A row stored while fetching was paused has no score yet: it is news, in
  // one line, and not a match — the recap used to list each as "fit 0/100" (#392).
  const jobs = loud.filter((j) => j.fitScore !== null);
  const unscored = loud.length - jobs.length;

  const alerts: AlertJob[] = jobs.map((j) => ({
    jobId: j.id,
    title: j.title,
    companyName: companyForMessage(j.employer, j.company),
    location: j.location,
    attribution: sourceLine(j.sourceFile, j.company.name, j.company),
    countries: j.countries,
    workplace: j.workplace,
    url: j.url,
    fitScore: j.fitScore ?? 0,
    salaryMin: j.salaryMin,
    salaryCurrency: j.salaryCurrency,
    salaryPeriod: j.salaryPeriod,
    salaryMax: j.salaryMax,
    techMatch: j.techMatch,
    redFlags: j.redFlags,
    summary: j.summary ?? '',
    // Named only when the posting carries more than one verdict — with a
    // single search the name is noise on every line.
    matchedProfile: j.scores.length > 1 ? (j.scores[0]?.profile.name ?? null) : null,
  }));

  // Broadcast, not routed: the digest spans every search, so it goes to every
  // active target rather than to any one search's chat. A send every chat
  // refused throws, and the failed run keeps the mark where it was.
  // The failing sources are named in full only when they differ from what the
  // last digest named, or one changed state (2026-12-29: the same three, in
  // full, at 18:00, 08:00 and 18:00). Otherwise one short line says they are
  // still failing. The key rides on this run's stats for the next digest.
  const quiet = await quietSources();
  const quietKey = quietSourcesKey(quiet);
  const lastQuietKey = await lastStatsWith('digest', 'quietKey');
  const unchanged = quietSourcesReport(quietKey, typeof lastQuietKey?.quietKey === 'string' ? lastQuietKey.quietKey : null) === 'unchanged';
  const delivery = await sendDigest(
    alerts,
    undefined,
    quiet,
    undefined,
    0,
    unscored,
    {
      search: await searchesSince(since),
      sent: await prisma.job.count({ where: { alertedAt: { gte: since } } }),
    },
    unchanged,
  );
  const durationMs = Date.now() - started;
  if (delivery.skipped !== null) {
    // Alerts off, or no chat: nothing to recap into. The matches found
    // meanwhile wait as held alerts and arrive on their own when they can.
    logger.info({ reason: delivery.skipped, durationMs }, 'digest-job: nothing sent');
    return { stats: { skipped: 1, reason: delivery.skipped, durationMs } };
  }
  logger.info({ count: alerts.length, unscored, quiet: quiet.length, quietUnchanged: unchanged, durationMs }, 'digest-job: done');
  // A skipped digest above writes no key: what it would have said was never read.
  return { stats: { count: alerts.length, unscored, durationMs, quietKey } };
}

/**
 * Sources that crossed the failure streak (ADR 0019), behind its toggle.
 * Only actively polled rows qualify — a disabled company, or one in a source
 * family the user switched off, is quiet by instruction.
 */
async function quietSources(): Promise<QuietSourceAlert[]> {
  const settings = await getSettings();
  if (!settings.sourceHealthAlerts) return [];
  const disabled = pausedFamilies(settings);
  const rows = await prisma.company.findMany({
    where: {
      active: true,
      consecutiveFailures: { gte: QUIET_STREAK },
      ...(disabled.length > 0 ? { atsType: { notIn: disabled } } : {}),
    },
    select: { name: true, atsType: true, atsToken: true, lastFetchStatus: true, consecutiveFailures: true },
    orderBy: [{ consecutiveFailures: 'desc' }, { name: 'asc' }],
  });
  // A Comeet board the walk does not read while Comeet is off is quiet by instruction, like a paused family.
  const comeet = await comeetSwitchedOn(settings.disabledSources);
  return rows.filter((r) => !comeetSkipped(r, { comeet })).map((r) => ({
    name: r.name,
    atsType: r.atsType,
    status: r.lastFetchStatus,
    streak: r.consecutiveFailures,
  }));
}

/** What the hourly searches and Fetch now did since the last recap, so an empty recap says why it is empty. */
async function searchesSince(since: Date): Promise<DigestSearch> {
  const runs = await prisma.cronRun.findMany({
    where: { name: { in: ['fetch', 'fetch-now'] }, startedAt: { gte: since } },
    select: { status: true, stats: true },
    orderBy: { startedAt: 'asc' },
  });
  return summarizeSearches(runs);
}
