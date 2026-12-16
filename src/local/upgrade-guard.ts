/*
 * What the data folder's database says about the app that opens it (ADR 1064,
 * P1-5). Pure: the launcher reads the rows `_prisma_migrations` holds and the
 * migrations the app carries, and this decides — before the worker or the
 * dashboard may change a table — whether to go on, to keep a copy first, or to
 * stop.
 *
 *   fresh        nothing applied yet: a first run
 *   current      every carried migration applied, nothing else
 *   upgrade      some carried migrations are not applied yet: copy first
 *   newer        the database holds a migration this app does not carry — it
 *                was written by a newer Renaski, and an older one must not
 *                open it (a downgrade)
 *   interrupted  a migration started and never finished: the tables may be
 *                half changed, and nothing more is applied on top of them
 */

export interface AppliedMigration {
  name: string;
  /** `finished_at` is set. */
  finished: boolean;
  /** `rolled_back_at` is set: the person resolved it, so it counts as not applied. */
  rolledBack: boolean;
}

export type UpgradeState =
  | { kind: 'fresh' }
  | { kind: 'current' }
  | { kind: 'upgrade'; pending: string[]; applied: number }
  | { kind: 'newer'; unknown: string[] }
  | { kind: 'interrupted'; failed: string[] };

export function judgeMigrations(carried: readonly string[], rows: readonly AppliedMigration[]): UpgradeState {
  const failed = rows.filter((r) => !r.finished && !r.rolledBack).map((r) => r.name).sort();
  if (failed.length > 0) return { kind: 'interrupted', failed };
  const applied = new Set(rows.filter((r) => r.finished && !r.rolledBack).map((r) => r.name));
  const have = new Set(carried);
  const unknown = [...applied].filter((name) => !have.has(name)).sort();
  if (unknown.length > 0) return { kind: 'newer', unknown };
  if (applied.size === 0) return { kind: 'fresh' };
  const pending = [...have].filter((name) => !applied.has(name)).sort();
  return pending.length > 0 ? { kind: 'upgrade', pending, applied: applied.size } : { kind: 'current' };
}

/** What the person is told when the state stops the start; null when it does not. Names only, never a row's contents. */
export function refusal(state: UpgradeState): string | null {
  if (state.kind === 'newer') {
    return `Renaski did not open your data: it was last used by a newer version (${state.unknown.length} change${state.unknown.length === 1 ? '' : 's'} this version does not know). Open it with that version or a later one. Nothing was changed.`;
  }
  if (state.kind === 'interrupted') {
    return `Renaski did not open your data: an update (${state.failed.length} step${state.failed.length === 1 ? '' : 's'}) started and did not finish, so the tables may be half changed. Nothing more was applied. Restore the copy kept before the update (the "snapshots" folder in your data folder) or ask for help; do not start an older version on it.`;
  }
  return null;
}

const PRE_UPGRADE = /^pre-upgrade-(\d{8}T\d{6})\.jcbk$/;
/** How many copies kept before an update are kept: each is a whole database. */
export const PRE_UPGRADE_KEEP = 3;

/** The file name of the copy made before an update; sorts by time. */
export function preUpgradeFile(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
  return `pre-upgrade-${stamp}.jcbk`;
}

/** Which pre-update copies to delete once a new one exists: all but the newest `keep`; other files are never ours to touch. */
export function preUpgradeDrop(existing: readonly string[], keep: number = PRE_UPGRADE_KEEP): string[] {
  return existing.filter((name) => PRE_UPGRADE.test(name)).sort().reverse().slice(keep);
}
