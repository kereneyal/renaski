import type { DumpedTable } from './format';

/*
 * The data's life cycle beyond the encrypted backup (ADR 1018, spec §9.4):
 * a readable export of everything, the person's full deletion, and how long
 * the activity log and dismissed postings are kept. Pure.
 *
 * The rules that matter:
 * - The export is the person's own copy, in the clear, of every table the
 *   backup holds. A column that once held a credential is emptied in it even
 *   though ADR 1002 moved them out, so an install that never booted since
 *   cannot leak one through an export.
 * - Deletion empties every table but Prisma's own migration ledger, in one
 *   statement, and only on the typed word. The secret store and the backup
 *   files are the person's to clear: the page and the CLI say how.
 */

const EXPORT_FORMAT = 'job-copilot-export';

/** Columns that held a credential before ADR 1002: emptied in every export. */
const CREDENTIAL_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  app_settings: ['aiKeys', 'sourceKeys'],
  notification_target: ['botToken', 'webhookUrl'],
};

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  v: 1;
  exportedAt: string;
  /** The newest migration the rows were read at. */
  schema: string;
  tables: DumpedTable[];
}

function withoutCredentials(table: string, rows: readonly unknown[]): unknown[] {
  const columns = CREDENTIAL_COLUMNS[table];
  if (!columns) return [...rows];
  return rows.map((row) => {
    if (row === null || typeof row !== 'object') return row;
    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    for (const c of columns) if (c in copy) copy[c] = null;
    return copy;
  });
}

export function exportFile(dump: { schema: string; tables: readonly DumpedTable[] }, now: Date): ExportFile {
  return {
    format: EXPORT_FORMAT,
    v: 1,
    exportedAt: now.toISOString(),
    schema: dump.schema,
    tables: dump.tables.map((t) => ({ name: t.name, rows: withoutCredentials(t.name, t.rows) })),
  };
}

/** "job-copilot-export-2026-10-22.json" */
export function exportFileName(now: Date): string {
  return `${EXPORT_FORMAT}-${now.toISOString().slice(0, 10)}.json`;
}

/** The word the person types to delete everything. A value the code compares, so it stays as it is in every language. */
export const ERASE_WORD = 'DELETE';

export function confirmsErase(typed: unknown): boolean {
  return typeof typed === 'string' && typed.trim() === ERASE_WORD;
}

/** Days the activity log is kept; null keeps it for ever (the default). */
export const ACTIVITY_RETENTION_CHOICES = [null, 90, 180, 365, 730] as const;
/** Days a dismissed posting's text is kept (30 was Renaski's fixed value). */
export const DISMISSED_RETENTION_CHOICES = [7, 14, 30, 60, 90] as const;
export const DEFAULT_DISMISSED_DAYS = 30;

/** A form's value as one of `choices`: '' is "keep for ever" where that is a choice; anything else is no answer. */
export function retentionChoice<C extends readonly (number | null)[]>(raw: unknown, choices: C): C[number] | undefined {
  if (raw === '' && choices.includes(null)) return null;
  const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return choices.includes(n) ? n : undefined;
}

const DAY_MS = 86_400_000;

export function cutoffFor(days: number, now: Date): Date {
  return new Date(now.getTime() - days * DAY_MS);
}
