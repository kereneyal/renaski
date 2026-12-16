// ADR 1070: refuses any database but a temporary one or the one RENASKI_DRILL_DATABASE names, before anything opens it.
import './drill-guard';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newPrismaClient } from '../db-client';
import { config } from '../config';
import { prisma } from '../db';
import type { DiscoveryBoardTarget, JobSourceAdapter } from '../discover/adapter';
import { COMEET_PILOT_ALLOWLIST } from '../discover/comeet';
import { companiesInSegments } from '../starter-packs/catalog';
import { app } from '../web/app';
import { normalizeDiscoveryCandidate } from '../discover/normalize';
import { DiscoverRunGuardError, NO_ACTIVE_SOURCES_NOTE, discoverProfileLockKey, runManualDiscovery } from '../discover/runner';
import { scoreDiscoverResultsForProfile } from '../discover/fit-service';
import { DEEP_EVAL_PROMPT_VERSION, hashConsentToken } from '../discover/deep-eval';
import {
  loadLatestDeepEvaluations,
  previewDeepEval,
  pruneExpiredDeepEvalConsents,
  reconcileDeepEvalAccounting,
  runDeepEvalForResult,
} from '../discover/deep-eval-service';
import {
  getLatestDiscoverDigest,
  pruneOldDiscoverDigests,
  runScheduledDiscoveryTick,
  upsertDiscoverSchedule,
} from '../discover/schedule-service';
import {
  decideProfileSuggestion,
  generateProfileSuggestions,
} from '../discover/adaptive-service';
import {
  approveAssistedApplyPacket,
  cancelAssistedApplyPacket,
  listAssistedApplyPacketsForJob,
  prepareAssistedApplyPacket,
} from '../jobs/assisted-apply-service';
import type { AiRuntime } from '../ai-runtime';
import { saveDiscoveredListingToPipeline } from '../discover/save-to-pipeline';
import {
  createDiscoverProfile,
  deleteDiscoverProfile,
  getDiscoverRun,
  ingestDiscoverySourceBatch,
  recoverStaleDiscoverRunsForProfile,
} from '../discover/store';
import { tryAdvisoryLock } from '../jobs/fetch-lock';

/*
 * `npm run drill:discover` (ADR 1065): Job Discovery database integration drill
 * against a real Postgres instance.
 *
 * Proves:
 * 1. P1-1: Two different profiles concurrently ingesting the same new
 *    (companyId, externalId) settle cleanly via retryOnUniqueViolation with
 *    1 DiscoverListing, 1 DiscoverSourceListing, and 1 DiscoverResult per profile.
 * 2. P1-2: Per-candidate persistence is atomic; an injected failure between
 *    source-listing and result persistence rolls back the complete candidate
 *    while preserving earlier committed candidates, and retrying succeeds.
 * 3. P1-3: Real `runManualDiscovery` acquires the per-profile Postgres advisory
 *    lock, holds no DB transaction open during external fetching, rejects an
 *    overlapping run on the same profile (`run_in_progress`), allows unrelated
 *    profiles concurrently, and releases the lock on both success and error.
 */

const say = (line: string) => process.stdout.write(`${line}\n`);

function makeNormalized(companyId: number, companyName: string, externalId: string, title: string, url: string) {
  return normalizeDiscoveryCandidate({
    companyId,
    companyName,
    atsType: 'GREENHOUSE',
    boardToken: `drill-${companyId}`,
    externalId,
    title,
    primaryLocation: 'Tel Aviv, Israel',
    rawLocation: 'Tel Aviv, Israel',
    descriptionHtmlOrText:
      '<p>Lead backend architecture and distributed event pipelines in TypeScript and PostgreSQL across Israel R&D squads.</p>',
    url,
    postedAt: new Date('2026-11-30T10:00:00Z'),
    postedAtKnown: true,
  });
}

