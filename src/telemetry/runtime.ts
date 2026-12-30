import { APP_VERSION } from '../app-version';
import { aiEngineOrder, parseAiEngineConfig } from '../ai-engine';
import { currentLocale } from '../i18n/locale';
import { getSettings, getTelemetryConsent, setTelemetryConsent } from '../settings';
import { logger } from '../logger';
import {
  declineTelemetryPrompt,
  grantPurposeConsent,
  isPurposeEnabled,
  markDeletionConfirmed,
  recordDeletionTrackingId,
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
  type TelemetryTransport,
} from './outbox';
import type { InstallCohort, TelemetryContext, TelemetryEventName } from './registry';
import type { buildTelemetryEvent } from './registry';

/**
 * Shared Phase 2A/2B telemetry runtime (ADR 1075).
 *
 * - Real external network transport remains DISABLED by default (`LIVE_GATEWAY_ENABLED = false`).
 * - Revalidates `getTelemetryConsent()` before enqueue and before flush.
 * - Persists deletion capability tokens in the system secret store (`deletion-store.ts`).
 * - Never throws or blocks normal application workflows.
 */

const LIVE_GATEWAY_ENABLED = false;

const outboxStore: OutboxStore = new PrismaOutboxStore();
const syntheticTransport = new SyntheticTransport();
let activeTransport: TelemetryTransport = syntheticTransport;
let dispatcher = new TelemetryDispatcher(outboxStore, activeTransport);

/**
 * Returns true only when external network delivery (`GatewayHttpTransport`) is wired.
 * While `SyntheticTransport` is active, external sharing prompts and grants stay inactive
 * so a preview-mode click never pre-authorizes future live uploads.
 */
export function isExternalTelemetryDeliveryActive(): boolean {
  return LIVE_GATEWAY_ENABLED || activeTransport.mode === 'gateway';
}

/** Test-only seam for isolated E2E verification of `GatewayHttpTransport` through the real runtime. */
export function configureTelemetryTransportForTest(transport?: TelemetryTransport): void {
  activeTransport = transport ?? syntheticTransport;
  dispatcher = new TelemetryDispatcher(outboxStore, activeTransport);
}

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

export type TelemetryAiMode = 'none' | 'local' | 'cloud' | 'cli';

/** Resolves coarse AI mode without exposing model names, credentials, or secrets. */
export async function resolveTelemetryAiContext(): Promise<{
  aiMode: TelemetryAiMode;
  hasAiConfigured: boolean;
}> {
  try {
    const settings = await getSettings();
    const cfg = parseAiEngineConfig(settings.aiEngine);
    const order = aiEngineOrder(cfg, null);
    const primary = order[0];
    if (!primary) return { aiMode: 'none', hasAiConfigured: false };
    if (primary === 'local_api') return { aiMode: 'local', hasAiConfigured: true };
    if (primary === 'anthropic_api' || primary === 'openai_api') {
      return { aiMode: 'cloud', hasAiConfigured: true };
    }
    return { aiMode: 'cli', hasAiConfigured: true };
  } catch {
    return { aiMode: 'none', hasAiConfigured: false };
  }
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
    const aiCtx =
      contextOverrides.hasAiConfigured === undefined
        ? await resolveTelemetryAiContext()
        : null;
    const ctx = buildTelemetryContext({
      ...(aiCtx ? { hasAiConfigured: aiCtx.hasAiConfigured } : {}),
      ...contextOverrides,
    });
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

let lastConsentChangeMs = 0;

export function getLastConsentChangeMs(): number {
  return lastConsentChangeMs;
}

/** Grants consent for `purpose`, persisting the high-entropy deletion token in the secret store. */
export async function grantTelemetryPurpose(purpose: TelemetryPurpose): Promise<TelemetryConsentState> {
  const liveTransport = isExternalTelemetryDeliveryActive();
  if (liveTransport) {
    await outboxStore.purgePurpose(purpose);
  }
  const current = await getTelemetryConsent();
  const { state, telemetryInstallId, deletionToken } = grantPurposeConsent(
    current,
    purpose,
    new Date(),
    undefined,
    undefined,
    { liveTransport },
  );
  await saveDeletionToken(telemetryInstallId, deletionToken);
  await setTelemetryConsent(state);
  lastConsentChangeMs = Date.now();
  return state;
}

/** Records a one-time "Continue without sharing" choice with zero tracking IDs created. */
export async function declineTelemetryPromptChoice(): Promise<TelemetryConsentState> {
  const current = await getTelemetryConsent();
  const next = declineTelemetryPrompt(current);
  await setTelemetryConsent(next);
  lastConsentChangeMs = Date.now();
  return next;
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
  lastConsentChangeMs = Date.now();
  await dispatcher.revokeAndPurge(purpose, activeId);
  return next;
}

/** Requests deletion for a previously granted/revoked purpose using the stored capability token. */
export async function requestTelemetryPurposeDeletion(
  purpose: TelemetryPurpose,
  telemetryInstallId?: string,
): Promise<{ acknowledged: boolean; status?: 'pending' | 'completed' | 'failed'; trackingId?: string }> {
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
  if (res.acknowledged && res.status === 'completed') {
    const updated = markDeletionConfirmed(consent, purpose, res.deletionRequestId);
    await setTelemetryConsent(updated);
    await deleteDeletionToken(cap.telemetryInstallId);
  } else if (res.acknowledged && res.status === 'pending' && res.trackingId) {
    const updated = recordDeletionTrackingId(consent, purpose, res.trackingId, res.deletionRequestId);
    await setTelemetryConsent(updated);
  }
  return { acknowledged: res.acknowledged, status: res.status, trackingId: res.trackingId };
}

/** Polls a queued deletion job and marks deletion confirmed ONLY on completion evidence. */
export async function pollTelemetryPurposeDeletion(
  purpose: TelemetryPurpose,
  telemetryInstallId?: string,
): Promise<{ status: 'pending' | 'completed' | 'failed' | 'no_capability' | 'unsupported'; mixpanelStatus?: string }> {
  const consent = await getTelemetryConsent();
  const cap = telemetryInstallId
    ? (consent.deletionCapabilities[purpose]?.telemetryInstallId === telemetryInstallId
        ? consent.deletionCapabilities[purpose]
        : consent.pendingDeletions.find((p) => p.purpose === purpose && p.telemetryInstallId === telemetryInstallId))
    : consent.deletionCapabilities[purpose] ?? consent.pendingDeletions.find((p) => p.purpose === purpose);

  if (!cap || !cap.trackingId) return { status: 'no_capability' };
  const token = await getDeletionToken(cap.telemetryInstallId);
  if (!token) return { status: 'no_capability' };

  const res = await dispatcher.checkDeletionStatus(purpose, consent, token);
  if (res.status === 'completed') {
    const updated = markDeletionConfirmed(consent, purpose, cap.deletionRequestId ?? undefined);
    await setTelemetryConsent(updated);
    await deleteDeletionToken(cap.telemetryInstallId);
  }
  return res;
}

/** Exposes synthetic transport deliveries for tests and local payload preview. */
export function telemetryRuntimeDiagnostics() {
  return {
    deliveryMode: activeTransport.mode,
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
