import path from 'node:path';
import { PREFERRED_PORT } from '../local/db-state';

/*
 * Refuses to let a write-heavy script run unless its database is explicitly
 * a disposable one. Pure: the caller passes the facts in. The smoke run is the
 * one that inserted into a live local database (2026-12-20), because an unset
 * DATABASE_URL falls back to the built-in database of the owner's install.
 */

export interface DisposableDatabaseFacts {
  /** The DATABASE_URL the caller set, before any fallback. */
  explicitUrl: string | undefined;
  /** True when config fell back to the built-in database of a local install. */
  usesBuiltIn: boolean;
  /** Must be exactly "1": a person states, for this run, that the database is throwaway. */
  disposableFlag: string | undefined;
  /** Set only by a run that created its own temporary folders (see isolatedRunVerdict). */
  isolated?: IsolatedRunFacts;
  /**
   * The ports the db.json of each install on this machine names
   * (install-facts.ts:installDatabases). A database on one of these servers,
   * or on the built-in database's preferred port, is an owner's live server
   * whatever the database is called: a `scratch` database created inside it
   * shares the server, its roles and its data folder (incident 2026-12-20).
   */
  installPorts: readonly number[];
}

/**
 * The facts of a run that uses the built-in database of its own temporary
 * folder, as `npm start` does in CI. Real paths; no value of a credential
 * is passed, only the names of the variables that hold one.
 */
export interface IsolatedRunFacts {
  /** APPLYPACK_ISOLATED_RUN: the absolute folder this run created for itself. */
  runRoot: string | undefined;
  /** The temporary folders the machine offers (RUNNER_TEMP, os.tmpdir()), real paths. */
  temporaryRoots: readonly string[];
  /** APPLYPACK_DATA_DIR, real path. */
  dataDir: string | undefined;
  /** HOME, real path. */
  home: string | undefined;
  /** TMPDIR, real path. */
  tmpDir: string | undefined;
  /** The account's own home folder from its passwd entry, not from HOME. */
  realHome: string;
  /** APPLYPACK_SECRET_STORE. */
  secretStore: string | undefined;
  /** True when DATABASE_URL is set in the environment. An isolated run uses only the built-in database of its folder. */
  explicitDatabaseUrl: boolean;
  /** Names (never values) of credential or AI-provider variables that are set. Any one refuses the run. */
  credentialVariables: readonly string[];
}

export type DisposableDatabaseVerdict = { ok: true; database: string } | { ok: false; reason: string };

/** A database name that says it is a throwaway: the names the docs and CI use. */
const DISPOSABLE_NAME = /^(scratch|smoke|test)[a-z0-9_-]*$/i;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** True only for a path strictly inside `root` (the same folder does not count). */
function strictlyInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * An isolated run may use the built-in database only when every folder it
 * uses was made for this run inside a temporary folder of the machine, and
 * nothing that reaches a real account, a real credential or an AI provider is
 * present. Pure: every value is passed in.
 */
export function isolatedRunVerdict(f: IsolatedRunFacts): { ok: true } | { ok: false; reason: string } {
  const refuse = (reason: string) => ({ ok: false as const, reason });
  if (!f.runRoot || !path.isAbsolute(f.runRoot)) return refuse('APPLYPACK_ISOLATED_RUN must name this run\'s absolute folder');
  if (!f.temporaryRoots.some((root) => strictlyInside(root, f.runRoot as string))) return refuse('the run folder is not inside a temporary folder of this machine');
  if (f.explicitDatabaseUrl) return refuse('DATABASE_URL is set; an isolated run uses only the built-in database of its own folder');
  if (!f.dataDir || !strictlyInside(f.runRoot, f.dataDir)) return refuse('APPLYPACK_DATA_DIR is not a folder this run created');
  if (!f.home || !strictlyInside(f.runRoot, f.home) || f.home === f.realHome) return refuse('HOME is not this run\'s temporary folder');
  if (!f.tmpDir || !strictlyInside(f.runRoot, f.tmpDir)) return refuse('TMPDIR is not this run\'s temporary folder');
  if (f.secretStore !== 'file') return refuse('APPLYPACK_SECRET_STORE must be file');
  if (f.credentialVariables.length > 0) return refuse(`credential or AI-provider variables are set: ${f.credentialVariables.join(', ')}`);
  return { ok: true };
}

export function disposableDatabaseVerdict(facts: DisposableDatabaseFacts): DisposableDatabaseVerdict {
  if (facts.usesBuiltIn) {
    if (!facts.isolated) return { ok: false, reason: 'the built-in database of a local install is in use' };
    if (facts.disposableFlag !== '1') return { ok: false, reason: 'SMOKE_DISPOSABLE_DATABASE=1 is not set' };
    const isolated = isolatedRunVerdict(facts.isolated);
    if (!isolated.ok) return { ok: false, reason: `the built-in database is refused: ${isolated.reason}` };
    return { ok: true, database: 'the built-in database of this run\'s temporary folder' };
  }
  if (facts.disposableFlag !== '1') return { ok: false, reason: 'SMOKE_DISPOSABLE_DATABASE=1 is not set' };
  if (!facts.explicitUrl || facts.explicitUrl.trim().length === 0) return { ok: false, reason: 'DATABASE_URL is not set explicitly' };
  let url: URL;
  try {
    url = new URL(facts.explicitUrl);
  } catch {
    return { ok: false, reason: 'DATABASE_URL is not a valid URL' };
  }
  if (!LOCAL_HOSTS.has(url.hostname)) return { ok: false, reason: 'the database is not on this machine' };
  const port = url.port === '' ? 5432 : Number(url.port);
  if (port === PREFERRED_PORT || facts.installPorts.includes(port)) {
    return { ok: false, reason: `port ${port} is the database server of a Renaski install on this machine; a throwaway database runs on a server of its own` };
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!DISPOSABLE_NAME.test(database)) return { ok: false, reason: 'the database name does not say it is disposable (scratch, smoke or test)' };
  return { ok: true, database };
}

/** Throws before any write when the database is not a disposable one. */
export function assertDisposableDatabase(facts: DisposableDatabaseFacts): string {
  const verdict = disposableDatabaseVerdict(facts);
  if (!verdict.ok) throw new Error(`refusing to write: ${verdict.reason}`);
  return verdict.database;
}