async function runP1Checks(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const company = await prisma.company.create({
    data: {
      name: `DiscoverDrillCo-${tag}`,
      atsType: 'GREENHOUSE',
      atsToken: `discover-drill-${tag}`,
      active: true,
    },
  });

  const profileA = await createDiscoverProfile({
    name: `Drill Profile A ${tag}`,
    includedTitles: ['Senior Backend Engineer', 'Staff Backend Engineer'],
    excludedTerms: ['Intern'],
    titlesApproved: true,
    countries: ['IL'],
    cities: ['Tel Aviv'],
    workplace: [],
  });

  const profileB = await createDiscoverProfile({
    name: `Drill Profile B ${tag}`,
    includedTitles: ['Senior Backend Engineer', 'Staff Backend Engineer'],
    excludedTerms: ['Intern'],
    titlesApproved: true,
    countries: ['IL'],
    cities: ['Tel Aviv'],
    workplace: [],
  });

  try {
    // -------------------------------------------------------------------------
    // P1-1: Cross-profile concurrent ingestion of the same (companyId, externalId)
    // -------------------------------------------------------------------------
    for (let i = 0; i < 5; i++) {
      const extId = `race-${tag}-${i}`;
      const url = `https://boards.greenhouse.io/drill-${tag}/jobs/${extId}`;
      const cand = makeNormalized(company.id, company.name, extId, 'Senior Backend Engineer', url);

      const [resA, resB] = await Promise.all([
        ingestDiscoverySourceBatch({
          profileId: profileA.id,
          companyId: company.id,
          provider: 'GREENHOUSE',
          boardToken: company.atsToken,
          entries: [{ candidate: cand, matchedTitle: 'Senior Backend Engineer' }],
          allBoardExternalIds: new Set([extId]),
          listedInFull: false,
          fetchStatus: 'ok',
        }),
        ingestDiscoverySourceBatch({
          profileId: profileB.id,
          companyId: company.id,
          provider: 'GREENHOUSE',
          boardToken: company.atsToken,
          entries: [{ candidate: cand, matchedTitle: 'Senior Backend Engineer' }],
          allBoardExternalIds: new Set([extId]),
          listedInFull: false,
          fetchStatus: 'ok',
        }),
      ]);

      assert.equal(resA.listingIds.length, 1);
      assert.equal(resB.listingIds.length, 1);
      assert.equal(resA.listingIds[0], resB.listingIds[0], `iter ${i}: both profiles must link to the same canonical DiscoverListing`);

      const sourceRows = await prisma.discoverSourceListing.findMany({
        where: { companyId: company.id, externalId: extId },
      });
      assert.equal(sourceRows.length, 1, `iter ${i}: expected exactly 1 DiscoverSourceListing`);

      const resultRows = await prisma.discoverResult.findMany({
        where: { listingId: resA.listingIds[0]!, profileId: { in: [profileA.id, profileB.id] } },
      });
      assert.equal(resultRows.length, 2, `iter ${i}: expected 1 DiscoverResult per profile`);
    }
    say('✓ P1-1: cross-profile concurrent ingestion settled cleanly across 5 iterations');

    // -------------------------------------------------------------------------
    // P1-2: Atomic per-candidate persistence + rollback on mid-candidate failure
    // -------------------------------------------------------------------------
    const okExt = `atomic-ok-${tag}`;
    const failExt = `atomic-fail-${tag}`;
    const okCand = makeNormalized(
      company.id,
      company.name,
      okExt,
      'Senior Backend Engineer',
      `https://boards.greenhouse.io/drill-${tag}/jobs/${okExt}`,
    );
    const failCand = makeNormalized(
      company.id,
      company.name,
      failExt,
      'Staff Backend Engineer',
      `https://boards.greenhouse.io/drill-${tag}/jobs/${failExt}`,
    );

    await assert.rejects(
      () =>
        ingestDiscoverySourceBatch({
          profileId: profileA.id,
          companyId: company.id,
          provider: 'GREENHOUSE',
          boardToken: company.atsToken,
          entries: [
            { candidate: okCand, matchedTitle: 'Senior Backend Engineer' },
            { candidate: failCand, matchedTitle: 'Staff Backend Engineer' },
          ],
          allBoardExternalIds: new Set([okExt, failExt]),
          listedInFull: false,
          fetchStatus: 'ok',
          beforeResultPersist: ({ externalId }) => {
            if (externalId === failExt) {
              throw new Error('Injected failure between source-listing and result persistence');
            }
          },
        }),
      /Injected failure/,
    );

    // Candidate 1 must remain committed; candidate 2 must be completely rolled back
    const okSource = await prisma.discoverSourceListing.findUnique({
      where: { companyId_externalId: { companyId: company.id, externalId: okExt } },
    });
    assert.ok(okSource, 'Candidate 1 must stay committed after candidate 2 fails');
    const okResult = await prisma.discoverResult.findUnique({
      where: { profileId_listingId: { profileId: profileA.id, listingId: okSource.listingId } },
    });
    assert.ok(okResult, 'Candidate 1 DiscoverResult must be present');

    const rolledBackSource = await prisma.discoverSourceListing.findUnique({
      where: { companyId_externalId: { companyId: company.id, externalId: failExt } },
    });
    assert.equal(rolledBackSource, null, 'Candidate 2 DiscoverSourceListing must be rolled back');
    const rolledBackListing = await prisma.discoverListing.findFirst({
      where: { canonicalUrl: { contains: failExt } },
    });
    assert.equal(rolledBackListing, null, 'Candidate 2 DiscoverListing must be rolled back');

    // Retrying candidate 2 succeeds cleanly
    const retryRes = await ingestDiscoverySourceBatch({
      profileId: profileA.id,
      companyId: company.id,
      provider: 'GREENHOUSE',
      boardToken: company.atsToken,
      entries: [{ candidate: failCand, matchedTitle: 'Staff Backend Engineer' }],
      allBoardExternalIds: new Set([okExt, failExt]),
      listedInFull: false,
      fetchStatus: 'ok',
    });
    assert.equal(retryRes.jobsNew, 1);
    const recoveredSource = await prisma.discoverSourceListing.findUnique({
      where: { companyId_externalId: { companyId: company.id, externalId: failExt } },
    });
    assert.ok(recoveredSource, 'Retrying rolled-back candidate must succeed');
    say('✓ P1-2: atomic candidate rollback and clean retry verified');

    // -------------------------------------------------------------------------
    // P1-3: Real runManualDiscovery Postgres advisory lock + no open tx during fetch
    // -------------------------------------------------------------------------
    let enteredFetch!: () => void;
    const waitEnteredFetch = new Promise<void>((r) => {
      enteredFetch = r;
    });
    let releaseFetch!: () => void;
    const holdFetch = new Promise<void>((r) => {
      releaseFetch = r;
    });

    const lockAdapter: JobSourceAdapter = {
      provider: 'GREENHOUSE',
      supports: () => true,
      async fetchCandidates(target) {
        enteredFetch();
        await holdFetch;
        return {
          provider: 'GREENHOUSE',
          boardToken: target.atsToken,
          listedInFull: false,
          rawFetchedCount: 1,
          candidates: [
            {
              companyId: target.companyId,
              companyName: target.companyName,
              atsType: 'GREENHOUSE',
              boardToken: target.atsToken,
              externalId: `lock-${tag}`,
              title: 'Senior Backend Engineer',
              primaryLocation: 'Tel Aviv, Israel',
              rawLocation: 'Tel Aviv, Israel',
              descriptionHtmlOrText: '<p>Distributed TypeScript backend role in Tel Aviv.</p>',
              url: `https://boards.greenhouse.io/drill-${tag}/jobs/lock-${tag}`,
              postedAt: new Date('2026-11-30T10:00:00Z'),
              postedAtKnown: true,
            },
          ],
        };
      },
    };

    const runAPromise = runManualDiscovery(profileA.id, {
      boards: [company],
      resolveAdapter: () => lockAdapter,
    });
    await waitEnteredFetch;

    // Verify no DB transaction is held open during external fetching
    const idleInTx = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*)::bigint AS count
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND state = 'idle in transaction'
    `;
    assert.equal(Number(idleInTx[0]?.count ?? 0n), 0, 'No DB transaction may be held open during external fetching');

    // Overlapping run on the same profile must be rejected with run_in_progress
    await assert.rejects(
      () => runManualDiscovery(profileA.id, { boards: [company], resolveAdapter: () => lockAdapter }),
      (err: unknown) => err instanceof DiscoverRunGuardError && err.code === 'run_in_progress',
    );

    // Different profile must run concurrently without blocking
    const fastAdapter: JobSourceAdapter = {
      provider: 'GREENHOUSE',
      supports: () => true,
      async fetchCandidates(target) {
        return {
          provider: 'GREENHOUSE',
          boardToken: target.atsToken,
          listedInFull: false,
          rawFetchedCount: 0,
          candidates: [],
        };
      },
    };
    const concurrentB = await runManualDiscovery(profileB.id, {
      boards: [company],
      resolveAdapter: () => fastAdapter,
    });
    assert.equal(concurrentB.status, 'OK');

    releaseFetch();
    const runA = await runAPromise;
    assert.equal(runA.status, 'OK');

    // Lock must be released after thrown error inside runManualDiscovery
    await assert.rejects(
      () =>
        runManualDiscovery(profileA.id, {
          boards: [company],
          resolveAdapter: () => {
            throw new Error('Injected coordinator setup error');
          },
        }),
      /Injected coordinator setup error/,
    );

    // Subsequent run succeeds after thrown error released the lock
    const afterErrorRun = await runManualDiscovery(profileA.id, {
      boards: [company],
      resolveAdapter: () => fastAdapter,
    });
    assert.equal(afterErrorRun.status, 'OK');
    say('✓ P1-3: real runManualDiscovery advisory lock, concurrent profile, and error-release verified');
  } finally {
    await deleteDiscoverProfile(profileA.id).catch(() => undefined);
    await deleteDiscoverProfile(profileB.id).catch(() => undefined);
    await prisma.company.delete({ where: { id: company.id } }).catch(() => undefined);
  }
}

async function runStaleRunRecoveryChecks(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const company = await prisma.company.create({
    data: {
      name: `StaleRecCo-${tag}`,
      atsType: 'GREENHOUSE',
      atsToken: `stale-rec-${tag}`,
      active: true,
    },
  });
  const profile = await createDiscoverProfile({
    name: `StaleRecProf-${tag}`,
    includedTitles: ['Product Manager'],
    excludedTerms: [],
    titlesApproved: true,
    countries: ['IL'],
  });
  const unapprovedProfile = await createDiscoverProfile({
    name: `StaleRecUnapproved-${tag}`,
    includedTitles: ['Product Manager'],
    excludedTerms: [],
    titlesApproved: false,
    countries: ['IL'],
  });
  let savedJobId: number | null = null;

  try {
    // Seed a listing with consecutiveMisses=2, SAVED state + Job, and profile.lastRunAt
    const prevLastRunAt = new Date('2026-10-01T00:00:00Z');
    await prisma.discoverProfile.update({
      where: { id: profile.id },
      data: { lastRunAt: prevLastRunAt },
    });
    const cand = makeNormalized(
      company.id,
      company.name,
      `stale-ext-${tag}`,
      'Product Manager',
      `https://boards.greenhouse.io/stale-${tag}/jobs/1`,
    );
    const batch = await ingestDiscoverySourceBatch({
      profileId: profile.id,
      companyId: company.id,
      provider: 'GREENHOUSE',
      boardToken: company.atsToken,
      entries: [{ candidate: cand, matchedTitle: 'Product Manager' }],
      allBoardExternalIds: new Set([cand.externalId]),
      listedInFull: false,
      fetchStatus: 'ok',
    });
    const listingId = batch.listingIds[0]!;
    await prisma.discoverListing.update({
      where: { id: listingId },
      data: { consecutiveMisses: 2, lifecycle: 'stale' },
    });
    const saved = await saveDiscoveredListingToPipeline(listingId, { profileId: profile.id });
    assert.ok(saved.ok);
    savedJobId = saved.jobId;

    // Create stale/historical RUNNING run (Scenario 16: restored historical RUNNING row)
    const staleRun = await prisma.discoverRun.create({
      data: {
        profileId: profile.id,
        status: 'RUNNING',
        startedAt: new Date('2025-01-01T00:00:00Z'),
        sourcesQueried: 3,
      },
    });
    await prisma.discoverSourceRun.create({
      data: {
        runId: staleRun.id,
        companyId: company.id,
        provider: 'GREENHOUSE',
        boardToken: company.atsToken,
        status: 'ok',
        jobsFetched: 5,
        jobsMatched: 1,
      },
    });

    // Scenario 6: Live run with held advisory lock -> recovery skips without mutation
    const heldLock = await tryAdvisoryLock(discoverProfileLockKey(profile.id));
    assert.ok(heldLock, 'Test must acquire real profile advisory lock');
    try {
      const busyRes = await recoverStaleDiscoverRunsForProfile(profile.id);
      assert.equal(busyRes.lockBusy, true);
      assert.equal(busyRes.recoveredCount, 0);
      const stillRunning = await getDiscoverRun(staleRun.id);
      assert.equal(stillRunning?.status, 'RUNNING');
    } finally {
      await heldLock.release();
    }

    // Scenario 7: Two simultaneous recovery attempts -> exactly one updates and emits one audit
    let auditCount = 0;
    const controlledNow = new Date('2026-12-01T12:00:00Z');
    const [r1, r2] = await Promise.all([
      recoverStaleDiscoverRunsForProfile(profile.id, {
        now: controlledNow,
        emitAudit: async () => {
          auditCount++;
        },
      }),
      recoverStaleDiscoverRunsForProfile(profile.id, {
        now: controlledNow,
        emitAudit: async () => {
          auditCount++;
        },
      }),
    ]);
    assert.equal(r1.recoveredCount + r2.recoveredCount, 1);
    assert.equal(auditCount, 1);

    const recoveredRow = await getDiscoverRun(staleRun.id);
    assert.equal(recoveredRow?.status, 'PARTIAL');
    assert.equal(recoveredRow?.finishedAt?.toISOString(), controlledNow.toISOString());
    assert.equal(recoveredRow?.sourcesSucceeded, 1);
    assert.equal(recoveredRow?.sourcesFailed, 2);

    // Scenario 8: Repeated recovery -> no-op
    const repeat = await recoverStaleDiscoverRunsForProfile(profile.id);
    assert.equal(repeat.lockBusy, false);
    assert.equal(repeat.recoveredCount, 0);

    // Scenario 14 & 15: Historical state, saved Job, consecutiveMisses, and lastRunAt preserved
    const listingAfter = await prisma.discoverListing.findUnique({ where: { id: listingId } });
    assert.equal(listingAfter?.consecutiveMisses, 2);
    assert.equal(listingAfter?.lifecycle, 'stale');
    const resultAfter = await prisma.discoverResult.findUnique({
      where: { profileId_listingId: { profileId: profile.id, listingId } },
    });
    assert.equal(resultAfter?.state, 'SAVED');
    const jobAfter = await prisma.job.findUnique({ where: { id: savedJobId } });
    assert.ok(jobAfter);
    const profAfter = await prisma.discoverProfile.findUnique({ where: { id: profile.id } });
    assert.equal(profAfter?.lastRunAt?.toISOString(), prevLastRunAt.toISOString());

    // Scenario 18: Audit failure after commit does not revert recovery or leave lock held
    const staleForAuditFail = await prisma.discoverRun.create({
      data: { profileId: profile.id, status: 'RUNNING', sourcesQueried: 1 },
    });
    const auditFailRes = await recoverStaleDiscoverRunsForProfile(profile.id, {
      now: controlledNow,
      emitAudit: async () => {
        throw new Error('Audit write failure');
      },
    });
    assert.equal(auditFailRes.recoveredCount, 1);
    const afterAuditFail = await getDiscoverRun(staleForAuditFail.id);
    assert.equal(afterAuditFail?.status, 'FAILED');
    const lockAfterAuditFail = await tryAdvisoryLock(discoverProfileLockKey(profile.id));
    assert.ok(lockAfterAuditFail, 'Advisory lock must be released even if audit fails');
    await lockAfterAuditFail.release();

    // Scenario 9 & 11: Catchable exception after run creation finalizes run & releases lock;
    // subsequent normal run succeeds
    const throwingAdapter: JobSourceAdapter = {
      provider: 'GREENHOUSE',
      supports: () => true,
      async fetchCandidates() {
        throw new Error('Adapter boom');
      },
    };
    await assert.rejects(
      () =>
        runManualDiscovery(profile.id, {
          boards: [company],
          resolveAdapter: () => throwingAdapter,
          onProgress: () => {
            throw new Error('Unhandled progress crash');
          },
        }),
      /Unhandled progress crash/,
    );
    const crashedLatest = await prisma.discoverRun.findFirst({
      where: { profileId: profile.id },
      orderBy: { id: 'desc' },
    });
    assert.equal(crashedLatest?.status, 'FAILED');
    assert.ok(crashedLatest?.errorSummary?.includes('Unhandled progress crash'));

    // Scenario 11: Subsequent successful run starts immediately and succeeds
    const okAdapter: JobSourceAdapter = {
      provider: 'GREENHOUSE',
      supports: () => true,
      async fetchCandidates(target) {
        return {
          provider: 'GREENHOUSE',
          boardToken: target.atsToken,
          listedInFull: false,
          rawFetchedCount: 0,
          candidates: [],
        };
      },
    };
    const nextRun = await runManualDiscovery(profile.id, {
      boards: [company],
      resolveAdapter: () => okAdapter,
    });
    assert.equal(nextRun.status, 'OK');

    // Scenario 10: Exception before run creation -> no fabricated DiscoverRun
    await assert.rejects(
      () => runManualDiscovery(unapprovedProfile.id, { boards: [company], resolveAdapter: () => okAdapter }),
      DiscoverRunGuardError,
    );
    const fabricatedCount = await prisma.discoverRun.count({
      where: { profileId: unapprovedProfile.id },
    });
    assert.equal(fabricatedCount, 0);

    say('✓ Stale DiscoverRun recovery (lock, CAS, concurrency, exception, preservation) verified');
  } finally {
    await deleteDiscoverProfile(profile.id).catch(() => undefined);
    await deleteDiscoverProfile(unapprovedProfile.id).catch(() => undefined);
    if (typeof savedJobId === 'number') {
      await prisma.job.delete({ where: { id: savedJobId } }).catch(() => undefined);
    }
    await prisma.company.delete({ where: { id: company.id } }).catch(() => undefined);
  }
}

