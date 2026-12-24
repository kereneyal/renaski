import { prisma } from '../db';
import { logger } from '../logger';
import { GmailReadError, listGmailMessagePage, readGmailMessageTimed, type GmailFetch } from './gmail-read';
import { windowedQuery, importGate, zeroCounts, OVERLAP_MINUTES, type FailureCategory, type GmailImportSettings, type RunCounts, type RunWindow } from './gmail-import-policy';
import { beginImportRun, finishImportRunFailure, previewImportWindow, readImportSettings } from './gmail-import-store';
import { commitImportRun } from './gmail-import-write';
import { planImport, judgeRelevanceAcross, limitedSliceEnd, type MessageProvider, type PreviewOnlyItem, type RefusalReason, type RelevanceContext, type ReviewPosting, type WritableJob } from './gmail-import-plan';
import { resolveEmployer } from './gmail-import-employer';
import { hasValidAcknowledgement, importFingerprint } from './gmail-import-ack';
import { SOURCE_PARSER_VERSION, type SourceProvider } from './gmail-import-sources';
import type { ParsedMail } from './eml';

/*
 * The end-to-end import (Phase 3, decision E): fetch → parse → resolve company →
 * relevance → preview or write → cursor and run record.
 *
 * A run reads at most `maxMessages` messages, oldest first, in one time slice of
 * the window. If the window holds more, the run covers the oldest slice and the
 * cursor moves to the slice's end; the next run continues from there. So a
 * busy inbox is drained over several runs and never fails for being busy, and
 * no message is skipped: the cursor only passes time that was processed.
 *
 * Paging is bounded: at most MAX_PAGES list calls per run, and the slice is
 * found with at most a few dozen count calls. A transient Gmail failure stops
 * the run before anything is written, so the cursor does not move and the same
 * slice is retried next time. A message whose content cannot be read at all is
 * counted as failed and passed over, because retrying it could never succeed.
 *
 * `previewImport` reads and plans and writes nothing: no run row, no job, no
 * company. `runImport` is the only path that writes, through commitImportRun.
 * Both take the import flag as an argument; the caller passes the policy
 * constant, so with the flag off nothing runs.
 */

export const MAX_PAGES = 5;
const PAGE_SIZE = 100;

export interface RunDeps {
  accessToken: string;
  /** The saved Gmail query, before the window is added. */
  query: string;
  connected: boolean;
  flag: boolean;
  /** One context per active discovery profile. A posting is judged on the profile it fits best. */
  judgeContexts: readonly RelevanceContext[];
  now: Date;
  fetcher?: GmailFetch;
  /** Sources allowed to write automatically; undefined means the verified default. */
  verifiedSources?: readonly SourceProvider[];
}

/** More messages share one second than a run may read: nothing can be split, so the run stops and says so. */
export class SliceTooDenseError extends Error {
  constructor() {
    super('slice-too-dense');
  }
}

export type Countable = (window: Pick<RunWindow, 'start' | 'end'>, limit: number) => Promise<number>;

/** The count of messages in a window, up to `limit + 1`: enough to know whether the window is over the limit. */
export function gmailCounter(accessToken: string, query: string, fetcher: GmailFetch | undefined): Countable {
  return async (window, limit) => {
    const q = windowedQuery(query, window);
    if (q === null) return 0;
    const page = await listGmailMessagePage(accessToken, q, null, limit + 1, fetcher);
    return page.ids.length;
  };
}

/**
 * The oldest slice of a window that holds at most `limit` messages. The whole
 * window when it fits; otherwise the largest time boundary from the start for
 * which the count still fits. Throws when more than `limit` messages share one
 * second: such a slice cannot be split, and the run must not pretend otherwise.
 */
export async function oldestSlice(window: Pick<RunWindow, 'start' | 'end'>, limit: number, count: Countable): Promise<{ start: Date; end: Date; complete: boolean }> {
  if ((await count(window, limit)) <= limit) return { start: window.start, end: window.end, complete: true };
  const startSec = Math.floor(window.start.getTime() / 1000);
  const endSec = Math.floor(window.end.getTime() / 1000);
  const fits = async (sec: number) => (await count({ start: window.start, end: new Date(sec * 1000) }, limit)) <= limit;
  if (!(await fits(startSec + 1))) throw new SliceTooDenseError();
  let lo = startSec + 1;
  let hi = endSec;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (await fits(mid)) lo = mid;
    else hi = mid;
  }
  return { start: window.start, end: new Date(lo * 1000), complete: false };
}

/** The ids of one slice, oldest-first reversed to read in date order. Bounded by MAX_PAGES. */
export async function listSlice(accessToken: string, query: string, window: Pick<RunWindow, 'start' | 'end'>, limit: number, fetcher: GmailFetch | undefined): Promise<string[]> {
  const q = windowedQuery(query, window);
  if (q === null) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  let token: string | null = null;
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const page = await listGmailMessagePage(accessToken, q, token, Math.min(PAGE_SIZE, limit - ids.length), fetcher);
    for (const id of page.ids) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    token = page.nextPageToken;
    if (token === null || ids.length >= limit) break;
  }
  return ids.reverse();
}

