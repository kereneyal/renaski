import type { Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import {
  findDeletionCapability,
  hasLiveTransportConsent,
  isPurposeEnabled,
  verifyDeletionToken,
  type TelemetryConsentState,
  type TelemetryPurpose,
} from './consent';
import {
  buildTelemetryEvent,
  TELEMETRY_SCHEMA_VERSION,
  type TelemetryContext,
  type TelemetryEvent,
  type TelemetryEventName,
} from './registry';

/**
 * Bounded telemetry outbox, deduplication, retry backoff, delivery cancellation,
 * single-active-flush enforcement, stale-consent revocation guards, and Phase 1
 * synthetic transport (ADR 1075).
 *
 * Phase 1 contains ZERO real network calls.
 */

export interface OutboxConfig {
  maxPerPurpose: number;
  retentionDays: number;
  maxBatchSize: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
}

const DEFAULT_OUTBOX_CONFIG: OutboxConfig = {
  maxPerPurpose: 500,
  retentionDays: 14,
  maxBatchSize: 50,
  baseBackoffMs: 1_000,
  maxBackoffMs: 60_000,
};

export interface OutboxEntry {
  purpose: TelemetryPurpose;
  eventId: string;
  eventName: TelemetryEventName;
  schemaVersion: number;
  payload: TelemetryEvent;
  createdAt: Date;
  expiresAt: Date;
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
}

export interface SendBatchResult {
  acceptedIds: string[];
  rejectedIds: string[];
  retryable: boolean;
  errorCode?: string;
}

export interface DeletionRequest {
  purpose: TelemetryPurpose;
  telemetryInstallId: string;
  deletionToken: string;
  deletionRequestId: string;
}

export interface DeletionRequestResult {
  acknowledged: boolean;
  status: 'pending' | 'completed' | 'failed';
  trackingId?: string;
  errorCode?: string;
}

export interface DeletionStatusRequest {
  telemetryInstallId: string;
  deletionToken: string;
  trackingId: string;
}

export interface DeletionStatusResult {
  status: 'pending' | 'completed' | 'failed';
  mixpanelStatus?: string;
  errorCode?: string;
}

export interface TelemetryTransport {
  readonly mode: 'synthetic' | 'gateway';
  sendBatch(events: TelemetryEvent[], signal: AbortSignal): Promise<SendBatchResult>;
  requestDeletion(req: DeletionRequest, signal: AbortSignal): Promise<DeletionRequestResult>;
  checkDeletionStatus?(req: DeletionStatusRequest, signal: AbortSignal): Promise<DeletionStatusResult>;
}

/**
 * In-process synthetic transport for Phase 1. Never performs network I/O.
 */
export class SyntheticTransport implements TelemetryTransport {
  readonly mode = 'synthetic' as const;
  readonly delivered: TelemetryEvent[] = [];
  readonly deletionRequests: DeletionRequest[] = [];
  batchCallCount = 0;
  private seenEventIds = new Set<string>();
  private seenDeletionIds = new Set<string>();

  constructor(
    private readonly options: {
      simulateFailure?: boolean;
      simulateAbortAwareDelayMs?: number;
      acknowledgeDeletion?: boolean;
      deletionCompletionStatus?: 'pending' | 'completed';
    } = {},
  ) {}

  async sendBatch(events: TelemetryEvent[], signal: AbortSignal): Promise<SendBatchResult> {
    this.batchCallCount += 1;
    if (signal.aborted) {
      return { acceptedIds: [], rejectedIds: [], retryable: true, errorCode: 'aborted' };
    }
    if (this.options.simulateAbortAwareDelayMs && this.options.simulateAbortAwareDelayMs > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.options.simulateAbortAwareDelayMs);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
      if (signal.aborted) {
        return { acceptedIds: [], rejectedIds: [], retryable: true, errorCode: 'aborted' };
      }
    }
    if (this.options.simulateFailure) {
      return { acceptedIds: [], rejectedIds: [], retryable: true, errorCode: 'synthetic_unavailable' };
    }

    const acceptedIds: string[] = [];
    for (const ev of events) {
      acceptedIds.push(ev.envelope.event_id);
      if (!this.seenEventIds.has(ev.envelope.event_id)) {
        this.seenEventIds.add(ev.envelope.event_id);
        this.delivered.push(ev);
      }
    }
    return { acceptedIds, rejectedIds: [], retryable: false };
  }

  async requestDeletion(req: DeletionRequest, signal: AbortSignal): Promise<DeletionRequestResult> {
    if (signal.aborted) return { acknowledged: false, status: 'failed', errorCode: 'aborted' };
    if (!this.seenDeletionIds.has(req.deletionRequestId)) {
      this.seenDeletionIds.add(req.deletionRequestId);
      this.deletionRequests.push(req);
    }
    const acknowledged = this.options.acknowledgeDeletion ?? true;
    const status = acknowledged ? (this.options.deletionCompletionStatus ?? 'completed') : 'failed';
    return {
      acknowledged,
      status,
      trackingId: status === 'pending' ? `syn-${req.deletionRequestId}` : undefined,
    };
  }
}