async function runMondayMigrationDrill(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const baseCompany = await prisma.company.create({
    data: {
      name: `Drill Base ${tag}`,
      atsType: 'GREENHOUSE',
      atsToken: `drill-base-${tag}`,
      active: true,
    },
  });
  const profileA = await createDiscoverProfile({
    name: `Monday Drill A ${tag}`,
    includedTitles: ['Product Manager', 'Product Lead'],
    excludedTerms: [],
    titlesApproved: true,
    countries: ['IL'],
  });
  const profileB = await createDiscoverProfile({
    name: `Monday Drill B ${tag}`,
    includedTitles: ['Product Manager', 'Product Lead'],
    excludedTerms: [],
    titlesApproved: true,
    countries: ['IL'],
  });
  let savedJobId: number | null = null;

  try {
    // -------------------------------------------------------------------------
    // Monday.com controlled migration (GREENHOUSE:mondaydotcom -> ASHBY:monday.com)
    // -------------------------------------------------------------------------
    const migrationSqlPath = join(
      process.cwd(),
      'prisma/migrations/20261201130000_migrate_monday_to_ashby/migration.sql',
    );
    const migrationStatements = readFileSync(migrationSqlPath, 'utf8')
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.split('\n').every((l) => l.trim() === '' || l.trim().startsWith('--')));

    const runMondaySql = async () => {
      for (const stmt of migrationStatements) {
        await prisma.$executeRawUnsafe(stmt);
      }
    };
    const countMondayRows = async () => {
      const ghActive = await prisma.company.count({
        where: { atsType: 'GREENHOUSE', atsToken: 'mondaydotcom', active: true },
      });
      const ashbyActive = await prisma.company.count({
        where: { atsType: 'ASHBY', atsToken: 'monday.com', active: true },
      });
      const totalMonday = await prisma.company.count({
        where: {
          OR: [
            { atsType: 'GREENHOUSE', atsToken: 'mondaydotcom' },
            { atsType: 'ASHBY', atsToken: 'monday.com' },
          ],
        },
      });
      return { ghActive, ashbyActive, totalMonday };
    };

    // State 1: No Monday rows and < 5 vendor sources -> no-op (fresh/minimal install)
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 0, totalMonday: 0 });

    // State 2: No Monday rows and >= 5 vendor sources (IL profile present) -> creates 1 active ASHBY:monday.com
    const extraVendors: number[] = [];
    for (let i = 0; i < 4; i++) {
      const v = await prisma.company.create({
        data: { name: `Vendor-${tag}-${i}`, atsType: 'GREENHOUSE', atsToken: `vendor-${tag}-${i}`, active: true },
      });
      extraVendors.push(v.id);
    }
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 1 });
    await prisma.company.deleteMany({ where: { id: { in: extraVendors } } });

    // State 4: Ashby active only -> stays 1 active ASHBY:monday.com
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 1 });

    // State 5: Ashby inactive only (manualOverride=false) -> reactivated to 1 active ASHBY:monday.com
    await prisma.company.update({
      where: { atsType_atsToken: { atsType: 'ASHBY', atsToken: 'monday.com' } },
      data: { active: false, manualOverride: false },
    });
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 1 });

    // Reset Ashby for States 12-18 & 3/6/7/8/9/10 below
    await prisma.company.deleteMany({ where: { atsType: 'ASHBY', atsToken: 'monday.com' } });

    // States 12-13: >= 5 vendor sources with non-IL profiles and non-IL starter-pack rows -> 0 active Ashby
    await prisma.discoverProfile.updateMany({
      where: { id: { in: [profileA.id, profileB.id] } },
      data: { countries: ['US'] },
    });
    const nonIlVendors: number[] = [];
    for (let i = 0; i < 4; i++) {
      const v = await prisma.company.create({
        data: {
          name: `NonIlPack-${tag}-${i}`,
          atsType: 'GREENHOUSE',
          atsToken: `nonil-${tag}-${i}`,
          active: true,
          sourceOrigin: i < 2 ? 'starter_pack' : 'manual',
        },
      });
      nonIlVendors.push(v.id);
    }
    // Case 12 & 13: non-IL DiscoverProfile + non-IL starter-pack companies
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 0, totalMonday: 0 });

    // Case 14 & 18: Mixed IL (profileA) and non-IL (profileB) profiles + >= 5 vendors -> 1 active Ashby
    await prisma.discoverProfile.update({
      where: { id: profileA.id },
      data: { countries: ['IL'] },
    });
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 1 });

    // Case 16: Existing inactive Ashby with manualOverride=true -> stays inactive (0 active Ashby)
    await prisma.company.update({
      where: { atsType_atsToken: { atsType: 'ASHBY', atsToken: 'monday.com' } },
      data: { active: false, manualOverride: true },
    });
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 0, totalMonday: 1 });

    // Case 17: Existing active Ashby with manualOverride=true -> stays active (1 active Ashby)
    await prisma.company.update({
      where: { atsType_atsToken: { atsType: 'ASHBY', atsToken: 'monday.com' } },
      data: { active: true, manualOverride: true },
    });
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 1 });

    // Clean up non-IL vendors & reset Ashby + profileB for States 3/6/7/8/9/10
    await prisma.company.deleteMany({ where: { id: { in: nonIlVendors } } });
    await prisma.company.deleteMany({ where: { atsType: 'ASHBY', atsToken: 'monday.com' } });
    await prisma.discoverProfile.update({
      where: { id: profileB.id },
      data: { countries: ['IL'] },
    });

    // Case 3 & 8 & 9 & 10: existing install with GREENHOUSE:mondaydotcom + historical listings/states/saved job + alias
    const ghMonday = await prisma.company.upsert({
      where: { atsType_atsToken: { atsType: 'GREENHOUSE', atsToken: 'mondaydotcom' } },
      update: { active: true, sourceOrigin: 'starter_pack', name: 'monday.com' },
      create: {
        name: 'monday.com',
        atsType: 'GREENHOUSE',
        atsToken: 'mondaydotcom',
        active: true,
        sourceOrigin: 'starter_pack',
        catalogKey: 'GREENHOUSE:mondaydotcom',
      },
    });
    const aliasMonday = await prisma.company.upsert({
      where: { atsType_atsToken: { atsType: 'GREENHOUSE', atsToken: `monday-alias-${tag}` } },
      update: { active: true },
      create: {
        name: 'monday.ai',
        atsType: 'GREENHOUSE',
        atsToken: `monday-alias-${tag}`,
        active: true,
        sourceOrigin: 'manual',
      },
    });

    const histCandidates = ['Growth Product Manager', 'Senior Product Manager', 'Product Lead', 'Data Product Manager'].map(
      (title, idx) =>
        normalizeDiscoveryCandidate({
          companyId: ghMonday.id,
          companyName: 'monday.com',
          atsType: 'GREENHOUSE',
          boardToken: 'mondaydotcom',
          externalId: `gh-monday-${tag}-${idx}`,
          title,
          primaryLocation: 'Tel Aviv',
          rawLocation: 'Tel Aviv',
          descriptionHtmlOrText: `<p>${title} at monday.com in Tel Aviv.</p>`,
          url: `https://boards.greenhouse.io/mondaydotcom/jobs/gh-monday-${tag}-${idx}`,
          postedAt: new Date('2026-10-01T10:00:00Z'),
          postedAtKnown: true,
        }),
    );
    const histBatch = await ingestDiscoverySourceBatch({
      profileId: profileA.id,
      companyId: ghMonday.id,
      provider: 'GREENHOUSE',
      boardToken: 'mondaydotcom',
      entries: histCandidates.map((candidate) => ({ candidate, matchedTitle: candidate.title })),
      allBoardExternalIds: new Set(histCandidates.map((c) => c.externalId)),
      listedInFull: false,
      fetchStatus: 'ok',
    });
    assert.equal(histBatch.listingIds.length, 4);

    // Put the 4 historical listings into NEW, SEEN, SAVED (with linked Job), DISMISSED
    await prisma.discoverResult.update({
      where: { profileId_listingId: { profileId: profileA.id, listingId: histBatch.listingIds[1]! } },
      data: { state: 'SEEN', seenAt: new Date() },
    });
    const saveRes = await saveDiscoveredListingToPipeline(histBatch.listingIds[2]!, {
      profileId: profileA.id,
    });
    assert.ok(saveRes.ok, 'Saving historical Monday listing to pipeline must succeed');
    savedJobId = saveRes.jobId;
    await prisma.discoverResult.update({
      where: { profileId_listingId: { profileId: profileA.id, listingId: histBatch.listingIds[3]! } },
      data: { state: 'DISMISSED', dismissedAt: new Date(), dismissReason: 'wrong_seniority' },
    });

    // State 3: Greenhouse only -> GH deactivated, Ashby created & active
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 2 });

    // State 6: Greenhouse + Ashby active -> GH deactivated, Ashby stays active
    await prisma.company.update({ where: { id: ghMonday.id }, data: { active: true } });
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 2 });

    // State 7: Greenhouse + Ashby inactive -> GH deactivated, Ashby reactivated
    await prisma.company.update({ where: { id: ghMonday.id }, data: { active: true } });
    await prisma.company.update({
      where: { atsType_atsToken: { atsType: 'ASHBY', atsToken: 'monday.com' } },
      data: { active: false, manualOverride: false },
    });
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 2 });

    // State 10: Repeated execution (idempotency)
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 2 });

    const ghAfter = await prisma.company.findUnique({ where: { id: ghMonday.id } });
    const ashbyAfter = await prisma.company.findUnique({
      where: { atsType_atsToken: { atsType: 'ASHBY', atsToken: 'monday.com' } },
    });
    const aliasAfter = await prisma.company.findUnique({ where: { id: aliasMonday.id } });
    assert.equal(ghAfter?.active, false, 'GREENHOUSE:mondaydotcom must be deactivated');
    assert.equal(ashbyAfter?.active, true, 'ASHBY:monday.com must be created and active');
    assert.equal(aliasAfter?.active, true, 'Similar alias company must remain untouched');

    // Verify historical Greenhouse provenance and all 4 candidate states + saved Job remain intact
    const preservedSources = await prisma.discoverSourceListing.findMany({
      where: { companyId: ghMonday.id },
    });
    assert.equal(preservedSources.length, 4);
    assert.ok(preservedSources.every((s) => s.provider === 'GREENHOUSE' && s.boardToken === 'mondaydotcom'));

    const preservedResults = await prisma.discoverResult.findMany({
      where: { profileId: profileA.id, listingId: { in: histBatch.listingIds } },
    });
    const stateByListing = new Map(preservedResults.map((r) => [r.listingId, r.state]));
    assert.equal(stateByListing.get(histBatch.listingIds[0]!), 'NEW');
    assert.equal(stateByListing.get(histBatch.listingIds[1]!), 'SEEN');
    assert.equal(stateByListing.get(histBatch.listingIds[2]!), 'SAVED');
    assert.equal(stateByListing.get(histBatch.listingIds[3]!), 'DISMISSED');
    const savedJobStillExists = await prisma.job.findUnique({ where: { id: savedJobId! } });
    assert.ok(savedJobStillExists, 'Saved Job record must remain intact');

    // Incoming ASHBY:monday.com candidate deduplicates onto historical Greenhouse listing & preserves SAVED state
    const ashbySavedCand = normalizeDiscoveryCandidate({
      companyId: ashbyAfter!.id,
      companyName: 'monday.com',
      atsType: 'ASHBY',
      boardToken: 'monday.com',
      externalId: `ashby-monday-${tag}`,
      title: histCandidates[2]!.title,
      primaryLocation: 'Tel Aviv',
      rawLocation: 'Tel Aviv',
      descriptionHtmlOrText: `<p>${histCandidates[2]!.title} at monday.com in Tel Aviv.</p>`,
      url: `https://jobs.ashbyhq.com/monday.com/ashby-monday-${tag}`,
      postedAt: new Date('2026-11-30T10:00:00Z'),
      postedAtKnown: true,
    });
    const ashbyBatch = await ingestDiscoverySourceBatch({
      profileId: profileA.id,
      companyId: ashbyAfter!.id,
      provider: 'ASHBY',
      boardToken: 'monday.com',
      entries: [{ candidate: ashbySavedCand, matchedTitle: ashbySavedCand.title }],
      allBoardExternalIds: new Set([ashbySavedCand.externalId]),
      listedInFull: false,
      fetchStatus: 'ok',
    });
    assert.equal(ashbyBatch.jobsDeduped, 1, 'Ashby candidate must dedupe onto historical Greenhouse listing');
    assert.equal(ashbyBatch.listingIds[0], histBatch.listingIds[2]);
    const savedResultAfterAshby = await prisma.discoverResult.findUnique({
      where: { profileId_listingId: { profileId: profileA.id, listingId: histBatch.listingIds[2]! } },
    });
    assert.equal(savedResultAfterAshby?.state, 'SAVED', 'SAVED state must survive Ashby deduplication');

    // States 11 & 15: No DiscoverProfile rows at all
    await deleteDiscoverProfile(profileA.id);
    await deleteDiscoverProfile(profileB.id);
    await prisma.company.deleteMany({
      where: {
        OR: [
          { atsType: 'GREENHOUSE', atsToken: 'mondaydotcom' },
          { atsType: 'ASHBY', atsToken: 'monday.com' },
        ],
      },
    });
    const noProfileVendors: number[] = [];
    for (let i = 0; i < 4; i++) {
      const v = await prisma.company.create({
        data: { name: `NoProf-${tag}-${i}`, atsType: 'GREENHOUSE', atsToken: `noprof-${tag}-${i}`, active: true },
      });
      noProfileVendors.push(v.id);
    }
    // Case 11: >= 5 vendor sources, no profiles, no starter-pack rows -> 0 active Ashby
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 0, totalMonday: 0 });

    // Case 15: Old Greenhouse Monday row, no DiscoverProfile -> 0 active GH, 1 active Ashby
    await prisma.company.create({
      data: {
        name: 'monday.com',
        atsType: 'GREENHOUSE',
        atsToken: 'mondaydotcom',
        active: true,
        sourceOrigin: 'legacy',
      },
    });
    await runMondaySql();
    assert.deepEqual(await countMondayRows(), { ghActive: 0, ashbyActive: 1, totalMonday: 2 });
    await prisma.company.deleteMany({ where: { id: { in: noProfileVendors } } });

    say('✓ Monday.com controlled migration (all 18 states), state preservation, and Ashby dedupe verified');
  } finally {
    await deleteDiscoverProfile(profileA.id).catch(() => undefined);
    await deleteDiscoverProfile(profileB.id).catch(() => undefined);
    if (typeof savedJobId === 'number') {
      await prisma.job.delete({ where: { id: savedJobId } }).catch(() => undefined);
    }
    await prisma.company.delete({ where: { id: baseCompany.id } }).catch(() => undefined);
    await prisma.$disconnect();
  }
}