export interface ReadResult {
  mails: ParsedMail[];
  /** Gmail's receive time for each entry of `mails`, in the same order. */
  receivedAt: Date[];
  /** Messages whose content cannot be read at all: counted, passed over, never retried. */
  failed: number;
}

/** Reads each message. A transient Gmail error propagates, so nothing is planned from a partial read. */
export async function readSlice(accessToken: string, ids: readonly string[], fetcher: GmailFetch | undefined): Promise<ReadResult> {
  const mails: ParsedMail[] = [];
  const receivedAt: Date[] = [];
  let failed = 0;
  for (const id of ids) {
    let got: Awaited<ReturnType<typeof readGmailMessageTimed>>;
    try {
      got = await readGmailMessageTimed(accessToken, id, fetcher);
    } catch (err) {
      if (err instanceof GmailReadError) throw err;
      failed += 1;
      continue;
    }
    if (got) {
      mails.push(got.item.mail);
      receivedAt.push(got.receivedAt);
    } else failed += 1;
  }
  return { mails, receivedAt, failed };
}

const CATEGORY_BY_READ_ERROR: Record<GmailReadError['kind'], FailureCategory> = {
  quota: 'quota',
  authorization: 'authorization',
  api_disabled: 'gmail-unavailable',
  read_failed: 'gmail-unavailable',
};

function failureCategoryOf(err: unknown): FailureCategory {
  if (err instanceof GmailReadError) return CATEGORY_BY_READ_ERROR[err.kind];
  if (err instanceof SliceTooDenseError) return 'policy';
  return 'store';
}

async function existingExternalIds(): Promise<Set<string>> {
  const rows = await prisma.job.findMany({ where: { externalId: { startsWith: 'eml:' } }, select: { externalId: true } });
  return new Set(rows.map((r) => r.externalId));
}

export interface PlanOutcome {
  window: Pick<RunWindow, 'start' | 'end'>;
  slice: { start: Date; end: Date; complete: boolean };
  counts: RunCounts;
  writable: WritableJob[];
  postings: ReviewPosting[];
  messagesBySource: Record<MessageProvider, number>;
  /** Relevant postings not written, by reason (missing employer, no canonical link, unsupported layout). */
  refused: Partial<Record<RefusalReason, number>>;
  previewOnly: PreviewOnlyItem[];
  remaining: boolean;
}

/** Reads and plans one slice. No write. Shared by the preview and the run. */
async function planSlice(deps: RunDeps, settings: GmailImportSettings, window: RunWindow, limits: { maxMessages: number; maxCandidates: number; maxImported: number }): Promise<PlanOutcome> {
  const count = gmailCounter(deps.accessToken, deps.query, deps.fetcher);
  // The window starts one overlap before the cursor. If that overlap alone fills the limit, a slice from the
  // overlap would end before the cursor and the cursor would never move. Then the run counts from the cursor.
  const cursorAt = window.firstRun ? null : new Date(window.start.getTime() + OVERLAP_MINUTES * 60_000);
  let slice = await oldestSlice(window, limits.maxMessages, count);
  if (cursorAt && slice.end.getTime() <= cursorAt.getTime()) {
    slice = await oldestSlice({ start: cursorAt, end: window.end }, limits.maxMessages, count);
    if (slice.end.getTime() <= cursorAt.getTime()) throw new SliceTooDenseError();
  }
  const ids = await listSlice(deps.accessToken, deps.query, slice, limits.maxMessages, deps.fetcher);
  const { mails, receivedAt, failed } = await readSlice(deps.accessToken, ids, deps.fetcher);
  const plan = planImport({
    messages: mails,
    now: deps.now,
    allowlist: settings.allowlist,
    maxCandidates: limits.maxCandidates,
    maxImported: limits.maxImported,
    existingExternalIds: await existingExternalIds(),
    verifiedSources: deps.verifiedSources,
    judge: (candidate) => judgeRelevanceAcross(candidate, deps.judgeContexts),
  });
  const counts = { ...zeroCounts(), ...plan.counts, failed };
  // The candidate limit stopped the planner at message `limitIndex`: that message and every later one were not
  // planned. The slice ends just after the newest of them, so the next run reads them again. Messages read
  // earlier may be read again too; the stored id dedupe keeps that from creating a second job. The end never
  // moves back past the cursor, so the cursor always advances.
  let effective = slice;
  if (plan.limitIndex !== null) {
    const end = limitedSliceEnd(slice.end, cursorAt ?? slice.start, plan.limitIndex, receivedAt);
    if (end === null) throw new SliceTooDenseError();
    effective = { start: slice.start, end, complete: false };
  }
  return { window, slice: effective, counts, writable: plan.writable, postings: plan.postings, messagesBySource: plan.messagesBySource, refused: plan.refused, previewOnly: plan.previewOnly, remaining: !effective.complete };
}

export interface PreviewCandidate {
  title: string;
  employer: string;
  location: string;
  source: MessageProvider;
  url: string;
}

