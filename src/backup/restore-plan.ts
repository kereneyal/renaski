import { createHash } from 'node:crypto';
import { z } from 'zod';
import released from './released-histories.json';
import type { BackupHeader } from './format';

/*
 * What a restore may do with a backup, decided before any row is touched
 * (ADR 1082). Pure.
 *
 * A backup holds the rows of a database at one point of its migration history.
 * This app can restore it when it can rebuild that point exactly: the same
 * migrations, byte for byte, then bring the rows forward with the migrations
 * that came after it. The version number proves nothing. What counts is the
 * history:
 *
 *   - a backup made since 2.65.0 lists every migration it had, with its checksum;
 *   - an older one names only its newest migration, so its history is looked up
 *     in `released-histories.json`: what each released version carried, read from
 *     the release commits;
 *   - in both cases the rebuilt tables must have exactly the backup's tables and
 *     columns (`structureMismatch`), and every table must read back with the hash
 *     its header recorded (`database.ts:restoreDatabase`).
 *
 * Anything else is refused: a backup newer than this app, a migration it does
 * not carry, a checksum that differs, an unknown history.
 */

export interface CarriedMigration {
  name: string;
  checksum: string;
}

/** The checksum Prisma and the migration runner give a migration: sha256 of its file, hex. */
export function migrationChecksum(sql: string | Buffer): string {
  return createHash('sha256').update(sql).digest('hex');
}

export type Evidence = 'listed' | 'released';

export interface RestoreRoute {
  kind: 'same' | 'forward';
  /** The backup's newest migration: the point the rows are restored at. */
  point: string;
  /** The migrations that rebuild that point, in name order. */
  base: string[];
  /** What runs after the rows are in: this app's later migrations, in name order. */
  forward: string[];
  /** How the history was known: listed in the header, or a released version's record. */
  evidence: Evidence;
  /** For `released`: the versions that carried exactly this history. */
  releases: string[];
}

export type RestoreRefusal =
  | { code: 'empty-history' }
  | { code: 'newer'; point: string; newest: string }
  | { code: 'unknown-migration'; point: string }
  | { code: 'unknown-history'; point: string }
  | { code: 'history-differs'; migration: string }
  | { code: 'checksum'; migration: string };

const RELEASED = released.histories as Record<string, { releases: string[]; migrations: CarriedMigration[] }>;

/** The released versions whose newest migration is `point`, and what they carried; null when none. */
export function releasedHistory(point: string): { releases: string[]; migrations: CarriedMigration[] } | null {
  return RELEASED[point] ?? null;
}

/**
 * The route for one backup, or why there is none. `carried` is this app's
 * migrations folder, every migration with its checksum.
 */
export function planRestore(header: Pick<BackupHeader, 'schema' | 'migrations'>, carried: readonly CarriedMigration[]): RestoreRoute | RestoreRefusal {
  const point = header.schema;
  if (!point || point === 'none') return { code: 'empty-history' };
  const names = [...carried].map((m) => m.name).sort();
  const byName = new Map(carried.map((m) => [m.name, m.checksum]));
  const newest = names.at(-1) ?? '';
  if (!byName.has(point)) return point > newest ? { code: 'newer', point, newest } : { code: 'unknown-migration', point };

  const base = names.filter((n) => n <= point);
  const forward = names.filter((n) => n > point);
  let history: CarriedMigration[];
  let evidence: Evidence;
  let releases: string[] = [];
  if (header.migrations && header.migrations.length > 0) {
    history = header.migrations;
    evidence = 'listed';
  } else {
    const record = releasedHistory(point);
    if (!record) return { code: 'unknown-history', point };
    history = record.migrations;
    evidence = 'released';
    releases = record.releases;
  }
  // The backup's history must be exactly the migrations this app would rebuild the point with: none more, none less,
  // and each one the same file.
  const had = new Map(history.map((m) => [m.name, m.checksum]));
  for (const name of [...new Set([...base, ...had.keys()])].sort()) {
    if (!had.has(name) || !base.includes(name)) return { code: 'history-differs', migration: name };
    if (had.get(name) !== byName.get(name)) return { code: 'checksum', migration: name };
  }
  return { kind: forward.length === 0 ? 'same' : 'forward', point, base, forward, evidence, releases };
}

/**
 * How large a backup the dashboard restores (ADR 1082). The whole file is held
 * in memory, decrypted and unpacked, so both are bounded: the file before it is
 * read, the unpacked rows inside zlib. A real install's daily backup measured
 * 0.86 MB (2026-12-28); 200 MB of rows measured about 600 MB above the
 * process's baseline while opened, against a 4 GB heap.
 */
export const MAX_RESTORE_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_RESTORE_TEXT_BYTES = 256 * 1024 * 1024;

