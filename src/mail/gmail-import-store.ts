import { Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { logger } from '../logger';
import { recordEvent } from '../audit/store';
import { undoVerdict, type ImportedJobFacts } from './gmail-import-plan';
import { SETTINGS_ID, getInstanceId } from '../settings';
import {
  GMAIL_AUTO_IMPORT_ENABLED,
  GMAIL_IMPORT_POLICY_VERSION,
  RUN_RETENTION_DAYS,
  RUN_STALE_MS,
  RunLimitsSchema,
  allowlistScope,
  buildAllowlist,
  buildConsent,
  checkConsent,
  cursorAheadOfClock,
  importGate,
  importWindow,
  isFailureCategory,
  isValidTimezone,
  openCursor,
  parseImportSettings,
  protectCursor,
  sanitizeCounts,
  type ConsentRefusal,
  type FailureCategory,
  type GateRefusal,
  type GmailImportSettings,
  type RunCounts,
  type RunLimits,
  type RunWindow,
} from './gmail-import-policy';

/*
 * The only file that writes Gmail automatic-import state (ADR 1027 and ADR 1041
 * addenda, 2026-12-21, Phase 2). It stores consent, the person's allowlist and
 * run records. It creates no job or application, reads no mail and calls no
 * AI. Allowlist values never reach a log, an audit row or an error.
 *
 * Settings changes and run starts run in transactions. A transaction-scoped
 * advisory lock makes two run starts at the same moment impossible to both
 * succeed. The cursor moves only in finishImportRunSuccess; a failure, a partial
 * failure and a cancelled run leave it where it was.
 */

/** A fixed key for the import run lock. It is not the fetch lock's key, so the two never block each other. */
const IMPORT_RUN_LOCK_KEY = 7_204_151;

type Tx = Prisma.TransactionClient;
type Outcome = 'granted' | 'revoked' | 'reset';

async function readSettingsIn(tx: Tx): Promise<{ settings: GmailImportSettings; malformed: boolean }> {
  const row = await tx.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { gmailImport: true } });
  return parseImportSettings(row?.gmailImport);
}

async function writeSettingsIn(tx: Tx, settings: GmailImportSettings): Promise<void> {
  await tx.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { gmailImport: settings },
    create: { id: SETTINGS_ID, gmailImport: settings },
  });
}

export async function readImportSettings(): Promise<{ settings: GmailImportSettings; malformed: boolean }> {
  return readSettingsIn(prisma);
}

/** The window a run started now would read, without starting a run: read-only, for the preview. */
export async function previewImportWindow(now: Date, firstRunLookbackHours: number): Promise<RunWindow> {
  const instanceId = await getInstanceId();
  const cursor = await prisma.$transaction((tx) => latestCursor(tx, instanceId));
  return importWindow(now, cursor, firstRunLookbackHours);
}

export type GrantResult = { ok: true } | { ok: false; reason: 'no-allowlist' | 'bad-timezone' | 'bad-limits' };

/**
 * Records the person's consent to automatic import. It needs an allowlist already in place. It starts nothing:
 * the flag is checked again at run time, so a consent alone never opens the feature.
 */
export async function grantImportConsent(input: {
  now: Date;
  timezone: string;
  firstRunLookbackHours: number;
  limits: RunLimits;
}): Promise<GrantResult> {
  return prisma.$transaction(async (tx) => {
    const { settings } = await readSettingsIn(tx);
    if (allowlistScope(settings.allowlist) === null) return { ok: false as const, reason: 'no-allowlist' as const };
    if (!isValidTimezone(input.timezone)) return { ok: false as const, reason: 'bad-timezone' as const };
    const limits = RunLimitsSchema.safeParse(input.limits);
    if (!limits.success) return { ok: false as const, reason: 'bad-limits' as const };
    const consent = buildConsent({
      consentedAt: input.now,
      timezone: input.timezone,
      firstRunLookbackHours: input.firstRunLookbackHours,
      limits: limits.data,
      allowlist: settings.allowlist,
    });
    await writeSettingsIn(tx, { consent, allowlist: settings.allowlist });
    return { ok: true as const };
  }).then(async (result) => {
    if (result.ok) await recordImportEvent('granted');
    return result;
  });
}

