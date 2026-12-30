/** @jsxImportSource hono/jsx */
import { t } from '../../i18n/t';
import {
  isPurposeEnabled,
  shouldShowTelemetryPrompt,
  TELEMETRY_PURPOSES,
  type TelemetryConsentState,
  type TelemetryPurpose,
} from '../../telemetry/consent';
import { isExternalTelemetryDeliveryActive } from '../../telemetry/runtime';

const PURPOSE_KEYS: Record<TelemetryPurpose, { label: string; desc: string; sample: string }> = {
  product_analytics: {
    label: 'telemetry.consent.product.label',
    desc: 'telemetry.consent.product.desc',
    sample: '{"event_name":"search.completed","envelope":{"schema_version":1,"purpose":"product_analytics","os":"darwin","arch":"arm64","locale":"en"},"properties":{"trigger":"manual","outcome":"jobs","sources_bucket":"1-5"}}',
  },
  quality_feedback: {
    label: 'telemetry.consent.quality.label',
    desc: 'telemetry.consent.quality.desc',
    sample: '{"event_name":"quality.feedback_submitted","envelope":{"schema_version":1,"purpose":"quality_feedback","locale":"en"},"properties":{"artifact_type":"cover_letter","rating":5,"reason_code":"accurate_grounded"}}',
  },
  market_research: {
    label: 'telemetry.consent.market.label',
    desc: 'telemetry.consent.market.desc',
    sample: '{"event_name":"market.process_summary","envelope":{"schema_version":1,"purpose":"market_research"},"properties":{"role_family":"engineering","seniority":"senior","process_state":"completed_offer","days_to_first_response_bucket":"3-7d"}}',
  },
};

export interface TelemetryConsentCardProps {
  consent: TelemetryConsentState;
  returnTo?: string;
  externalDeliveryActive?: boolean;
}

/**
 * Accessible, 5-language consent control card for Settings -> General (ADR 1075).
 * All three purposes default to OFF, can be revoked independently, and preserve
 * deletion capabilities after revocation.
 */