export interface OutboxStore {
  enqueue(entry: Omit<OutboxEntry, 'attempts' | 'nextAttemptAt' | 'lastError'>, config: OutboxConfig, now: Date): Promise<'queued' | 'duplicate'>;
  listDue(purpose: TelemetryPurpose, now: Date, limit: number): Promise<OutboxEntry[]>;
  markDelivered(eventIds: string[]): Promise<void>;
  markRetry(eventIds: string[], nextAttemptAt: Date, errorCode: string): Promise<void>;
  purgePurpose(purpose: TelemetryPurpose): Promise<number>;
  pruneExpired(now: Date): Promise<number>;
  countByPurpose(purpose: TelemetryPurpose): Promise<number>;
}

/** Simple per-key async mutex to serialize concurrent store mutations per purpose. */
class PurposeMutex {
  private readonly chains = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.then(() => undefined, () => undefined);
    this.chains.set(key, settled);
    return next;
  }
}

/** In-memory OutboxStore for unit tests and zero-DB verification. */
export class MemoryOutboxStore implements OutboxStore {
  private rows: OutboxEntry[] = [];
  private readonly mutex = new PurposeMutex();

  enqueue(
    entry: Omit<OutboxEntry, 'attempts' | 'nextAttemptAt' | 'lastError'>,
    config: OutboxConfig,
    now: Date,
  ): Promise<'queued' | 'duplicate'> {
    return this.mutex.run(entry.purpose, async () => {
      this.rows = this.rows.filter((r) => r.expiresAt > now);
      if (this.rows.some((r) => r.eventId === entry.eventId)) {
        return 'duplicate';
      }
      const forPurpose = this.rows.filter((r) => r.purpose === entry.purpose);
      if (forPurpose.length >= config.maxPerPurpose) {
        const dropCount = forPurpose.length - config.maxPerPurpose + 1;
        const toDrop = new Set(forPurpose.slice(0, dropCount).map((r) => r.eventId));
        this.rows = this.rows.filter((r) => !toDrop.has(r.eventId));
      }
      this.rows.push({
        ...entry,
        attempts: 0,
        nextAttemptAt: now,
        lastError: null,
      });
      return 'queued';
    });
  }

  async listDue(purpose: TelemetryPurpose, now: Date, limit: number): Promise<OutboxEntry[]> {
    return this.rows
      .filter((r) => r.purpose === purpose && r.expiresAt > now && r.nextAttemptAt <= now)
      .slice(0, limit);
  }

  async markDelivered(eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return;
    const set = new Set(eventIds);
    this.rows = this.rows.filter((r) => !set.has(r.eventId));
  }

  async markRetry(eventIds: string[], nextAttemptAt: Date, errorCode: string): Promise<void> {
    const set = new Set(eventIds);
    for (const row of this.rows) {
      if (set.has(row.eventId)) {
        row.attempts += 1;
        row.nextAttemptAt = nextAttemptAt;
        row.lastError = errorCode;
      }
    }
  }

  purgePurpose(purpose: TelemetryPurpose): Promise<number> {
    return this.mutex.run(purpose, async () => {
      const before = this.rows.length;
      this.rows = this.rows.filter((r) => r.purpose !== purpose);
      return before - this.rows.length;
    });
  }

  async pruneExpired(now: Date): Promise<number> {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => r.expiresAt > now);
    return before - this.rows.length;
  }

  async countByPurpose(purpose: TelemetryPurpose): Promise<number> {
    return this.rows.filter((r) => r.purpose === purpose).length;
  }
}

/** Postgres-backed OutboxStore using the additive `telemetry_outbox` table. */
export class PrismaOutboxStore implements OutboxStore {
  private readonly mutex = new PurposeMutex();