/**
 * Replaces the allowlist with what the person typed, canonicalised. Refused values are counted, never echoed.
 * Changing the scope of the list makes an existing consent stale (see checkConsent).
 */
export type AllowlistResult =
  | { ok: true; senders: number; domains: number; refused: number }
  | { ok: false; reason: 'too-many' };

/**
 * Replaces the allowlist with what the person typed. A list over the cap is refused and nothing is written, so
 * the stored value always reads back. Refused values are counted, never echoed.
 */
export async function setImportAllowlist(input: { senders: string[]; domains: string[] }): Promise<AllowlistResult> {
  const edit = buildAllowlist(input);
  if (edit.tooMany) return { ok: false, reason: 'too-many' };
  await prisma.$transaction(async (tx) => {
    const { settings } = await readSettingsIn(tx);
    await writeSettingsIn(tx, { consent: settings.consent, allowlist: edit.allowlist });
  });
  return { ok: true, senders: edit.allowlist.senders.length, domains: edit.allowlist.domains.length, refused: edit.refused };
}

/** Withdraws consent. Keeps the allowlist, so a later consent starts from the same list. Cancels a running run. */
export async function revokeImportConsent(now: Date): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { settings } = await readSettingsIn(tx);
    await writeSettingsIn(tx, { consent: null, allowlist: settings.allowlist });
    await cancelRunsAndClearCursors(tx, now);
  });
  await recordImportEvent('revoked');
}

/**
 * Clears all automatic-import state on this computer: consent, allowlist, cursors and any running run. Run counts
 * stay until retention removes them; they hold no mail and no personal data. Called by Gmail disconnect.
 */
export async function resetGmailImportState(now: Date): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await writeSettingsIn(tx, { consent: null, allowlist: { senders: [], domains: [] } });
    await cancelRunsAndClearCursors(tx, now);
  });
  await recordImportEvent('reset');
}

async function cancelRunsAndClearCursors(tx: Tx, now: Date): Promise<void> {
  await tx.gmailImportRun.updateMany({
    where: { status: 'RUNNING' },
    data: { status: 'CANCELLED', failureCategory: 'cancelled', completedAt: now },
  });
  await tx.gmailImportRun.updateMany({
    where: { OR: [{ cursorAfter: { not: null } }, { cursorBefore: { not: null } }] },
    data: { cursorAfter: null, cursorBefore: null },
  });
}

async function recordImportEvent(outcome: Outcome): Promise<void> {
  const action = outcome === 'granted' ? 'gmail.import.consent' : 'gmail.import.revoke';
  await recordEvent({ actor: 'user', action, entityType: 'gmail', details: { outcome } });
  logger.info({ outcome }, 'gmail import: consent state changed');
}

export type BeginResult =
  | { started: true; runId: number; window: RunWindow; limits: RunLimits; policyVersion: string }
  | { started: false; reason: GateRefusal | 'already-running' | 'clock-behind' };

/**
 * Starts a run if, and only if, the gate allows it and no other run is active. The flag is part of the gate,
 * so with the flag off no run row is ever created. Only a verified cursor is used to set the window.
 */
