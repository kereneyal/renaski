/*
 * Exact integers in the backup (BigInt defect, ADR 1005 addendum). Pure.
 *
 * PostgreSQL's `bigint` runs to 2^63 − 1, but a JavaScript number holds an
 * integer exactly only up to 2^53 − 1 (`Number.MAX_SAFE_INTEGER`). The dump
 * reads each table as JSON, and the driver turns JSON numbers into JavaScript
 * numbers, so a bigger value lost its low digits. So a `bigint` column is read
 * with its value as a JSON number when it is safe, and as a JSON string of its
 * exact decimal digits when it is not. The restore writes a string back into
 * a bigint column exactly, and the same rule reads the restored rows back, so
 * the table fingerprints of the backup and of the restored database agree.
 *
 * Every other column is read as before. An old backup (format 1) holds its
 * large integers already rounded, so `hasUnsafeInteger` finds them and the
 * restore refuses that file: it cannot be restored without changing values.
 */

/** The largest integer a JavaScript number holds exactly: 2^53 − 1. */
const MAX_SAFE_SQL = '9007199254740991';

export interface ColumnType {
  name: string;
  /** information_schema.columns.data_type, e.g. `bigint`, `text`. */
  type: string;
}

/** A double-quoted SQL identifier, with any inner quote doubled. */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** The select list that reads one table's columns, a bigint outside the safe range as a string. */
export function selectList(columns: readonly ColumnType[]): string {
  return columns
    .map(({ name, type }) => {
      const col = `t.${quoteIdent(name)}`;
      if (type !== 'bigint') return col;
      return `(CASE WHEN ${col} BETWEEN -${MAX_SAFE_SQL} AND ${MAX_SAFE_SQL} THEN to_json(${col}) ELSE to_json(${col}::text) END) AS ${quoteIdent(name)}`;
    })
    .join(', ');
}

/** The statement that returns every row of a table as a JSON array (`[]` when empty). */
export function rowsQuery(table: string, columns: readonly ColumnType[]): string {
  if (columns.length === 0) throw new Error(`table ${table} has no columns`);
  return `SELECT COALESCE(json_agg(r), '[]'::json) AS rows FROM (SELECT ${selectList(columns)} FROM ${quoteIdent(table)} t) r`;
}

/** True when a parsed backup value holds an integer past the safe range, at any depth. */
export function hasUnsafeInteger(value: unknown): boolean {
  if (typeof value === 'number') return Number.isInteger(value) && !Number.isSafeInteger(value);
  if (Array.isArray(value)) return value.some(hasUnsafeInteger);
  if (value !== null && typeof value === 'object') return Object.values(value).some(hasUnsafeInteger);
  return false;
}
