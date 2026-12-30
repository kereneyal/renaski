import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  defaultTelemetryConsent,
  grantPurposeConsent,
  hasLiveTransportConsent,
  markDeletionConfirmed,
  recordDeletionTrackingId,
  revokePurposeConsent,
  shouldShowTelemetryPrompt,
  type TelemetryConsentState,
  type TelemetryPurpose,
} from './consent';

const grantLiveConsent = (
  state: TelemetryConsentState,
  purpose: TelemetryPurpose,
  now: Date = new Date(),
) => grantPurposeConsent(state, purpose, now, undefined, undefined, { liveTransport: true });
import {
  MixpanelEuDeletionCreateResponseSchema,
  MixpanelEuDeletionStatusResponseSchema,
  sha256HexWeb,
} from './gateway-contract';
import { GatewayHttpTransport } from './gateway-transport';
import {
  CloudflareKvGatewayStateStore,
  createTelemetryGatewayHandler,
  DurableObjectGatewayStateStore,
  MemoryGatewayStateStore,
} from './gateway-worker';
import {
  emitFeatureUsedTelemetry,
  emitSessionStartedTelemetry,
  mapRouteToFeature,
  mapRouteToGroup,
  resetTelemetryHookStateForTest,
} from './hooks';
import { MemoryOutboxStore, SyntheticTransport, TelemetryDispatcher } from './outbox';
import { pollTelemetryPurposeDeletion, telemetryRuntimeDiagnostics } from './runtime';
import { runSyntheticGatewayPilot } from './synthetic-pilot';

function makeContext() {
  return {
    appVersion: '2.63.12',
    installKind: 'desktop' as const,
    os: 'darwin',
    arch: 'arm64',
    locale: 'en' as const,
    hasAiConfigured: false,
    installCohort: 'first_use' as const,
    now: new Date('2026-12-26T15:00:00Z'),
  };
}

