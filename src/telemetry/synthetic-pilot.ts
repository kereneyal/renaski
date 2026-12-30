import { defaultTelemetryConsent, grantPurposeConsent, revokePurposeConsent } from './consent';
import { sha256HexWeb } from './gateway-contract';
import { GatewayHttpTransport } from './gateway-transport';
import { MemoryOutboxStore, TelemetryDispatcher } from './outbox';

export interface SyntheticPilotOptions {
  gatewayUrl: string;
  pilotOperatorToken?: string;
  clientToken?: string;
  fetchImpl?: typeof fetch;
  /** Optional synthetic deletion + status polling until SUCCESS/FAILURE after flushing synthetic events. */
  testDeletion?: boolean;
  /** Maximum deletion status poll attempts (default 12). */
  maxDeletionPollAttempts?: number;
  /** Delay between deletion status poll attempts in ms (default 5000). */
  pollIntervalMs?: number;
  /** Optional sleep override for deterministic tests. */
  sleepImpl?: (ms: number) => Promise<void>;
}

export interface SyntheticPilotReport {
  telemetryInstallId: string;
  sentCount: number;
  deletionRequested: boolean;
  deletionStatus?: 'pending' | 'completed' | 'failed' | 'no_capability' | 'unsupported';
  deletionAttempts?: number;
  trackingId?: string;
}

/**
 * Isolated synthetic-only Phase 2B pilot runner.
 *
 * Uses a fresh in-memory outbox (`MemoryOutboxStore`) and fresh in-memory
 * synthetic consent (`defaultTelemetryConsent()`), never reading Postgres,
 * `PrismaOutboxStore`, or real user consent/secret-store state.
 */
export async function runSyntheticGatewayPilot(
  options: SyntheticPilotOptions,
): Promise<SyntheticPilotReport> {
  const granted = grantPurposeConsent(defaultTelemetryConsent(), 'product_analytics', new Date(), undefined, undefined, {
    liveTransport: true,
  });
  const tokenHash = await sha256HexWeb(granted.deletionToken);

  const transport = new GatewayHttpTransport({
    baseUrl: options.gatewayUrl,
    pilotOperatorToken: options.pilotOperatorToken,
    clientToken: options.clientToken,
    fetchImpl: options.fetchImpl,
    getDeletionTokenHash: async (id) => (id === granted.telemetryInstallId ? tokenHash : null),
  });

  const dispatcher = new TelemetryDispatcher(new MemoryOutboxStore(), transport);
  const now = new Date();

  await dispatcher.enqueue(
    'onboarding.started',
    { is_resumed: false },
    granted.state,
    {
      appVersion: '2.64.0-synthetic-pilot',
      installKind: 'desktop',
      os: 'darwin',
      arch: 'arm64',
      locale: 'en',
      hasAiConfigured: false,
      installCohort: 'first_use',
      now,
    },
  );

  const flushRes = await dispatcher.flush('product_analytics', granted.state, now);
  const report: SyntheticPilotReport = {
    telemetryInstallId: granted.telemetryInstallId,
    sentCount: flushRes.sent,
    deletionRequested: false,
  };

  if (options.testDeletion) {
    const revoked = revokePurposeConsent(granted.state, 'product_analytics', now);
    const delRes = await dispatcher.requestDeletion('product_analytics', revoked, granted.deletionToken);
    report.deletionRequested = delRes.acknowledged;
    report.trackingId = delRes.trackingId;
    if (delRes.acknowledged && delRes.trackingId) {
      const maxAttempts = Math.max(1, options.maxDeletionPollAttempts ?? 12);
      const pollIntervalMs = Math.max(0, options.pollIntervalMs ?? 5_000);
      const sleep = options.sleepImpl ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const statusRes = await transport.checkDeletionStatus(
          {
            telemetryInstallId: granted.telemetryInstallId,
            deletionToken: granted.deletionToken,
            trackingId: delRes.trackingId,
          },
          new AbortController().signal,
        );
        report.deletionStatus = statusRes.status;
        report.deletionAttempts = attempt;
        if (statusRes.status === 'completed' || statusRes.status === 'failed') {
          break;
        }
        if (attempt < maxAttempts && pollIntervalMs > 0) {
          await sleep(pollIntervalMs);
        }
      }
    }
  }

  return report;
}
