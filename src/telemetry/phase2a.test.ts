import * as React from 'hono/jsx';
(globalThis as unknown as { React: typeof React }).React = React;
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PSEUDO_LOCALE, withLocale } from '../i18n/locale';
import { hardcodedText } from '../i18n/pseudo';
import { defaultTelemetryConsent, declineTelemetryPrompt, grantPurposeConsent, hasLiveTransportConsent, shouldShowTelemetryPrompt } from './consent';
import { buildTelemetryEvent, type TelemetryContext } from './registry';
import { TelemetryConsentCard, PreOnboardingConsentDisclosure, FirstLaunchConsentPrompt } from '../web/pages/telemetry-consent-card';
import { FeedbackWidget } from '../web/pages/feedback-widget';
import { emitFetchTelemetry, emitAiTaskTelemetry } from './hooks';
import { telemetryRuntimeDiagnostics } from './runtime';

const CTX: TelemetryContext = {
  appVersion: '2.63.12',
  installKind: 'desktop',
  os: 'darwin',
  arch: 'arm64',
  locale: 'en',
  hasAiConfigured: false,
  installCohort: 'first_use',
  now: new Date('2026-12-25T08:00:00.000Z'),
};

describe('Phase 2A event contracts, pseudo-locale, and RTL UI', () => {
  it('validates new onboarding validation/error events and ai.task_completed via_fallback', () => {
    let state = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics').state;
    state = grantPurposeConsent(state, 'quality_feedback').state;

    const vErr = buildTelemetryEvent(
      'onboarding.validation_failed',
      { step: 'profile', field_group: 'roles' },
      state,
      CTX,
    );
    assert.equal(vErr.ok, true);

    const recErr = buildTelemetryEvent(
      'onboarding.recoverable_error',
      { step: 'sources', error_code: 'fetch_timeout' },
      state,
      CTX,
    );
    assert.equal(recErr.ok, true);

    const aiEv = buildTelemetryEvent(
      'ai.task_completed',
      {
        task: 'letters',
        provider_family: 'anthropic',
        model_family: 'claude-sonnet',
        prompt_version: 'v1',
        outcome: 'ok',
        latency_bucket: '5-15s',
        cost_bucket: '1-5c',
        via_fallback: true,
      },
      state,
      CTX,
    );
    assert.equal(aiEv.ok, true);
  });

  it('renders TelemetryConsentCard and FeedbackWidget with zero hardcoded English in PSEUDO_LOCALE and valid Hebrew', () => {
    const consent = defaultTelemetryConsent();

    withLocale(PSEUDO_LOCALE, () => {
      const consentHtml = String(TelemetryConsentCard({ consent }));
      const preHtml = String(PreOnboardingConsentDisclosure({ consent }));
      const fbHtml = String(FeedbackWidget({ artifactType: 'cover_letter', returnTo: '/jobs/1' }));
      const fbCollapsed = String(FeedbackWidget({ artifactType: 'story', returnTo: '/interviews/1/stories', promptAllowed: false }));
      assert.deepEqual(hardcodedText(consentHtml), []);
      assert.deepEqual(hardcodedText(preHtml), []);
      assert.deepEqual(hardcodedText(fbHtml), []);
      assert.deepEqual(hardcodedText(fbCollapsed), []);
    });

    withLocale('he', () => {
      const heConsent = String(TelemetryConsentCard({ consent }));
      const heFb = String(FeedbackWidget({ artifactType: 'tailoring', returnTo: '/jobs/1/tailoring' }));
      assert.equal(heConsent.includes('כברירת מחדל הכול נשאר במחשב שלך'), true);
      assert.equal(heFb.includes('האם זה עזר לך?'), true);
    });
  });

  it('renders FirstLaunchConsentPrompt in all 5 languages + RTL and never re-prompts after decline', () => {
    const initial = defaultTelemetryConsent();
    assert.equal(shouldShowTelemetryPrompt(initial), true);

    for (const loc of ['en', 'he', 'es', 'fr', 'uk'] as const) {
      const html = withLocale(loc, () =>
        String(
          FirstLaunchConsentPrompt({
            consent: initial,
            returnTo: '/welcome?step=profile',
            externalDeliveryActive: true,
          }) ?? '',
        ),
      );
      assert.ok(html.includes('/settings/telemetry/grant'));
      assert.ok(html.includes('/settings/telemetry/decline'));
      assert.ok(html.length > 100);
      if (loc === 'he') {
        assert.ok(html.includes('עזרו לנו לשפר את Renaski'));
      }
    }

    const declined = declineTelemetryPrompt(initial);
    assert.equal(shouldShowTelemetryPrompt(declined), false);
    assert.equal(declined.purposes.product_analytics.enabled, false);
    assert.equal(declined.purposes.product_analytics.telemetryInstallId, null);
    assert.equal(
      String(FirstLaunchConsentPrompt({ consent: declined, returnTo: '/', externalDeliveryActive: true }) ?? ''),
      '',
    );
  });

  it('hides external sharing prompts under SyntheticTransport and blocks preview grants from authorizing live transport', () => {
    const initial = defaultTelemetryConsent();
    // Default runtime uses SyntheticTransport -> externalDeliveryActive is false.
    assert.equal(String(FirstLaunchConsentPrompt({ consent: initial, returnTo: '/' }) ?? ''), '');
    const settingsHtml = withLocale('en', () => String(TelemetryConsentCard({ consent: initial })));
    assert.equal(settingsHtml.includes('/settings/telemetry/grant'), false);

    // Defense-in-depth: a grant recorded without liveTransport=true never authorizes live Gateway transport.
    const previewGrant = grantPurposeConsent(initial, 'product_analytics');
    assert.equal(hasLiveTransportConsent(previewGrant.state, 'product_analytics'), false);

    const liveGrant = grantPurposeConsent(initial, 'product_analytics', new Date(), undefined, undefined, {
      liveTransport: true,
    });
    assert.equal(hasLiveTransportConsent(liveGrant.state, 'product_analytics'), true);
  });

  it('hooks never emit external events when consent is OFF and scheduled cron ticks are excluded', async () => {
    const before = telemetryRuntimeDiagnostics().deliveredCount;
    await emitFetchTelemetry({
      manual: false,
      sources: 5,
      sourcesFailed: 0,
      matched: 3,
      durationMs: 1200,
      bySource: [{ name: 'Acme', status: 'ok', count: 3, ms: 200 }],
    });
    await emitAiTaskTelemetry({
      feature: 'engine-test',
      engine: 'anthropic_api',
      model: 'claude-sonnet-4-6',
      outcome: 'ok',
      durationMs: 2500,
      billing: 'billed',
      costMicroUsd: 15000,
      viaFallback: false,
    });
    const state = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics').state;
    const errEv = buildTelemetryEvent(
      'app.error_occurred',
      { subsystem: 'web', error_code: 'route_500' },
      state,
      CTX,
    );
    assert.equal(errEv.ok, true);

    // Non-AI search storing 12 jobs out of 594 fetched must still report outcome: 'jobs'
    const storedEv = buildTelemetryEvent(
      'search.completed',
      {
        trigger: 'onboarding',
        outcome: 'jobs',
        sources_bucket: '1-5',
        failed_sources_bucket: '0',
        relevant_bucket: '6-15',
        duration_bucket: '15-45s',
      },
      state,
      CTX,
    );
    assert.equal(storedEv.ok, true);

    // ADR 1079: read, stored and AI-matched are kept apart; a search whose scoring did not run carries no
    // matched count, so stored unscored jobs never read as AI-confirmed matches.
    const unscoredEv = buildTelemetryEvent(
      'search.completed',
      {
        trigger: 'onboarding',
        outcome: 'jobs',
        sources_bucket: '1-5',
        failed_sources_bucket: '0',
        relevant_bucket: '6-15',
        duration_bucket: '15-45s',
        read_bucket: '201-1000',
        stored_bucket: '6-15',
        scoring: 'not_run',
      },
      state,
      CTX,
    );
    assert.equal(unscoredEv.ok, true);
    const scoredEv = buildTelemetryEvent(
      'search.completed',
      {
        trigger: 'manual',
        outcome: 'jobs',
        sources_bucket: '1-5',
        failed_sources_bucket: '0',
        relevant_bucket: '6-15',
        duration_bucket: '15-45s',
        read_bucket: '51-200',
        stored_bucket: '6-15',
        matched_bucket: '1-5',
        scoring: 'ran',
      },
      state,
      CTX,
    );
    assert.equal(scoredEv.ok, true);
    const badBucket = buildTelemetryEvent(
      'search.completed',
      { trigger: 'manual', outcome: 'jobs', sources_bucket: '1-5', failed_sources_bucket: '0', relevant_bucket: '6-15', duration_bucket: '15-45s', read_bucket: '594' as never },
      state,
      CTX,
    );
    assert.equal(badBucket.ok, false);
    assert.equal(telemetryRuntimeDiagnostics().deliveredCount, before);
  });
});
