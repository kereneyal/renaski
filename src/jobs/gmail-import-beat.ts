import { prisma } from '../db';
import { logger } from '../logger';
import { GMAIL_AUTO_IMPORT_ENABLED, scheduledSkipReason, type ScheduledSkip } from '../mail/gmail-import-policy';
import { readImportSettings } from '../mail/gmail-import-store';
import { runImportWithWiring } from '../mail/gmail-import-production';

/*
 * The scheduled import. Behind the flag: with the flag off the beat returns before any database or Keychain
 * access. Daily: at most one run per beat, however many days were missed. No overlap: the store's advisory
 * lock and RUNNING check, plus this process's own guard. A failed attempt waits an hour before the next one,
 * and a failed run never moves the cursor (the run's own rule). Without consent or with an empty allowlist the
 * beat is SKIPPED before any credential, token or Gmail access: not a failure, nothing logged, nothing written.
 */

export const IMPORT_EVERY_MS = 24 * 60 * 60_000;
export const RETRY_AFTER_FAILURE_MS = 60 * 60_000;

export interface ImportBeatState {
  lastSuccessAt: Date | null;
  lastAttemptAt: Date | null;
  lastAttemptFailed: boolean;
}

export type ImportBeatResult = 'flag-off' | 'busy' | 'not-due' | 'ran' | 'failed' | 'skipped-no-consent' | 'skipped-no-allowlist';

/** Whether a run is due now. Pure: the clock and the stored state decide, nothing else. */
export function importBeatDue(state: ImportBeatState, now: Date): boolean {
  if (state.lastAttemptFailed && state.lastAttemptAt && now.getTime() - state.lastAttemptAt.getTime() < RETRY_AFTER_FAILURE_MS) return false;
  if (!state.lastSuccessAt) return true;
  return now.getTime() - state.lastSuccessAt.getTime() >= IMPORT_EVERY_MS;
}

export interface ImportBeatDeps {
  flag: boolean;
  state: () => Promise<ImportBeatState>;
  /** Checked before run: consent and allowlist. Must not touch a credential, a token or Gmail. */
  gate: () => Promise<ScheduledSkip | null>;
  run: (now: Date) => Promise<{ ok: boolean; reason?: string }>;
}

async function loadBeatState(): Promise<ImportBeatState> {
  const [success, last] = await Promise.all([
    prisma.gmailImportRun.findFirst({ where: { status: 'SUCCEEDED' }, orderBy: { startedAt: 'desc' }, select: { startedAt: true } }),
    prisma.gmailImportRun.findFirst({ orderBy: { startedAt: 'desc' }, select: { startedAt: true, status: true } }),
  ]);
  return {
    lastSuccessAt: success?.startedAt ?? null,
    lastAttemptAt: last?.startedAt ?? null,
    lastAttemptFailed: last !== null && (last.status === 'FAILED' || last.status === 'CANCELLED'),
  };
}

const defaultDeps: ImportBeatDeps = {
  flag: GMAIL_AUTO_IMPORT_ENABLED,
  state: loadBeatState,
  gate: async () => scheduledSkipReason((await readImportSettings()).settings),
  run: (now) => runImportWithWiring({ now, flag: GMAIL_AUTO_IMPORT_ENABLED }),
};

let running = false;

export async function runGmailImportBeat(now: Date = new Date(), deps: ImportBeatDeps = defaultDeps): Promise<ImportBeatResult> {
  if (!deps.flag) return 'flag-off';
  if (running) return 'busy';
  running = true;
  try {
    const state = await deps.state();
    if (!importBeatDue(state, now)) return 'not-due';
    const skip = await deps.gate();
    if (skip) return skip === 'no-consent' ? 'skipped-no-consent' : 'skipped-no-allowlist';
    const outcome = await deps.run(now);
    if (outcome.ok) return 'ran';
    logger.warn({ reason: outcome.reason }, 'gmail import: scheduled run did not complete');
    return 'failed';
  } catch (err) {
    // The error's name only: its message may carry mail text.
    logger.warn({ kind: err instanceof Error ? err.name : 'unknown' }, 'gmail import: scheduled run failed');
    return 'failed';
  } finally {
    running = false;
  }
}