  enqueue(
    entry: Omit<OutboxEntry, 'attempts' | 'nextAttemptAt' | 'lastError'>,
    config: OutboxConfig,
    now: Date,
  ): Promise<'queued' | 'duplicate'> {
    return this.mutex.run(entry.purpose, async () => {
      await prisma.telemetryOutbox.deleteMany({ where: { expiresAt: { lte: now } } });
      const existing = await prisma.telemetryOutbox.findUnique({
        where: { eventId: entry.eventId },
        select: { id: true },
      });
      if (existing) return 'duplicate';

      const count = await prisma.telemetryOutbox.count({ where: { purpose: entry.purpose } });
      if (count >= config.maxPerPurpose) {
        const oldest = await prisma.telemetryOutbox.findMany({
          where: { purpose: entry.purpose },
          orderBy: { id: 'asc' },
          take: count - config.maxPerPurpose + 1,
          select: { id: true },
        });
        if (oldest.length > 0) {
          await prisma.telemetryOutbox.deleteMany({
            where: { id: { in: oldest.map((o) => o.id) } },
          });
        }
      }

      await prisma.telemetryOutbox.create({
        data: {
          purpose: entry.purpose,
          eventId: entry.eventId,
          eventName: entry.eventName,
          schemaVersion: entry.schemaVersion,
          payload: entry.payload as unknown as Prisma.InputJsonValue,
          createdAt: entry.createdAt,
          expiresAt: entry.expiresAt,
          nextAttemptAt: now,
        },
      });
      return 'queued';
    });
  }

  async listDue(purpose: TelemetryPurpose, now: Date, limit: number): Promise<OutboxEntry[]> {
    const rows = await prisma.telemetryOutbox.findMany({
      where: {
        purpose,
        expiresAt: { gt: now },
        nextAttemptAt: { lte: now },
      },
      orderBy: { id: 'asc' },
      take: limit,
    });
    return rows.map((r) => ({
      purpose: r.purpose as TelemetryPurpose,
      eventId: r.eventId,
      eventName: r.eventName as TelemetryEventName,
      schemaVersion: r.schemaVersion,
      payload: r.payload as unknown as TelemetryEvent,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      attempts: r.attempts,
      nextAttemptAt: r.nextAttemptAt,
      lastError: r.lastError,
    }));
  }

  async markDelivered(eventIds: string[]): Promise<void> {
    if (eventIds.length === 0) return;
    await prisma.telemetryOutbox.deleteMany({ where: { eventId: { in: eventIds } } });
  }

  async markRetry(eventIds: string[], nextAttemptAt: Date, errorCode: string): Promise<void> {
    if (eventIds.length === 0) return;
    await prisma.telemetryOutbox.updateMany({
      where: { eventId: { in: eventIds } },
      data: {
        attempts: { increment: 1 },
        nextAttemptAt,
        lastError: errorCode,
      },
    });
  }

  purgePurpose(purpose: TelemetryPurpose): Promise<number> {
    return this.mutex.run(purpose, async () => {
      const res = await prisma.telemetryOutbox.deleteMany({ where: { purpose } });
      return res.count;
    });
  }

  async pruneExpired(now: Date): Promise<number> {
    const res = await prisma.telemetryOutbox.deleteMany({ where: { expiresAt: { lte: now } } });
    return res.count;
  }

  async countByPurpose(purpose: TelemetryPurpose): Promise<number> {
    return prisma.telemetryOutbox.count({ where: { purpose } });
  }
}

export function nextBackoffMs(attempts: number, config: OutboxConfig): number {
  const exp = Math.min(attempts, 10);
  return Math.min(config.maxBackoffMs, config.baseBackoffMs * Math.pow(2, exp));
}

export interface DispatcherCounters {
  droppedByConsentCount: number;
  droppedByValidationCount: number;
  lastFlushAt: Date | null;
}

export class TelemetryDispatcher {
  private readonly controllers = new Map<TelemetryPurpose, AbortController>();
  private readonly activeFlushes = new Set<TelemetryPurpose>();
  private readonly revocationEpoch = new Map<TelemetryPurpose, number>();
  private readonly revokedInstallIds = new Set<string>();
  private readonly seenInstallIdsByPurpose = new Map<TelemetryPurpose, Set<string>>();
  private readonly dispatchMutex = new PurposeMutex();
  readonly counters: DispatcherCounters = {
    droppedByConsentCount: 0,
    droppedByValidationCount: 0,
    lastFlushAt: null,
  };

  constructor(
    private readonly store: OutboxStore,
    private readonly transport: TelemetryTransport,
    private readonly config: OutboxConfig = DEFAULT_OUTBOX_CONFIG,
  ) {}

  private epochOf(purpose: TelemetryPurpose): number {
    return this.revocationEpoch.get(purpose) ?? 0;
  }