async function runFitScoringDbChecks(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const createdAiCallIds: number[] = [];
  const company = await prisma.company.create({
    data: {
      name: `FitCo-${tag}`,
      atsType: 'GREENHOUSE',
      atsToken: `fitco-${tag}`,
      active: true,
    },
  });

  const careerSource = await prisma.careerSource.create({
    data: {
      version: 9000 + Math.floor(Math.random() * 100000),
      filename: `fit-drill-${tag}.txt`,
      rawText: 'VP Product Payments SaaS',
      readiness: 'ready',
    },
  });

  const item1 = await prisma.careerItem.create({
    data: {
      sourceId: careerSource.id,
      kind: 'role',
      text: 'Led global fintech payments and SaaS AI product organization with 15 direct reports.',
      evidenceLevel: 'user_confirmed',
      employer: 'PayScale',
      role: 'VP Product',
      metrics: JSON.stringify(['45% ARR growth']),
      skills: JSON.stringify(['Payments', 'SaaS', 'AI', 'Product Strategy']),
      status: 'confirmed',
    },
  });

  const item2 = await prisma.careerItem.create({
    data: {
      sourceId: careerSource.id,
      kind: 'achievement',
      text: 'Scaled enterprise checkout platform across EMEA.',
      evidenceLevel: 'verified',
      employer: 'PayScale',
      role: 'Head of Product',
      metrics: JSON.stringify(['2x volume']),
      skills: JSON.stringify(['Fintech', 'Payments', 'Platform']),
      status: 'confirmed',
    },
  });

  const profileA = await createDiscoverProfile({
    name: `FitMatch-${tag}`,
    careerSourceId: careerSource.id,
    includedTitles: ['VP Product'],
    excludedTerms: [],
    titlesApproved: true,
    countries: ['IL'],
    workplace: ['HYBRID'],
    seniority: ['executive'],
    enabledSources: [`GREENHOUSE:${company.atsToken}`],
  });

  const profileB = await createDiscoverProfile({
    name: `FitNoEvidence-${tag}`,
    careerSourceId: null,
    includedTitles: ['VP Product'],
    excludedTerms: [],
    titlesApproved: true,
    countries: ['US'],
    workplace: ['ONSITE'],
    seniority: ['executive'],
    enabledSources: [`GREENHOUSE:${company.atsToken}`],
  });

  const listing = await prisma.discoverListing.create({
    data: {
      canonicalUrl: `https://boards.greenhouse.io/fitco-${tag}/jobs/1`,
      title: 'VP Product',
      normalizedTitle: 'vp product',
      employerName: company.name,
      employerKey: `fitco${tag}`,
      primaryLocation: 'Tel Aviv, Israel',
      rawLocation: 'Tel Aviv, Israel',
      normalizedLocation: 'tel aviv, israel',
      countries: ['IL'],
      regions: ['EMEA'],
      city: 'Tel Aviv',
      workplace: 'HYBRID',
      locationConfidence: 'high',
      seniority: 'executive',
      department: 'Product',
      descriptionText:
        'Lead product management across fintech payments, enterprise SaaS platform, and generative AI initiatives with executive leadership.',
      contentHash: `fit-hash-${tag}`,
      lifecycle: 'active',
    },
  });

  try {
    // Seed existing null-score rows (simulating pre-migration rows)
    await prisma.discoverResult.createMany({
      data: [
        { profileId: profileA.id, listingId: listing.id, state: 'NEW', matchedTitle: 'VP Product' },
        { profileId: profileB.id, listingId: listing.id, state: 'NEW', matchedTitle: 'VP Product' },
      ],
    });

    const firstA = await scoreDiscoverResultsForProfile(profileA.id, { listingIds: [listing.id] });
    assert.deepEqual(firstA, { scored: 1, reused: 0, failed: 0 });

    const firstB = await scoreDiscoverResultsForProfile(profileB.id, { listingIds: [listing.id] });
    assert.deepEqual(firstB, { scored: 1, reused: 0, failed: 0 });

    const [rowA, rowB] = await Promise.all([
      prisma.discoverResult.findUniqueOrThrow({
        where: { profileId_listingId: { profileId: profileA.id, listingId: listing.id } },
      }),
      prisma.discoverResult.findUniqueOrThrow({
        where: { profileId_listingId: { profileId: profileB.id, listingId: listing.id } },
      }),
    ]);

    assert.ok(rowA.fitScore !== null && rowA.fitScore >= 65);
    assert.ok(rowA.fitBand === 'strong' || rowA.fitBand === 'good');
    assert.equal(rowA.fitConfidence, 'high');
    assert.ok(rowA.fitFingerprint);

    // Same listing scored differently across two profiles
    assert.equal(rowB.fitBand, 'insufficient_evidence');
    assert.equal(rowB.fitConfidence, 'low');

    // Cached fingerprint reuse
    const cachedA = await scoreDiscoverResultsForProfile(profileA.id, { listingIds: [listing.id] });
    assert.deepEqual(cachedA, { scored: 0, reused: 1, failed: 0 });

    // Stale fingerprint recompute when Career Master evidence changes
    await prisma.careerItem.update({
      where: { id: item1.id },
      data: { metrics: JSON.stringify(['80% ARR growth']) },
    });
    const staleA = await scoreDiscoverResultsForProfile(profileA.id, { listingIds: [listing.id] });
    assert.deepEqual(staleA, { scored: 1, reused: 0, failed: 0 });

    const updatedRowA = await prisma.discoverResult.findUniqueOrThrow({
      where: { profileId_listingId: { profileId: profileA.id, listingId: listing.id } },
    });
    assert.notEqual(updatedRowA.fitFingerprint, rowA.fitFingerprint);

    // Non-fatal invalid profile id
    const invalidRes = await scoreDiscoverResultsForProfile(-9999);
    assert.deepEqual(invalidRes, { scored: 0, reused: 0, failed: 0 });

    // P1b Deep Evaluation DB checks (server-bound consent, Policy A singleAttempt, Postgres advisory lock, replay, crash recovery)
    let completeCalls = 0;
    let unparsedCalls = 0;
    const seenRequests: Array<{ singleAttempt?: boolean; engine?: string }> = [];
    const disabledRuntime: AiRuntime = {
      chainFor: () => [],
      modelFor: () => '',
      complete: async () => null,
      unparsed: async () => undefined,
    };
    const mockRuntime: AiRuntime = {
      chainFor: () => ['anthropic_api', 'openai_api'],
      modelFor: (p) => (p === 'anthropic_api' ? 'claude-sonnet-test' : 'gpt-test'),
      complete: async (req) => {
        completeCalls += 1;
        seenRequests.push({ singleAttempt: req.singleAttempt, engine: req.engine });
        await new Promise((r) => setTimeout(r, 40));
        const ledger = await prisma.aiCall.create({
          data: {
            durationMs: 40,
            engine: 'anthropic_api',
            model: 'claude-sonnet-test',
            feature: 'discover-deep-eval',
            outcome: 'ok',
            viaFallback: false,
            billing: 'billed',
            inputTokens: 1200,
            outputTokens: 300,
            costMicroUsd: 2500,
          },
          select: { id: true },
        });
        createdAiCallIds.push(ledger.id);
        return {
          text: JSON.stringify({
            version: DEEP_EVAL_PROMPT_VERSION,
            overallAssessment: 'Strong fintech payments leadership alignment.',
            confidence: 'high',
            strengths: [{ statement: 'Led payments org with 85% ARR growth.', careerItemIds: [item1.id], claimIds: [] }],
            gaps: ['No explicit cybersecurity experience.'],
            unknownsQuestions: ['Confirm hybrid expectations.'],
            recommendedEmphasis: ['Highlight checkout platform scale.'],
            warnings: [],
            limitations: 'Based strictly on confirmed Career Master evidence.',
          }),
          providerId: 'anthropic_api',
          model: 'claude-sonnet-test',
          viaFallback: false,
          ledgerIds: [ledger.id],
        };
      },
      unparsed: async () => {
        unparsedCalls += 1;
      },
    };

    // 1. Random key without preview -> rejected, 0 AI calls
    const randomNoPreview = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: 'f'.repeat(64),
      idempotencyKey: 'idem-random-no-preview',
      runtime: mockRuntime,
    });
    assert.deepEqual(randomNoPreview, { ok: false, reason: 'invalid_consent' });
    assert.equal(completeCalls, 0);

    // 2. confirmed=1 without valid server artifact -> rejected
    const missingArtifact = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: '',
      idempotencyKey: 'idem-missing-artifact',
      runtime: mockRuntime,
    });
    assert.deepEqual(missingArtifact, { ok: false, reason: 'consent_required' });
    assert.equal(completeCalls, 0);

    // Disabled AI preview -> ai_disabled
    const disabledPreview = await previewDeepEval(updatedRowA.id, { runtime: disabledRuntime });
    assert.deepEqual(disabledPreview, { ok: false, reason: 'ai_disabled' });

    // 3. Consent for result A submitted for result B -> rejected
    const previewA = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    assert.equal(previewA.ok, true);
    if (!previewA.ok) throw new Error('expected ok previewA');
    const storedConsent = await prisma.discoverFitConsent.findUnique({
      where: { tokenDigest: hashConsentToken(previewA.consentToken) },
    });
    assert.ok(storedConsent, 'expected consent stored by SHA-256 tokenDigest');
    assert.notEqual(storedConsent.tokenDigest, previewA.consentToken);

    const wrongSession = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: previewA.consentToken,
      idempotencyKey: previewA.idempotencyKey,
      sessionContext: 'evil.example:9999',
      runtime: mockRuntime,
    });
    assert.deepEqual(wrongSession, { ok: false, reason: 'invalid_consent' });
    assert.equal(completeCalls, 0);

    const crossResult = await runDeepEvalForResult(rowB.id, {
      confirmed: true,
      consentToken: previewA.consentToken,
      idempotencyKey: previewA.idempotencyKey,
      runtime: mockRuntime,
    });
    assert.deepEqual(crossResult, { ok: false, reason: 'consent_result_mismatch' });
    assert.equal(completeCalls, 0);

    // 4. Tampered token -> rejected
    const tampered = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: `${previewA.consentToken[0] === '0' ? '1' : '0'}${previewA.consentToken.slice(1)}`,
      idempotencyKey: previewA.idempotencyKey,
      runtime: mockRuntime,
    });
    assert.deepEqual(tampered, { ok: false, reason: 'invalid_consent' });

    // 5. Provider/model policy change -> rejected (consent_stale)
    const changedModelRuntime: AiRuntime = {
      ...mockRuntime,
      modelFor: () => 'claude-opus-changed',
    };
    const modelStale = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: previewA.consentToken,
      idempotencyKey: previewA.idempotencyKey,
      runtime: changedModelRuntime,
    });
    assert.deepEqual(modelStale, { ok: false, reason: 'consent_stale' });

    // 6. Privacy/prompt version change -> rejected (consent_stale)
    await prisma.discoverFitConsent.update({
      where: { tokenDigest: hashConsentToken(previewA.consentToken) },
      data: { promptVersion: 'p1b-old' },
    });
    const promptStale = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: previewA.consentToken,
      idempotencyKey: previewA.idempotencyKey,
      runtime: mockRuntime,
    });
    assert.deepEqual(promptStale, { ok: false, reason: 'consent_stale' });

    // 7. Token/cost envelope exceeded -> rejected
    await prisma.discoverFitConsent.update({
      where: { tokenDigest: hashConsentToken(previewA.consentToken) },
      data: { promptVersion: DEEP_EVAL_PROMPT_VERSION, maxOutputTokens: 100 },
    });
    const envelopeExceeded = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: previewA.consentToken,
      idempotencyKey: previewA.idempotencyKey,
      runtime: mockRuntime,
    });
    assert.deepEqual(envelopeExceeded, { ok: false, reason: 'consent_envelope_exceeded' });

    // 8. Expired consent -> rejected
    await prisma.discoverFitConsent.update({
      where: { tokenDigest: hashConsentToken(previewA.consentToken) },
      data: { maxOutputTokens: 1500, expiresAt: new Date(Date.now() - 60_000) },
    });
    const expiredRes = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: previewA.consentToken,
      idempotencyKey: previewA.idempotencyKey,
      runtime: mockRuntime,
    });
    assert.deepEqual(expiredRes, { ok: false, reason: 'consent_expired' });
    assert.equal(completeCalls, 0);

    // 9. Evidence change -> rejected (consent_stale)
    const previewEv = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    if (!previewEv.ok) throw new Error('expected ok previewEv');
    await prisma.careerItem.update({
      where: { id: item1.id },
      data: { metrics: JSON.stringify(['85% ARR growth']) },
    });
    const evStale = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: previewEv.consentToken,
      idempotencyKey: previewEv.idempotencyKey,
      runtime: mockRuntime,
    });
    assert.deepEqual(evStale, { ok: false, reason: 'consent_stale' });
    assert.equal(completeCalls, 0);

    // 10. Listing change -> rejected (consent_stale)
    const previewList = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    if (!previewList.ok) throw new Error('expected ok previewList');
    await prisma.discoverListing.update({
      where: { id: listing.id },
      data: { contentHash: `fit-hash-updated-${tag}` },
    });
    const listStale = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: previewList.consentToken,
      idempotencyKey: previewList.idempotencyKey,
      runtime: mockRuntime,
    });
    assert.deepEqual(listStale, { ok: false, reason: 'consent_stale' });
    assert.equal(completeCalls, 0);

    // 11. Concurrent replay with two valid previews -> Postgres advisory lock permits 1 AI call, enforces Policy A (singleAttempt + exact engine)
    const pConc1 = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    const pConc2 = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    if (!pConc1.ok || !pConc2.ok) throw new Error('expected ok concurrent previews');
    const [run1, run2] = await Promise.all([
      runDeepEvalForResult(updatedRowA.id, {
        confirmed: true,
        consentToken: pConc1.consentToken,
        idempotencyKey: pConc1.idempotencyKey,
        runtime: mockRuntime,
      }),
      runDeepEvalForResult(updatedRowA.id, {
        confirmed: true,
        consentToken: pConc2.consentToken,
        idempotencyKey: pConc2.idempotencyKey,
        runtime: mockRuntime,
      }),
    ]);
    assert.equal([run1.ok, run2.ok].filter(Boolean).length, 1);
    assert.equal([run1, run2].some((r) => !r.ok && r.reason === 'already_in_progress'), true);
    assert.equal(completeCalls, 1);
    assert.deepEqual(seenRequests[0], { singleAttempt: true, engine: 'anthropic_api' });

    // 12. Replay of same consumed request -> returns existing SUCCEEDED attempt, 0 new calls
    const winnerPreview = run1.ok ? pConc1 : pConc2;
    const replaySame = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: winnerPreview.consentToken,
      idempotencyKey: winnerPreview.idempotencyKey,
      runtime: mockRuntime,
    });
    assert.equal(replaySame.ok, true);
    assert.equal(replaySame.ok && replaySame.cached, true);
    assert.equal(completeCalls, 1);

    // 13. Rerun requires a new consent artifact -> runs new AI call
    const pRerun = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    if (!pRerun.ok) throw new Error('expected ok rerun preview');
    const rerunRes = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: pRerun.consentToken,
      idempotencyKey: pRerun.idempotencyKey,
      rerun: true,
      runtime: mockRuntime,
    });
    assert.equal(rerunRes.ok, true);
    assert.equal(rerunRes.ok && rerunRes.cached, false);
    assert.equal(completeCalls, 2);

    // 14. Crash recovery: seed RUNNING row -> next locked request recovers it as FAILED (interrupted_crash)
    const crashed = await prisma.discoverFitEvaluation.create({
      data: {
        discoverResultId: updatedRowA.id,
        profileId: profileA.id,
        listingId: listing.id,
        status: 'RUNNING',
        idempotencyKey: 'idem-crashed-0005',
        fingerprint: 'old-fp',
        promptVersion: DEEP_EVAL_PROMPT_VERSION,
        privacyDigest: 'priv',
        fitFingerprint: updatedRowA.fitFingerprint,
        fitVersion: 'p1a-v1',
        evidenceDigest: 'ev',
        provider: 'anthropic_api',
        model: 'claude-sonnet-test',
      },
    });
    const pAfterCrash = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    if (!pAfterCrash.ok) throw new Error('expected ok afterCrash preview');
    const afterCrash = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: pAfterCrash.consentToken,
      idempotencyKey: pAfterCrash.idempotencyKey,
      rerun: true,
      runtime: mockRuntime,
    });
    assert.equal(afterCrash.ok, true);
    const crashedRow = await prisma.discoverFitEvaluation.findUniqueOrThrow({ where: { id: crashed.id } });
    assert.equal(crashedRow.status, 'FAILED');
    assert.equal(crashedRow.errorCode, 'interrupted_crash');
    assert.ok(crashedRow.finishedAt);

    // 15. Missing citation reply -> FAILED (missing_citation), unparsed called
    const badCitationRuntime: AiRuntime = {
      ...mockRuntime,
      complete: async () => {
        const ledger = await prisma.aiCall.create({
          data: {
            durationMs: 20,
            engine: 'anthropic_api',
            model: 'claude-sonnet-test',
            feature: 'discover-deep-eval',
            outcome: 'ok',
            viaFallback: false,
            billing: 'billed',
            costMicroUsd: 1000,
          },
          select: { id: true },
        });
        createdAiCallIds.push(ledger.id);
        return {
          text: JSON.stringify({
            version: DEEP_EVAL_PROMPT_VERSION,
            overallAssessment: 'Strong alignment.',
            confidence: 'medium',
            strengths: [{ statement: 'Unsupported claim.', careerItemIds: [], claimIds: [] }],
            gaps: [],
            unknownsQuestions: [],
            recommendedEmphasis: [],
            warnings: [],
            limitations: 'Limited evidence.',
          }),
          providerId: 'anthropic_api',
          model: 'claude-sonnet-test',
          viaFallback: false,
          ledgerIds: [ledger.id],
        };
      },
    };
    const pBadCite = await previewDeepEval(updatedRowA.id, { runtime: badCitationRuntime });
    if (!pBadCite.ok) throw new Error('expected ok badCite preview');
    const badRun = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: pBadCite.consentToken,
      idempotencyKey: pBadCite.idempotencyKey,
      rerun: true,
      runtime: badCitationRuntime,
    });
    assert.deepEqual(badRun, { ok: false, reason: 'validation_failed', errorCode: 'missing_citation' });
    assert.equal(unparsedCalls, 1);

    // 16. Two independent DB connections racing on atomic consent consumption -> exactly 1 winner
    const pConn = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    if (!pConn.ok) throw new Error('expected ok pConn preview');
    const targetDigest = hashConsentToken(pConn.consentToken);
    const conn1 = newPrismaClient(config.DATABASE_URL);
    const conn2 = newPrismaClient(config.DATABASE_URL);
    try {
      const [c1, c2] = await Promise.all([
        conn1.discoverFitConsent.updateMany({
          where: { tokenDigest: targetDigest, consumedAt: null },
          data: { consumedAt: new Date() },
        }),
        conn2.discoverFitConsent.updateMany({
          where: { tokenDigest: targetDigest, consumedAt: null },
          data: { consumedAt: new Date() },
        }),
      ]);
      assert.equal(c1.count + c2.count, 1);
    } finally {
      await Promise.all([conn1.$disconnect(), conn2.$disconnect()]);
    }

    // 17. Opportunistic retention cleanup & pruneExpiredDeepEvalConsents: preserves active/evaluation history, removes stale
    const oldUnconsumed = await prisma.discoverFitConsent.create({
      data: {
        discoverResultId: updatedRowA.id,
        tokenDigest: hashConsentToken('c'.repeat(64)),
        idempotencyKey: 'idem-old-unconsumed',
        fingerprint: 'fp-old',
        promptVersion: DEEP_EVAL_PROMPT_VERSION,
        privacyVersion: 'p1b-privacy-v1',
        provider: 'anthropic_api',
        model: 'claude-sonnet-test',
        maxInputTokens: 6000,
        maxOutputTokens: 1500,
        expiresAt: new Date(Date.now() - 2 * 60 * 60_000),
      },
    });
    const pClean = await previewDeepEval(updatedRowA.id, { runtime: mockRuntime });
    assert.equal(pClean.ok, true);
    const oldStillExists = await prisma.discoverFitConsent.findUnique({ where: { id: oldUnconsumed.id } });
    assert.equal(oldStillExists, null, 'expected opportunistic cleanup to remove >1h expired unconsumed consent');

    const pruned = await pruneExpiredDeepEvalConsents(new Date(Date.now() + 1000));
    assert.ok(pruned >= 1);
    const latestMap = await loadLatestDeepEvaluations([updatedRowA.id]);
    assert.equal(latestMap.get(updatedRowA.id)?.status, 'FAILED');
    const leakedEvents = await prisma.event.findMany({
      where: { entityType: 'discover_result', entityId: String(updatedRowA.id) },
      select: { details: true },
    });
    for (const ev of leakedEvents) {
      assert.equal(JSON.stringify(ev.details ?? {}).includes(previewA.consentToken), false);
    }

    // 18. Option B: Ledger write failure (ledgerIds: []) -> accounting_unavailable, RECONCILIATION_REQUIRED,
    //     blocks replay & new consents, and idempotent reconcileDeepEvalAccounting() writes exactly 1 AiCall row.
    const ledgerFailRuntime: AiRuntime = {
      ...mockRuntime,
      modelFor: () => 'claude-sonnet-4-6',
      complete: async () => {
        completeCalls += 1;
        return {
          text: JSON.stringify({
            version: DEEP_EVAL_PROMPT_VERSION,
            overallAssessment: 'Strong fintech payments leadership alignment.',
            confidence: 'high',
            strengths: [{ statement: 'Led payments org with 85% ARR growth.', careerItemIds: [item1.id], claimIds: [] }],
            gaps: [],
            unknownsQuestions: [],
            recommendedEmphasis: [],
            warnings: [],
            limitations: 'Based strictly on confirmed Career Master evidence.',
          }),
          providerId: 'anthropic_api',
          model: 'claude-sonnet-4-6',
          viaFallback: false,
          ledgerIds: [],
        };
      },
    };
    const pLedgerFail = await previewDeepEval(updatedRowA.id, { runtime: ledgerFailRuntime });
    assert.equal(pLedgerFail.ok, true);
    if (!pLedgerFail.ok) throw new Error('expected ok pLedgerFail preview');
    const callsBeforeLedgerFail = completeCalls;
    const ledgerFailRun = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: pLedgerFail.consentToken,
      idempotencyKey: pLedgerFail.idempotencyKey,
      rerun: true,
      runtime: ledgerFailRuntime,
    });
    assert.deepEqual(ledgerFailRun, {
      ok: false,
      reason: 'accounting_unavailable',
      errorCode: 'accounting_unavailable',
    });
    assert.equal(completeCalls, callsBeforeLedgerFail + 1);

    const unresolvedRow = await prisma.discoverFitEvaluation.findUniqueOrThrow({
      where: {
        discoverResultId_idempotencyKey: {
          discoverResultId: updatedRowA.id,
          idempotencyKey: pLedgerFail.idempotencyKey,
        },
      },
    });
    assert.equal(unresolvedRow.status, 'FAILED');
    assert.equal(unresolvedRow.accountingState, 'RECONCILIATION_REQUIRED');
    assert.ok((unresolvedRow.reservedCostMicroUsd ?? 0) > 0);
    assert.equal(unresolvedRow.aiCallId, null);

    // Same-consent replay during unresolved accounting -> blocked, 0 AI calls
    const replayUnresolved = await runDeepEvalForResult(updatedRowA.id, {
      confirmed: true,
      consentToken: pLedgerFail.consentToken,
      idempotencyKey: pLedgerFail.idempotencyKey,
      runtime: ledgerFailRuntime,
    });
    assert.deepEqual(replayUnresolved, {
      ok: false,
      reason: 'accounting_unavailable',
      errorCode: 'accounting_unavailable',
    });
    assert.equal(completeCalls, callsBeforeLedgerFail + 1);

    // Entering real production preview path automatically reconciles when DB accounting is available,
    // without invoking any AI provider, writes 1 canonical AiCall, and unblocks fresh consent.
    const callsBeforeAutoReconcile = completeCalls;
    const autoReconciledPreview = await previewDeepEval(rowB.id, { runtime: mockRuntime });
    assert.equal(autoReconciledPreview.ok, true);
    assert.equal(completeCalls, callsBeforeAutoReconcile);

    const reconciledRow = await prisma.discoverFitEvaluation.findUniqueOrThrow({ where: { id: unresolvedRow.id } });
    assert.equal(reconciledRow.accountingState, 'RECORDED');
    assert.equal(reconciledRow.reservedCostMicroUsd, 0);
    assert.ok(reconciledRow.aiCallId !== null);
    if (reconciledRow.aiCallId !== null) createdAiCallIds.push(reconciledRow.aiCallId);

    // Subsequent explicit reconciliation is strictly idempotent (0 new AiCall rows)
    const rec2 = await reconcileDeepEvalAccounting();
    assert.equal(rec2, 0);

    // 19. Phase B: Opt-in scheduling, atomic slot claim, digest boundaries, Notice dedup, and retention
    await upsertDiscoverSchedule(profileA.id, {
      enabled: true,
      paused: false,
      frequency: 'daily',
      runHour: 9,
      runMinute: 0,
      timezone: 'UTC',
      missedPolicy: 'skip_to_next',
    });
    let schedCalls = 0;
    const tickNow = new Date('2026-12-03T09:15:00Z');
    const tick1 = await runScheduledDiscoveryTick({
      now: tickNow,
      runDiscovery: async (pid) => {
        schedCalls += 1;
        return {
          id: 1,
          profileId: pid,
          status: 'OK',
          startedAt: tickNow,
          finishedAt: tickNow,
          sourcesQueried: 1,
          sourcesSucceeded: 1,
          sourcesFailed: 0,
          jobsFetched: 1,
          jobsMatched: 1,
          jobsNew: 1,
          jobsDeduped: 0,
          errorSummary: null,
          sourceRuns: [],
        };
      },
    });
    assert.equal(tick1.triggered, 1);
    assert.equal(schedCalls, 1);

    // Second tick in same slot -> skipped (no duplicate run / no duplicate digest / no duplicate notice)
    const tick2 = await runScheduledDiscoveryTick({
      now: new Date('2026-12-03T09:30:00Z'),
      runDiscovery: async () => {
        schedCalls += 1;
        throw new Error('should not run twice in same slot');
      },
    });
    assert.equal(tick2.triggered, 0);
    assert.equal(schedCalls, 1);

    const digest = await getLatestDiscoverDigest(profileA.id);
    assert.ok(digest);
    const notices = await prisma.notice.findMany({ where: { discoverDigestId: digest.id } });
    assert.equal(notices.length, 1);

    await pruneOldDiscoverDigests(new Date(Date.now() + 1000));
    const afterPrune = await getLatestDiscoverDigest(profileA.id);
    assert.equal(afterPrune, null);

    // 20. Phase C: Adaptive suggestions (no silent modification, Accept -> Undo, Reject suppression)
    const sugListing = await prisma.discoverListing.create({
      data: {
        canonicalUrl: `https://example.com/jobs/cpo-${tag}`,
        title: 'Chief Product Officer',
        normalizedTitle: 'chief product officer',
        employerName: 'AdaptCo',
        primaryLocation: 'Tel Aviv',
        rawLocation: 'Tel Aviv',
        normalizedLocation: 'Tel Aviv, IL',
        countries: ['IL'],
        workplace: 'HYBRID',
        descriptionText: 'Lead product strategy.',
        contentHash: `cpo-${tag}`,
      },
    });
    const sugP1 = await createDiscoverProfile({
      name: `Adapt-${tag}`,
      includedTitles: ['VP Product'],
      excludedTerms: [],
      titlesApproved: true,
      countries: ['IL'],
    });
    const sugR1 = await prisma.discoverResult.create({
      data: {
        profileId: sugP1.id,
        listingId: sugListing.id,
        state: 'SAVED',
        savedAt: new Date(),
      },
    });
    assert.ok(sugR1.id > 0);
    // Below threshold (< 3) -> 0 suggestions
    const tooFew = await generateProfileSuggestions(sugP1.id);
    assert.equal(tooFew.length, 0);

    // Seed 2 more distinct listings with same normalizedTitle -> 3 saves triggers suggestion
    const extraListings = await Promise.all(
      [2, 3].map((n) =>
        prisma.discoverListing.create({
          data: {
            canonicalUrl: `https://example.com/jobs/cpo-${n}-${tag}`,
            title: 'Chief Product Officer',
            normalizedTitle: 'chief product officer',
            employerName: `AdaptCo-${n}`,
            primaryLocation: 'Tel Aviv',
            rawLocation: 'Tel Aviv',
            normalizedLocation: 'Tel Aviv, IL',
            countries: ['IL'],
            workplace: 'HYBRID',
            descriptionText: 'Lead product strategy.',
            contentHash: `cpo-${n}-${tag}`,
          },
        }),
      ),
    );
    await prisma.discoverResult.createMany({
      data: extraListings.map((l) => ({
        profileId: sugP1.id,
        listingId: l.id,
        state: 'SAVED',
        savedAt: new Date(),
      })),
    });

    const sugs = await generateProfileSuggestions(sugP1.id);
    assert.equal(sugs.length, 1);
    const sug = sugs[0]!;
    // Profile NOT modified before Accept
    const beforeAcc = await prisma.discoverProfile.findUniqueOrThrow({ where: { id: sugP1.id } });
    assert.deepEqual(beforeAcc.includedTitles, ['VP Product']);

    // Accept -> profile updated; Undo -> profile restored
    const acc = await decideProfileSuggestion(sug.id, 'accept');
    assert.equal(acc.ok, true);
    const afterAcc = await prisma.discoverProfile.findUniqueOrThrow({ where: { id: sugP1.id } });
    assert.ok(afterAcc.includedTitles.includes('Chief Product Officer'));

    const undone = await decideProfileSuggestion(sug.id, 'undo');
    assert.equal(undone.ok, true);
    const afterUndo = await prisma.discoverProfile.findUniqueOrThrow({ where: { id: sugP1.id } });
    assert.deepEqual(afterUndo.includedTitles, ['VP Product']);

    // Undone/rejected suggestion does not reappear
    const afterRejCheck = await generateProfileSuggestions(sugP1.id);
    assert.equal(afterRejCheck.filter((s) => s.status === 'PENDING').length, 0);

    await deleteDiscoverProfile(sugP1.id);
    await prisma.discoverListing.deleteMany({
      where: { id: { in: [sugListing.id, ...extraListings.map((l) => l.id)] } },
    });

    // Phase D: Assisted Apply Safety Foundation DB checks
    const applyTag = randomUUID().slice(0, 8);
    const applyCompany = await prisma.company.create({
      data: {
        name: `ApplyDrillCo-${applyTag}`,
        atsType: 'GREENHOUSE',
        atsToken: `apply-drill-${applyTag}`,
        active: true,
      },
    });
    const applyJob = await prisma.job.create({
      data: {
        companyId: applyCompany.id,
        externalId: `drill-apply-${applyTag}`,
        title: 'Senior Product Manager — Assisted Apply Drill',
        url: `https://example.com/jobs/drill-apply-${applyTag}`,
        location: 'Remote',
        postedAt: new Date('2026-12-03T09:00:00.000Z'),
        description: 'Lead B2B SaaS platform product strategy.',
        fetchedAt: new Date('2026-12-03T10:00:00.000Z'),
      },
    });
    const idemKey = `drill-apply-${randomUUID()}`;
    const prepared1 = await prepareAssistedApplyPacket(applyJob.id, {
      idempotencyKey: idemKey,
      now: new Date('2026-12-03T10:05:00.000Z'),
    });
    assert.equal(prepared1.ok, true);
    if (!prepared1.ok) throw new Error('expected prepared1 to succeed');
    assert.ok(
      prepared1.packet.status === 'READY_FOR_REVIEW' || prepared1.packet.status === 'BLOCKED',
      `unexpected initial packet status: ${prepared1.packet.status}`,
    );
    // Duplicate-click idempotency returns the same packet without creating a second row
    const prepared2 = await prepareAssistedApplyPacket(applyJob.id, {
      idempotencyKey: idemKey,
      now: new Date('2026-12-03T10:06:00.000Z'),
    });
    assert.equal(prepared2.ok, true);
    if (!prepared2.ok) throw new Error('expected prepared2 to succeed');
    assert.equal(prepared2.packet.id, prepared1.packet.id);
    assert.equal(prepared2.reused, true);

    // Approve requires confirmed: true
    const unconfirmed = await approveAssistedApplyPacket(prepared1.packet.id, {
      confirmed: false,
      now: new Date('2026-12-03T10:07:00.000Z'),
    });
    assert.equal(unconfirmed.ok, false);
    if (!unconfirmed.ok) {
      assert.equal(unconfirmed.reason, 'consent_required');
    }

    if (prepared1.packet.status === 'READY_FOR_REVIEW') {
      const approved = await approveAssistedApplyPacket(prepared1.packet.id, {
        confirmed: true,
        now: new Date('2026-12-03T10:08:00.000Z'),
      });
      assert.equal(approved.ok, true);
      if (!approved.ok) throw new Error('expected approved to succeed');
      assert.equal(approved.packet.status, 'APPROVED_FOR_MANUAL_SUBMISSION');
      const approveEvent = await prisma.event.findFirst({
        where: { action: 'assisted_apply.approved', entityType: 'job', entityId: String(applyJob.id) },
      });
      assert.ok(approveEvent, 'expected immutable Event on approval');
    }

    // Separate packet for cancel + stale expiry checks
    const cancelPrep = await prepareAssistedApplyPacket(applyJob.id, {
      idempotencyKey: `drill-cancel-${randomUUID()}`,
      now: new Date('2026-12-03T10:09:00.000Z'),
    });
    assert.equal(cancelPrep.ok, true);
    if (!cancelPrep.ok) throw new Error('expected cancelPrep to succeed');
    const cancelled = await cancelAssistedApplyPacket(
      cancelPrep.packet.id,
      new Date('2026-12-03T10:10:00.000Z'),
    );
    assert.ok(cancelled, 'expected cancelled packet');
    assert.equal(cancelled.status, 'CANCELLED');

    const expirePrep = await prepareAssistedApplyPacket(applyJob.id, {
      idempotencyKey: `drill-expire-${randomUUID()}`,
      now: new Date('2026-12-03T10:11:00.000Z'),
    });
    assert.equal(expirePrep.ok, true);
    if (!expirePrep.ok) throw new Error('expected expirePrep to succeed');
    await prisma.job.update({
      where: { id: applyJob.id },
      data: { fetchedAt: new Date('2026-12-03T10:12:00.000Z') },
    });
    await prepareAssistedApplyPacket(applyJob.id, {
      idempotencyKey: `drill-expire-trigger-${randomUUID()}`,
      now: new Date('2026-12-03T10:13:00.000Z'),
    });
    const listedAfterChange = await listAssistedApplyPacketsForJob(applyJob.id);
    const expiredPacket = listedAfterChange.find((p) => p.id === expirePrep.packet.id);
    assert.equal(expiredPacket?.status, 'EXPIRED');

    await prisma.company.delete({ where: { id: applyCompany.id } });

    say('✓ Fit scoring, P1b Deep Eval, Phase B scheduling/digest, Phase C adaptive suggestions, and Phase D assisted-apply verified');
  } finally {
    if (createdAiCallIds.length > 0) {
      await prisma.aiCall.deleteMany({ where: { id: { in: createdAiCallIds } } }).catch(() => undefined);
    }
    await deleteDiscoverProfile(profileA.id).catch(() => undefined);
    await deleteDiscoverProfile(profileB.id).catch(() => undefined);
    await prisma.discoverListing.delete({ where: { id: listing.id } }).catch(() => undefined);
    await prisma.careerItem.deleteMany({ where: { id: { in: [item1.id, item2.id] } } }).catch(() => undefined);
    await prisma.careerSource.delete({ where: { id: careerSource.id } }).catch(() => undefined);
    await prisma.company.delete({ where: { id: company.id } }).catch(() => undefined);
  }
}

