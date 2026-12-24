import { createHash } from 'node:crypto';
import { zonedParts } from '../user-schedule';

/*
 * The rules of the automatic Gmail read (ADR 1038, ADR 1041 gap 2). Pure: no
 * clock, no database, no network. The worker asks `gmailDailyDecision` on an
 * hourly beat; it runs the read only when the answer is `run`.
 */

/** The local hour the automatic read may start. The hourly beat takes the first beat at or after it. */
export const GMAIL_DAILY_HOUR = 7;
/** A run still RUNNING after this long is treated as crashed, not as in progress. */
export const GMAIL_DAILY_STALE_MS = 30 * 60_000;
/** The window of a daily read after the first one: a day of overlap, which de-duplication absorbs. */
export const GMAIL_DAILY_WINDOW_DAYS = 2;
/** The first read is bounded to seven days, as the first manual scan is (ADR 1038). */
export const GMAIL_FIRST_WINDOW_DAYS = 7;
/** Review rows older than this are deleted after a successful run. */
export const GMAIL_REVIEW_RETENTION_DAYS = 30;

const DAY_MS = 86_400_000;

/** Whether the automatic read is on, and if not, the one reason it is not. */
export type GmailAutomaticState = 'on' | 'off' | 'no-query' | 'waiting' | 'needs-manual';

/**
 * The order matters and is the one the person reads: switched off, no query,
 * not connected, then no successful manual scan yet, then on.
 */
export function automaticState(config: { dailyEnabled: boolean; query: string; manualScanOkAt: string | null }, connected: boolean): GmailAutomaticState {
  if (!config.dailyEnabled) return 'off';
  if (config.query.trim().length === 0) return 'no-query';
  if (!connected) return 'waiting';
  if (config.manualScanOkAt === null) return 'needs-manual';
  return 'on';
}

export interface GmailDailyLastRun {
  startedAt: Date;
  status: 'RUNNING' | 'OK' | 'FAILED';
}

export interface GmailDailyGate {
  now: Date;
  timezone: string;
  dailyEnabled: boolean;
  connected: boolean;
  query: string;
  /** Set by a successful manual scan; null until one has finished OK. */
  manualScanOkAt: string | null;
  /** The most recent gmail-daily run, whatever its outcome; null if none has ever started. */
  lastRun: GmailDailyLastRun | null;
  /** True until a daily run has finished OK: the first read looks back seven days. */
  firstRun: boolean;
}

export type GmailDailyBlock = 'off' | 'no-query' | 'waiting' | 'needs-manual' | 'before-hour' | 'done-today' | 'running';

export type GmailDailyDecision = { run: true; windowDays: number } | { run: false; reason: GmailDailyBlock };

/**
 * Whether the daily read should start now. A run that already started today,
 * whatever its outcome, counts as done: a restart does not repeat it, and a
 * failing Gmail is not called every hour. The next local day tries again.
 */
export function gmailDailyDecision(gate: GmailDailyGate): GmailDailyDecision {
  const state = automaticState(gate, gate.connected);
  if (state !== 'on') return { run: false, reason: state };
  if (zonedParts(gate.now, gate.timezone).hour < GMAIL_DAILY_HOUR) return { run: false, reason: 'before-hour' };
  if (gate.lastRun && localDayKey(gate.lastRun.startedAt, gate.timezone) === localDayKey(gate.now, gate.timezone)) {
    const inProgress = gate.lastRun.status === 'RUNNING' && gate.now.getTime() - gate.lastRun.startedAt.getTime() < GMAIL_DAILY_STALE_MS;
    return { run: false, reason: inProgress ? 'running' : 'done-today' };
  }
  return { run: true, windowDays: gate.firstRun ? GMAIL_FIRST_WINDOW_DAYS : GMAIL_DAILY_WINDOW_DAYS };
}

/** The calendar day of an instant in the install's time zone, as YYYY-MM-DD. */
export function localDayKey(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** The query for a daily read: the person's own query, bounded to the window. */
export function dailyQuery(query: string, windowDays: number): string {
  return `(${query}) newer_than:${windowDays}d`;
}

/**
 * A stable, one-way key for a Gmail message id, salted with this install's id.
 * The raw id is never stored, so the table cannot be joined back to Gmail.
 */
export function reviewKey(instanceId: string, gmailId: string): string {
  return createHash('sha256').update(`gmail-review:${instanceId}:${gmailId}`).digest('hex');
}

/** Rows scanned before this instant are deleted after a successful run. */
export function retentionCutoff(now: Date): Date {
  return new Date(now.getTime() - GMAIL_REVIEW_RETENTION_DAYS * DAY_MS);
}
