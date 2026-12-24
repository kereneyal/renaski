import { z } from 'zod';
import type { BuildInfo } from './build-info';
import type { UpgradeState } from './local/upgrade-guard';
import { isNewer, parseVersion } from './versions';

/*
 * Version & update status (the About & Updates screen, the sidebar's line).
 * Pure: what runs, what is built, what the checkout holds and what the last
 * check saw go in; the conditions that hold come out. Several can hold at
 * once ("update available" and "database migration pending"), and "up to
 * date" is said only when a check verified it recently and nothing else
 * stands in the way. The I/O is update-check.ts and update-git.ts.
 *
 * Two sources, never mixed: a development checkout compares itself with its
 * own `origin` remote's main branch, read with git; every other install
 * compares its version with the latest published release of the repository
 * its package.json names — a release, never a commit on main.
 */

export type InstallKind = 'desktop' | 'source' | 'server' | 'unknown';
export type Channel = 'development' | 'stable';

export const CONDITIONS = [
  'up_to_date',
  'update_available',
  'rebuild_required',
  'restart_required',
  'migration_pending',
  'local_changes',
  'diverged',
  'check_failed',
  'offline',
  'unknown',
] as const;
export type Condition = (typeof CONDITIONS)[number];

/** The automatic check's intervals, in hours: daily is the default, weekly the quieter choice. */
export const CHECK_INTERVALS = [24, 168] as const;
const DEFAULT_INTERVAL_HOURS = 24;
/** A second manual check inside this answers with the one just made: GitHub is not asked twice in a minute. */
export const MANUAL_MIN_GAP_MS = 60_000;
/** What is kept of a release's notes, and how many merged changes a development check lists. */
export const NOTES_MAX_CHARS = 4_000;
export const CHANGES_MAX = 20;
const CHANGE_MAX_CHARS = 160;
const HOUR_MS = 60 * 60 * 1000;

const Sha = z.string().regex(/^[0-9a-f]{40}$/);

const StoredCheckSchema = z.object({
  channel: z.enum(['development', 'stable']),
  checkedAt: z.string().datetime(),
  outcome: z.enum(['ok', 'failed', 'offline', 'unconfigured']),
  // stable: the latest published release
  latest: z.string().nullable().default(null),
  releaseUrl: z.string().nullable().default(null),
  notes: z.string().nullable().default(null),
  // development: the remote's main, against the checkout's HEAD at the time
  remote: z.string().nullable().default(null),
  remoteCommit: Sha.nullable().default(null),
  baseCommit: Sha.nullable().default(null),
  behind: z.number().int().min(0).nullable().default(null),
  ahead: z.number().int().min(0).nullable().default(null),
  changes: z.array(z.string()).max(CHANGES_MAX).default([]),
});
export type StoredCheck = z.infer<typeof StoredCheckSchema>;

const UpdateStateSchema = z.object({
  intervalHours: z.union([z.literal(24), z.literal(168)]).catch(DEFAULT_INTERVAL_HOURS),
  last: StoredCheckSchema.nullable().catch(null),
});
export type UpdateState = z.infer<typeof UpdateStateSchema>;

/** `AppSettings.updateState` read; a row that never checked, or one this does not read, is a fresh state. */
export function readUpdateState(value: unknown): UpdateState {
  const parsed = UpdateStateSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { intervalHours: DEFAULT_INTERVAL_HOURS, last: null };
}

export function installKind(input: { desktop: boolean; gitCheckout: boolean; container: boolean }): InstallKind {
  if (input.desktop) return 'desktop';
  if (input.gitCheckout) return 'source';
  if (input.container) return 'server';
  return 'unknown';
}

/** A git checkout tracks its own remote; everything else, including a desktop app, follows published releases. */
export const channelOf = (kind: InstallKind): Channel => (kind === 'source' ? 'development' : 'stable');

/** Whether the automatic check should look now. */
export function checkDue(state: UpdateState, now: Date, enabled: boolean): boolean {
  if (!enabled) return false;
  const last = state.last ? Date.parse(state.last.checkedAt) : NaN;
  return !Number.isFinite(last) || now.getTime() - last >= state.intervalHours * HOUR_MS || last > now.getTime();
}

/** A manual check this soon after the last one reuses it. */
export function manualThrottled(state: UpdateState, now: Date): boolean {
  const last = state.last ? Date.parse(state.last.checkedAt) : NaN;
  return Number.isFinite(last) && now.getTime() - last >= 0 && now.getTime() - last < MANUAL_MIN_GAP_MS;
}