async function runIsolatedFitScoringDrill(): Promise<void> {
  const isoSchema = `drill_fit_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const url = new URL(config.DATABASE_URL);
  url.searchParams.set('schema', isoSchema);
  const isoEnv = {
    ...process.env,
    DATABASE_URL: url.toString(),
  };

  try {
    execFileSync('./node_modules/.bin/prisma', ['migrate', 'deploy'], {
      env: isoEnv,
      stdio: 'inherit',
    });
    execFileSync(process.execPath, ['dist/scripts/discover-drill.js', '--fit-only'], {
      env: isoEnv,
      stdio: 'inherit',
    });
  } finally {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${isoSchema}" CASCADE`).catch(() => undefined);
  }
}

async function runIsolatedMondayMigrationDrill(): Promise<void> {
  const isoSchema = `drill_monday_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const url = new URL(config.DATABASE_URL);
  url.searchParams.set('schema', isoSchema);
  const isoEnv = {
    ...process.env,
    DATABASE_URL: url.toString(),
  };

  try {
    execFileSync('./node_modules/.bin/prisma', ['migrate', 'deploy'], {
      env: isoEnv,
      stdio: 'inherit',
    });
    execFileSync(process.execPath, ['dist/scripts/discover-drill.js', '--monday-only'], {
      env: isoEnv,
      stdio: 'inherit',
    });
  } finally {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${isoSchema}" CASCADE`).catch(() => undefined);
  }
}

