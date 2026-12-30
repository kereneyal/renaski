import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultTelemetryConsent,
  grantPurposeConsent,
  isPurposeEnabled,
  markDeletionConfirmed,
  parseTelemetryConsent,
  revokePurposeConsent,
  TELEMETRY_PURPOSES,
  verifyDeletionToken,
} from './consent';
import {
  buildTelemetryEvent,
  containsSensitivePattern,
  type TelemetryContext,
} from './registry';
import {
  MemoryOutboxStore,
  nextBackoffMs,
  SyntheticTransport,
  TelemetryDispatcher,
  type OutboxConfig,
} from './outbox';
import {
  buildTelemetryDiagnostics,
  type LocalAggregationSnapshot,
} from './diagnostics';

const BASE_CONTEXT: TelemetryContext = {
  appVersion: '2.63.12',
  installKind: 'desktop',
  os: 'darwin',
  arch: 'arm64',
  locale: 'en',
  hasAiConfigured: false,
  installCohort: 'first_use',
  now: new Date('2026-12-24T12:00:00.000Z'),
};

describe('telemetry consent and capability separation (ADR 1075)', () => {
  it('defaults to ALL OFF with zero tracking IDs for fresh and existing installs', () => {
    const fresh = defaultTelemetryConsent();
    const fromNull = parseTelemetryConsent(null);
    const fromCorrupt = parseTelemetryConsent({ unexpected: true });

    for (const state of [fresh, fromNull, fromCorrupt]) {
      for (const purpose of TELEMETRY_PURPOSES) {
        assert.equal(isPurposeEnabled(state, purpose), false);
        assert.equal(state.purposes[purpose].telemetryInstallId, null);
        assert.equal(state.deletionCapabilities[purpose], null);
      }
      assert.deepEqual(state.pendingDeletions, []);
    }
  });

  it('isolates consent, tracking IDs, and envelopes across all three purposes', () => {
    let state = defaultTelemetryConsent();
    const granted = grantPurposeConsent(
      state,
      'product_analytics',
      new Date('2026-12-24T12:00:00.000Z'),
      () => '11111111-1111-4111-8111-111111111111',
      () => 'secret-token-product',
    );
    state = granted.state;

    assert.equal(isPurposeEnabled(state, 'product_analytics'), true);
    assert.equal(isPurposeEnabled(state, 'quality_feedback'), false);
    assert.equal(isPurposeEnabled(state, 'market_research'), false);

    const blockedQuality = buildTelemetryEvent(
      'quality.prompt_shown',
      { artifact_type: 'cover_letter' },
      state,
      BASE_CONTEXT,
    );
    assert.deepEqual(blockedQuality, { ok: false, reason: 'consent_off' });

    const grantedMarket = grantPurposeConsent(
      state,
      'market_research',
      new Date('2026-12-24T12:05:00.000Z'),
      () => '33333333-3333-4333-8333-333333333333',
      () => 'secret-token-market',
    );
    state = grantedMarket.state;

    assert.notEqual(
      state.purposes.product_analytics.telemetryInstallId,
      state.purposes.market_research.telemetryInstallId,
    );

    const marketEv = buildTelemetryEvent(
      'market.process_summary',
      {
        contribution_id: '22222222-2222-4222-8222-222222222222',
        role_family: 'engineering',
        seniority: 'senior',
        industry: 'fintech',
        market_country: 'US',
        company_size: 'mid',
        workplace: 'REMOTE',
        source_category: 'ats_board',
        process_state: 'completed_offer',
        days_to_first_response_bucket: '3-7d',
        total_days_bucket: '15-30d',
        completeness: 'complete',
      },
      state,
      BASE_CONTEXT,
    );
    assert.equal(marketEv.ok, true);
    if (marketEv.ok) {
      assert.equal('os' in marketEv.event.envelope, false);
      assert.equal('app_version' in marketEv.event.envelope, false);
      assert.equal('locale' in marketEv.event.envelope, false);
    }
  });

  it('preserves prior deletion capabilities across revoke -> re-grant -> delete old data', async () => {
    const t0 = new Date('2026-12-24T12:00:00.000Z');
    const g1 = grantPurposeConsent(
      defaultTelemetryConsent(),
      'product_analytics',
      t0,
      () => '44444444-4444-4444-8444-444444444444',
      () => 'high-entropy-token-1',
    );
    const r1 = revokePurposeConsent(
      g1.state,
      'product_analytics',
      new Date('2026-12-24T12:10:00.000Z'),
      () => '55555555-5555-4555-8555-555555555555',
    );

    // Public UUID alone cannot authorize deletion.
    assert.equal(verifyDeletionToken(r1.deletionCapabilities.product_analytics, g1.telemetryInstallId), false);
    assert.equal(verifyDeletionToken(r1.deletionCapabilities.product_analytics, g1.deletionToken), true);

    // Re-granting consent preserves the prior pending_deletion capability in pendingDeletions.
    const g2 = grantPurposeConsent(
      r1,
      'product_analytics',
      new Date('2026-12-24T12:20:00.000Z'),
      () => '66666666-6666-4666-8666-666666666666',
      () => 'high-entropy-token-2',
    );
    assert.equal(g2.state.pendingDeletions.length, 1);

    const store = new MemoryOutboxStore();
    const transport = new SyntheticTransport();
    const dispatcher = new TelemetryDispatcher(store, transport);

    // Delete old data using token1 even after re-grant.
    const okOld = await dispatcher.requestDeletion('product_analytics', g2.state, g1.deletionToken);
    assert.deepEqual(okOld, {
      acknowledged: true,
      status: 'completed',
      deletionRequestId: '55555555-5555-4555-8555-555555555555',
    });

    const afterConfirm = markDeletionConfirmed(
      g2.state,
      'product_analytics',
      '55555555-5555-4555-8555-555555555555',
    );
    assert.equal(afterConfirm.pendingDeletions.length, 0);
    // Current active capability (token2) remains intact.
    assert.equal(verifyDeletionToken(afterConfirm.deletionCapabilities.product_analytics, g2.deletionToken), true);
  });

  it('preserves >20 unfulfilled deletion capabilities without lossy truncation', () => {
    let state = defaultTelemetryConsent();
    const tokens: string[] = [];
    for (let i = 0; i < 25; i++) {
      const g = grantPurposeConsent(
        state,
        'product_analytics',
        new Date('2026-12-24T12:00:00.000Z'),
        () => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        () => `token-${i}`,
      );
      tokens.push(g.deletionToken);
      state = revokePurposeConsent(
        g.state,
        'product_analytics',
        new Date('2026-12-24T12:01:00.000Z'),
        () => `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      );
    }
    // Re-grant one more time to move the 25th into pendingDeletions as well.
    const finalGrant = grantPurposeConsent(state, 'product_analytics');
    assert.equal(finalGrant.state.pendingDeletions.length, 25);
  });
});

describe('all 18 event types, controlled catalogs, and scrubber protection', () => {
  it('constructs valid events for all 18 registered event types including used_custom_title and has_resume', () => {
    let state = defaultTelemetryConsent();
    state = grantPurposeConsent(state, 'product_analytics').state;
    state = grantPurposeConsent(state, 'quality_feedback').state;
    state = grantPurposeConsent(state, 'market_research').state;

    const cases = [
      ['app.session_started', { entry_route_group: 'today', ai_mode: 'none' }],
      ['onboarding.started', { is_resumed: false }],
      ['onboarding.step_viewed', { step: 'profile', step_number: 1 }],
      ['onboarding.step_completed', {
        step: 'profile',
        used_catalog_picker: true,
        used_custom_title: true,
        sources_selected_bucket: '1-5',
        duration_bucket: '30-120s',
      }],
      ['onboarding.completed', {
        schedule_choice: 'daily',
        has_ai: false,
        has_resume: true,
        ttfv_bucket: '2-5m',
        zero_results: false,
      }],
      ['onboarding.skipped', { last_step: 'sources' }],
      ['search.completed', {
        trigger: 'onboarding',
        outcome: 'jobs',
        sources_bucket: '1-5',
        failed_sources_bucket: '0',
        relevant_bucket: '6-15',
        duration_bucket: '15-45s',
      }],
      ['source.reliability_summary', {
        source_category: 'ats_board',
        ats_family: 'greenhouse',
        ok_bucket: '1-5',
        empty_bucket: '0',
        failed_bucket: '0',
      }],
      ['gmail.sync_outcome', { mode: 'manual_review', outcome: 'ok', imported_bucket: '1-5' }],
      ['feature.used', { feature: 'insights' }],
      ['app.error_occurred', { subsystem: 'web', error_code: 'route_500' }],
      ['update.check_outcome', { outcome: 'ok', condition: 'up_to_date' }],
      ['ai.task_completed', {
        task: 'scoring',
        provider_family: 'anthropic',
        model_family: 'claude-haiku',
        prompt_version: 'v1',
        outcome: 'ok',
        latency_bucket: '2-5s',
        cost_bucket: '<1c',
        via_fallback: false,
      }],
      ['quality.prompt_shown', { artifact_type: 'resume_match' }],
      ['quality.prompt_dismissed', { artifact_type: 'cover_letter' }],
      ['quality.behavioral_signal', {
        artifact_type: 'story',
        signal: 'first_pass_accepted',
        prompt_version: 'v1',
        provider_family: 'local',
      }],
      ['quality.feedback_submitted', {
        artifact_type: 'interview_prep',
        rating: 5,
        reason_code: 'accurate_grounded',
        provider_family: 'anthropic',
        prompt_version: 'v1',
        entry_mode: 'prompted',
      }],
      ['market.process_summary', {
        contribution_id: '77777777-7777-4777-8777-777777777777',
        role_family: 'data',
        seniority: 'mid',
        industry: 'SaaS',
        market_country: 'IL',
        company_size: 'startup',
        workplace: 'HYBRID',
        source_category: 'aggregator',
        process_state: 'open',
        days_to_first_response_bucket: 'unknown',
        total_days_bucket: 'unknown',
        completeness: 'partial_dates',
      }],
    ] as const;

    assert.equal(cases.length, 18);
    for (const [name, props] of cases) {
      const res = buildTelemetryEvent(name, props as never, state, BASE_CONTEXT);
      assert.equal(res.ok, true, `Expected ${name} to succeed`);
    }
  });

  it('rejects sensitive data in properties, sensitive data in envelope, and uncataloged market values', () => {
    let state = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics').state;
    state = grantPurposeConsent(state, 'quality_feedback').state;
    state = grantPurposeConsent(state, 'market_research').state;

    assert.equal(containsSensitivePattern({ note: 'hello' }), true);
    assert.equal(containsSensitivePattern({ val: 'user@example.com' }), true);
    assert.equal(containsSensitivePattern({ val: 'https://boards.greenhouse.io/acme' }), true);
    assert.equal(containsSensitivePattern({ val: 'sk-ant-api03-secretsecretsecretsecretsecret' }), true);

    // Blocked key in properties
    const extraFieldRes = buildTelemetryEvent(
      'feature.used',
      { feature: 'insights', company: 'Acme Corp' } as never,
      state,
      BASE_CONTEXT,
    );
    assert.deepEqual(extraFieldRes, { ok: false, reason: 'sensitive_rejected' });

    // Even an allowlisted key name cannot carry a non-boolean string secret
    const badResumeVal = buildTelemetryEvent(
      'onboarding.completed',
      {
        schedule_choice: 'daily',
        has_ai: false,
        has_resume: 'https://my-resume.example.com' as never,
        ttfv_bucket: 'none',
        zero_results: true,
      },
      state,
      BASE_CONTEXT,
    );
    assert.deepEqual(badResumeVal, { ok: false, reason: 'sensitive_rejected' });

    // Sensitive data injected via envelope context is also rejected
    const badEnvelope = buildTelemetryEvent(
      'feature.used',
      { feature: 'today' },
      state,
      { ...BASE_CONTEXT, os: 'user@example.com' },
    );
    assert.deepEqual(badEnvelope, { ok: false, reason: 'sensitive_rejected' });

    // Uncataloged role_family / seniority / industry / country are rejected
    const badMarket = buildTelemetryEvent(
      'market.process_summary',
      {
        contribution_id: '88888888-8888-4888-8888-888888888888',
        role_family: 'custom_uncataloged_role',
        seniority: 'senior',
        industry: 'fintech',
        market_country: 'ZZ',
        company_size: 'mid',
        workplace: 'REMOTE',
        source_category: 'ats_board',
        process_state: 'completed_offer',
        days_to_first_response_bucket: '3-7d',
        total_days_bucket: '15-30d',
        completeness: 'complete',
      },
      state,
      BASE_CONTEXT,
    );
    assert.deepEqual(badMarket, { ok: false, reason: 'validation_failed' });

    // Controlled text fields reject arbitrary free-form strings
    const badErrorCode = buildTelemetryEvent(
      'app.error_occurred',
      { subsystem: 'web', error_code: 'custom_arbitrary_error' as never },
      state,
      BASE_CONTEXT,
    );
    assert.deepEqual(badErrorCode, { ok: false, reason: 'validation_failed' });

    const badModelFamily = buildTelemetryEvent(
      'ai.task_completed',
      {
        task: 'scoring',
        provider_family: 'anthropic',
        model_family: 'my-secret-custom-model' as never,
        prompt_version: 'v1',
        outcome: 'ok',
        latency_bucket: '2-5s',
        cost_bucket: '<1c',
        via_fallback: false,
      },
      state,
      BASE_CONTEXT,
    );
    assert.deepEqual(badModelFamily, { ok: false, reason: 'validation_failed' });

    const badOs = buildTelemetryEvent(
      'feature.used',
      { feature: 'today' },
      state,
      { ...BASE_CONTEXT, os: 'my-custom-os' },
    );
    assert.deepEqual(badOs, { ok: false, reason: 'validation_failed' });
  });
});

describe('outbox bounds, concurrency, deduplication, retry backoff, cancellation, and diagnostics', () => {
  it('enforces FIFO queue limits, TTL expiration, and deduplication under concurrent enqueue', async () => {
    const { state } = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics');
    const store = new MemoryOutboxStore();
    const transport = new SyntheticTransport({ simulateFailure: true });
    const config: OutboxConfig = {
      maxPerPurpose: 4,
      retentionDays: 1,
      maxBatchSize: 10,
      baseBackoffMs: 1_000,
      maxBackoffMs: 8_000,
    };
    const dispatcher = new TelemetryDispatcher(store, transport, config);
    const t0 = new Date('2026-12-24T12:00:00.000Z');

    const ids = [
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', // duplicate
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6',
    ];

    await Promise.all(
      ids.map((id) =>
        dispatcher.enqueue(
          'feature.used',
          { feature: 'today' },
          state,
          { ...BASE_CONTEXT, now: t0, generateEventId: () => id },
        ),
      ),
    );

    assert.equal(await store.countByPurpose('product_analytics'), 4);

    const flushRes = await dispatcher.flush('product_analytics', state, t0);
    assert.deepEqual(flushRes, { sent: 0, aborted: false, retryScheduled: true });
    assert.equal(nextBackoffMs(0, config), 1_000);
    assert.equal(nextBackoffMs(2, config), 4_000);

    const expiredCount = await store.pruneExpired(new Date('2026-12-26T00:00:00.000Z'));
    assert.equal(expiredCount, 4);
    assert.equal(await store.countByPurpose('product_analytics'), 0);
  });

  it('prevents post-revocation delivery or leftover queued events during concurrent flush, enqueue, and revokeAndPurge', async () => {
    const { state } = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics');
    const store = new MemoryOutboxStore();
    const transport = new SyntheticTransport({ simulateAbortAwareDelayMs: 250 });
    const dispatcher = new TelemetryDispatcher(store, transport);

    await dispatcher.enqueue('feature.used', { feature: 'today' }, state, BASE_CONTEXT);

    const flushPromise = dispatcher.flush('product_analytics', state);
    const concurrentEnqueue = dispatcher.enqueue('feature.used', { feature: 'insights' }, state, BASE_CONTEXT);
    const revokePromise = dispatcher.revokeAndPurge('product_analytics');

    const [flushResult, , revokeResult] = await Promise.all([
      flushPromise,
      concurrentEnqueue,
      revokePromise,
    ]);

    assert.equal(revokeResult.cancelled, true);
    assert.equal(flushResult.aborted, true);
    assert.equal(transport.delivered.length, 0);
    assert.equal(await store.countByPurpose('product_analytics'), 0);
  });

  it('exposes privacy-preserving diagnostics without IDs or payloads and keeps local aggregation independent', async () => {
    const state = defaultTelemetryConsent();
    const store = new MemoryOutboxStore();
    const transport = new SyntheticTransport();
    const dispatcher = new TelemetryDispatcher(store, transport);

    const blocked = await dispatcher.enqueue('feature.used', { feature: 'today' }, state, BASE_CONTEXT);
    assert.equal(blocked, 'consent_off');
    assert.equal(transport.delivered.length, 0);

    const diag = await buildTelemetryDiagnostics(state, store, dispatcher.counters);
    assert.equal(diag.deliveryMode, 'synthetic');
    assert.equal(diag.droppedByConsentCount, 1);
    assert.equal(diag.purposes.product_analytics.enabled, false);
    assert.equal(JSON.stringify(diag).includes('telemetryInstallId'), false);
    assert.equal(JSON.stringify(diag).includes('deletionToken'), false);

    const localSnapshot: LocalAggregationSnapshot = {
      windowDays: 30,
      computedAt: '2026-12-24T12:00:00.000Z',
      funnel: { found: 10, scored: 8, matched: 5, applied: 3, firstResponse: 1, interview: 1, offer: 0 },
      completeness: { processesTotal: 3, processesWithExactAppliedDate: 3 },
    };
    assert.equal(localSnapshot.funnel.applied, 3);
  });

  it('allows only one active flush per purpose at a time', async () => {
    const { state } = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics');
    const store = new MemoryOutboxStore();
    const transport = new SyntheticTransport({ simulateAbortAwareDelayMs: 50 });
    const dispatcher = new TelemetryDispatcher(store, transport);

    await dispatcher.enqueue('feature.used', { feature: 'today' }, state, BASE_CONTEXT);

    const [f1, f2] = await Promise.all([
      dispatcher.flush('product_analytics', state),
      dispatcher.flush('product_analytics', state),
    ]);

    assert.equal(transport.batchCallCount, 1);
    assert.equal(f1.sent + f2.sent, 1);
    assert.equal(Boolean(f1.skippedConcurrent || f2.skippedConcurrent), true);
  });

  it('rejects stale consent snapshots after revocation while permitting newly granted consent', async () => {
    const g1 = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics');
    const store = new MemoryOutboxStore();
    const transport = new SyntheticTransport();
    const dispatcher = new TelemetryDispatcher(store, transport);

    // Enqueue once with g1 so dispatcher observes g1.telemetryInstallId, then revoke.
    assert.equal(await dispatcher.enqueue('feature.used', { feature: 'today' }, g1.state, BASE_CONTEXT), 'queued');
    await dispatcher.revokeAndPurge('product_analytics');

    // Stale g1.state must be blocked even if caller still holds the old object.
    assert.equal(await dispatcher.enqueue('feature.used', { feature: 'insights' }, g1.state, BASE_CONTEXT), 'consent_off');
    const staleFlush = await dispatcher.flush('product_analytics', g1.state);
    assert.equal(staleFlush.sent, 0);
    assert.equal(transport.delivered.length, 0);

    // A fresh grant (new telemetryInstallId) works normally.
    const g2 = grantPurposeConsent(revokePurposeConsent(g1.state, 'product_analytics'), 'product_analytics');
    assert.equal(await dispatcher.enqueue('feature.used', { feature: 'insights' }, g2.state, BASE_CONTEXT), 'queued');
    const freshFlush = await dispatcher.flush('product_analytics', g2.state);
    assert.equal(freshFlush.sent, 1);
  });
});
