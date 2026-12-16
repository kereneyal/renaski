/*
 * Where the person works now, read from Career Master (pure): the employer of
 * the item with no end date, or an end date that says "present", and among
 * those the latest start. Used to correct a recogniser's spelling of the
 * current employer in a debrief.
 */
export interface EmployerItem {
  employer?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}

const ONGOING = /^\s*$|present|current|now|ongoing|היום|כיום|עכשיו|הווה/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "May 2026" or "2021" as a sortable number; unreadable dates sort first. */
export function monthIndex(date: string | null | undefined): number {
  const m = /(?:([A-Za-z]{3})[A-Za-z]*\s+)?((?:19|20)\d{2})/.exec(date ?? '');
  if (!m) return 0;
  const month = m[1] ? Math.max(0, MONTHS.indexOf(m[1].toLowerCase())) : 0;
  return Number(m[2]) * 12 + month;
}

/** Items with a known start and no end are the open ones; the latest start wins. Undated items say nothing about the present. */
export function currentEmployerOf(items: readonly EmployerItem[]): string | undefined {
  const open = items.filter((i) => i.employer?.trim() && monthIndex(i.startDate) > 0 && ONGOING.test(i.endDate ?? ''));
  if (open.length === 0) return undefined;
  open.sort((a, b) => monthIndex(b.startDate) - monthIndex(a.startDate));
  return open[0]!.employer!.trim();
}
