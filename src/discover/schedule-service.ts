/*
 * Opt-in Job Discovery scheduling, incremental digest, and quiet-hours-aware
 * in-app Notice service (Phase B).
 *
 * Guarantees:
 * - Disabled by default on all existing/new profiles (`enabled = false`).
 * - No catch-up storms: at most one run per scheduled slot, atomic slot claim.
 * - Reuses `runManualDiscovery` (per-profile PostgreSQL advisory lock + stale-run recovery).
 * - Zero automatic LLM calls, zero Career Master writes, zero extra ATS calls for digests.
 */

import type { DiscoverDigest, DiscoverSchedule, Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { runManualDiscovery } from './runner';
import {
  computeNextRunAt,
  computeNoticeDeliverAfter,
  DiscoverScheduleInputSchema,
  evaluateScheduleDue,
  type DiscoverDigestFailedSource,
  type DiscoverDigestItemSummary,
  type DiscoverDigestSummary,
  type DiscoverScheduleConfig,
} from './schedule';

export async function getDiscoverSchedule(profileId: number): Promise<DiscoverSchedule | null> {
  return prisma.discoverSchedule.findUnique({ where: { profileId } });
}

export async function getLatestDiscoverDigest(profileId: number): Promise<DiscoverDigest | null> {
  return prisma.discoverDigest.findFirst({
    where: { profileId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

export async function upsertDiscoverSchedule(
  profileId: number,
  rawInput: Partial<DiscoverScheduleConfig>,
): Promise<DiscoverSchedule> {
  const parsed = DiscoverScheduleInputSchema.parse(rawInput);
  const saved = await prisma.discoverSchedule.upsert({
    where: { profileId },
    create: {
      profileId,
      ...parsed,
    },
    update: {
      ...parsed,
    },
  });

  await recordEvent({
    actor: 'user',
    action: 'discover.schedule.updated',
    entityType: 'discover_profile',
    entityId: profileId,
    details: {
      enabled: saved.enabled,
      paused: saved.paused,
      frequency: saved.frequency,
      timezone: saved.timezone,
    },
  }).catch(() => undefined);

  return saved;
}

export async function setDiscoverSchedulePaused(
  profileId: number,
  paused: boolean,
): Promise<DiscoverSchedule | null> {
  const existing = await prisma.discoverSchedule.findUnique({ where: { profileId } });
  if (!existing) return null;
  const updated = await prisma.discoverSchedule.update({
    where: { profileId },
    data: { paused },
  });
  await recordEvent({
    actor: 'user',
    action: 'discover.schedule.updated',
    entityType: 'discover_profile',
    entityId: profileId,
    details: { paused },
  }).catch(() => undefined);
  return updated;
}

export function previewNextScheduledRun(
  schedule: DiscoverSchedule | null,
  now: Date = new Date(),
): Date | null {
  if (!schedule) return null;
  return computeNextRunAt(
    {
      enabled: schedule.enabled,
      paused: schedule.paused,
      frequency: schedule.frequency as DiscoverScheduleConfig['frequency'],
      weekdays: schedule.weekdays,
      runHour: schedule.runHour,
      runMinute: schedule.runMinute,
      timezone: schedule.timezone,
      quietStartHour: schedule.quietStartHour,
      quietEndHour: schedule.quietEndHour,
      missedPolicy: schedule.missedPolicy as DiscoverScheduleConfig['missedPolicy'],
      lastScheduledSlot: schedule.lastScheduledSlot,
    },
    now,
  );
}

async function buildAndSaveDiscoverDigest(
  profileId: number,
  options: {
    runId: number | null;
    slotKey: string;
    boundaryFrom: Date | null;
    boundaryTo: Date;
    timezone: string;
    quietStartHour: number | null;
    quietEndHour: number | null;
  },
): Promise<{ digest: DiscoverDigest; noticeCreated: boolean }> {
  const resultRows = await prisma.discoverResult.findMany({
    where: {
      profileId,
      state: { notIn: ['SAVED', 'DISMISSED'] },
      ...(options.boundaryFrom ? { firstMatchedAt: { gt: options.boundaryFrom } } : {}),
    },
    include: {
      listing: {
        select: { id: true, title: true, employerName: true },
      },
      deepEvaluations: {
        where: { status: 'SUCCEEDED' },
        select: { id: true },
        take: 1,
      },
    },
    orderBy: [{ fitScore: 'desc' }, { firstMatchedAt: 'desc' }, { id: 'desc' }],
    take: 50,
  });

  const seenListingIds = new Set<number>();
  const newJobs: DiscoverDigestItemSummary[] = [];
  let strongGoodCount = 0;
  let deepEvalCount = 0;

  for (const r of resultRows) {
    if (seenListingIds.has(r.listingId)) continue;
    seenListingIds.add(r.listingId);
    const hasDeepEval = r.deepEvaluations.length > 0;
    if (r.fitBand === 'strong' || r.fitBand === 'good') strongGoodCount += 1;
    if (hasDeepEval) deepEvalCount += 1;
    newJobs.push({
      resultId: r.id,
      listingId: r.listing.id,
      title: r.listing.title,
      employerName: r.listing.employerName,
      fitScore: r.fitScore,
      fitBand: r.fitBand,
      hasDeepEval,
    });
  }

  const failedSources: DiscoverDigestFailedSource[] = [];
  if (options.runId !== null) {
    const failedRuns = await prisma.discoverSourceRun.findMany({
      where: { runId: options.runId, status: { not: 'OK' } },
      include: { company: { select: { name: true } } },
      orderBy: { id: 'asc' },
      take: 25,
    });
    for (const fr of failedRuns) {
      failedSources.push({
        companyName: fr.company.name,
        provider: fr.provider,
        errorKind: fr.errorKind,
      });
    }
  }

  const summary: DiscoverDigestSummary = { newJobs, failedSources };

  const digest = await prisma.discoverDigest.upsert({
    where: { profileId_slotKey: { profileId, slotKey: options.slotKey } },
    create: {
      profileId,
      runId: options.runId,
      slotKey: options.slotKey,
      boundaryFrom: options.boundaryFrom,
      boundaryTo: options.boundaryTo,
      newCount: newJobs.length,
      strongGoodCount,
      deepEvalCount,
      failedSourcesCount: failedSources.length,
      summary: summary as unknown as Prisma.InputJsonValue,
    },
    update: {},
  });

  let noticeCreated = false;
  if (newJobs.length > 0 || failedSources.length > 0) {
    const dedupKey = `discover-digest:${profileId}:${options.slotKey}`;
    const deliverAfter = computeNoticeDeliverAfter(
      options.boundaryTo,
      options.timezone,
      options.quietStartHour,
      options.quietEndHour,
    );
    const existingNotice = await prisma.notice.findUnique({ where: { dedupKey } });
    if (!existingNotice) {
      await prisma.notice.create({
        data: {
          kind: 'discover_digest',
          dedupKey,
          title:
            newJobs.length > 0
              ? `Job Discovery digest: ${newJobs.length} new match${newJobs.length === 1 ? '' : 'es'}`
              : `Job Discovery digest: ${failedSources.length} source failure(s)`,
          discoverDigestId: digest.id,
          deliverAfter,
          viaDigest: true,
        },
      });
      noticeCreated = true;
    }
  }

  await recordEvent({
    actor: 'system',
    action: 'discover.digest.created',
    entityType: 'discover_profile',
    entityId: profileId,
    details: {
      digestId: digest.id,
      slotKey: options.slotKey,
      newCount: newJobs.length,
      strongGoodCount,
      failedSourcesCount: failedSources.length,
    },
  }).catch(() => undefined);

  return { digest, noticeCreated };
}

export interface ScheduledTickSummary {
  checked: number;
  triggered: number;
  skipped: number;
  failed: number;
}

export async function runScheduledDiscoveryTick(
  options: {
    now?: Date;
    runDiscovery?: typeof runManualDiscovery;
  } = {},
): Promise<ScheduledTickSummary> {
  const now = options.now ?? new Date();
  const runDiscovery = options.runDiscovery ?? runManualDiscovery;
  const schedules = await prisma.discoverSchedule.findMany({
    where: { enabled: true, paused: false },
    orderBy: { id: 'asc' },
  });

  let triggered = 0;
  let skipped = 0;
  let failed = 0;

  for (const sched of schedules) {
    const evalRes = evaluateScheduleDue(
      {
        enabled: sched.enabled,
        paused: sched.paused,
        frequency: sched.frequency as DiscoverScheduleConfig['frequency'],
        weekdays: sched.weekdays,
        runHour: sched.runHour,
        runMinute: sched.runMinute,
        timezone: sched.timezone,
        quietStartHour: sched.quietStartHour,
        quietEndHour: sched.quietEndHour,
        missedPolicy: sched.missedPolicy as DiscoverScheduleConfig['missedPolicy'],
        lastScheduledSlot: sched.lastScheduledSlot,
      },
      now,
    );

    if (!evalRes.due) {
      skipped += 1;
      continue;
    }

    // Atomic slot claim prevents duplicate runs across concurrent ticks/restarts
    const claimed = await prisma.discoverSchedule.updateMany({
      where: {
        id: sched.id,
        enabled: true,
        paused: false,
        OR: [{ lastScheduledSlot: null }, { lastScheduledSlot: { not: evalRes.slotKey } }],
      },
      data: { lastScheduledSlot: evalRes.slotKey },
    });
    if (claimed.count !== 1) {
      skipped += 1;
      continue;
    }

    try {
      const run = await runDiscovery(sched.profileId, { trigger: 'scheduled' });
      await buildAndSaveDiscoverDigest(sched.profileId, {
        runId: run.id,
        slotKey: evalRes.slotKey,
        boundaryFrom: sched.lastDigestBoundary,
        boundaryTo: now,
        timezone: sched.timezone,
        quietStartHour: sched.quietStartHour,
        quietEndHour: sched.quietEndHour,
      });
      await prisma.discoverSchedule.update({
        where: { id: sched.id },
        data: { lastRunAt: now, lastDigestBoundary: now },
      });
      triggered += 1;
    } catch {
      failed += 1;
    }
  }

  return { checked: schedules.length, triggered, skipped, failed };
}

export async function pruneOldDiscoverDigests(
  olderThan: Date = new Date(Date.now() - 30 * 24 * 60 * 60_000),
): Promise<number> {
  const res = await prisma.discoverDigest.deleteMany({
    where: { createdAt: { lt: olderThan } },
  });
  return res.count;
}