  private rememberInstallId(purpose: TelemetryPurpose, consentState: TelemetryConsentState): void {
    const id = consentState.purposes[purpose].telemetryInstallId;
    if (!id) return;
    let set = this.seenInstallIdsByPurpose.get(purpose);
    if (!set) {
      set = new Set();
      this.seenInstallIdsByPurpose.set(purpose, set);
    }
    set.add(id);
  }

  private isRevokedConsent(purpose: TelemetryPurpose, consentState: TelemetryConsentState): boolean {
    const id = consentState.purposes[purpose].telemetryInstallId;
    return Boolean(id && this.revokedInstallIds.has(id));
  }

  private isTransportAuthorized(consentState: TelemetryConsentState, purpose: TelemetryPurpose): boolean {
    if (!isPurposeEnabled(consentState, purpose)) return false;
    if (this.transport.mode === 'gateway') {
      return hasLiveTransportConsent(consentState, purpose);
    }
    return true;
  }

  async enqueue<N extends TelemetryEventName>(
    eventName: N,
    properties: Parameters<typeof buildTelemetryEvent<N>>[1],
    consentState: TelemetryConsentState,
    context: TelemetryContext,
  ): Promise<'queued' | 'duplicate' | 'consent_off' | 'rejected'> {
    const built = buildTelemetryEvent(eventName, properties, consentState, context);
    if (!built.ok) {
      if (built.reason === 'consent_off') {
        this.counters.droppedByConsentCount += 1;
        return 'consent_off';
      }
      this.counters.droppedByValidationCount += 1;
      return 'rejected';
    }

    if (!this.isTransportAuthorized(consentState, built.purpose) || this.isRevokedConsent(built.purpose, consentState)) {
      this.counters.droppedByConsentCount += 1;
      return 'consent_off';
    }

    this.rememberInstallId(built.purpose, consentState);
    const epochBefore = this.epochOf(built.purpose);
    const now = context.now ?? new Date();
    const expiresAt = new Date(now.getTime() + this.config.retentionDays * 86_400_000);

    return this.dispatchMutex.run(built.purpose, async () => {
      if (this.epochOf(built.purpose) !== epochBefore || this.isRevokedConsent(built.purpose, consentState)) {
        this.counters.droppedByConsentCount += 1;
        return 'consent_off';
      }
      return this.store.enqueue(
        {
          purpose: built.purpose,
          eventId: built.event.envelope.event_id,
          eventName,
          schemaVersion: TELEMETRY_SCHEMA_VERSION,
          payload: built.event,
          createdAt: now,
          expiresAt,
        },
        this.config,
        now,
      );
    });
  }

  async flush(
    purpose: TelemetryPurpose,
    consentState: TelemetryConsentState,
    now: Date = new Date(),
  ): Promise<{ sent: number; aborted: boolean; retryScheduled: boolean; skippedConcurrent?: boolean }> {
    if (!this.isTransportAuthorized(consentState, purpose) || this.isRevokedConsent(purpose, consentState)) {
      return { sent: 0, aborted: false, retryScheduled: false };
    }

    if (this.activeFlushes.has(purpose)) {
      return { sent: 0, aborted: false, retryScheduled: false, skippedConcurrent: true };
    }

    this.rememberInstallId(purpose, consentState);
    this.activeFlushes.add(purpose);
    const epochAtStart = this.epochOf(purpose);
    const ctrl = new AbortController();
    this.controllers.set(purpose, ctrl);

    try {
      const rawDue = await this.store.listDue(purpose, now, this.config.maxBatchSize);
      if (ctrl.signal.aborted || this.epochOf(purpose) !== epochAtStart || !this.isTransportAuthorized(consentState, purpose) || this.isRevokedConsent(purpose, consentState)) {
        return { sent: 0, aborted: true, retryScheduled: false };
      }
      const activeInstallId = consentState.purposes[purpose].telemetryInstallId;
      const staleIds =
        this.transport.mode === 'gateway' && activeInstallId
          ? rawDue.filter((d) => d.payload.envelope.telemetry_install_id !== activeInstallId).map((d) => d.eventId)
          : [];
      if (staleIds.length > 0) {
        await this.store.markDelivered(staleIds);
      }
      const staleSet = new Set(staleIds);
      const due = staleIds.length > 0 ? rawDue.filter((d) => !staleSet.has(d.eventId)) : rawDue;
      if (due.length === 0) {
        return { sent: 0, aborted: false, retryScheduled: false };
      }

      const res = await this.transport.sendBatch(
        due.map((d) => d.payload),
        ctrl.signal,
      );

      if (ctrl.signal.aborted || this.epochOf(purpose) !== epochAtStart || this.isRevokedConsent(purpose, consentState)) {
        await this.store.purgePurpose(purpose);
        return { sent: 0, aborted: true, retryScheduled: false };
      }

      const removeIds = [...res.acceptedIds, ...res.rejectedIds];
      await this.store.markDelivered(removeIds);

      if (res.retryable) {
        const sentSet = new Set(removeIds);
        const remaining = due.filter((d) => !sentSet.has(d.eventId));
        if (remaining.length > 0) {
          const maxAttempts = Math.max(...remaining.map((r) => r.attempts));
          const nextAt = new Date(now.getTime() + nextBackoffMs(maxAttempts, this.config));
          await this.store.markRetry(
            remaining.map((r) => r.eventId),
            nextAt,
            res.errorCode ?? 'retry',
          );
          return { sent: res.acceptedIds.length, aborted: false, retryScheduled: true };
        }
      }

      this.counters.lastFlushAt = now;
      return { sent: res.acceptedIds.length, aborted: false, retryScheduled: false };
    } finally {
      this.activeFlushes.delete(purpose);
      if (this.controllers.get(purpose) === ctrl) {
        this.controllers.delete(purpose);
      }
    }
  }