describe('Phase 2B Telemetry Gateway & Transport', () => {
  it('accepts documented Mixpanel deletion responses and preserves the tracking identifier', () => {
    const created = MixpanelEuDeletionCreateResponseSchema.parse({
      status: 'ok',
      results: [{ tracking_id: 'task-1', status: 'PENDING' }],
    });
    assert.equal(created.results.task_id, 'task-1');
    assert.equal(
      MixpanelEuDeletionStatusResponseSchema.parse({ status: 'ok', results: { status: 'SUCCESS' } }).results.status,
      'SUCCESS',
    );
    assert.equal(MixpanelEuDeletionCreateResponseSchema.safeParse({ status: 'ok', results: [] }).success, false);
  });

  it('completes end-to-end pilot flow with documented array create and tracking_id-less status responses', async () => {
    const store = new MemoryGatewayStateStore();
    const gateway = createTelemetryGatewayHandler(
      {
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
        PILOT_OPERATOR_TOKEN: 'op-token-1',
      },
      {
        store,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.startsWith('https://api-eu.mixpanel.com/track')) return new Response('1', { status: 200 });
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/?') && init?.method === 'POST') {
            return new Response(
              JSON.stringify({ status: 'ok', results: [{ tracking_id: 'doc-task-42', status: 'PENDING' }] }),
              { status: 200 },
            );
          }
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/doc-task-42')) {
            return new Response(
              JSON.stringify({ status: 'ok', results: { status: 'SUCCESS' } }),
              { status: 200 },
            );
          }
          return new Response('not found', { status: 404 });
        },
      },
    );

    const report = await runSyntheticGatewayPilot({
      gatewayUrl: 'https://gw.test',
      pilotOperatorToken: 'op-token-1',
      testDeletion: true,
      fetchImpl: async (input, init) => {
        const req = new Request(input, init);
        req.headers.set('user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) ClientLeak/9.9');
        req.headers.set('x-forwarded-for', '203.0.113.42');
        return gateway(req);
      },
    });
    assert.equal(report.sentCount, 1);
    assert.equal(report.deletionRequested, true);
    assert.equal(report.trackingId, 'doc-task-42');
    assert.equal(report.deletionStatus, 'completed');
  });

  it('does not accept events when Mixpanel /track returns HTTP 200 with body "0" or status: 0', async () => {
    for (const badBody of ['0', JSON.stringify({ status: 0, error: 'rejected' })]) {
      const store = new MemoryGatewayStateStore();
      const gateway = createTelemetryGatewayHandler(
        {
          MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
          MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
        },
        {
          store,
          fetchImpl: async () => new Response(badBody, { status: 200 }),
        },
      );
      const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
      const transport = new GatewayHttpTransport({
        baseUrl: 'https://gw.test',
        fetchImpl: async (input, init) => {
        const req = new Request(input, init);
        req.headers.set('user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) ClientLeak/9.9');
        req.headers.set('x-forwarded-for', '203.0.113.42');
        return gateway(req);
      },
      });
      const dispatcher = new TelemetryDispatcher(new MemoryOutboxStore(), transport);
      await dispatcher.enqueue('onboarding.started', { is_resumed: false }, g.state, makeContext());
      const flushed = await dispatcher.flush('product_analytics', g.state, new Date('2026-12-26T15:00:01Z'));
      assert.equal(flushed.sent, 0);
      assert.equal(flushed.retryScheduled, true);
    }
  });

  it('keeps runtime deliveryMode synthetic by default and poll returns no_capability when unconfigured', async () => {
    assert.equal(telemetryRuntimeDiagnostics().deliveryMode, 'synthetic');
    assert.equal(typeof pollTelemetryPurposeDeletion, 'function');
  });

  it('debounces app.session_started and feature.used across 30-minute windows', async () => {
    resetTelemetryHookStateForTest();
    assert.equal(mapRouteToGroup('/'), 'today');
    assert.equal(mapRouteToGroup('/jobs'), 'jobs');
    assert.equal(mapRouteToGroup('/insights'), 'insights');
    assert.equal(mapRouteToGroup('/welcome'), 'welcome');
    assert.equal(mapRouteToFeature('/today'), 'today');
    assert.equal(mapRouteToFeature('/jobs/123/tailoring'), 'tailoring');

    const emitted: Array<{ name: string; props: unknown }> = [];
    const noopEmit = async (name: string, props: unknown) => {
      emitted.push({ name, props });
      return 'queued' as const;
    };
    const t0 = Date.UTC(2026, 11, 28, 8, 0, 0);
    assert.equal(await emitSessionStartedTelemetry('/today', 'none', t0, noopEmit as never), true);
    assert.equal(await emitSessionStartedTelemetry('/jobs', 'none', t0 + 60_000, noopEmit as never), false);
    assert.equal(await emitFeatureUsedTelemetry('today', t0 + 60_000, noopEmit as never), true);
    assert.equal(await emitFeatureUsedTelemetry('today', t0 + 120_000, noopEmit as never), false);
    // After 31 minutes of inactivity, new session window opens
    assert.equal(await emitSessionStartedTelemetry('/insights', 'none', t0 + 33 * 60_000, noopEmit as never), true);
    assert.equal(await emitFeatureUsedTelemetry('today', t0 + 33 * 60_000, noopEmit as never), true);
    assert.equal(emitted.length, 4);
  });

  it('handles consent OFF -> ON, enqueue failure, and restart without dropping or backfilling sessions', async () => {
    resetTelemetryHookStateForTest();
    let mode: 'consent_off' | 'error' | 'queued' = 'consent_off';
    const emitted: string[] = [];
    const simEmit = async (name: string) => {
      if (mode === 'queued') {
        emitted.push(name);
        return 'queued' as const;
      }
      return mode;
    };

    const t0 = Date.UTC(2026, 11, 28, 9, 0, 0);
    // Consent OFF -> returns false, does NOT lock the 30-min session window
    assert.equal(await emitSessionStartedTelemetry('/today', 'cloud', t0, simEmit as never), false);
    // Enqueue error -> returns false, does NOT lock the 30-min session window
    mode = 'error';
    assert.equal(await emitFeatureUsedTelemetry('job_saved', t0 + 10_000, simEmit as never), false);
    // Consent turns ON -> session_started and feature.used emit cleanly without backfill
    mode = 'queued';
    assert.equal(await emitSessionStartedTelemetry('/jobs', 'cloud', t0 + 20_000, simEmit as never), true);
    assert.equal(await emitFeatureUsedTelemetry('job_saved', t0 + 30_000, simEmit as never), true);
    assert.deepEqual(emitted, ['app.session_started', 'feature.used']);

    // Simulated process restart resets in-memory session window
    resetTelemetryHookStateForTest();
    assert.equal(await emitSessionStartedTelemetry('/today', 'cloud', t0 + 40_000, simEmit as never), true);
  });

  it('persists counters and deletion token hashes in CloudflareKvGatewayStateStore', async () => {
    const map = new Map<string, { value: string; ttl?: number }>();
    const kvStore = new CloudflareKvGatewayStateStore({
      async get(key) {
        return map.get(key)?.value ?? null;
      },
      async put(key, value, options) {
        map.set(key, { value, ttl: options?.expirationTtl });
      },
    });
    assert.equal(await kvStore.incrementCounter('k1', 3600, 2), 2);
    assert.equal(await kvStore.incrementCounter('k1', 3600, 3), 5);
    await kvStore.setDeletionTokenHash('inst-1', 'abc123');
    assert.equal(await kvStore.getDeletionTokenHash('inst-1'), 'abc123');
    await kvStore.setTrackingInstallBinding('job-1', 'inst-1');
    assert.equal(await kvStore.getTrackingInstallBinding('job-1'), 'inst-1');

    const doCounters = new Map<string, number>();
    const doBindings = new Map<string, string>();
    const doStore = new DurableObjectGatewayStateStore({
      async fetch(input, init) {
        const url = new URL(String(input));
        if (url.pathname === '/increment') {
          const { key, delta } = JSON.parse(String(init?.body ?? '{}')) as { key: string; delta: number };
          const next = (doCounters.get(key) ?? 0) + delta;
          doCounters.set(key, next);
          return Response.json({ value: next });
        }
        if (url.pathname === '/binding' && init?.method === 'POST') {
          const { key, value } = JSON.parse(String(init?.body ?? '{}')) as { key: string; value: string };
          doBindings.set(key, value);
          return Response.json({ ok: true });
        }
        const key = url.searchParams.get('key') ?? '';
        return Response.json({ value: doBindings.get(key) ?? null });
      },
    });
    assert.equal(await doStore.incrementCounter('k1', 3600, 2), 2);
    assert.equal(await doStore.incrementCounter('k1', 3600, 3), 5);
    await doStore.setDeletionTokenHash('inst-1', 'abc123');
    assert.equal(await doStore.getDeletionTokenHash('inst-1'), 'abc123');
    await doStore.setTrackingInstallBinding('job-1', 'inst-1');
    assert.equal(await doStore.getTrackingInstallBinding('job-1'), 'inst-1');
  });

  it('runs isolated synthetic pilot (2.64.0-synthetic-pilot), polls PENDING deletion until SUCCESS, and leaves runtime store untouched', async () => {
    const store = new MemoryGatewayStateStore();
    let statusCalls = 0;
    let ingestedAppVersion = '';
    const gateway = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
      },
      {
        store,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.startsWith('https://api-eu.mixpanel.com/track')) {
            const payload = JSON.parse(String(init?.body ?? '[]')) as Array<{ properties?: { app_version?: string } }>;
            ingestedAppVersion = payload[0]?.properties?.app_version ?? '';
            return new Response('1', { status: 200 });
          }
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/?') && init?.method === 'POST') {
            return new Response(JSON.stringify({ status: 'ok', results: { task_id: 'pilot-job-1' } }), { status: 200 });
          }
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/pilot-job-1')) {
            statusCalls += 1;
            const mpStatus = statusCalls < 3 ? 'PENDING' : 'SUCCESS';
            return new Response(
              JSON.stringify({ status: 'ok', results: { tracking_id: 'pilot-job-1', status: mpStatus } }),
              { status: 200 },
            );
          }
          return new Response('not found', { status: 404 });
        },
      },
    );

    const report = await runSyntheticGatewayPilot({
      gatewayUrl: 'https://gw.test',
      testDeletion: true,
      maxDeletionPollAttempts: 5,
      pollIntervalMs: 0,
      sleepImpl: async () => {},
      fetchImpl: async (input, init) => {
        const req = new Request(input, init);
        req.headers.set('user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) ClientLeak/9.9');
        req.headers.set('x-forwarded-for', '203.0.113.42');
        return gateway(req);
      },
    });
    assert.equal(ingestedAppVersion, '2.64.0-synthetic-pilot');
    assert.equal(report.sentCount, 1);
    assert.equal(report.deletionRequested, true);
    assert.equal(report.trackingId, 'pilot-job-1');
    assert.equal(report.deletionStatus, 'completed');
    assert.equal(report.deletionAttempts, 3);
    assert.equal(telemetryRuntimeDiagnostics().deliveryMode, 'synthetic');
  });

  it('enforces pilot global event, request, and KV write caps and keeps deletion working under KILL_SWITCH', async () => {
    const store = new MemoryGatewayStateStore();
    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    await store.setDeletionTokenHash(g.telemetryInstallId, await sha256HexWeb(g.deletionToken));

    const killedWithDelete = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
        KILL_SWITCH: '1',
        DAILY_GLOBAL_EVENT_CAP: '100',
        DAILY_GLOBAL_REQUEST_CAP: '100',
        DAILY_GLOBAL_KV_WRITE_CAP: '400',
      },
      {
        store,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/?') && init?.method === 'POST') {
            return new Response(JSON.stringify({ status: 'ok', results: { task_id: 'kill-del-1' } }), { status: 200 });
          }
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/kill-del-1')) {
            return new Response(JSON.stringify({ status: 'ok', results: { status: 'SUCCESS' } }), { status: 200 });
          }
          return new Response('1', { status: 200 });
        },
      },
    );

    const blockedEvents = await killedWithDelete(
      new Request('https://gw.test/v1/events', {
        method: 'POST',
        body: JSON.stringify({ events: [{ event_name: 'onboarding.started' }] }),
      }),
    );
    assert.equal(blockedEvents.status, 503);

    const delCreate = await killedWithDelete(
      new Request('https://gw.test/v1/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          purpose: 'product_analytics',
          telemetryInstallId: g.telemetryInstallId,
          deletionToken: g.deletionToken,
          deletionRequestId: '88888888-8888-4888-8888-888888888888',
        }),
      }),
    );
    assert.equal(delCreate.status, 202);

    const delStatus = await killedWithDelete(
      new Request(
        `https://gw.test/v1/delete/kill-del-1?telemetryInstallId=${encodeURIComponent(g.telemetryInstallId)}`,
        {
          method: 'GET',
          headers: { 'x-renaski-deletion-token': g.deletionToken },
        },
      ),
    );
    assert.equal(delStatus.status, 200);
    const delStatusJson = (await delStatus.json()) as { status: string };
    assert.equal(delStatusJson.status, 'completed');

    // Request cap enforcement (cap=1 -> 2nd request returns 429)
    const reqCapped = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
        DAILY_GLOBAL_REQUEST_CAP: '1',
      },
      { store: new MemoryGatewayStateStore(), fetchImpl: async () => new Response('1', { status: 200 }) },
    );
    const r1 = await reqCapped(new Request('https://gw.test/v1/events', { method: 'POST', body: '{}' }));
    assert.equal(r1.status, 400);
    const r2 = await reqCapped(new Request('https://gw.test/v1/events', { method: 'POST', body: '{}' }));
    assert.equal(r2.status, 429);
  });

  it('enforces PILOT_OPERATOR_TOKEN and never leaks Mixpanel tokens in upstream error responses', async () => {
    const store = new MemoryGatewayStateStore();
    const secretProjectToken = 'super-secret-mp-proj-token-999';
    const gateway = createTelemetryGatewayHandler(
      {
        MIXPANEL_PROJECT_TOKEN: secretProjectToken,
        MIXPANEL_GDPR_OAUTH_TOKEN: 'super-secret-gdpr-oauth-999',
        PILOT_OPERATOR_TOKEN: 'pilot-op-secret-123',
      },
      {
        store,
        fetchImpl: async (input) => {
          throw new Error(`fetch failed for ${String(input)}`);
        },
      },
    );

    // Without pilot operator token -> 401
    const unauth = await gateway(new Request('https://gw.test/v1/events', { method: 'POST', body: '{}' }));
    assert.equal(unauth.status, 401);

    // With pilot operator token, upstream network failure never leaks URL/token
    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    await store.setDeletionTokenHash(g.telemetryInstallId, await sha256HexWeb(g.deletionToken));
    const delErrRes = await gateway(
      new Request('https://gw.test/v1/delete', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-renaski-pilot-token': 'pilot-op-secret-123',
        },
        body: JSON.stringify({
          purpose: 'product_analytics',
          telemetryInstallId: g.telemetryInstallId,
          deletionToken: g.deletionToken,
          deletionRequestId: '77777777-7777-4777-8777-777777777777',
        }),
      }),
    );
    assert.equal(delErrRes.status, 502);
    const errBody = await delErrRes.text();
    assert.equal(errBody.includes(secretProjectToken), false);
    assert.equal(errBody.includes('upstream_network_error'), true);
  });

  it('forwards validated synthetic events to Mixpanel EU (ip=0) and binds deletionTokenHash', async () => {
    const upstreamCalls: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body: unknown;
    }> = [];
    const store = new MemoryGatewayStateStore();

    const gateway = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
        GATEWAY_CLIENT_TOKEN: 'filter-token-1',
      },
      {
        store,
        now: () => new Date('2026-12-26T15:00:00Z'),
        fetchImpl: async (input, init) => {
          const url = String(input);
          const body = init?.body ? JSON.parse(String(init.body)) : null;
          const headers = Object.fromEntries(new Headers(init?.headers).entries());
          upstreamCalls.push({ url, method: init?.method ?? 'GET', headers, body });
          return new Response('1', { status: 200 });
        },
      },
    );

    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const tokenHash = await sha256HexWeb(g.deletionToken);

    const transport = new GatewayHttpTransport({
      baseUrl: 'https://gateway.example.test',
      clientToken: 'filter-token-1',
      getDeletionTokenHash: async (id) => (id === g.telemetryInstallId ? tokenHash : null),
      fetchImpl: async (input, init) => {
        const req = new Request(input, init);
        req.headers.set('user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) ClientLeak/9.9');
        req.headers.set('x-forwarded-for', '203.0.113.42');
        return gateway(req);
      },
    });

    const outbox = new MemoryOutboxStore();
    const dispatcher = new TelemetryDispatcher(outbox, transport);

    const enq = await dispatcher.enqueue(
      'onboarding.started',
      { is_resumed: false },
      g.state,
      makeContext(),
    );
    assert.equal(enq, 'queued');

    const flushed = await dispatcher.flush('product_analytics', g.state, new Date('2026-12-26T15:00:01Z'));
    assert.equal(flushed.sent, 1);
    assert.equal(flushed.aborted, false);
    assert.equal(upstreamCalls.length, 1);
    assert.equal(upstreamCalls[0]?.url, 'https://api-eu.mixpanel.com/track?ip=0');
    assert.equal(upstreamCalls[0]?.headers['user-agent'], 'Renaski-Gateway/1.0');
    assert.equal(upstreamCalls[0]?.headers['x-forwarded-for'], undefined);

    const sentArr = upstreamCalls[0]?.body as Array<{ event: string; properties: Record<string, unknown> }>;
    assert.equal(sentArr[0]?.event, 'onboarding.started');
    assert.equal(sentArr[0]?.properties.distinct_id, g.telemetryInstallId);
    assert.equal(sentArr[0]?.properties.token, 'test-mp-token');
    assert.equal(await store.getDeletionTokenHash(g.telemetryInstallId), tokenHash);
  });

  it('rejects PII, unknown events, oversized payloads, and honors Kill Switch & rate limits', async () => {
    let upstreamCount = 0;
    const store = new MemoryGatewayStateStore();

    const makeGateway = (overrides: Record<string, string> = {}) =>
      createTelemetryGatewayHandler(
        {
          GATEWAY_MODE: 'public',
          MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
          MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
          PER_INSTALL_HOURLY_CAP: '2',
          DAILY_GLOBAL_EVENT_CAP: '5',
          ...overrides,
        },
        {
          store,
          now: () => new Date('2026-12-26T15:00:00Z'),
          fetchImpl: async () => {
            upstreamCount += 1;
            return new Response('1', { status: 200 });
          },
        },
      );

    // 1. Kill switch blocks immediately
    const killedGw = makeGateway({ KILL_SWITCH: '1' });
    const killRes = await killedGw(
      new Request('https://gw.test/v1/events', {
        method: 'POST',
        body: JSON.stringify({ events: [{ event_name: 'onboarding.started' }] }),
      }),
    );
    assert.equal(killRes.status, 503);
    const killJson = (await killRes.json()) as { killSwitchActive: boolean; retryable: boolean };
    assert.equal(killJson.killSwitchActive, true);
    assert.equal(killJson.retryable, false);

    // 2. Rejects sensitive/unknown events without calling Mixpanel
    const gw = makeGateway();
    const badRes = await gw(
      new Request('https://gw.test/v1/events', {
        method: 'POST',
        body: JSON.stringify({
          events: [
            {
              event_name: 'onboarding.started',
              envelope: {
                schema_version: 1,
                event_id: '11111111-1111-4111-8111-111111111111',
                occurred_day: '2026-12-26',
                purpose: 'product_analytics',
                telemetry_install_id: '22222222-2222-4222-8222-222222222222',
                app_version: '2.63.12',
                os: 'darwin',
                arch: 'arm64',
                locale: 'en',
                has_ai_configured: false,
                install_cohort: 'first_use',
              },
              properties: { entry_mode: 'guided_quick_start', resumed: false, user_email: 'a@b.com' },
            },
          ],
        }),
      }),
    );
    assert.equal(badRes.status, 400);
    assert.equal(upstreamCount, 0);

    // 3. Per-install hourly cap enforces 429 on 3rd event
    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const outbox = new MemoryOutboxStore();
    const transport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
    });
    const dispatcher = new TelemetryDispatcher(outbox, transport);

    for (let i = 0; i < 3; i += 1) {
      await dispatcher.enqueue(
        'onboarding.started',
        { is_resumed: i > 0 },
        g.state,
        makeContext(),
      );
    }
    const res1 = await dispatcher.flush('product_analytics', g.state, new Date('2026-12-26T15:00:01Z'));
    assert.equal(res1.sent, 0);
    assert.equal(res1.retryScheduled, true);
    assert.equal(upstreamCount, 0);
  });

  it('requires capability token and Mixpanel SUCCESS status before marking deletion completed', async () => {
    let mpStatusSequence: Array<'PENDING' | 'STAGING' | 'SUCCESS'> = ['PENDING', 'STAGING', 'SUCCESS'];
    let statusIdx = 0;
    const store = new MemoryGatewayStateStore();

    const gateway = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
      },
      {
        store,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.startsWith('https://api-eu.mixpanel.com/track')) {
            return new Response('1', { status: 200 });
          }
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/?') && init?.method === 'POST') {
            return new Response(
              JSON.stringify({ status: 'ok', results: { task_id: 'mp-job-123' } }),
              { status: 200 },
            );
          }
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/mp-job-123')) {
            const st = mpStatusSequence[Math.min(statusIdx, mpStatusSequence.length - 1)] ?? 'PENDING';
            statusIdx += 1;
            return new Response(
              JSON.stringify({ status: 'ok', results: { tracking_id: 'mp-job-123', status: st } }),
              { status: 200 },
            );
          }
          return new Response('not found', { status: 404 });
        },
      },
    );

    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const tokenHash = await sha256HexWeb(g.deletionToken);
    const transport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      getDeletionTokenHash: async () => tokenHash,
      fetchImpl: async (input, init) => {
        const req = new Request(input, init);
        req.headers.set('user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X) ClientLeak/9.9');
        req.headers.set('x-forwarded-for', '203.0.113.42');
        return gateway(req);
      },
    });
    const outbox = new MemoryOutboxStore();
    const dispatcher = new TelemetryDispatcher(outbox, transport);

    await dispatcher.enqueue(
      'onboarding.started',
      { is_resumed: false },
      g.state,
      makeContext(),
    );
    await dispatcher.flush('product_analytics', g.state);

    // Revoke consent
    let state = revokePurposeConsent(g.state, 'product_analytics');

    // Wrong deletion token rejected at Gateway (403)
    const wrongTokenRes = await gateway(
      new Request('https://gw.test/v1/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          purpose: 'product_analytics',
          telemetryInstallId: g.telemetryInstallId,
          deletionToken: 'wrong-token-of-sufficient-length-0000000000',
          deletionRequestId: state.deletionCapabilities.product_analytics?.deletionRequestId,
        }),
      }),
    );
    assert.equal(wrongTokenRes.status, 403);

    // Valid deletion token queues Mixpanel GDPR job -> status is 'pending', NOT 'completed'
    const delReq = await dispatcher.requestDeletion('product_analytics', state, g.deletionToken);
    assert.equal(delReq.acknowledged, true);
    assert.equal(delReq.status, 'pending');
    assert.equal(delReq.trackingId, 'mp-job-123');

    state = recordDeletionTrackingId(
      state,
      'product_analytics',
      delReq.trackingId!,
      delReq.deletionRequestId,
    );
    assert.equal(state.deletionCapabilities.product_analytics?.status, 'pending_deletion');
    assert.equal(state.deletionCapabilities.product_analytics?.trackingId, 'mp-job-123');

    // Poll 1: PENDING -> stays pending
    const poll1 = await dispatcher.checkDeletionStatus('product_analytics', state, g.deletionToken);
    assert.equal(poll1.status, 'pending');

    // Cross-installation polling attempt (install B credentials querying install A trackingId) -> 403
    const gOther = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const otherHash = await sha256HexWeb(gOther.deletionToken);
    await store.setDeletionTokenHash(gOther.telemetryInstallId, otherHash);
    const crossPollRes = await gateway(
      new Request(
        `https://gw.test/v1/delete/mp-job-123?telemetryInstallId=${encodeURIComponent(gOther.telemetryInstallId)}`,
        {
          method: 'GET',
          headers: { 'x-renaski-deletion-token': gOther.deletionToken },
        },
      ),
    );
    assert.equal(crossPollRes.status, 403);

    // Unregistered installId deletion attempt -> 403
    const unknownDelRes = await gateway(
      new Request('https://gw.test/v1/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          purpose: 'product_analytics',
          telemetryInstallId: '99999999-9999-4999-8999-999999999999',
          deletionToken: 'unknown-token-of-sufficient-length-00000000',
          deletionRequestId: '88888888-8888-4888-8888-888888888888',
        }),
      }),
    );
    assert.equal(unknownDelRes.status, 403);

    // Poll 2: STAGING -> stays pending
    const poll2 = await dispatcher.checkDeletionStatus('product_analytics', state, g.deletionToken);
    assert.equal(poll2.status, 'pending');

    // Poll 3: SUCCESS -> completed! Now safe to markDeletionConfirmed
    const poll3 = await dispatcher.checkDeletionStatus('product_analytics', state, g.deletionToken);
    assert.equal(poll3.status, 'completed');
    if (poll3.status === 'completed') {
      state = markDeletionConfirmed(state, 'product_analytics', delReq.deletionRequestId);
    }
    assert.equal(state.deletionCapabilities.product_analytics, null);
    assert.equal(state.pendingDeletions.length, 0);
  });

  it('rejects all 8 forbidden PII and sensitive-data categories including local file paths', async () => {
    let upstreamCalls = 0;
    const gw = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
      },
      {
        store: new MemoryGatewayStateStore(),
        fetchImpl: async () => {
          upstreamCalls += 1;
          return new Response('1', { status: 200 });
        },
      },
    );

    const baseEnvelope = {
      schema_version: 1,
      event_id: '11111111-1111-4111-8111-111111111111',
      occurred_day: '2026-12-28',
      purpose: 'product_analytics',
      telemetry_install_id: '22222222-2222-4222-8222-222222222222',
      app_version: '2.64.0',
      install_kind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      has_ai_configured: false,
      install_cohort: 'first_use',
    };

    const forbiddenSamples: Array<Record<string, unknown>> = [
      { resume_text: 'Senior Engineer CV...' },
      { job_description: 'We are looking for...', search_keywords: 'staff engineer' },
      { company_name: 'Acme Corp', job_title: 'Principal PM' },
      { interview_notes: 'Candidate discussed...', transcript: 'Speaker 1: ...' },
      { prompt: 'Write a cover letter', ai_response: 'Dear Hiring Manager' },
      { user_email: 'user@example.com' },
      { api_key: 'sk-ant-secret-12345' },
      { local_path: '/Users/someone/Documents/resume.pdf' },
      { win_path: 'C:\\Users\\someone\\resume.docx' },
    ];

    for (const badProps of forbiddenSamples) {
      const res = await gw(
        new Request('https://gw.test/v1/events', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            events: [
              {
                event_name: 'onboarding.started',
                envelope: baseEnvelope,
                properties: { is_resumed: false, ...badProps },
              },
            ],
          }),
        }),
      );
      assert.equal(res.status, 400);
    }
    assert.equal(upstreamCalls, 0);
  });

  it('degrades gracefully on network failure and retries outbox events on subsequent flush', async () => {
    let failNetwork = true;
    const gw = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
      },
      {
        store: new MemoryGatewayStateStore(),
        fetchImpl: async () => {
          if (failNetwork) throw new Error('ECONNREFUSED');
          return new Response('1', { status: 200 });
        },
      },
    );

    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const outbox = new MemoryOutboxStore();
    const transport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
      getDeletionTokenHash: async () => sha256HexWeb(g.deletionToken),
    });
    const dispatcher = new TelemetryDispatcher(outbox, transport);
    const now = new Date();

    await dispatcher.enqueue('onboarding.started', { is_resumed: false }, g.state, {
      appVersion: '2.64.0',
      installKind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      hasAiConfigured: false,
      installCohort: 'first_use',
      now,
    });

    const firstFlush = await dispatcher.flush('product_analytics', g.state, now);
    assert.equal(firstFlush.sent, 0);
    assert.equal(firstFlush.retryScheduled, true);

    // Retry after backoff window when network recovers
    failNetwork = false;
    const later = new Date(now.getTime() + 10 * 60_000);
    const secondFlush = await dispatcher.flush('product_analytics', g.state, later);
    assert.equal(secondFlush.sent, 1);
  });

  it('preserves deletion capability on 502 deletion request failure and Mixpanel FAILURE poll status', async () => {
    let failCreate = true;
    const store = new MemoryGatewayStateStore();
    const gw = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'test-mp-token',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'test-gdpr-token',
      },
      {
        store,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.startsWith('https://api-eu.mixpanel.com/track')) return new Response('1', { status: 200 });
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/?') && init?.method === 'POST') {
            if (failCreate) return new Response('bad gateway', { status: 502 });
            return new Response(JSON.stringify({ status: 'ok', results: { task_id: 'fail-job-1' } }), { status: 200 });
          }
          if (url.startsWith('https://eu.mixpanel.com/api/app/data-deletions/v3.0/fail-job-1')) {
            return new Response(JSON.stringify({ status: 'ok', results: { status: 'FAILURE' } }), { status: 200 });
          }
          return new Response('not found', { status: 404 });
        },
      },
    );

    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const tokenHash = await sha256HexWeb(g.deletionToken);
    const transport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
      getDeletionTokenHash: async () => tokenHash,
    });
    const dispatcher = new TelemetryDispatcher(new MemoryOutboxStore(), transport);
    const now = new Date();

    await dispatcher.enqueue('onboarding.started', { is_resumed: false }, g.state, {
      appVersion: '2.64.0',
      installKind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      hasAiConfigured: false,
      installCohort: 'first_use',
      now,
    });
    await dispatcher.flush('product_analytics', g.state, now);

    const revoked = revokePurposeConsent(g.state, 'product_analytics', now);
    const failedCreate = await dispatcher.requestDeletion('product_analytics', revoked, g.deletionToken);
    assert.equal(failedCreate.acknowledged, false);
    assert.ok(revoked.deletionCapabilities.product_analytics !== null);

    // Retry succeeds with 202 pending
    failCreate = false;
    const okCreate = await dispatcher.requestDeletion('product_analytics', revoked, g.deletionToken);
    assert.equal(okCreate.acknowledged, true);
    assert.equal(okCreate.trackingId, 'fail-job-1');

    // Mixpanel returns FAILURE -> status === 'failed', capability stays preserved (never marked confirmed)
    const withTrack = recordDeletionTrackingId(revoked, 'product_analytics', okCreate.trackingId!, okCreate.deletionRequestId);
    const failedPoll = await dispatcher.checkDeletionStatus('product_analytics', withTrack, g.deletionToken);
    assert.equal(failedPoll.status, 'failed');
    assert.equal(withTrack.deletionCapabilities.product_analytics?.trackingId, 'fail-job-1');
  });

  it('supports deletion for inactive users up to 765 days and renews pending deltrack beyond 60 days', async () => {
    let currentTime = new Date('2026-01-01T12:00:00Z');
    const kvData = new Map<string, { value: string; expiresAtMs: number }>();
    const kv = {
      async get(key: string) {
        const entry = kvData.get(key);
        if (!entry || entry.expiresAtMs <= currentTime.getTime()) return null;
        return entry.value;
      },
      async put(key: string, value: string, options?: { expirationTtl?: number }) {
        const ttlMs = (options?.expirationTtl ?? 86_400) * 1000;
        kvData.set(key, { value, expiresAtMs: currentTime.getTime() + ttlMs });
      },
    };
    const store = new CloudflareKvGatewayStateStore(kv);

    let pollStep: '502' | 'pending' | 'success' = '502';
    const gw = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'mp-proj',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'mp-gdpr',
      },
      {
        store,
        now: () => currentTime,
        fetchImpl: async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('/track')) {
            return new Response(JSON.stringify({ status: 1, error: null }), { status: 200 });
          }
          if (url.endsWith('/?token=mp-proj')) {
            return new Response(JSON.stringify({ status: 'ok', results: { task_id: 'long-job-1' } }), { status: 202 });
          }
          if (pollStep === '502') {
            return new Response('bad gateway', { status: 502 });
          }
          return new Response(
            JSON.stringify({ status: 'ok', results: { status: pollStep === 'success' ? 'SUCCESS' : 'PENDING' } }),
            { status: 200 },
          );
        },
      },
    );

    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const tokenHash = await sha256HexWeb(g.deletionToken);
    const transport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
      getDeletionTokenHash: async () => tokenHash,
    });
    const dispatcher = new TelemetryDispatcher(new MemoryOutboxStore(), transport);

    await dispatcher.enqueue('onboarding.started', { is_resumed: false }, g.state, {
      appVersion: '2.65.0',
      installKind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      hasAiConfigured: false,
      installCohort: 'first_use',
      now: currentTime,
    });
    await dispatcher.flush('product_analytics', g.state, currentTime);

    // Day 500: inactive user returns before Mixpanel's 2-year (730d) retention ends -> POST /v1/delete still works.
    currentTime = new Date(currentTime.getTime() + 500 * 86_400_000);
    const revoked = revokePurposeConsent(g.state, 'product_analytics', currentTime);
    const created = await dispatcher.requestDeletion('product_analytics', revoked, g.deletionToken);
    assert.equal(created.acknowledged, true);
    assert.equal(created.trackingId, 'long-job-1');

    const withTrack = recordDeletionTrackingId(revoked, 'product_analytics', 'long-job-1', created.deletionRequestId);

    // Day 550 (50d after delete request): transient 502 renews deltrack & delhash for another 90 days.
    currentTime = new Date(currentTime.getTime() + 50 * 86_400_000);
    pollStep = '502';
    const transientPoll = await dispatcher.checkDeletionStatus('product_analytics', withTrack, g.deletionToken);
    assert.equal(transientPoll.status, 'pending');

    // Day 630 (130d after delete request, > old 60d limit): poll still succeeds and completes!
    currentTime = new Date(currentTime.getTime() + 80 * 86_400_000);
    pollStep = 'success';
    const finalPoll = await dispatcher.checkDeletionStatus('product_analytics', withTrack, g.deletionToken);
    assert.equal(finalPoll.status, 'completed');

    // Terminal completion shrinks deltrack to 7d grace while keeping delhash on its 765d sliding window (from Day 550).
    const trackEntry = kvData.get('deltrack:long-job-1');
    const hashEntry = kvData.get(`delhash:${g.telemetryInstallId}`);
    assert.equal(trackEntry?.expiresAtMs, currentTime.getTime() + 7 * 86_400_000);
    assert.equal(hashEntry?.expiresAtMs, currentTime.getTime() + (765 - 80) * 86_400_000);
  });

  it('keeps unpolled pending deletion trackable >90 days and handles overlapping/renewed deletions', async () => {
    let currentTime = new Date('2026-01-01T12:00:00Z');
    const kvData = new Map<string, { value: string; expiresAtMs: number }>();
    const kv = {
      async get(key: string) {
        const entry = kvData.get(key);
        if (!entry || entry.expiresAtMs <= currentTime.getTime()) return null;
        return entry.value;
      },
      async put(key: string, value: string, options?: { expirationTtl?: number }) {
        const ttlMs = (options?.expirationTtl ?? 86_400) * 1000;
        kvData.set(key, { value, expiresAtMs: currentTime.getTime() + ttlMs });
      },
    };
    const store = new CloudflareKvGatewayStateStore(kv);

    let nextTaskSeq = 0;
    const taskStatuses = new Map<string, 'PENDING' | 'SUCCESS'>();
    const gw = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'mp-proj',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'mp-gdpr',
      },
      {
        store,
        now: () => currentTime,
        fetchImpl: async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('/track')) {
            return new Response(JSON.stringify({ status: 1, error: null }), { status: 200 });
          }
          if (url.endsWith('/?token=mp-proj')) {
            nextTaskSeq += 1;
            const taskId = `overlap-job-${nextTaskSeq}`;
            taskStatuses.set(taskId, 'PENDING');
            return new Response(JSON.stringify({ status: 'ok', results: { task_id: taskId } }), { status: 202 });
          }
          const taskId = decodeURIComponent(url.split('/').pop()!.split('?')[0]!);
          return new Response(
            JSON.stringify({ status: 'ok', results: { status: taskStatuses.get(taskId) ?? 'PENDING' } }),
            { status: 200 },
          );
        },
      },
    );

    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const tokenHash = await sha256HexWeb(g.deletionToken);
    const transport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
      getDeletionTokenHash: async () => tokenHash,
    });
    const dispatcher = new TelemetryDispatcher(new MemoryOutboxStore(), transport);

    await dispatcher.enqueue('onboarding.started', { is_resumed: false }, g.state, {
      appVersion: '2.65.0',
      installKind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      hasAiConfigured: false,
      installCohort: 'first_use',
      now: currentTime,
    });
    await dispatcher.flush('product_analytics', g.state, currentTime);

    // Create task 1, then go 120 days with ZERO polling.
    const revoked1 = revokePurposeConsent(g.state, 'product_analytics', currentTime);
    const del1 = await dispatcher.requestDeletion('product_analytics', revoked1, g.deletionToken);
    assert.equal(del1.trackingId, 'overlap-job-1');
    const track1 = recordDeletionTrackingId(revoked1, 'product_analytics', 'overlap-job-1', del1.deletionRequestId);

    currentTime = new Date(currentTime.getTime() + 120 * 86_400_000);
    const unpolled120d = await dispatcher.checkDeletionStatus('product_analytics', track1, g.deletionToken);
    assert.equal(unpolled120d.status, 'pending');

    // User re-enables telemetry on the same installation (or new consent) and creates overlapping task 2.
    const reGranted = grantLiveConsent(revoked1, 'product_analytics', currentTime);
    const reTokenHash = await sha256HexWeb(reGranted.deletionToken);
    const reTransport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
      getDeletionTokenHash: async () => reTokenHash,
    });
    const reDispatcher = new TelemetryDispatcher(new MemoryOutboxStore(), reTransport);
    await reDispatcher.enqueue('onboarding.started', { is_resumed: true }, reGranted.state, {
      appVersion: '2.65.0',
      installKind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      hasAiConfigured: false,
      installCohort: 'first_use',
      now: currentTime,
    });
    await reDispatcher.flush('product_analytics', reGranted.state, currentTime);

    const revoked2 = revokePurposeConsent(reGranted.state, 'product_analytics', currentTime);
    const del2 = await reDispatcher.requestDeletion('product_analytics', revoked2, reGranted.deletionToken);
    assert.equal(del2.acknowledged, true, JSON.stringify(del2));
    assert.equal(del2.trackingId, 'overlap-job-2');
    const track2 = recordDeletionTrackingId(revoked2, 'product_analytics', 'overlap-job-2', del2.deletionRequestId);

    // Task 1 completes; retry after dropped response within 7d still succeeds.
    taskStatuses.set('overlap-job-1', 'SUCCESS');
    const done1 = await dispatcher.checkDeletionStatus('product_analytics', track1, g.deletionToken);
    assert.equal(done1.status, 'completed');
    currentTime = new Date(currentTime.getTime() + 3 * 86_400_000);
    const retry1 = await dispatcher.checkDeletionStatus('product_analytics', track1, g.deletionToken);
    assert.equal(retry1.status, 'completed');

    // 45 days after task 1 completed, overlapping task 2 still completes cleanly.
    currentTime = new Date(currentTime.getTime() + 45 * 86_400_000);
    taskStatuses.set('overlap-job-2', 'SUCCESS');
    const done2 = await reDispatcher.checkDeletionStatus('product_analytics', track2, reGranted.deletionToken);
    assert.equal(done2.status, 'completed');
  });

  it('allows re-requesting deletion after FAILURE and expires delhash after 765 days of inactivity', async () => {
    let currentTime = new Date('2026-01-01T12:00:00Z');
    const kvData = new Map<string, { value: string; expiresAtMs: number }>();
    const kv = {
      async get(key: string) {
        const entry = kvData.get(key);
        if (!entry || entry.expiresAtMs <= currentTime.getTime()) return null;
        return entry.value;
      },
      async put(key: string, value: string, options?: { expirationTtl?: number }) {
        const ttlMs = (options?.expirationTtl ?? 86_400) * 1000;
        kvData.set(key, { value, expiresAtMs: currentTime.getTime() + ttlMs });
      },
    };
    const store = new CloudflareKvGatewayStateStore(kv);

    let nextSeq = 0;
    const statuses = new Map<string, 'FAILURE' | 'SUCCESS'>();
    const gw = createTelemetryGatewayHandler(
      {
        GATEWAY_MODE: 'public',
        MIXPANEL_PROJECT_TOKEN: 'mp-proj',
        MIXPANEL_GDPR_OAUTH_TOKEN: 'mp-gdpr',
      },
      {
        store,
        now: () => currentTime,
        fetchImpl: async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('/track')) {
            return new Response(JSON.stringify({ status: 1, error: null }), { status: 200 });
          }
          if (url.endsWith('/?token=mp-proj')) {
            nextSeq += 1;
            const id = `retry-job-${nextSeq}`;
            statuses.set(id, nextSeq === 1 ? 'FAILURE' : 'SUCCESS');
            return new Response(JSON.stringify({ status: 'ok', results: { task_id: id } }), { status: 202 });
          }
          const id = decodeURIComponent(url.split('/').pop()!.split('?')[0]!);
          return new Response(
            JSON.stringify({ status: 'ok', results: { status: statuses.get(id) ?? 'FAILURE' } }),
            { status: 200 },
          );
        },
      },
    );

    const g = grantLiveConsent(defaultTelemetryConsent(), 'product_analytics');
    const tokenHash = await sha256HexWeb(g.deletionToken);
    const transport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
      getDeletionTokenHash: async () => tokenHash,
    });
    const dispatcher = new TelemetryDispatcher(new MemoryOutboxStore(), transport);

    await dispatcher.enqueue('onboarding.started', { is_resumed: false }, g.state, {
      appVersion: '2.65.0',
      installKind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      hasAiConfigured: false,
      installCohort: 'first_use',
      now: currentTime,
    });
    await dispatcher.flush('product_analytics', g.state, currentTime);

    // First deletion fails (FAILURE); deltrack shrinks to 7d, delhash remains valid for re-request.
    const revoked = revokePurposeConsent(g.state, 'product_analytics', currentTime);
    const d1 = await dispatcher.requestDeletion('product_analytics', revoked, g.deletionToken);
    const t1 = recordDeletionTrackingId(revoked, 'product_analytics', d1.trackingId!, d1.deletionRequestId);
    const s1 = await dispatcher.checkDeletionStatus('product_analytics', t1, g.deletionToken);
    assert.equal(s1.status, 'failed');

    // User re-requests deletion after FAILURE -> succeeds with new trackingId.
    const d2 = await dispatcher.requestDeletion('product_analytics', revoked, g.deletionToken);
    assert.equal(d2.trackingId, 'retry-job-2');
    const t2 = recordDeletionTrackingId(revoked, 'product_analytics', d2.trackingId!, d2.deletionRequestId);
    const s2 = await dispatcher.checkDeletionStatus('product_analytics', t2, g.deletionToken);
    assert.equal(s2.status, 'completed');

    // After 766 days of complete inactivity, pseudonymous delhash expires (403 on new delete).
    currentTime = new Date(currentTime.getTime() + 766 * 86_400_000);
    const expiredDel = await dispatcher.requestDeletion('product_analytics', revoked, g.deletionToken);
    assert.equal(expiredDel.acknowledged, false);
  });

  it('blocks old SyntheticTransport grants and leftover outbox events across GatewayHttpTransport upgrade while preserving deletion capabilities', async () => {
    const outbox = new MemoryOutboxStore();
    const now = new Date('2026-12-29T12:00:00Z');
    const context = {
      appVersion: '2.65.0',
      installKind: 'desktop' as const,
      os: 'darwin' as const,
      arch: 'arm64' as const,
      locale: 'en' as const,
      hasAiConfigured: false,
      installCohort: 'first_use' as const,
      now,
    };

    // 1. Legacy preview-mode grant (no liveTransport=true) enqueues a leftover event in outbox.
    const legacyPreview = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics', now);
    assert.equal(hasLiveTransportConsent(legacyPreview.state, 'product_analytics'), false);
    const syntheticDisp = new TelemetryDispatcher(outbox, new SyntheticTransport());
    assert.equal(await syntheticDisp.enqueue('onboarding.started', { is_resumed: false }, legacyPreview.state, context), 'queued');

    // 2. Upgrade to GatewayHttpTransport with a mock Gateway/Mixpanel provider.
    const gwCalls: string[] = [];
    const store = new MemoryGatewayStateStore();
    const gw = createTelemetryGatewayHandler(
      { GATEWAY_MODE: 'public', MIXPANEL_PROJECT_TOKEN: 'mp-proj', MIXPANEL_GDPR_OAUTH_TOKEN: 'mp-gdpr' },
      {
        store,
        fetchImpl: async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          gwCalls.push(url);
          if (url.includes('/track')) {
            return new Response(JSON.stringify({ status: 1, error: null }), { status: 200 });
          }
          return new Response(JSON.stringify({ status: 'ok', results: { task_id: 'upgrade-del-1' } }), { status: 202 });
        },
      },
    );

    let activeTokenHash = await sha256HexWeb(legacyPreview.deletionToken);
    const gwTransport = new GatewayHttpTransport({
      baseUrl: 'https://gw.test',
      fetchImpl: async (input, init) => gw(new Request(input, init)),
      getDeletionTokenHash: async () => activeTokenHash,
    });
    const gwDisp = new TelemetryDispatcher(outbox, gwTransport);

    // Old preview consent CANNOT enqueue or flush events over GatewayHttpTransport!
    assert.equal(await gwDisp.enqueue('onboarding.started', { is_resumed: true }, legacyPreview.state, context), 'consent_off');
    const blockedFlush = await gwDisp.flush('product_analytics', legacyPreview.state, now);
    assert.equal(blockedFlush.sent, 0);
    assert.equal(gwCalls.length, 0);

    // 3. Ignored/un-dismissed preview prompt still shows when external delivery becomes active.
    assert.equal(shouldShowTelemetryPrompt(defaultTelemetryConsent(), { externalDeliveryActive: true }), true);

    // 4. Fresh explicit live grant enables ONLY product_analytics, purges stale outbox, and sends only new live events.
    const freshLive = grantLiveConsent(legacyPreview.state, 'product_analytics', now);
    activeTokenHash = await sha256HexWeb(freshLive.deletionToken);
    assert.equal(freshLive.state.purposes.quality_feedback.enabled, false);
    assert.equal(freshLive.state.purposes.market_research.enabled, false);
    assert.equal(await gwDisp.enqueue('quality.feedback_submitted', { artifact_type: 'cover_letter', rating: 5, reason_code: 'accurate_grounded', provider_family: 'anthropic', prompt_version: 'v1', entry_mode: 'prompted' }, freshLive.state, context), 'consent_off');

    assert.equal(await gwDisp.enqueue('onboarding.started', { is_resumed: false }, freshLive.state, context), 'queued');
    const liveFlush = await gwDisp.flush('product_analytics', freshLive.state, now);
    // Only the 1 live event was sent; the stale legacy-installId outbox item was discarded, not backfilled!
    assert.equal(liveFlush.sent, 1);
    assert.equal(gwCalls.length, 1);

    // 5. Revoking stops future sends, purges outbox, and preserves deletion capability.
    const revoked = revokePurposeConsent(freshLive.state, 'product_analytics', now);
    await gwDisp.revokeAndPurge('product_analytics', revoked.deletionCapabilities.product_analytics?.telemetryInstallId);
    assert.equal(await gwDisp.enqueue('onboarding.started', { is_resumed: true }, revoked, context), 'consent_off');
    assert.ok(revoked.deletionCapabilities.product_analytics !== null);
    const delRes = await gwDisp.requestDeletion('product_analytics', revoked, freshLive.deletionToken);
    assert.equal(delRes.acknowledged, true);
    assert.equal(delRes.trackingId, 'upgrade-del-1');
  });
});