/** A GitHub remote as `owner/repo`, with any user or token in it dropped; anything else is null. */
export function remoteSlug(url: string | null): string | null {
  if (!url) return null;
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** `git ls-remote <remote> refs/heads/main` → the commit, or null. */
export function parseLsRemote(text: string): string | null {
  const m = /^([0-9a-f]{40})\trefs\/heads\/main$/m.exec(text);
  return m ? m[1]! : null;
}

/** `git rev-list --left-right --count HEAD...<remote>` → commits only here, and only there. */
export function parseLeftRight(text: string): { ahead: number; behind: number } | null {
  const m = /^(\d+)\s+(\d+)\s*$/.exec(text.trim());
  return m ? { ahead: Number(m[1]), behind: Number(m[2]) } : null;
}

/**
 * The merged changes `git log --first-parent --format=%s%x1f%b%x1e` lists, one
 * line each: a merged pull request by its title and number, anything else by
 * its subject. No model writes them.
 */
export function parseChanges(text: string): string[] {
  const out: string[] = [];
  for (const record of text.split('\x1e')) {
    const [subject = '', body = ''] = record.replace(/^\s+/, '').split('\x1f');
    if (!subject.trim()) continue;
    const pr = /^Merge pull request #(\d+)\b/.exec(subject);
    const title = pr ? body.split('\n').map((l) => l.trim()).find((l) => l.length > 0) : undefined;
    const line = pr ? `${title ?? subject.trim()} (#${pr[1]})` : subject.trim();
    out.push(line.length > CHANGE_MAX_CHARS ? `${line.slice(0, CHANGE_MAX_CHARS - 1)}…` : line);
    if (out.length === CHANGES_MAX) break;
  }
  return out;
}

/** A release's notes, kept short and as text; the page renders them as text, never as markup. */
export function trimNotes(body: string | null | undefined): string | null {
  const text = (body ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return null;
  return text.length > NOTES_MAX_CHARS ? `${text.slice(0, NOTES_MAX_CHARS - 1)}…` : text;
}

/** A release page address the API gave, kept only when it is that repository's own release page on github.com. */
export function safeReleaseUrl(url: unknown, repo: string | null): string | null {
  if (typeof url !== 'string' || !repo) return null;
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/releases\/tag\/[A-Za-z0-9._-]+$/.exec(url);
  return m && m[1]!.toLowerCase() === repo.toLowerCase() ? url : null;
}

export interface SourceCheckout {
  /** HEAD now. */
  head: string | null;
  /** Tracked files changed and not committed. */
  dirty: boolean | null;
  /** package.json's version now. */
  version: string | null;
}

export interface StatusInput {
  channel: Channel;
  /** The build this process started from. */
  running: BuildInfo;
  /** The build on disk now. */
  built: BuildInfo;
  /** The checkout, on the development channel; null elsewhere. */
  source: SourceCheckout | null;
  /** The version this install reports (package.json, read at start). */
  appVersion: string;
  migrations: UpgradeState | null;
  state: UpdateState;
  now: Date;
}

export interface Status {
  conditions: Condition[];
  /** The last check answered, and recently enough to stand for now. */
  verified: boolean;
  /** Not verified now, but the last check that answered saw nothing newer. */
  lastKnownUpToDate: boolean;
}

/** What holds now. Order is the order the page lists them in. */
export function updateStatus(input: StatusInput): Status {
  const { running, built, source, state, now } = input;
  const found = new Set<Condition>();
  const last = state.last && state.last.channel === input.channel ? state.last : null;

  // What runs against what is built: a newer build on disk waits for a restart.
  const runningId = running.commit ?? running.builtAt;
  const builtId = built.commit ?? built.builtAt;
  if (runningId && builtId && (running.commit !== built.commit || running.builtAt !== built.builtAt)) found.add('restart_required');

  // What is built against what the checkout holds: a commit, or a version, not built yet.
  if (source) {
    if (source.head && built.commit && source.head !== built.commit) found.add('rebuild_required');
    if (source.version && built.version && source.version !== built.version) found.add('rebuild_required');
    if (source.dirty) found.add('local_changes');
  }

  if (input.migrations && (input.migrations.kind === 'upgrade' || input.migrations.kind === 'interrupted')) found.add('migration_pending');

  // What the last check saw.
  const checkedAt = last ? Date.parse(last.checkedAt) : NaN;
  const fresh = Number.isFinite(checkedAt) && checkedAt <= now.getTime() && now.getTime() - checkedAt < state.intervalHours * HOUR_MS;
  let remoteCurrent: boolean | null = null;
  if (!last) {
    // never checked: nothing is known about the latest source
  } else if (last.outcome === 'offline') {
    found.add('offline');
  } else if (last.outcome !== 'ok') {
    found.add('check_failed');
  } else if (last.channel === 'stable') {
    const version = running.version ?? input.appVersion;
    if (last.latest && parseVersion(version) && isNewer(version, last.latest)) {
      found.add('update_available');
      remoteCurrent = false;
    } else remoteCurrent = parseVersion(version) !== null;
  } else {
    const head = source?.head ?? null;
    if (last.remoteCommit && head && last.remoteCommit === head) remoteCurrent = true;
    else if (last.remoteCommit && head && last.baseCommit === head) {
      if ((last.behind ?? 0) > 0 && (last.ahead ?? 0) > 0) found.add('diverged');
      if (last.behind === null || last.behind > 0) found.add('update_available');
      // Ahead only: the checkout is newer than the remote; nothing to fetch.
      remoteCurrent = last.behind === 0;
    }
    // HEAD moved since the check: its counts no longer say anything.
  }

  const verified = last?.outcome === 'ok' && fresh && remoteCurrent !== null;
  const blocking: Condition[] = ['update_available', 'rebuild_required', 'restart_required', 'migration_pending', 'local_changes', 'diverged'];
  if (verified && remoteCurrent && !blocking.some((c) => found.has(c))) found.add('up_to_date');
  if (!verified && !found.has('update_available') && !found.has('offline') && !found.has('check_failed')) found.add('unknown');
  return {
    conditions: CONDITIONS.filter((c) => found.has(c)),
    verified,
    lastKnownUpToDate: !verified && remoteCurrent === true,
  };
}

/** What the sidebar flags: an update, something to do here, or nothing. */
export function sidebarFlag(status: Status): 'update' | 'action' | null {
  if (status.conditions.includes('update_available')) return 'update';
  if (status.conditions.some((c) => c === 'rebuild_required' || c === 'restart_required' || c === 'migration_pending' || c === 'diverged')) return 'action';
  return null;
}