  cancel(purpose: TelemetryPurpose): boolean {
    const ctrl = this.controllers.get(purpose);
    if (!ctrl) return false;
    ctrl.abort();
    this.controllers.delete(purpose);
    return true;
  }

  cancelAll(): void {
    for (const [purpose, ctrl] of this.controllers.entries()) {
      ctrl.abort();
      this.controllers.delete(purpose);
    }
  }

  /**
   * Immediately increments revocation epoch, records revoked install IDs so stale
   * consent snapshots can never enqueue/flush again, cancels in-flight delivery,
   * and purges all queued rows for the purpose under the purpose lock.
   */
  async revokeAndPurge(
    purpose: TelemetryPurpose,
    revokedInstallId?: string,
  ): Promise<{ cancelled: boolean; purged: number }> {
    this.revocationEpoch.set(purpose, this.epochOf(purpose) + 1);
    if (revokedInstallId) {
      this.revokedInstallIds.add(revokedInstallId);
    }
    const seen = this.seenInstallIdsByPurpose.get(purpose);
    if (seen) {
      for (const id of seen) {
        this.revokedInstallIds.add(id);
      }
    }
    const cancelled = this.cancel(purpose);
    const purged = await this.dispatchMutex.run(purpose, () => this.store.purgePurpose(purpose));
    return { cancelled, purged };
  }

  /** Requests deletion using the separate high-entropy deletion capability token. */
  async requestDeletion(
    purpose: TelemetryPurpose,
    consentState: TelemetryConsentState,
    deletionToken: string,
  ): Promise<{
    acknowledged: boolean;
    status?: 'pending' | 'completed' | 'failed';
    trackingId?: string;
    deletionRequestId?: string;
    reason?: 'no_capability' | 'invalid_token';
  }> {
    const cap = findDeletionCapability(consentState, purpose, deletionToken);
    if (!cap || cap.status === 'deleted') {
      return { acknowledged: false, reason: 'no_capability' };
    }
    if (!verifyDeletionToken(cap, deletionToken)) {
      return { acknowledged: false, reason: 'invalid_token' };
    }
    const deletionRequestId = cap.deletionRequestId ?? cap.telemetryInstallId;
    const ctrl = new AbortController();
    const res = await this.transport.requestDeletion(
      {
        purpose,
        telemetryInstallId: cap.telemetryInstallId,
        deletionToken,
        deletionRequestId,
      },
      ctrl.signal,
    );
    return {
      acknowledged: res.acknowledged,
      status: res.status,
      ...(res.trackingId ? { trackingId: res.trackingId } : {}),
      deletionRequestId,
    };
  }

  /** Polls external deletion job status when a trackingId was queued. */
  async checkDeletionStatus(
    purpose: TelemetryPurpose,
    consentState: TelemetryConsentState,
    deletionToken: string,
  ): Promise<DeletionStatusResult | { status: 'no_capability' | 'unsupported' }> {
    const cap = findDeletionCapability(consentState, purpose, deletionToken);
    if (!cap || cap.status === 'deleted' || !cap.trackingId) {
      return { status: 'no_capability' };
    }
    if (!this.transport.checkDeletionStatus) {
      return { status: 'unsupported' };
    }
    const ctrl = new AbortController();
    return this.transport.checkDeletionStatus(
      {
        telemetryInstallId: cap.telemetryInstallId,
        deletionToken,
        trackingId: cap.trackingId,
      },
      ctrl.signal,
    );
  }
}