export function isRefusal(route: RestoreRoute | RestoreRefusal): route is RestoreRefusal {
  return 'code' in route;
}

/** A table as the rebuilt schema has it, and as the backup holds it. */
export interface TableShape {
  name: string;
  columns: readonly string[];
}

/**
 * Where the rebuilt point and the backup disagree, or an empty list. The
 * backup's columns are read off its rows: every row of a dump carries every
 * column (`database.ts:readTable`), so a table with rows names them all; an
 * empty one says nothing about its columns, only that it exists.
 */
export function structureMismatch(rebuilt: readonly TableShape[], backup: readonly { name: string; rows: readonly unknown[] }[]): string[] {
  const problems: string[] = [];
  const here = new Map(rebuilt.map((t) => [t.name, new Set(t.columns)]));
  const there = new Set(backup.map((t) => t.name));
  for (const name of [...here.keys()].sort()) if (!there.has(name)) problems.push(`table ${name} is missing from the backup`);
  for (const table of backup) {
    const columns = here.get(table.name);
    if (!columns) {
      problems.push(`table ${table.name} is not in the rebuilt schema`);
      continue;
    }
    for (const row of table.rows) {
      const keys = Object.keys(row as Record<string, unknown>);
      const extra = keys.filter((k) => !columns.has(k));
      const missing = [...columns].filter((c) => !keys.includes(c));
      if (extra.length > 0 || missing.length > 0) {
        problems.push(`table ${table.name}: columns differ (${[...extra.map((c) => `+${c}`), ...missing.map((c) => `-${c}`)].join(', ')})`);
        break;
      }
    }
  }
  return problems;
}

/* The schemas a restore makes and keeps, named so nothing else can be taken for one. */
const SCHEMA_NAME = /^renaski_(restore|previous|undone)_[a-z0-9]{8,32}$/;

export function isRestoreSchema(name: string): boolean {
  return SCHEMA_NAME.test(name);
}

const stamp = (now: Date) => now.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
export const scratchSchemaName = (token: string) => `renaski_restore_${token}`;
export const previousSchemaName = (now: Date) => `renaski_previous_${stamp(now)}`;
export const undoneSchemaName = (now: Date) => `renaski_undone_${stamp(now)}`;

/**
 * The swap the next start makes, written by the page once the rows are in and
 * brought forward (`restore/pending.json`). Nothing in it is personal or
 * secret: schema names, the backup's time and counts.
 */
export const PendingSwapSchema = z.object({
  v: z.literal(1),
  kind: z.enum(['restore', 'undo']),
  /** The schema that becomes `public`. */
  incoming: z.string().refine(isRestoreSchema),
  /** The name the live `public` schema is kept under. */
  outgoingAs: z.string().refine(isRestoreSchema),
  /** The newest migration the incoming schema must be at. */
  finalMigration: z.string().min(1),
  stagedAt: z.string(),
  backup: z.object({ createdAt: z.string(), point: z.string(), rows: z.number().int().nonnegative(), evidence: z.enum(['listed', 'released', 'kept']) }),
});
export type PendingSwap = z.infer<typeof PendingSwapSchema>;

/** What the last swap did, kept until the person keeps the restored data or undoes it (`restore/result.json`). */
export const SwapResultSchema = z.object({
  v: z.literal(1),
  kind: z.enum(['restore', 'undo']),
  /** Where the data that was live before the swap is kept. */
  keptAs: z.string().refine(isRestoreSchema),
  swappedAt: z.string(),
  safetyCopy: z.string().nullable(),
  backup: PendingSwapSchema.shape.backup,
});
export type SwapResult = z.infer<typeof SwapResultSchema>;

export type SwapAction =
  | { act: 'swap' }
  /** The swap committed but the start stopped before it said so: only the files are left to write. */
  | { act: 'finish' }
  | { act: 'abandon'; why: 'incoming-missing' | 'outgoing-taken' };

/** What a start does with a pending swap, from the schemas the database holds. */
export function swapAction(pending: PendingSwap, schemas: ReadonlySet<string>): SwapAction {
  const incoming = schemas.has(pending.incoming);
  const outgoing = schemas.has(pending.outgoingAs);
  if (incoming && !outgoing) return { act: 'swap' };
  if (!incoming && outgoing) return { act: 'finish' };
  return { act: 'abandon', why: incoming ? 'outgoing-taken' : 'incoming-missing' };
}

/**
 * Whether the disk can hold a step, from measured numbers: what is free, and
 * what the step writes. Nothing is a fixed ratio: the page measures the
 * restored schema, the live one and the last backup's file.
 */
export function diskEnough(freeBytes: number, needBytes: number): boolean {
  return Number.isFinite(freeBytes) && freeBytes >= needBytes;
}
