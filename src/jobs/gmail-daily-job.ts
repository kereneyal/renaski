import { CronRunStatus } from '../generated/prisma/client';
import { prisma } from '../db';
import { config } from '../config';
import { logger } from '../logger';
import { getGmailScanConfig, getInstanceId } from '../settings';
import { getGmailClientSecret, getGmailCredential, gmailConnectionStatus, type GmailCredential } from '../mail/gmail-connection';
import type { GmailScanConfig } from '../mail/gmail-config';
import { GmailReadError, readGmailForReview, type GmailReviewItem } from '../mail/gmail-read';
import { GmailTokenError, refreshGmailAccessToken } from '../mail/gmail-token';
import { dailyQuery, gmailDailyDecision, type GmailDailyLastRun } from '../mail/gmail-daily';
import { pruneReviewRows, saveReviewRows, toReviewRow, type StoredReviewRow } from '../mail/gmail-review-store';
import { recordCronRun } from './cron-run';

/*
 * The automatic Gmail read (ADR 1038; ADR 1041 gap 2). It only adds metadata
 * rows to the review list. It never creates a job or an application, never
 * calls an AI, and never changes a message, label or read state in Gmail.
 */

const GMAIL_DAILY_RUN = 'gmail-daily';

/** A failed read is reported by its category only: the vendor text may carry mail content. */
export class GmailDailyError extends Error {
  constructor(readonly kind: string) {
    super(kind);
  }
}

/**
 * The hourly beat. It writes no run row unless the read actually starts, so a
 * beat that is not due leaves no trace on /runs.
 */
export interface GmailDailyBeatDeps {
  settings: () => Promise<GmailScanConfig>;
  /** Reads the Keychain; injected so tests never touch it. */
  connected: () => Promise<boolean>;
  task: (args: { now: Date; windowDays: number }) => Promise<unknown>;
}

const beatDefaults: GmailDailyBeatDeps = {
  settings: getGmailScanConfig,
  connected: isConnected,
  task: runGmailDaily,
};

export async function runGmailDailyBeat(now: Date = new Date(), deps: GmailDailyBeatDeps = beatDefaults): Promise<void> {
  const settings = await deps.settings();
  // The Keychain is read only when a daily read could run at all.
  const wanted = settings.dailyEnabled && settings.query.trim().length > 0;
  const connected = wanted ? await deps.connected() : false;
  const [lastRun, previousOk] = await Promise.all([
    prisma.cronRun.findFirst({ where: { name: GMAIL_DAILY_RUN }, orderBy: { startedAt: 'desc' }, select: { startedAt: true, status: true } }),
    prisma.cronRun.findFirst({ where: { name: GMAIL_DAILY_RUN, status: CronRunStatus.OK }, select: { id: true } }),
  ]);
  const decision = gmailDailyDecision({
    now,
    timezone: config.TZ,
    dailyEnabled: settings.dailyEnabled,
    connected,
    query: settings.query,
    manualScanOkAt: settings.manualScanOkAt,
    lastRun: lastRun ? toLastRun(lastRun) : null,
    firstRun: previousOk === null,
  });
  if (!decision.run) {
    logger.debug({ reason: decision.reason }, 'gmail-daily: not due');
    return;
  }
  await recordCronRun(GMAIL_DAILY_RUN, () => deps.task({ now: new Date(), windowDays: decision.windowDays }) as ReturnType<typeof runGmailDaily>);
}

/** Everything the task touches, so its failure paths can be tested without a database or Google. */
export interface GmailDailyDeps {
  settings: () => Promise<GmailScanConfig>;
  credential: () => Promise<GmailCredential | null>;
  clientSecret: () => Promise<string | null>;
  instanceId: () => Promise<string>;
  accessToken: (credential: GmailCredential, clientSecret: string) => Promise<string>;
  read: (accessToken: string, settings: GmailScanConfig, query: string) => Promise<GmailReviewItem[]>;
  save: (rows: readonly StoredReviewRow[], now: Date) => Promise<number>;
  prune: (now: Date) => Promise<number>;
}

const defaultDeps: GmailDailyDeps = {
  settings: getGmailScanConfig,
  credential: getGmailCredential,
  clientSecret: getGmailClientSecret,
  instanceId: getInstanceId,
  accessToken: (credential, clientSecret) => refreshGmailAccessToken(credential.clientId, clientSecret, credential.refreshToken),
  read: readGmailForReview,
  save: saveReviewRows,
  prune: pruneReviewRows,
};

export interface GmailDailyStats {
  outcome: string;
  gmailMessages: number;
  gmailAdded: number;
}

/**
 * The task: read, keep metadata, prune. A failure before the store writes
 * anything, so every kept row stays as it was. The stats are counts only.
 */
export async function runGmailDaily(
  { now, windowDays }: { now: Date; windowDays: number },
  deps: GmailDailyDeps = defaultDeps,
): Promise<{ stats: GmailDailyStats }> {
  const [settings, credential, clientSecret, instanceId] = await Promise.all([
    deps.settings(),
    deps.credential(),
    deps.clientSecret(),
    deps.instanceId(),
  ]);
  if (!credential || !clientSecret) throw new GmailDailyError('not-connected');

  let items: GmailReviewItem[];
  try {
    const token = await deps.accessToken(credential, clientSecret);
    items = await deps.read(token, settings, dailyQuery(settings.query, windowDays));
  } catch (error) {
    throw new GmailDailyError(failureKind(error));
  }

  let added: number;
  try {
    added = await deps.save(items.map((item) => toReviewRow(instanceId, item)), now);
    await deps.prune(now);
  } catch {
    throw new GmailDailyError('store');
  }
  logger.info({ outcome: 'ok', messages: items.length, added }, 'gmail-daily: scan finished');
  return { stats: { outcome: 'ok', gmailMessages: items.length, gmailAdded: added } };
}

/** The last daily run as the settings page shows it, or null if none has started. */
export async function lastGmailDailyRun(): Promise<{ startedAt: Date; status: string; messages: number | null; added: number | null } | null> {
  const row = await prisma.cronRun.findFirst({ where: { name: GMAIL_DAILY_RUN }, orderBy: { startedAt: 'desc' }, select: { startedAt: true, status: true, stats: true } });
  if (!row) return null;
  const stats = row.stats && typeof row.stats === 'object' && !Array.isArray(row.stats) ? row.stats as Record<string, unknown> : {};
  return {
    startedAt: row.startedAt,
    status: row.status,
    messages: typeof stats.gmailMessages === 'number' ? stats.gmailMessages : null,
    added: typeof stats.gmailAdded === 'number' ? stats.gmailAdded : null,
  };
}

async function isConnected(): Promise<boolean> {
  try {
    return (await gmailConnectionStatus()).connected;
  } catch {
    // The credential store can be locked or absent; the run is then not due.
    logger.warn({ job: GMAIL_DAILY_RUN }, 'gmail-daily: credential store unreadable');
    return false;
  }
}

function toLastRun(row: { startedAt: Date; status: string }): GmailDailyLastRun {
  return { startedAt: row.startedAt, status: row.status as GmailDailyLastRun['status'] };
}

function failureKind(error: unknown): string {
  if (error instanceof GmailReadError || error instanceof GmailTokenError) return error.kind;
  return 'unexpected';
}
