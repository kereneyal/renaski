/*
 * The Prisma variables a desktop process refuses (ADR 1064; vulnerability
 * review 2026-12-02). Pure. Prisma reads several variables that replace the
 * engine it loads, switch the kind of engine, point its download at another
 * server, or point a command at another schema. Any of them in a desktop
 * process would run code the package does not carry, or a schema whose
 * provider is not `postgresql` (the SQL Server driver is the one way into the
 * copy of OpenSSL the Prisma 6 engines linked; ADR 1071 ships no engine). The app's own environment is built key by
 * key (`desktop-shell/policy.ts:launcherEnv`), so in a packaged app such a
 * variable can only come from someone starting a process by hand; it is
 * refused, by name, never silently unset and never with its value.
 *
 * Outside desktop mode nothing here applies: `npm start`, CI, Docker and the
 * build (`desktop-build.ts` sets PRISMA_CLI_BINARY_TARGETS for the engines'
 * postinstall) keep using these variables as Prisma documents them.
 */

/**
 * The one Prisma variable a desktop process may carry, and only with this
 * value: the shell points the engine download at a closed port, so a command
 * that ever tried to fetch an engine fails instead of reaching the network.
 */
export const DESKTOP_PRISMA_MIRROR = { name: 'PRISMA_ENGINES_MIRROR', value: 'http://127.0.0.1:9' } as const;

export type PrismaOverrideKind = 'engine-path' | 'engine-type' | 'download' | 'schema' | 'remote' | 'build';

/**
 * Every engine-relevant variable Prisma 6.19 reads (`prisma`, `@prisma/client`, `@prisma/engines`,
 * `@prisma/fetch-engine`, `@prisma/get-platform`), and the legacy names older releases read. Listed for the
 * record and the tests; the rule itself refuses every `PRISMA_*` name, so a variable added by a later Prisma is
 * refused before anyone lists it.
 */
export const PRISMA_ENGINE_OVERRIDES: Readonly<Record<string, PrismaOverrideKind>> = {
  PRISMA_QUERY_ENGINE_LIBRARY: 'engine-path',
  PRISMA_QUERY_ENGINE_BINARY: 'engine-path',
  PRISMA_SCHEMA_ENGINE_BINARY: 'engine-path',
  PRISMA_MIGRATION_ENGINE_BINARY: 'engine-path',
  PRISMA_INTROSPECTION_ENGINE_BINARY: 'engine-path',
  PRISMA_FMT_BINARY: 'engine-path',
  PRISMA_CLIENT_ENGINE_TYPE: 'engine-type',
  PRISMA_CLI_QUERY_ENGINE_TYPE: 'engine-type',
  PRISMA_QUERY_ENGINE_TYPE: 'engine-type',
  PRISMA_CLIENT_FORCE_WASM: 'engine-type',
  PRISMA_ENGINES_MIRROR: 'download',
  PRISMA_BINARIES_MIRROR: 'download',
  PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING: 'download',
  PRISMA_SCHEMA: 'schema',
  PRISMA_DML_PATH: 'schema',
  PRISMA_CLIENT_DATA_PROXY_CLIENT_VERSION: 'remote',
  PRISMA_GENERATE_DATAPROXY: 'remote',
  PRISMA_GENERATE_ACCELERATE: 'remote',
  PRISMA_CLI_BINARY_TARGETS: 'build',
  PRISMA_GENERATE_NO_ENGINE: 'build',
  PRISMA_GENERATE_SKIP_AUTOINSTALL: 'build',
  PRISMA_SKIP_POSTINSTALL_GENERATE: 'build',
};

/** A variable name as Prisma, a shell or a careless copy might spell it: compatibility forms folded, upper case, every run of other characters one underscore. */
function folded(name: string): string {
  return name.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

/** Whether a name is, or looks like, a Prisma variable: `PRISMA_…` in any case, with dashes, dots or full-width letters. */
export function looksLikePrismaVariable(name: string): boolean {
  const f = folded(name);
  return f === 'PRISMA' || f.startsWith('PRISMA_');
}

/** A name fit to print: what is not plain printable ASCII is escaped, so a name cannot forge a line of the refusal. */
function printable(name: string): string {
  return /^[\x21-\x7e]+$/.test(name) ? name : JSON.stringify(name).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * Every Prisma variable this desktop environment carries and may not, by name. Empty for an environment the
 * app built itself. Never reads a value out except to compare the one allowed mirror.
 */
export function prismaOverrideProblems(env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  for (const name of Object.keys(env).sort()) {
    if (!looksLikePrismaVariable(name)) continue;
    if (name === DESKTOP_PRISMA_MIRROR.name && env[name] === DESKTOP_PRISMA_MIRROR.value) continue;
    const kind = PRISMA_ENGINE_OVERRIDES[folded(name)];
    problems.push(
      `${printable(name)} is set; a desktop process runs only the Prisma engines and schema it ships${kind ? ` (this variable changes the ${KIND_WORDS[kind]})` : ''}`,
    );
  }
  return problems;
}

const KIND_WORDS: Readonly<Record<PrismaOverrideKind, string>> = {
  'engine-path': 'engine file that is loaded',
  'engine-type': 'kind of engine that is loaded',
  download: 'place an engine is downloaded from',
  schema: 'schema a command reads',
  remote: 'engine for a remote one',
  build: 'build of the client or the engines',
};
