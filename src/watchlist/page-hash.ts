import { createHash } from 'node:crypto';
import { stripHtml } from '../http';

/**
 * The change watch (TASKS §17 stage C, ADR 0036). Pure — the caller fetches.
 *
 * This is the last rung: a careers page that publishes no board, no feed and
 * nothing machine-readable. It never claims to know the jobs. It says the
 * page changed and hands over the link, which is exactly what a person
 * checking daily does, and it is honest about being no more than that.
 *
 * What the normalisation does and does not do was measured on 2026-09-04
 * across ten careers pages, each fetched three times ninety seconds apart, so
 * that any difference was noise (docs/company-watchlist.md):
 *
 * - **Raw HTML changed on 4 of 10** — a nonce, a build id or a session token.
 *   Every one of them lives in an attribute or a script block.
 * - **`stripHtml` changed on none of them**, because it keeps only the prose.
 * - **Masking digits, which the §17 plan proposed, would delete the signal.**
 *   No page in the sample carried a date, a relative timestamp or a
 *   countdown; the only digits in their text were Datadog's per-department
 *   counts ("92 positions"), PostHog's "0 Job" and Doist's "2024 Open roles".
 *   "92 positions" becoming "93 positions" is the event this rung exists to
 *   report.
 *
 * So: strip the markup, collapse the whitespace, and change nothing else. A
 * page that turns `Senior` into `Staff` has changed, and the reader decides
 * whether that matters.
 */

/** The text a hash is taken over. Exported so a test can read what changed. */
export function normalisePageText(html: string): string {
  return stripHtml(html).replace(/\s+/g, ' ').trim();
}

/** Short, stable, and never compared against anything but itself. */
export function pageHash(html: string): string {
  return createHash('sha256').update(normalisePageText(html)).digest('hex').slice(0, 32);
}

/**
 * Below this a "page" is a loading shell rather than something a hash can
 * watch: every render would differ, or none would. Measured against the ten
 * pages in the sample, the smallest real one (fly.io/jobs) strips to 2.4k
 * characters, so this leaves a wide margin.
 */
export const MIN_WATCHABLE_CHARS = 400;

/** How long a company must wait between two "this page changed" alerts. */
export const CHANGE_ALERT_GAP_MS = 24 * 60 * 60 * 1000;

/*
 * Line by line (2026-12-29). The whole-text hash above reported Airwallex's
 * careers page two mornings in a row with nothing to say what changed, and a
 * page that only reorders the same blocks (a "featured jobs" carousel, a
 * shuffled list) changed its hash every time. The watch now keeps the set of
 * the page's lines, each as a short hash: a change is a line added or gone,
 * never the same lines in another order, and the notice names the lines that
 * arrived, so the reader can tell a new role from a new blog date at a glance.
 * Digits stay part of a line, for the reason measured above.
 */

/** A line with fewer letters than this is a number, a bullet or a date fragment: not something a reader can act on. */
const MIN_LINE_LETTERS = 3;
/** Lines a notice quotes from what arrived, and how much of each. */
const QUOTED_LINES = 3;
const QUOTED_LINE_CHARS = 120;
/** The most lines a row keeps: a careers page is a few hundred; a page over this is compared on its first lines. */
const MAX_LINES = 4000;

/** The page's lines as a reader sees them, each with its whitespace collapsed, in order, each once. */
export function pageLines(html: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of stripHtml(html).split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if ((line.match(/\p{L}/gu)?.length ?? 0) < MIN_LINE_LETTERS || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

/** A line as the row stores it: short, and compared only with itself. */
export function lineKey(line: string): string {
  return createHash('sha256').update(line).digest('hex').slice(0, 12);
}

/** A change seen and not reported yet: the new version's lines, and what it says changed. */
export interface PendingLines {
  lines: string[];
  added: string[];
  addedCount: number;
  removedCount: number;
}

/** `Company.contentWatch`: the lines of the version last reported, and a pending change. */
export interface ContentWatch {
  lines: string[];
  pending?: PendingLines;
}

const KEY = /^[0-9a-f]{12}$/;

/** The column as stored, or null for a row that has none yet (or one edited by hand into something else). */
export function readContentWatch(json: unknown): ContentWatch | null {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return null;
  const { lines, pending } = json as { lines?: unknown; pending?: unknown };
  if (!Array.isArray(lines) || !lines.every((l) => typeof l === 'string' && KEY.test(l))) return null;
  const watch: ContentWatch = { lines: lines as string[] };
  if (pending !== null && typeof pending === 'object') {
    const p = pending as Partial<PendingLines>;
    if (
      Array.isArray(p.lines) && p.lines.every((l) => typeof l === 'string' && KEY.test(l)) &&
      Array.isArray(p.added) && p.added.every((l) => typeof l === 'string') &&
      typeof p.addedCount === 'number' && typeof p.removedCount === 'number'
    ) {
      watch.pending = { lines: p.lines, added: p.added, addedCount: p.addedCount, removedCount: p.removedCount };
    }
  }
  return watch;
}

/** What one version of the page says against the last reported one. Pure. */
export function compareLines(previous: readonly string[], current: readonly string[]): PendingLines {
  const before = new Set(previous);
  const keys = current.map(lineKey);
  const now = new Set(keys);
  const addedAt = keys.flatMap((k, i) => (before.has(k) ? [] : [i]));
  const removedCount = [...before].filter((k) => !now.has(k)).length;
  return {
    lines: keys,
    added: addedAt.slice(0, QUOTED_LINES).map((i) => clip(current[i]!)),
    addedCount: addedAt.length,
    removedCount,
  };
}

function clip(line: string): string {
  return line.length <= QUOTED_LINE_CHARS ? line : `${line.slice(0, QUOTED_LINE_CHARS - 1)}…`;
}

/** The row's change-watch state, and nothing else. */
export interface WatchedPage {
  lastContentHash: string | null;
  lastContentAlertAt: Date | null;
  /** `Company.contentWatch`, read through `readContentWatch`; absent = none yet. */
  contentWatch?: ContentWatch | null;
}

export type ChangeDecision =
  /** First sight of this page, or the first since the watch went line by line: store the lines, say nothing. */
  | { kind: 'first'; hash: string; lines: string[] }
  /** The same lines as last reported, in whatever order. */
  | { kind: 'unchanged' }
  /** A line added or gone, and we may say so: it waits on the row until the notice is out. */
  | { kind: 'changed'; hash: string; change: PendingLines }
  /** Changed, but we said so less than a day ago — keep the OLD lines so the
   *  change is still there at the next check after the day, rather than lost. */
  | { kind: 'held' };

/**
 * What to do about a page we just fetched. Pure, so the once-a-day rule is a
 * tested rule rather than a shape the persist path happens to have.
 *
 * A row from before the line-by-line watch has a hash and no lines: its next
 * read takes the lines as the baseline and says nothing, once, rather than
 * reporting every watched page as changed on the day of the update.
 */
export function decideChange(page: WatchedPage, html: string, now: Date): ChangeDecision {
  const hash = pageHash(html);
  const current = pageLines(html);
  const watch = page.contentWatch ?? null;
  if (watch === null) return { kind: 'first', hash, lines: current.map(lineKey) };
  const change = compareLines(watch.lines, current);
  if (change.addedCount === 0 && change.removedCount === 0) return { kind: 'unchanged' };
  const last = page.lastContentAlertAt;
  if (last !== null && now.getTime() - last.getTime() < CHANGE_ALERT_GAP_MS) return { kind: 'held' };
  return { kind: 'changed', hash, change };
}