export function TelemetryConsentCard({
  consent,
  returnTo = '/settings?tab=general#privacy',
  externalDeliveryActive = isExternalTelemetryDeliveryActive(),
}: TelemetryConsentCardProps) {
  return (
    <div id="privacy" class="space-y-4">
      <p class="text-sm text-ink-muted">{t('telemetry.consent.intro')}</p>
      <p class="rounded-lg border border-rule bg-surface-muted/40 px-3 py-2 text-meta text-ink-muted">
        {t('telemetry.consent.modeNotice')}
      </p>

      <div class="space-y-3">
        {TELEMETRY_PURPOSES.map((purpose) => {
          const enabled = isPurposeEnabled(consent, purpose);
          const hasPendingDeletion =
            consent.deletionCapabilities[purpose]?.status === 'pending_deletion' ||
            consent.pendingDeletions.some((p) => p.purpose === purpose && p.status === 'pending_deletion');
          const keys = PURPOSE_KEYS[purpose];

          return (
            <div key={purpose} class="rounded-xl border border-rule bg-surface p-4 space-y-2">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex items-center gap-2">
                    <span class="font-medium text-ink">{t(keys.label as never)}</span>
                    <span
                      class={`inline-flex items-center rounded-full px-2 py-0.5 text-meta font-medium ${
                        enabled
                          ? 'bg-accent/15 text-accent'
                          : 'bg-surface-muted text-ink-muted'
                      }`}
                    >
                      {t(enabled ? 'telemetry.consent.on' : 'telemetry.consent.off')}
                    </span>
                  </div>
                  <p class="text-meta text-ink-muted">{t(keys.desc as never)}</p>
                </div>

                <div class="flex flex-wrap items-center gap-2 shrink-0">
                  {!enabled ? (
                    externalDeliveryActive ? (
                      <form method="post" action="/settings/telemetry/grant">
                        <input type="hidden" name="purpose" value={purpose} />
                        <input type="hidden" name="returnTo" value={returnTo} />
                        <button
                          type="submit"
                          class="rounded-lg border border-rule bg-surface px-3 py-1.5 text-meta font-medium text-ink hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {t('telemetry.consent.enable')}
                        </button>
                      </form>
                    ) : null
                  ) : (
                    <form method="post" action="/settings/telemetry/revoke">
                      <input type="hidden" name="purpose" value={purpose} />
                      <input type="hidden" name="returnTo" value={returnTo} />
                      <button
                        type="submit"
                        class="rounded-lg border border-rule bg-surface px-3 py-1.5 text-meta font-medium text-ink hover:border-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {t('telemetry.consent.revoke')}
                      </button>
                    </form>
                  )}

                  {(enabled || hasPendingDeletion) && (
                    <form method="post" action="/settings/telemetry/delete">
                      <input type="hidden" name="purpose" value={purpose} />
                      <input type="hidden" name="returnTo" value={returnTo} />
                      <button
                        type="submit"
                        class="rounded-lg border border-rule bg-surface-muted px-3 py-1.5 text-meta font-medium text-ink hover:border-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {t('telemetry.consent.delete')}
                      </button>
                    </form>
                  )}
                </div>
              </div>

              {hasPendingDeletion && !enabled && (
                <p class="text-meta text-ink-muted">{t('telemetry.consent.pendingDelete')}</p>
              )}

              <details class="text-meta text-ink-muted">
                <summary class="cursor-pointer select-none hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded">
                  {t('telemetry.consent.preview')}
                </summary>
                <pre class="mt-2 overflow-x-auto rounded-lg bg-surface-muted p-2.5 text-meta leading-relaxed text-ink" dir="ltr">
                  {keys.sample}
                </pre>
              </details>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Clear, non-blocking one-time consent prompt shown before onboarding measurement
 * (and once for existing installs upgrading from earlier versions).
 * Never preselects consent, never registers tracking IDs before affirmative choice,
 * and allows full app usage under both choices.
 */
export function FirstLaunchConsentPrompt({
  consent,
  returnTo = '/welcome?step=profile',
  externalDeliveryActive = isExternalTelemetryDeliveryActive(),
}: {
  consent: TelemetryConsentState;
  returnTo?: string;
  externalDeliveryActive?: boolean;
}) {
  if (!shouldShowTelemetryPrompt(consent, { externalDeliveryActive })) return null;
  return (
    <section
      aria-labelledby="telemetry-first-launch-title"
      class="mt-6 rounded-xl border border-rule bg-surface p-5 shadow-sm space-y-3"
    >
      <div class="space-y-1.5">
        <h2 id="telemetry-first-launch-title" class="text-section text-ink">
          {t('telemetry.prompt.title')}
        </h2>
        <p class="text-sm text-ink-muted leading-relaxed">{t('telemetry.prompt.body')}</p>
        <p class="text-meta text-ink-muted">{t('telemetry.consent.modeNotice')}</p>
      </div>

      <div class="flex flex-wrap items-center gap-3 pt-1">
        <form method="post" action="/settings/telemetry/grant">
          <input type="hidden" name="purpose" value="product_analytics" />
          <input type="hidden" name="returnTo" value={returnTo} />
          <button
            type="submit"
            class="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
          >
            {t('telemetry.prompt.share')}
          </button>
        </form>

        <form method="post" action="/settings/telemetry/decline">
          <input type="hidden" name="returnTo" value={returnTo} />
          <button
            type="submit"
            class="rounded-lg border border-rule bg-surface-muted px-4 py-2 text-sm font-medium text-ink hover:border-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
          >
            {t('telemetry.prompt.decline')}
          </button>
        </form>
      </div>

      <p class="text-meta text-ink-muted">{t('telemetry.prompt.settingsHint')}</p>
    </section>
  );
}

/**
 * Non-blocking optional consent disclosure shown on the first welcome screen
 * so users can choose before measured onboarding steps without any friction.
 */
export function PreOnboardingConsentDisclosure({
  consent,
  externalDeliveryActive = isExternalTelemetryDeliveryActive(),
}: {
  consent: TelemetryConsentState;
  externalDeliveryActive?: boolean;
}) {
  if (shouldShowTelemetryPrompt(consent, { externalDeliveryActive })) {
    return (
      <FirstLaunchConsentPrompt
        consent={consent}
        returnTo="/welcome?step=profile"
        externalDeliveryActive={externalDeliveryActive}
      />
    );
  }
  return (
    <details class="mt-6 rounded-xl border border-rule bg-surface-muted/30 p-4 text-sm">
      <summary class="cursor-pointer font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded">
        {t('telemetry.consent.title')}
      </summary>
      <div class="mt-3">
        <TelemetryConsentCard
          consent={consent}
          returnTo="/welcome?step=profile"
          externalDeliveryActive={externalDeliveryActive}
        />
      </div>
    </details>
  );
}
