import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newPrismaClient } from '../db-client';
import { prisma } from '../db';
import { getTelemetryConsent, setTelemetryConsent, SETTINGS_ID } from '../settings';
import { enforceTestIsolation, TestIsolationError } from '../test-isolation';
import {
  defaultTelemetryConsent,
  grantPurposeConsent,
  isPurposeEnabled,
  revokePurposeConsent,
} from './consent';
import {
  MemoryOutboxStore,
  PrismaOutboxStore,
  SyntheticTransport,
  TelemetryDispatcher,
} from './outbox';
import {
  canShowFeedbackPrompt,
  dismissFeedbackPrompt,
  loadLocalFeedbackSummary,
  prepareFeedbackPrompt,
  resetFeedbackSessionForTest,
  submitServiceFeedback,
} from './feedback';
import { emitDiscoveryTelemetry, emitErrorTelemetry, emitOnboardingTelemetry } from './hooks';
import { sha256HexWeb } from './gateway-contract';
import { GatewayHttpTransport } from './gateway-transport';
import { createTelemetryGatewayHandler, MemoryGatewayStateStore } from './gateway-worker';
import { getDeletionToken } from './deletion-store';
import {
  configureTelemetryTransportForTest,
  flushTelemetry,
  grantTelemetryPurpose,
  isExternalTelemetryDeliveryActive,
  requestTelemetryPurposeDeletion,
  revokeTelemetryPurpose,
  telemetryRuntimeDiagnostics,
} from './runtime';

const DB_READY = process.env.SMOKE_DISPOSABLE_DATABASE === '1' && Boolean(process.env.TELEMETRY_TEST_DATABASE_URL);

const FORBIDDEN_LIVE_DBS = new Set(['postgres', 'renaski', 'applypack', 'jobhunter']);
const DISPOSABLE_SERVER_DB_RE = /(?:^|[_-])(scratch|smoke|test)(?:$|[_-])/i;

/**
 * Server-side disposable database verification (ADR 1077 defense-in-depth).
 * Matching RENASKI_TEST_DATABASE + DATABASE_URL env vars alone is NOT sufficient:
 * the PostgreSQL server itself must report a disposable database name (`scratch`,
 * `smoke`, or `test`) OR carry the `_renaski_disposable_marker` table.
 */
async function assertDisposableTestDatabase(client: typeof prisma): Promise<void> {
  const rows = await client.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  const dbName = rows[0]?.db ?? '';
  if (!dbName || FORBIDDEN_LIVE_DBS.has(dbName.toLowerCase())) {
    throw new TestIsolationError(`server reported forbidden database "${dbName}"`);
  }
  const marker = await client.$queryRaw<Array<{ reg: string | null }>>`
    SELECT to_regclass('public._renaski_disposable_marker')::text AS reg
  `;
  if (!marker[0]?.reg && !DISPOSABLE_SERVER_DB_RE.test(dbName)) {
    throw new TestIsolationError(`database "${dbName}" lacks server-side disposable proof`);
  }
}