export async function beginImportRun(input: {
  now: Date;
  connected: boolean;
  query: string;
  flag?: boolean;
}): Promise<BeginResult> {
  const flag = input.flag ?? GMAIL_AUTO_IMPORT_ENABLED;
  const instanceId = await getInstanceId();
  return prisma.$transaction(async (tx) => {
    // The lock function returns void, which Prisma cannot read; the text cast is only so the call returns a value.
    await tx.$queryRaw(Prisma.sql`SELECT (pg_advisory_xact_lock(${IMPORT_RUN_LOCK_KEY}::bigint))::text AS locked`);
    const { settings } = await readSettingsIn(tx);
    const gate = importGate({ flag, settings, connected: input.connected, query: input.query });
    if (!gate.run) return { started: false as const, reason: gate.reason };

    await tx.gmailImportRun.updateMany({
      where: { status: 'RUNNING', startedAt: { lt: new Date(input.now.getTime() - RUN_STALE_MS) } },
      data: { status: 'FAILED', failureCategory: 'stale', completedAt: input.now },
    });
    if ((await tx.gmailImportRun.count({ where: { status: 'RUNNING' } })) > 0) {
      return { started: false as const, reason: 'already-running' as const };
    }

    const cursor = await latestCursor(tx, instanceId);
    if (cursor && cursorAheadOfClock(cursor, input.now)) return { started: false as const, reason: 'clock-behind' as const };
    const consent = settings.consent!;
    const window = importWindow(input.now, cursor, consent.firstRunLookbackHours);
    const run = await tx.gmailImportRun.create({
      data: {
        status: 'RUNNING',
        policyVersion: GMAIL_IMPORT_POLICY_VERSION,
        startedAt: input.now,
        windowStart: window.start,
        windowEnd: window.end,
        cursorBefore: cursor ? protectCursor(instanceId, GMAIL_IMPORT_POLICY_VERSION, cursor) : null,
      },
    });
    return { started: true as const, runId: run.id, window, limits: consent.limits, policyVersion: GMAIL_IMPORT_POLICY_VERSION };
  });
}

async function latestCursor(tx: Tx, instanceId: string): Promise<Date | null> {
  const row = await tx.gmailImportRun.findFirst({
    where: { status: 'SUCCEEDED', policyVersion: GMAIL_IMPORT_POLICY_VERSION, cursorAfter: { not: null } },
    orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
    select: { cursorAfter: true },
  });
  return openCursor(instanceId, row?.cursorAfter ?? null, GMAIL_IMPORT_POLICY_VERSION);
}

/**
 * The one place the cursor moves forward, and only for a run that finished and saved everything. Returns
 * false and changes nothing when the run is no longer RUNNING (for example a revoke cancelled it).
 */
export async function finishImportRunSuccess(input: { runId: number; counts: Partial<RunCounts>; now: Date }): Promise<boolean> {
  const instanceId = await getInstanceId();
  return prisma.$transaction(async (tx) => {
    const run = await tx.gmailImportRun.findUnique({ where: { id: input.runId }, select: { status: true, windowEnd: true } });
    if (!run || run.status !== 'RUNNING' || !run.windowEnd) return false;
    const updated = await tx.gmailImportRun.updateMany({
      where: { id: input.runId, status: 'RUNNING' },
      data: {
        status: 'SUCCEEDED',
        completedAt: input.now,
        counts: sanitizeCounts(input.counts),
        cursorAfter: protectCursor(instanceId, GMAIL_IMPORT_POLICY_VERSION, run.windowEnd),
      },
    });
    return updated.count === 1;
  });
}

/** A failed or partly failed run. It records a fixed category and its counts, and the cursor does not move. */
export async function finishImportRunFailure(input: { runId: number; category: string; counts?: Partial<RunCounts>; now: Date }): Promise<boolean> {
  if (!isFailureCategory(input.category)) throw new Error('gmail-import: unknown failure category');
  const category: FailureCategory = input.category;
  const updated = await prisma.gmailImportRun.updateMany({
    where: { id: input.runId, status: 'RUNNING' },
    data: { status: 'FAILED', completedAt: input.now, failureCategory: category, counts: sanitizeCounts(input.counts) },
  });
  return updated.count === 1;
}

/** Deletes run records older than retention. The latest successful run stays, because its cursor is still needed. */
/**
 * Deletes operational run rows older than the retention window. A run that still
 * names jobs it created is kept, because undo and the audit trail need it; so is
 * the run that holds the current cursor. Consent, allowlist and audit rows are
 * outside this table and are never touched. Idempotent: a second call deletes
 * nothing new.
 */