export interface PreviewResult {
  counts: RunCounts;
  /** Relevant postings that would be written, once their employer resolves. */
  wouldWrite: number;
  /** Relevant postings whose employer or link would not be written, by reason. */
  refused: { unresolvedEmployer: number } & Partial<Record<RefusalReason, number>>;
  remaining: boolean;
  /** What the person acknowledges. A change to any setting it covers makes this acknowledgement stop counting. */
  fingerprint: string;
  parserVersion: string;
  messagesBySource: Record<MessageProvider, number>;
  /** The window that was read, and the cursor it starts from (null on a first run). */
  window: { start: string; end: string; cursorAt: string | null };
  /** Postings that would be written, with the employer resolved to a stored company. */
  candidates: PreviewCandidate[];
  /** Postings held back as preview-only (title, source and reason only). */
  previewOnly: PreviewOnlyItem[];
  /** Review and skipped postings, with the reason each was not written. */
  postings: ReviewPosting[];
}

/** What a run would do now. Reads only: no run row, no job, no company. */
export async function previewImport(deps: RunDeps): Promise<{ ok: true; preview: PreviewResult } | { ok: false; reason: string }> {
  // The flag is checked before any import setting is read.
  if (!deps.flag) return { ok: false, reason: 'flag-off' };
  const { settings } = await readImportSettings();
  const gate = importGate({ flag: deps.flag, settings, connected: deps.connected, query: deps.query });
  if (!gate.run) return { ok: false, reason: gate.reason };
  const window = await previewImportWindow(deps.now, settings.consent!.firstRunLookbackHours);
  let outcome: PlanOutcome;
  try {
    outcome = await planSlice(deps, settings, window, settings.consent!.limits);
  } catch (err) {
    // A failed read mid-preview stores nothing: the caller gets the category, and no preview is kept.
    return { ok: false, reason: failureCategoryOf(err) };
  }
  let wouldWrite = 0;
  let unresolvedEmployer = 0;
  const candidates: PreviewCandidate[] = [];
  for (const row of outcome.writable) {
    const resolution = await resolveEmployer(prisma, { companyName: row.companyName, atsTenant: row.atsTenant });
    if (resolution.kind === 'existing') {
      wouldWrite += 1;
      candidates.push({ title: row.title, employer: row.companyName, location: row.location, source: row.provider, url: row.url });
    } else {
      unresolvedEmployer += 1;
    }
  }
  return {
    ok: true,
    preview: {
      counts: outcome.counts,
      wouldWrite,
      refused: { ...outcome.refused, unresolvedEmployer },
      remaining: outcome.remaining,
      fingerprint: importFingerprint({ query: deps.query, allowlist: settings.allowlist, limits: settings.consent!.limits }),
      parserVersion: SOURCE_PARSER_VERSION,
      messagesBySource: outcome.messagesBySource,
      window: {
        start: window.start.toISOString(),
        end: window.end.toISOString(),
        cursorAt: window.firstRun ? null : new Date(window.start.getTime() + OVERLAP_MINUTES * 60_000).toISOString(),
      },
      candidates,
      previewOnly: outcome.previewOnly,
      postings: outcome.postings,
    },
  };
}

export type RunOutcome =
  | { ok: true; runId: number; created: number; duplicate: number; unresolved: number; remaining: boolean }
  | { ok: false; reason: string; runId?: number };

/** One import run: begin, read, plan, write or fail. The only path that writes. */
export async function runImport(deps: RunDeps): Promise<RunOutcome> {
  if (!deps.flag) return { ok: false, reason: 'flag-off' };
  // A scheduled run needs the gate and a preview acknowledgement that matches the current settings. Nothing is begun otherwise.
  const { settings: current } = await readImportSettings();
  const gate = importGate({ flag: deps.flag, settings: current, connected: deps.connected, query: deps.query });
  if (!gate.run) return { ok: false, reason: gate.reason };
  if (!current.consent || !(await hasValidAcknowledgement({ query: deps.query, allowlist: current.allowlist, limits: current.consent.limits }))) {
    return { ok: false, reason: 'no-acknowledgement' };
  }
  const started = await beginImportRun({ now: deps.now, connected: deps.connected, query: deps.query, flag: deps.flag });
  if (!started.started) return { ok: false, reason: started.reason };
  const { runId, window, limits } = started;
  try {
    const { settings } = await readImportSettings();
    const outcome = await planSlice(deps, settings, window, limits);
    const committed = await commitImportRun({
      runId,
      rows: outcome.writable,
      counts: outcome.counts,
      complete: true,
      cursorEnd: outcome.slice.end,
      now: deps.now,
    });
    if (!committed.ok) {
      await finishImportRunFailure({ runId, category: 'store', now: deps.now });
      return { ok: false, reason: committed.reason, runId };
    }
    return {
      ok: true,
      runId,
      created: committed.created,
      duplicate: committed.duplicate,
      unresolved: committed.unresolved,
      remaining: !outcome.slice.complete,
    };
  } catch (err) {
    const category = failureCategoryOf(err);
    logger.warn({ category }, 'gmail import: run failed; cursor not moved');
    await finishImportRunFailure({ runId, category, now: deps.now });
    return { ok: false, reason: category, runId };
  }
}
