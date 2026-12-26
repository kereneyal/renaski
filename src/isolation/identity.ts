import path from 'node:path';
import { PREFERRED_PORT } from '../local/db-state';

/*
 * Which database a test, a smoke run or a drill may write to (ADR 1077). Pure:
 * the caller passes what the database server itself answered and what this
 * machine says about its installs; nothing here opens a connection or a file.
 *
 * A name, a flag or an environment variable proves nothing (incident
 * 2026-12-20: the route smoke wrote into the owner's live database). A
 * database is accepted only on what the server reports about itself:
 *
 *  - who it is: a disposable database carries the marker that
 *    `scripts/disposable-db.ts` wrote into it when it created (or adopted while
 *    empty) that database, with the token of this run; or, for a run that
 *    started its own cluster (`isolated-run`), the cluster's data directory
 *    lies inside the folder that run created for itself;
 *  - where it is: the port the server listens on, its data directory and its
 *    system identifier (from pg_control) are none of an install's on this
 *    machine. A destination the server will not report is refused: identity
 *    that cannot be checked is not identity.
 *
 * The problems name ports, folders and kinds only: never a URL, a user or a
 * password.
 */

export const DISPOSABLE_MARKER_PREFIX = 'renaski-disposable:';
/** The token a run hands its processes: the database must carry exactly this one. */
export const DISPOSABLE_TOKEN_ENV = 'RENASKI_DISPOSABLE_TOKEN';
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function isDisposableToken(token: string | undefined): token is string {
  return typeof token === 'string' && TOKEN_RE.test(token);
}

/** The database comment a disposable database carries. */
export function disposableMarker(token: string): string {
  if (!isDisposableToken(token)) throw new Error('a disposable token is 16 to 128 letters, digits, - or _');
  return `${DISPOSABLE_MARKER_PREFIX}${token}`;
}

/** What the database server reported about itself (`probe.ts`). Null where it would not say. */
export interface ServerFacts {
  /** `inet_server_port()`: the port the server actually listens on, not the one in the URL. */
  port: number | null;
  /** `current_setting('data_directory')`, as the server reports it. */
  dataDirectory: string | null;
  /** `pg_control_system().system_identifier`, as text. */
  systemIdentifier: string | null;
  /** The comment on the current database (`shobj_description`). */
  marker: string | null;
  /** True when the server's address is this machine's loopback (from the URL, checked before connecting). */
  loopback: boolean;
}

/** An install on this machine: its data folder, the port its db.json names, its cluster's system identifier. */
export interface InstallFacts {
  dir: string;
  port: number | null;
  systemIdentifier: string | null;
}

export type IdentityMode =
  /** A database `disposable-db.ts` made or adopted for this run. */
  | { kind: 'disposable'; token: string | undefined }
  /** A cluster this run started in a folder of its own (CI's `npm start` job, a drill's temporary data folder). */
  | { kind: 'isolated-run'; runRoot: string };

export type IdentityVerdict = { ok: true; kind: IdentityMode['kind'] } | { ok: false; problems: string[] };

export interface IdentityInput {
  mode: IdentityMode;
  server: ServerFacts;
  installs: readonly InstallFacts[];
  /** Real path of a folder (links followed), or the path as given when it does not exist. */
  realpath(dir: string): string;
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function strictlyInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Where the server is: never an install's server, whatever the database is called. */
export function destinationProblems(
  server: ServerFacts,
  installs: readonly InstallFacts[],
  realpath: (dir: string) => string,
  /** False only for a run whose own cluster is proven by its data directory: CI's `npm start` takes 5434 when it is free. */
  refuseDefaultPort = true,
): string[] {
  const problems: string[] = [];
  if (!server.loopback) problems.push('the database server is not on this machine');
  if (server.port === null) problems.push('the server did not report the port it listens on');
  if (server.dataDirectory === null && server.systemIdentifier === null) {
    problems.push('the server reported neither its data directory nor its system identifier, so where it is cannot be checked');
  }
  const dataDir = server.dataDirectory === null ? null : realpath(server.dataDirectory);
  if (refuseDefaultPort && server.port === PREFERRED_PORT) problems.push(`the server listens on port ${PREFERRED_PORT}, where an install's built-in database answers`);
  for (const install of installs) {
    const real = realpath(install.dir);
    if (server.port !== null && install.port !== null && server.port === install.port) {
      problems.push(`the server listens on port ${server.port}, the database of the install in ${install.dir}`);
    }
    if (dataDir !== null && inside(dataDir, real)) problems.push(`the server's data directory is inside the install's data folder ${install.dir}`);
    if (server.systemIdentifier !== null && install.systemIdentifier !== null && server.systemIdentifier === install.systemIdentifier) {
      problems.push(`the server is the cluster of the install in ${install.dir} (same system identifier)`);
    }
  }
  return problems;
}

export function identityVerdict(input: IdentityInput): IdentityVerdict {
  const { server, mode } = input;
  const problems = destinationProblems(server, input.installs, input.realpath, mode.kind === 'disposable');
  const dataDir = server.dataDirectory === null ? null : input.realpath(server.dataDirectory);

  // Who it is.
  if (mode.kind === 'disposable') {
    if (!isDisposableToken(mode.token)) {
      problems.push(`${DISPOSABLE_TOKEN_ENV} is not set: create the database with scripts/disposable-db.ts, which prints it`);
    } else if (server.marker !== disposableMarker(mode.token)) {
      problems.push(
        server.marker?.startsWith(DISPOSABLE_MARKER_PREFIX)
          ? 'the database was made disposable for another run (its token differs)'
          : 'the database carries no disposable marker: only a database scripts/disposable-db.ts created, or adopted while empty, is accepted',
      );
    }
  } else {
    const root = input.realpath(mode.runRoot);
    if (dataDir === null) problems.push('the server did not report its data directory, so it cannot be shown to be this run\'s own cluster');
    else if (!strictlyInside(dataDir, root)) problems.push('the server\'s data directory is not inside the folder this run created');
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, kind: mode.kind };
}

/** pg_control begins with the cluster's 64-bit system identifier, in the machine's byte order (little-endian on every platform Renaski ships for). */
export function systemIdentifierFromControl(bytes: Uint8Array): string | null {
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
  const id = view.getBigUint64(0, true);
  return id === 0n ? null : id.toString();
}

/**
 * Which proof a smoke run gives: a database `disposable-db.ts` marked for it
 * when a token is set, else its own cluster when it started one in a folder of
 * its own (CI's `npm start` job), else nothing: the disposable check then
 * refuses with the instruction to create one.
 */
export function smokeIdentityMode(env: NodeJS.ProcessEnv): IdentityMode {
  const token = env[DISPOSABLE_TOKEN_ENV]?.trim();
  const runRoot = env.APPLYPACK_ISOLATED_RUN?.trim();
  if (!token && runRoot) return { kind: 'isolated-run', runRoot };
  return { kind: 'disposable', token };
}