export async function pruneImportRuns(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - RUN_RETENTION_DAYS * 86_400_000);
  const keep = await prisma.gmailImportRun.findFirst({
    where: { status: 'SUCCEEDED', cursorAfter: { not: null } },
    orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  const result = await prisma.gmailImportRun.deleteMany({
    where: {
      startedAt: { lt: cutoff },
      status: { not: 'RUNNING' },
      createdJobIds: { isEmpty: true },
      ...(keep ? { id: { not: keep.id } } : {}),
    },
  });
  return result.count;
}

export type UndoResult =
  | { ok: true; removed: number; kept: number }
  | { ok: false; reason: 'not-found' | 'nothing-to-undo' };

/**
 * Undoes one run, atomically. A job is removed only when `undoVerdict` finds
 * nothing the person did to it; a changed job is kept and counted. The run keeps
 * its status and its cursor, so undo never makes a window import again: the
 * kept job ids stay on the run, so a second undo finds nothing new and removes
 * nothing. Only counts reach the audit row.
 */
export async function undoImportRun(runId: number): Promise<UndoResult> {
  const outcome = await prisma.$transaction(async (tx): Promise<UndoResult> => {
    const run = await tx.gmailImportRun.findUnique({ where: { id: runId }, select: { status: true, createdJobIds: true } });
    if (!run) return { ok: false, reason: 'not-found' };
    if (run.status !== 'SUCCEEDED' || run.createdJobIds.length === 0) return { ok: false, reason: 'nothing-to-undo' };
    const jobs = await tx.job.findMany({
      where: { id: { in: run.createdJobIds } },
      select: {
        id: true,
        status: true,
        appliedAt: true,
        pipelineStage: true,
        applicationNotes: true,
        descriptionOriginal: true,
        pack: { select: { id: true } },
        _count: { select: { stageEvents: true, interactions: true, documents: true } },
      },
    });
    const removeIds: number[] = [];
    const keptIds: number[] = [];
    for (const job of jobs) {
      const facts: ImportedJobFacts = {
        status: job.status,
        appliedAt: job.appliedAt,
        pipelineStage: job.pipelineStage,
        applicationNotes: job.applicationNotes,
        descriptionOriginal: job.descriptionOriginal,
        stageEventCount: job._count.stageEvents,
        interactionCount: job._count.interactions,
        documentCount: job._count.documents,
        hasPack: job.pack !== null,
      };
      (undoVerdict(facts) === 'remove' ? removeIds : keptIds).push(job.id);
    }
    if (removeIds.length > 0) await tx.job.deleteMany({ where: { id: { in: removeIds } } });
    // Jobs that were already gone are not kept: only those still here stay on the run.
    await tx.gmailImportRun.update({ where: { id: runId }, data: { createdJobIds: keptIds } });
    return { ok: true, removed: removeIds.length, kept: keptIds.length };
  });
  if (outcome.ok) {
    await recordEvent({
      actor: 'user',
      action: 'gmail.import.undo',
      entityType: 'gmail',
      details: { outcome: 'undone', removed: outcome.removed, kept: outcome.kept },
    });
    logger.info({ removed: outcome.removed, kept: outcome.kept }, 'gmail import: run undone');
  }
  return outcome;
}

export type ImportConsentState = 'none' | 'valid' | ConsentRefusal;

/**
 * What a settings screen or a debug view may show: states and counts only. Allowlist values never appear.
 */
export async function importSummary(): Promise<{
  consent: ImportConsentState;
  malformed: boolean;
  allowlist: { senders: number; domains: number };
  lastRun: { status: string; completedAt: string | null; counts: RunCounts | null } | null;
  runsKept: number;
}> {
  const { settings, malformed } = await readImportSettings();
  const check = checkConsent(settings);
  const last = await prisma.gmailImportRun.findFirst({ orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], select: { status: true, completedAt: true, counts: true } });
  const runsKept = await prisma.gmailImportRun.count();
  return {
    consent: settings.consent === null ? 'none' : check.ok ? 'valid' : check.reason,
    malformed,
    allowlist: { senders: settings.allowlist.senders.length, domains: settings.allowlist.domains.length },
    lastRun: last
      ? { status: last.status, completedAt: last.completedAt?.toISOString() ?? null, counts: last.counts ? sanitizeCounts(last.counts as Record<string, unknown>) : null }
      : null,
    runsKept,
  };
}