// --- Source seeding (incident 2026-12-08): a discovery run reads sources, never writes Company rows ---

const SEEDING_ORIGIN = { origin: 'http://localhost', host: 'localhost' };
const SEEDING_TICK_AT = new Date('2026-12-07T10:00:00.000Z');

type CompanyState = { id: number; atsType: string; atsToken: string; sourceOrigin: string | null; active: boolean; manualOverride: boolean };

/** Reads nothing from the network: every active source answers with no candidates. */
function seedingStubAdapters(): (target: DiscoveryBoardTarget) => JobSourceAdapter {
  return (target) => ({
    provider: target.provider ?? 'GREENHOUSE',
    supports: () => true,
    fetchCandidates: async (t) => ({
      provider: t.provider ?? 'GREENHOUSE',
      boardToken: t.atsToken,
      candidates: [],
      listedInFull: true,
      rawFetchedCount: 0,
    }),
  });
}

async function companyStates(): Promise<CompanyState[]> {
  return prisma.company.findMany({
    select: { id: true, atsType: true, atsToken: true, sourceOrigin: true, active: true, manualOverride: true },
    orderBy: { id: 'asc' },
  });
}

/**
 * The live incident's conditions: an IL profile, three active Comeet pilot
 * boards, fewer than five active vendor boards, two inactive rows (one with
 * manualOverride), and the 140 il-product catalog entries absent from Company.
 */
