import {
  isPurposeEnabled,
  TELEMETRY_PURPOSES,
  type TelemetryConsentState,
  type TelemetryPurpose,
} from './consent';
import type { DispatcherCounters, OutboxStore } from './outbox';

/**
 * Privacy-preserving local diagnostics & local personal-analytics aggregation
 * interfaces (ADR 1075).
 *
 * Diagnostics never expose `telemetryInstallId`, `deletionToken`, or raw payloads.
 * Personal analytics snapshots are 100% independent of external consent.
 */

export interface PurposeDiagnostics {
  enabled: boolean;
  hasPendingDeletion: boolean;
  queuedCount: number;
}

export interface TelemetryDiagnostics {
  deliveryMode: 'synthetic';
  purposes: Record<TelemetryPurpose, PurposeDiagnostics>;
  droppedByConsentCount: number;
  droppedByValidationCount: number;
  lastFlushAt: string | null;
}

export async function buildTelemetryDiagnostics(
  consentState: TelemetryConsentState,
  store: OutboxStore,
  counters: DispatcherCounters,
): Promise<TelemetryDiagnostics> {
  const entries = await Promise.all(
    TELEMETRY_PURPOSES.map(async (purpose) => {
      const queuedCount = await store.countByPurpose(purpose);
      const cap = consentState.deletionCapabilities[purpose];
      const hasPending =
        cap?.status === 'pending_deletion' ||
        consentState.pendingDeletions.some(
          (p) => p.purpose === purpose && p.status === 'pending_deletion',
        );
      return [
        purpose,
        {
          enabled: isPurposeEnabled(consentState, purpose),
          hasPendingDeletion: hasPending,
          queuedCount,
        },
      ] as const;
    }),
  );

  return {
    deliveryMode: 'synthetic',
    purposes: Object.fromEntries(entries) as Record<TelemetryPurpose, PurposeDiagnostics>,
    droppedByConsentCount: counters.droppedByConsentCount,
    droppedByValidationCount: counters.droppedByValidationCount,
    lastFlushAt: counters.lastFlushAt ? counters.lastFlushAt.toISOString() : null,
  };
}

/**
 * Local-only personal intelligence aggregation contract.
 * Works offline, without AI, and regardless of external telemetry consent.
 */
export interface LocalAggregationSnapshot {
  windowDays: 30 | 90 | 365;
  computedAt: string;
  funnel: {
    found: number;
    scored: number;
    matched: number;
    applied: number;
    firstResponse: number;
    interview: number;
    offer: number;
  };
  completeness: {
    processesTotal: number;
    processesWithExactAppliedDate: number;
  };
}
