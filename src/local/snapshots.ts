/*
 * A dated, encrypted backup of the database, taken as `npm start` starts it
 * (TASKS S6, ADR 1005): at most one a day, the newest few kept. Taken once the
 * database is up and before the worker and the dashboard start, so nothing
 * writes while it reads. Pure: the launcher runs the backup.
 *
 * Before ADR 1005 a snapshot was a plain copy of the database folder, named by
 * its day; those folders count as that day's snapshot and age out the same way.
 */

/** How many to keep when APPLYPACK_SNAPSHOTS does not say; 0 turns them off. */
const DEFAULT_SNAPSHOTS = 3;
const MAX_SNAPSHOTS = 30;

const DAY = /^(\d{4}-\d{2}-\d{2})(\.jcbk)?$/;

/** The file today's snapshot is written to. */
export function snapshotFile(day: string): string {
  return `${day}.jcbk`;
}

/** APPLYPACK_SNAPSHOTS as a count: a whole number from 0 to 30, else the default. */
export function snapshotsToKeep(raw: string | undefined): number {
  const n = Number(raw?.trim());
  return raw?.trim() && Number.isInteger(n) && n >= 0 && n <= MAX_SNAPSHOTS ? n : DEFAULT_SNAPSHOTS;
}

/** The machine's own calendar day, the name a snapshot takes: "2026-09-28". */
export function snapshotDay(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * Whether today's snapshot is still to take, and which old ones go once it
 * is. Folders that are not a day's name are not ours, and are left alone.
 */
export function snapshotPlan(existing: readonly string[], today: string, keep: number): { take: boolean; drop: string[] } {
  const ours = existing.filter((name) => DAY.test(name));
  if (keep === 0) return { take: false, drop: [] };
  const dayOf = (name: string) => DAY.exec(name)![1]!;
  const take = !ours.some((name) => dayOf(name) === today);
  const names = take ? [...ours, snapshotFile(today)] : ours;
  const days = [...new Set(names.map(dayOf))].sort().reverse();
  const kept = new Set(days.slice(0, keep));
  return { take, drop: ours.filter((name) => !kept.has(dayOf(name))).sort().reverse() };
}
