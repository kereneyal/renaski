import { AI_PROVIDER_LABELS, type AiProviderId } from '../ai-engine';
import type { EngineSetback } from '../ai-attempts';
import type { EngineConfigState, EngineHealth, EngineHealthStatus, ProviderLinkKind } from '../ai-provider-health';
import { t } from '../i18n/t';

/*
 * An engine's health in words (ai-provider-health.ts): its label, why, and
 * the sentences a run says when another engine stood in or every one failed.
 * Pure. Engine names are the product's own; no provider's sentence is ever
 * quoted.
 */

export function healthLabel(status: EngineHealthStatus): string {
  return t(`engineHealth.status.${status}`);
}

function configLabel(config: Exclude<EngineConfigState, 'enabled'>): string {
  return t(`engineHealth.config.${config}`);
}

/** The one sentence under a status the person may have to act on; null when there is nothing to say. */
export function healthReason(status: EngineHealthStatus): string | null {
  return status === 'available' || status === 'unknown' ? null : t(`engineHealth.reason.${status}`);
}

export function linkLabel(kind: ProviderLinkKind): string {
  return t(`engineHealth.link.${kind}`);
}

/** The card's status word: what the setup lacks first, then what the calls said. */
export function cardStatus(health: EngineHealth): { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' } {
  if (health.config !== 'enabled') return { label: configLabel(health.config), tone: health.config === 'config_required' ? 'warn' : 'neutral' };
  return { label: healthLabel(health.status), tone: STATUS_TONE[health.status] };
}

const STATUS_TONE: Readonly<Record<EngineHealthStatus, 'ok' | 'warn' | 'danger' | 'neutral'>> = {
  available: 'ok',
  unknown: 'neutral',
  no_credits: 'danger',
  quota_exceeded: 'warn',
  rate_limited: 'warn',
  auth_failed: 'danger',
  unavailable: 'warn',
  unsupported: 'warn',
};

const why = (status: EngineHealthStatus): string => t(`engineHealth.short.${status}`);

/** "Anthropic API: out of credits. Codex CLI finished the work instead, so you can carry on." One sentence per engine that stood aside. */
export function fallbackNotice(setbacks: readonly EngineSetback[], servedBy: AiProviderId): string {
  return setbacks
    .map((s) => t('engineNotice.fallback', { failed: AI_PROVIDER_LABELS[s.engine], why: why(s.status), served: AI_PROVIDER_LABELS[servedBy] }))
    .join(' ');
}

/** "Anthropic API: out of credits", one line per engine a failed run tried. */
export function failureLines(setbacks: readonly EngineSetback[]): string[] {
  return setbacks.map((s) => t('engineNotice.failedLine', { engine: AI_PROVIDER_LABELS[s.engine], why: why(s.status) }));
}