async function seedingFixture(): Promise<{ profileId: number; seededIds: number[] }> {
  await prisma.appSettings.upsert({
    where: { id: 1 },
    update: { discoverComeetEnabled: true },
    create: { id: 1, discoverComeetEnabled: true },
  });
  const profile = await createDiscoverProfile({
    name: 'Seeding drill – IL product',
    includedTitles: ['VP Product'],
    titlesApproved: true,
    countries: ['IL'],
    regions: [],
    cities: [],
    workplace: ['ONSITE', 'HYBRID', 'REMOTE'],
    seniority: ['VP'],
    excludedTerms: [],
  });
  const seeded: number[] = [];
  for (const pilot of COMEET_PILOT_ALLOWLIST.slice(0, 3)) {
    const row = await prisma.company.create({
      data: { name: pilot.name, atsType: 'CAREER_PAGE', atsToken: pilot.boardToken, active: true, sourceOrigin: 'starter_pack' },
    });
    seeded.push(row.id);
  }
  for (const token of ['seedingdrill-a', 'seedingdrill-b']) {
    const row = await prisma.company.create({
      data: { name: token, atsType: 'GREENHOUSE', atsToken: token, active: true, sourceOrigin: 'manual' },
    });
    seeded.push(row.id);
  }
  const off = await prisma.company.create({
    data: { name: 'seedingdrill-off', atsType: 'GREENHOUSE', atsToken: 'seedingdrill-off', active: false, manualOverride: true, sourceOrigin: 'starter_pack' },
  });
  const plain = await prisma.company.create({
    data: { name: 'seedingdrill-plain', atsType: 'ASHBY', atsToken: 'seedingdrill-plain', active: false, manualOverride: false, sourceOrigin: 'starter_pack' },
  });
  seeded.push(off.id, plain.id);
  return { profileId: profile.id, seededIds: seeded };
}

