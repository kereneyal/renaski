// Which pg_dump the migration drill may compare schemas with (pure; `migration-drill.ts` does the I/O).
//
// The drill compares `pg_dump --schema-only` text between databases, so the client must be the server's own
// release: major.minor, not just the major. An older minor can print what the server keeps for itself as if it were
// schema — PostgreSQL 16.16 stores an internal `pg_attver=<WAL position>` in pg_attribute.attoptions
// (CVE-2026-6460); pg_dump 16.16 leaves it out, pg_dump 16.15 prints it, and two identical schemas then differ.
// A newer minor is refused too: the comparison is only proven for the server's own release.

export interface PgVersion {
  major: number;
  minor: number;
}

/** What running one candidate's `--version` gave: its output, or null and why it could not be run. */
export interface PgDumpProbe {
  path: string;
  output: string | null;
  error?: string;
}

export type PgDumpChoice = { kind: 'match'; path: string; version: PgVersion; rejected: string[] } | { kind: 'none'; rejected: string[] };

const VERSION = /\bPostgreSQL\)?\s+(\d+)\.(\d+)(?![.\d])/;

/** `pg_dump (PostgreSQL) 16.16`, `postgres (PostgreSQL) 16.16`, `PostgreSQL 16.16 on …` → 16.16; anything else → null. */
export function parsePgVersion(text: string): PgVersion | null {
  const m = VERSION.exec(text);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return Number.isSafeInteger(major) && Number.isSafeInteger(minor) ? { major, minor } : null;
}

export function formatPgVersion(v: PgVersion): string {
  return `${v.major}.${v.minor}`;
}

/** The candidates in the order they are tried: the PATH's pg_dump, then the usual install folders, each version folder of them. */
export function pgDumpCandidates(listDir: (dir: string) => string[] | null): string[] {
  const candidates = ['pg_dump'];
  for (const base of ['/usr/lib/postgresql', '/opt/homebrew/opt', '/usr/local/opt']) {
    for (const entry of listDir(base) ?? []) candidates.push(`${base}/${entry}/bin/pg_dump`);
  }
  return candidates;
}

/** The first candidate whose version is exactly the server's; every other one with the reason it was passed over. */
export function choosePgDump(server: PgVersion, probes: readonly PgDumpProbe[]): PgDumpChoice {
  const rejected: string[] = [];
  for (const probe of probes) {
    if (probe.output === null) {
      rejected.push(`${probe.path}: not run (${probe.error ?? 'failed'})`);
      continue;
    }
    const version = parsePgVersion(probe.output);
    if (!version) {
      rejected.push(`${probe.path}: no version in "${probe.output.trim().slice(0, 80)}"`);
      continue;
    }
    if (version.major === server.major && version.minor === server.minor) return { kind: 'match', path: probe.path, version, rejected };
    rejected.push(`${probe.path}: ${formatPgVersion(version)}, not ${formatPgVersion(server)}`);
  }
  return { kind: 'none', rejected };
}

/**
 * What the drill does with the choice. `ok: false` stops it before any comparison (DRILL_REQUIRE_PG_DUMP=1 and no
 * exact match, or a server version that could not be read); otherwise `pgDump` is the tool, or null for the catalog
 * fingerprint alone. `line` names versions and paths only, never a connection string.
 */
export function pgDumpDecision(server: PgVersion | null, choice: PgDumpChoice | null, required: boolean): { ok: boolean; pgDump: string | null; line: string } {
  if (!server) {
    const line = 'pg_dump: the server version could not be read';
    return required ? { ok: false, pgDump: null, line: `${line}, and pg_dump is required (DRILL_REQUIRE_PG_DUMP=1)` } : { ok: true, pgDump: null, line: `${line} — the schema is compared by catalog fingerprint only` };
  }
  if (choice?.kind === 'match') {
    return { ok: true, pgDump: choice.path, line: `pg_dump: ${choice.path} (${formatPgVersion(choice.version)}) for server ${formatPgVersion(server)}` };
  }
  const why = choice?.rejected.length ? ` (passed over: ${choice.rejected.join('; ')})` : '';
  if (required) return { ok: false, pgDump: null, line: `pg_dump ${formatPgVersion(server)} is required (DRILL_REQUIRE_PG_DUMP=1) and was not found${why}` };
  return { ok: true, pgDump: null, line: `pg_dump: none matches server ${formatPgVersion(server)}${why} — the schema is compared by catalog fingerprint only` };
}
