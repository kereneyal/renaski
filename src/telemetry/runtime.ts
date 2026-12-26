import { APP_VERSION } from '../app-version';
import { currentLocale } from '../i18n/locale';
import { getTelemetryConsent, setTelemetryConsent } from '../settings';
import { logger } from '../logger';
import {
  grantPurposeConsent,
  isPurposeEnabled,
  markDeletionConfirmed,
  revokePurposeConsent,
  type TelemetryConsentState,
  type TelemetryPurpose,
} from './consent';
import { deleteDeletionToken, getDeletionToken, saveDeletionToken } from './deletion-store';
import {
  PrismaOutboxStore,
  SyntheticTransport,
  TelemetryDispatcher,
  type OutboxStore,
} from './outbox';
import type { InstallCohort, TelemetryContext, TelemetryEventName } from './registry';
import type { buildTelemetryEvent } from './registry';

/**
 * Shared Phase 2A telemetry runtime (ADR 1075).
 *
 * - Real external network transport remains DISABLED (`SyntheticTransport` only).
 * - Revalidates `getTelemetryConsent()` before enqueue and before flush.
 * - Persists deletion capability tokens in the system secret store (`deletion-store.ts`).
 * - Never throws or blocks normal application workflows.
 */

const outboxStore: OutboxStore = new PrismaOutboxStore();
const syntheticTransport = new SyntheticTransport();
const dispatcher = new TelemetryDispatcher(outboxStore, syntheticTransport);

function normalizeOs(platform: string): TelemetryContext['os'] {
  if (platform === 'darwin' || platform === 'win32' || platform === 'linux' || platform === 'freebsd' || platform === 'openbsd') {
    return platform;
  }
  return 'other';
}

function normalizeArch(arch: string): TelemetryContext['arch'] {
  if (arch === 'arm64' || arch === 'x64' || arch === 'ia32' || arch === 'arm') {
    return arch;
  }
  return 'other';
}

function normalizeLocale(loc: string): TelemetryContext['locale'] {
  if (loc === 'en' || loc === 'he' || loc === 'es' || loc === 'fr' || loc === 'uk') {
    return loc;
  }
  return 'en';
}

function buildTelemetryContext(overrides: Partial<TelemetryContext> = {}): TelemetryContext {
  return {
    appVersion: APP_VERSION,
    installKind: 'desktop',
    os: normalizeOs(process.platform),
    arch: normalizeArch(process.arch),
    locale: normalizeLocale(currentLocale()),
    hasAiConfigured: false,
    installCohort: 'existing_install',
    ...overrides,
  };
}

/**
 * Emits a telemetry event if and only if the matching purpose consent is currently ON.
 * Never throws; never creates tracking IDs when consent is OFF.
 */
export async function emitTelemetry<N extends TelemetryEventName>(
  eventName: N,
  properties: Parameters<typeof buildTelemetryEvent<N>>[1],
  contextOverrides: Partial<TelemetryContext> = {},
): Promise<'queued' | 'duplicate' | 'consent_off' | 'rejected' | 'error'> {
  try {
    const consent = await getTelemetryConsent();
    const ctx = buildTelemetryContext(contextOverrides);
    return await dispatcher.enqueue(eventName, properties, consent, ctx);
  } catch (err) {
    logger.debug({ err, eventName }, 'telemetry: emit skipped');
    return 'error';
  }
}

/**
 * Revalidates live consent from Postgres before flushing the synthetic outbox.
 */
export async function flushTelemetry(purpose: TelemetryPurpose): Promise<{ sent: number; aborted: boolean }> {
  const consent = await getTelemetryConsent();
  if (!isPurposeEnabled(consent, purpose)) {
    return { sent: 0, aborted: false };
  }
  const res = await dispatcher.flush(purpose, consent);
  return { sent: res.sent, aborted: res.aborted };
}

/** Grants consent for `purpose`, persisting the high-entropy deletion token in the secret store. */
export async function grantTelemetryPurpose(purpose: TelemetryPurpose): Promise<TelemetryConsentState> {
  const current = await getTelemetryConsent();
  const { state, telemetryInstallId, deletionToken } = grantPurposeConsent(current, purpose);
  await saveDeletionToken(telemetryInstallId, deletionToken);
  await setTelemetryConsent(state);
  return state;
}

/**
 * Immediately revokes `purpose`, aborts in-flight delivery, purges queued outbox rows,
 * and preserves the deletion capability token in the secret store for later deletion.
 */
export async function revokeTelemetryPurpose(purpose: TelemetryPurpose): Promise<TelemetryConsentState> {
  const current = await getTelemetryConsent();
  const activeId = current.purposes[purpose].telemetryInstallId ?? undefined;
  const next = revokePurposeConsent(current, purpose);
  await setTelemetryConsent(next);
  await dispatcher.revokeAndPurge(purpose, activeId);
  return next;
}

/** Requests deletion for a previously granted/revoked purpose using the stored capability token. */
export async function requestTelemetryPurposeDeletion(
  purpose: TelemetryPurpose,
  telemetryInstallId?: string,
): Promise<{ acknowledged: boolean }> {
  const consent = await getTelemetryConsent();
  const cap = telemetryInstallId
    ? (consent.deletionCapabilities[purpose]?.telemetryInstallId === telemetryInstallId
        ? consent.deletionCapabilities[purpose]
        : consent.pendingDeletions.find((p) => p.purpose === purpose && p.telemetryInstallId === telemetryInstallId))
    : consent.deletionCapabilities[purpose] ?? consent.pendingDeletions.find((p) => p.purpose === purpose);

  if (!cap) return { acknowledged: false };
  const token = await getDeletionToken(cap.telemetryInstallId);
  if (!token) return { acknowledged: false };

  const res = await dispatcher.requestDeletion(purpose, consent, token);
  if (res.acknowledged) {
    const updated = markDeletionConfirmed(consent, purpose, res.deletionRequestId);
    await setTelemetryConsent(updated);
    await deleteDeletionToken(cap.telemetryInstallId);
  }
  return { acknowledged: res.acknowledged };
}

/** Exposes synthetic transport deliveries for tests and local payload preview. */
export function telemetryRuntimeDiagnostics() {
  return {
    deliveryMode: syntheticTransport.mode,
    deliveredCount: syntheticTransport.delivered.length,
    delivered: syntheticTransport.delivered,
    outboxStore,
    dispatcher,
  };
}

export function resolveInstallCohort(setupCompletedAt: Date | null, currentStep: string): InstallCohort {
  if (setupCompletedAt) return 'existing_install';
  if (currentStep !== 'profile') return 'resumed_onboarding';
  return 'first_use';
}