async function runSeedingChecks(): Promise<void> {
  const catalogIl = companiesInSegments(['il-product']);
  assert.equal(catalogIl.length, 140, 'the catalog must carry the 140 il-product entries');
  const catalogKeys = new Set(catalogIl.map((e) => `${e.atsType}:${e.atsToken}`));

  const { profileId, seededIds } = await seedingFixture();
  const before = await companyStates();
  const seededSet = new Set(seededIds);
  const activeBefore = before.filter((r) => r.active).length;
  assert.equal(activeBefore, 5, 'fixture: three Comeet and two vendor boards are active');

  // 1. Manual run: reads the five active sources, writes no Company row.
  const manual = await runManualDiscovery(profileId, { resolveAdapter: seedingStubAdapters() });
  assert.equal(manual.sourcesQueried, 5, 'a manual run queries exactly the active sources');
  const afterManual = await companyStates();
  assert.deepEqual(afterManual, before, 'a manual run must not create, activate or reactivate any Company row');
  assert.equal(afterManual.length, before.length, 'Company count must be unchanged by a manual run');

  // 2. Scheduled run: the tick claims the slot, reads, and writes nothing.
  await upsertDiscoverSchedule(profileId, {
    enabled: true,
    paused: false,
    frequency: 'daily',
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    runHour: 10,
    runMinute: 0,
    timezone: 'UTC',
    quietStartHour: null,
    quietEndHour: null,
    missedPolicy: 'skip_to_next',
  });
  const tick = await runScheduledDiscoveryTick({
    now: SEEDING_TICK_AT,
    runDiscovery: (id, opts) => runManualDiscovery(id, { ...opts, resolveAdapter: seedingStubAdapters() }),
  });
  assert.equal(tick.triggered, 1, 'the scheduled tick must run the profile once');
  const afterTick = await companyStates();
  assert.deepEqual(afterTick, before, 'a scheduled run must not create, activate or reactivate any Company row');

  // 3. Nothing from the catalog entered the table: every il-product key is still absent.
  const catalogRows = afterTick.filter((r) => catalogKeys.has(`${r.atsType}:${r.atsToken}`) && !seededSet.has(r.id));
  assert.equal(catalogRows.length, 0, 'no il-product catalog source may appear without explicit confirmation');

  // 4. Inactive rows stay inactive; manualOverride is not changed by a run.
  for (const row of afterTick.filter((r) => !seededSet.has(r.id) || r.atsToken.startsWith('seedingdrill-'))) {
    if (!row.active) assert.equal(row.active, false, `${row.atsToken} must stay inactive`);
  }
  const offRow = afterTick.find((r) => r.atsToken === 'seedingdrill-off');
  assert.equal(offRow?.active, false);
  assert.equal(offRow?.manualOverride, true, 'manualOverride must be unchanged by runs');

  // 5. Explicit starter-pack preview is read-only: no Company write, even with every probe failing.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch;
  let preview: Response;
  try {
    preview = await app.request('/companies/starter-pack', {
      method: 'POST',
      headers: { ...SEEDING_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'segment=il-product',
    });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(preview.status, 200, 'the preview must render');
  assert.deepEqual(await companyStates(), before, 'the preview must not write a Company row');

  // 6. Explicit confirmation imports exactly the approved rows, inactive, and is idempotent.
  const liveKeys = new Set(before.map((r) => `${r.atsType}:${r.atsToken}`));
  const approved = catalogIl.filter((e) => !liveKeys.has(`${e.atsType}:${e.atsToken}`)).slice(0, 2);
  assert.equal(approved.length, 2, 'two catalog entries must be absent to approve');
  const picks = approved.map((e) => `il-product|${e.name}|${e.atsType}|${e.atsToken}`);
  const form = new URLSearchParams();
  for (const p of picks) form.append('pick', p);
  form.append('pick', 'il-product|Not In Catalog|GREENHOUSE|not-in-catalog-zzz');
  const confirm = await app.request('/companies/starter-pack/import', {
    method: 'POST',
    headers: { ...SEEDING_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  assert.equal(confirm.status, 200, 'the confirmed import must render');
  const afterConfirm = await companyStates();
  assert.equal(afterConfirm.length, before.length + 2, 'exactly the two approved rows are imported');
  const imported = afterConfirm.filter((r) => !before.some((b) => b.id === r.id));
  for (const row of imported) {
    assert.equal(row.active, false, 'an imported starter-pack row is inactive until enabled');
    assert.equal(row.manualOverride, false);
    assert.equal(row.sourceOrigin, 'starter_pack');
  }
  assert.ok(!afterConfirm.some((r) => r.atsToken === 'not-in-catalog-zzz'), 'a pick outside the catalog is refused');

  const repeat = await app.request('/companies/starter-pack/import', {
    method: 'POST',
    headers: { ...SEEDING_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  assert.equal(repeat.status, 200);
  assert.deepEqual(await companyStates(), afterConfirm, 'a repeated confirmation is idempotent');

  // 7. A manual run after confirmation does not expand the approved set.
  const afterImportRun = await runManualDiscovery(profileId, { resolveAdapter: seedingStubAdapters() });
  assert.equal(afterImportRun.sourcesQueried, 5, 'inactive imports are not queried until enabled');
  assert.deepEqual(await companyStates(), afterConfirm, 'a run after confirmation must not expand the approved set');

  // 8. No active source: the run records a clear note and seeds nothing.
  await prisma.company.updateMany({ where: { active: true }, data: { active: false } });
  const empty = await runManualDiscovery(profileId, { resolveAdapter: seedingStubAdapters() });
  assert.equal(empty.sourcesQueried, 0);
  assert.equal(empty.errorSummary, NO_ACTIVE_SOURCES_NOTE, 'a run with no active source names the state');
  const afterEmpty = await companyStates();
  assert.equal(afterEmpty.filter((r) => r.active).length, 0, 'an empty run must not seed or activate a source');
  assert.equal(afterEmpty.length, afterConfirm.length);

  say('discover drill: source seeding checks passed');
}

async function runIsolatedSeedingDrill(): Promise<void> {
  const isoSchema = `drill_seeding_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const url = new URL(config.DATABASE_URL);
  url.searchParams.set('schema', isoSchema);
  const isoEnv = {
    ...process.env,
    DATABASE_URL: url.toString(),
  };

  try {
    execFileSync('./node_modules/.bin/prisma', ['migrate', 'deploy'], {
      env: isoEnv,
      stdio: 'inherit',
    });
    execFileSync(process.execPath, ['dist/scripts/discover-drill.js', '--seeding-only'], {
      env: isoEnv,
      stdio: 'inherit',
    });
  } finally {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${isoSchema}" CASCADE`).catch(() => undefined);
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--monday-only')) {
    await runMondayMigrationDrill();
    return;
  }
  if (process.argv.includes('--seeding-only')) {
    try {
      await runSeedingChecks();
    } finally {
      await prisma.$disconnect();
    }
    return;
  }
  if (process.argv.includes('--fit-only')) {
    try {
      await runFitScoringDbChecks();
    } finally {
      await prisma.$disconnect();
    }
    return;
  }

  try {
    await runP1Checks();
    await runStaleRunRecoveryChecks();
    await runIsolatedFitScoringDrill();
    await runIsolatedMondayMigrationDrill();
    await runIsolatedSeedingDrill();
    say('discover drill: all checks passed');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  process.stderr.write(`discover drill FAILED: ${(err as Error).stack ?? String(err)}\n`);
  process.exitCode = 1;
});