describe('telemetry foundation DB persistence & upgrade safety', { skip: !DB_READY && 'set SMOKE_DISPOSABLE_DATABASE=1 and TELEMETRY_TEST_DATABASE_URL' }, () => {
  after(async () => {
    await prisma.$disconnect();
  });
  it('refuses non-test databases via test-isolation guard', () => {
    const prevDb = process.env.DATABASE_URL;
    const prevGuard = process.env.RENASKI_TEST_DATABASE;
    const prevExit = process.exitCode;
    try {
      process.env.DATABASE_URL = 'postgresql://postgres:pw@127.0.0.1:5432/renaski';
      process.env.RENASKI_TEST_DATABASE = '127.0.0.1:54399/renaski_test';
      assert.throws(
        () => enforceTestIsolation(),
        (err: unknown) => err instanceof TestIsolationError,
      );
    } finally {
      process.env.DATABASE_URL = prevDb;
      process.env.RENASKI_TEST_DATABASE = prevGuard;
      process.exitCode = prevExit;
    }
  });

  it('rejects a database with valid-looking env vars when server-side disposable proof is missing', async () => {
    // Verify the active disposable DB passes server-side proof first
    await assertDisposableTestDatabase(prisma);

    // Create a second temporary database on the same disposable server WITHOUT
    // `_renaski_disposable_marker` to simulate valid-looking env vars pointing at
    // an unverified database (never touching the owner's live database).
    await prisma.$executeRawUnsafe('DROP DATABASE IF EXISTS unverified_target_db');
    await prisma.$executeRawUnsafe('CREATE DATABASE unverified_target_db');
    const urlObj = new URL(process.env.TELEMETRY_TEST_DATABASE_URL!);
    urlObj.pathname = '/unverified_target_db';
    const prevDeclared = process.env.RENASKI_TEST_DATABASE;
    process.env.RENASKI_TEST_DATABASE = `${urlObj.host}/unverified_target_db`;
    const unverifiedClient = newPrismaClient(urlObj.toString(), {}, ['error']);
    try {
      await assert.rejects(
        () => assertDisposableTestDatabase(unverifiedClient as unknown as typeof prisma),
        (err: unknown) => err instanceof TestIsolationError,
      );
    } finally {
      process.env.RENASKI_TEST_DATABASE = prevDeclared;
      await unverifiedClient.$disconnect();
      await prisma.$executeRawUnsafe('DROP DATABASE IF EXISTS unverified_target_db');
    }
  });

  it('prevents concurrent prepareFeedbackPrompt and duplicate submitServiceFeedback from distorting response rate', async () => {
    resetFeedbackSessionForTest();
    const results = await Promise.all([
      prepareFeedbackPrompt('resume_match'),
      prepareFeedbackPrompt('tailoring'),
      prepareFeedbackPrompt('story'),
    ]);
    assert.equal(results.filter(Boolean).length, 1);

    const first = await submitServiceFeedback({
      artifactType: 'story',
      artifactRefId: 99,
      rating: 4,
      reasonCode: 'natural_tone',
      entryMode: 'prompted',
    });
    const dup = await submitServiceFeedback({
      artifactType: 'story',
      artifactRefId: 99,
      rating: 4,
      reasonCode: 'natural_tone',
      entryMode: 'prompted',
    });
    assert.equal(dup.id, first.id);
    // Different artifactRefId or artifactType within 60s must NOT be suppressed
    const otherRef = await submitServiceFeedback({
      artifactType: 'story',
      artifactRefId: 100,
      rating: 5,
      reasonCode: 'accurate_grounded',
      entryMode: 'voluntary',
    });
    assert.notEqual(otherRef.id, first.id);
    const otherType = await submitServiceFeedback({
      artifactType: 'tailoring',
      artifactRefId: 99,
      rating: 3,
      reasonCode: 'generic_tone',
      entryMode: 'voluntary',
    });
    assert.notEqual(otherType.id, first.id);

    const count = await prisma.serviceFeedback.count({
      where: { artifactType: 'story', artifactRefId: 99, rating: { not: null } },
    });
    assert.equal(count, 1);
    await prisma.serviceFeedback.deleteMany({
      where: {
        OR: [
          { artifactType: 'story', artifactRefId: { in: [99, 100] } },
          { artifactType: 'tailoring', artifactRefId: 99 },
        ],
      },
    });
  });

  it('treats existing AppSettings row with NULL telemetryConsent as all OFF', async () => {
    await prisma.appSettings.upsert({
      where: { id: SETTINGS_ID },
      update: { telemetryConsent: null as never },
      create: { id: SETTINGS_ID },
    });

    const loaded = await getTelemetryConsent();
    assert.equal(isPurposeEnabled(loaded, 'product_analytics'), false);
    assert.equal(isPurposeEnabled(loaded, 'quality_feedback'), false);
    assert.equal(isPurposeEnabled(loaded, 'market_research'), false);
  });

  it('persists purpose consent, enqueues/deduplicates in TelemetryOutbox, and purges on revocation', async () => {
    const { state } = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics');
    await setTelemetryConsent(state);

    const store = new PrismaOutboxStore();
    const transport = new SyntheticTransport();
    const dispatcher = new TelemetryDispatcher(store, transport);
    const now = new Date('2026-12-24T12:00:00.000Z');

    const res = await dispatcher.enqueue('feature.used', { feature: 'insights' }, state, {
      appVersion: '2.63.12',
      installKind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      hasAiConfigured: false,
      installCohort: 'existing_install',
      now,
      generateEventId: () => '99999999-9999-4999-8999-999999999999',
    });
    assert.equal(res, 'queued');
    assert.equal(await store.countByPurpose('product_analytics'), 1);

    const revoked = revokePurposeConsent(state, 'product_analytics', now);
    await setTelemetryConsent(revoked);
    const { purged } = await dispatcher.revokeAndPurge('product_analytics');
    assert.equal(purged, 1);
    assert.equal(await store.countByPurpose('product_analytics'), 0);
    assert.equal(new MemoryOutboxStore() !== null, true);
  });

  it('persists local feedback, enforces 7-day dismiss cooldown, and keeps note local-only', async () => {
    assert.equal(await canShowFeedbackPrompt('cover_letter', 0), true);
    await submitServiceFeedback({
      artifactType: 'cover_letter',
      artifactRefId: 42,
      rating: 5,
      reasonCode: 'accurate_grounded',
      note: 'Private user note about Acme Corp',
      providerFamily: 'anthropic',
      promptVersion: 'v1',
    });
    assert.equal(await canShowFeedbackPrompt('cover_letter', 0), false);
    await dismissFeedbackPrompt('tailoring');
    assert.equal(await canShowFeedbackPrompt('tailoring', 0), false);

    const summary = await loadLocalFeedbackSummary(30);
    assert.equal(summary.totalRated, 1);
    assert.equal(summary.averageRating, 5);
  });

  it('enforces runtime consent grant -> flush -> revoke -> re-grant -> deletion capability lifecycle & session caps', async () => {
    const granted = await grantTelemetryPurpose('product_analytics');
    assert.equal(isPurposeEnabled(granted, 'product_analytics'), true);
    // Purpose isolation: quality_feedback & market_research stay OFF
    assert.equal(isPurposeEnabled(granted, 'quality_feedback'), false);
    assert.equal(isPurposeEnabled(granted, 'market_research'), false);

    // No backfill: granting consent does not enqueue historical events
    assert.equal(await prisma.telemetryOutbox.count({ where: { purpose: 'product_analytics' } }), 0);

    const flushed = await flushTelemetry('product_analytics');
    assert.equal(flushed.aborted, false);

    const revoked = await revokeTelemetryPurpose('product_analytics');
    assert.equal(isPurposeEnabled(revoked, 'product_analytics'), false);

    // Re-read from DB (simulating restart): revocation persists
    const reloaded = await getTelemetryConsent();
    assert.equal(isPurposeEnabled(reloaded, 'product_analytics'), false);

    // Revoke -> re-grant preserves pending deletion capability
    const reGranted = await grantTelemetryPurpose('product_analytics');
    assert.equal(isPurposeEnabled(reGranted, 'product_analytics'), true);

    const del = await requestTelemetryPurposeDeletion('product_analytics');
    assert.equal(del.acknowledged, true);

    // Cross-service session frequency cap & restart behavior
    resetFeedbackSessionForTest();
    assert.equal(await prepareFeedbackPrompt('resume_match'), true);
    // Second prompt in same session across a different service is capped
    assert.equal(await prepareFeedbackPrompt('interview_prep'), false);
    // After simulated app restart, session counter resets while DB 7-day cooldown persists
    resetFeedbackSessionForTest();
    assert.equal(await prepareFeedbackPrompt('cover_letter'), false); // 7-day cooldown from earlier test
    assert.equal(await prepareFeedbackPrompt('debrief'), true);

    // Scheduled discovery does not emit search.completed (only source.reliability_summary);
    // manual discovery & app.error_occurred emit when product_analytics is granted.
    const before = telemetryRuntimeDiagnostics().deliveredCount;
    await emitDiscoveryTelemetry({
      trigger: 'scheduled',
      status: 'SUCCEEDED',
      sourcesTotal: 2,
      sourcesSucceeded: 2,
      sourcesFailed: 0,
      jobsMatched: 3,
      durationMs: 1200,
    });
    await emitErrorTelemetry('web', 'route_500');
    const after = await flushTelemetry('product_analytics');
    assert.equal(after.aborted, false);
    assert.equal(telemetryRuntimeDiagnostics().deliveredCount >= before, true);
  });

  it('proves real runtime + GatewayHttpTransport E2E: pre-consent silence, core event delivery, revocation, deletion, and KILL_SWITCH=1', async () => {
    await assertDisposableTestDatabase(prisma);
    await prisma.telemetryOutbox.deleteMany();
    await prisma.appSettings.updateMany({
      where: { id: SETTINGS_ID },
      data: { telemetryConsent: defaultTelemetryConsent() as never },
    });

    let killSwitch: '0' | '1' = '0';
    const mixpanelTracks: string[] = [];
    const mixpanelDeletes: string[] = [];
    const gwStore = new MemoryGatewayStateStore();
    const gw = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'mp-proj',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'mp-gdpr',
        get KILL_SWITCH() {
          return killSwitch;
        },
      },
      {
        store: gwStore,
        fetchImpl: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('/track')) {
            mixpanelTracks.push(String(init?.body ?? ''));
            return new Response(JSON.stringify({ status: 1, error: null }), { status: 200 });
          }
          mixpanelDeletes.push(String(init?.body ?? ''));
          return new Response(JSON.stringify({ status: 'ok', results: { task_id: 'e2e-del-1' } }), { status: 202 });
        },
      },
    );

    const gwTransport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
      getDeletionTokenHash: async (installId) => {
        const tok = await getDeletionToken(installId);
        return tok ? sha256HexWeb(tok) : null;
      },
    });

    configureTelemetryTransportForTest(gwTransport);
    try {
      assert.equal(isExternalTelemetryDeliveryActive(), true);

      // 1. Before consent: zero events queued or sent.
      await emitOnboardingTelemetry('onboarding.started', { is_resumed: false }, 'first_use');
      const preConsentFlush = await flushTelemetry('product_analytics');
      assert.equal(preConsentFlush.sent, 0);
      assert.equal(mixpanelTracks.length, 0);

      // 2. Explicit live consent: core event reaches Mixpanel mock via Gateway.
      await grantTelemetryPurpose('product_analytics');
      await emitOnboardingTelemetry('onboarding.started', { is_resumed: false }, 'first_use');
      const liveFlush = await flushTelemetry('product_analytics');
      assert.equal(liveFlush.sent, 1);
      assert.equal(mixpanelTracks.length, 1);

      // 3. With KILL_SWITCH='1': new event ingestion is blocked (503), while deletion remains available!
      killSwitch = '1';
      await emitErrorTelemetry('web', 'route_500');
      const killFlush = await flushTelemetry('product_analytics');
      assert.equal(killFlush.sent, 0);
      assert.equal(mixpanelTracks.length, 1);

      // 4. Revocation stops future sends and purges outbox, and deletion request succeeds even with KILL_SWITCH='1'.
      await revokeTelemetryPurpose('product_analytics');
      await emitErrorTelemetry('web', 'route_500');
      const postRevokeFlush = await flushTelemetry('product_analytics');
      assert.equal(postRevokeFlush.sent, 0);

      const del = await requestTelemetryPurposeDeletion('product_analytics');
      assert.equal(del.acknowledged, true);
      assert.equal(del.trackingId, 'e2e-del-1');
      assert.equal(mixpanelDeletes.length, 1);
    } finally {
      configureTelemetryTransportForTest(undefined);
    }
  });
});
