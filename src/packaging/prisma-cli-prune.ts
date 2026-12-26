/*
 * Which installed packages are the Prisma CLI and what only it needs, and so leave
 * the desktop payload (ADR 1069, phase 4 of ADR 1067). Pure. The desktop app
 * migrates with the runner (ADR 1068) and talks to the database through the
 * generated client and the pg driver adapter (ADR 1071); the CLI (`prisma`), the schema engine it
 * runs (`@prisma/engines`) and the packages only they reach are never loaded by it.
 *
 * The set is derived from the installed packages' own manifests: everything the
 * CLI reaches that no other production dependency reaches. The build compares what
 * was derived with `EXPECTED_CLI_ONLY` and stops if they differ, so a Prisma update
 * that moves a package across the line needs a person to look at it. The forbidden
 * rules (`rules.ts:cliOrEngine`) then refuse any of it in the finished app.
 */

/** One installed package, as its folder and its package.json say. */
export interface InstalledPackage {
  /** Forward-slash folder below the install: `node_modules/a` or `node_modules/a/node_modules/b`. */
  path: string;
  dependencies?: Readonly<Record<string, string>>;
  optionalDependencies?: Readonly<Record<string, string>>;
  peerDependencies?: Readonly<Record<string, string>>;
  peerDependenciesMeta?: Readonly<Record<string, { optional?: boolean }>>;
}

/** The packages the desktop app never runs: the Prisma CLI. Its schema engine comes with it (`@prisma/engines`). */
export const CLI_ROOTS: readonly string[] = ['prisma'];

/** The package name a folder holds: the part after its last `node_modules/`. */
export function packageName(folder: string): string {
  return folder.slice(folder.lastIndexOf('node_modules/') + 'node_modules/'.length);
}

/** Where Node finds `name` from the package in `from` (the install root is ''): its own node_modules, then each parent's. */
export function resolveFrom(from: string, name: string, installed: ReadonlySet<string>): string | null {
  let dir = from;
  for (;;) {
    const candidate = dir ? `${dir}/node_modules/${name}` : `node_modules/${name}`;
    if (installed.has(candidate)) return candidate;
    if (!dir) return null;
    const cut = dir.lastIndexOf('/node_modules/');
    dir = cut < 0 ? '' : dir.slice(0, cut);
  }
}

/** The names a package asks for: its dependencies, the optional ones that are installed, and its peers that are not optional. */
function asked(p: InstalledPackage): string[] {
  const peers = Object.keys(p.peerDependencies ?? {}).filter((n) => !p.peerDependenciesMeta?.[n]?.optional);
  return [...Object.keys(p.dependencies ?? {}), ...Object.keys(p.optionalDependencies ?? {}), ...peers];
}

/** Every installed folder reachable from `roots` (names resolved from the install root). */
export function reachable(packages: readonly InstalledPackage[], roots: readonly string[]): Set<string> {
  const byPath = new Map(packages.map((p) => [p.path, p]));
  const installed = new Set(byPath.keys());
  const seen = new Set<string>();
  const queue = roots.map((n) => resolveFrom('', n, installed)).filter((p): p is string => p !== null);
  while (queue.length > 0) {
    const at = queue.pop()!;
    if (seen.has(at)) continue;
    seen.add(at);
    for (const name of asked(byPath.get(at)!)) {
      const next = resolveFrom(at, name, installed);
      if (next && !seen.has(next)) queue.push(next);
    }
  }
  return seen;
}

export interface CliPlan {
  /** Folders to remove, sorted. */
  folders: string[];
  /** Folders the app's own dependencies reach (what stays), for the report. */
  kept: number;
}

export class CliPruneError extends Error {}

/**
 * The folders only the CLI reaches. `rootDependencies` are the names the app's package.json lists (dependencies and
 * optional ones). A CLI root the app itself depends on through another package is refused: removing it would break that package.
 */
export function planCliPrune(packages: readonly InstalledPackage[], rootDependencies: readonly string[]): CliPlan {
  const installed = new Set(packages.map((p) => p.path));
  for (const root of CLI_ROOTS) if (!resolveFrom('', root, installed)) throw new CliPruneError(`${root} is not installed: the build needs it to make the client, so its absence means the install is not the one expected`);
  const appRoots = rootDependencies.filter((n) => !CLI_ROOTS.includes(n));
  const app = reachable(packages, appRoots);
  const cli = reachable(packages, CLI_ROOTS);
  for (const root of CLI_ROOTS) {
    const at = resolveFrom('', root, installed)!;
    if (app.has(at)) throw new CliPruneError(`${root} is reached by the app's own dependencies, so it cannot leave the payload`);
  }
  const folders = [...cli].filter((f) => !app.has(f)).sort();
  // A folder's nested packages go with it; list only the outermost, so nothing is removed twice.
  const outermost = folders.filter((f) => !folders.some((o) => o !== f && f.startsWith(`${o}/`)));
  return { folders: outermost, kept: app.size };
}

/**
 * What Prisma 7.10.1's CLI takes with it, checked against the derived plan on every build: the CLI, the schema engine's
 * package and its fetcher, the config loader, Prisma Studio and the local development server (@prisma/dev with PGlite),
 * the MySQL and postgres.js drivers the CLI's own commands load, and what they alone load. The client, the pg adapter
 * and the packages they share with the CLI (@prisma/debug among them) stay. A difference stops the build.
 * fast-deep-equal joined the list with pdfkit 0.21: its fontkit 3 no longer needs it, so only the CLI's ajv
 * (@prisma/streams-local) and find-my-way (@prisma/dev) reach it, and the payload no longer carries it.
 */
export const EXPECTED_CLI_ONLY: readonly string[] = [
  '@electric-sql/pglite',
  '@electric-sql/pglite-socket',
  '@electric-sql/pglite-tools',
  '@prisma/config',
  '@prisma/dev',
  '@prisma/engines',
  '@prisma/engines-version',
  '@prisma/fetch-engine',
  '@prisma/get-platform',
  '@prisma/query-plan-executor',
  '@prisma/streams-local',
  '@prisma/studio-core',
  '@radix-ui/primitive',
  '@radix-ui/react-compose-refs',
  '@radix-ui/react-primitive',
  '@radix-ui/react-slot',
  '@radix-ui/react-toggle',
  '@radix-ui/react-use-controllable-state',
  '@radix-ui/react-use-effect-event',
  '@radix-ui/react-use-layout-effect',
  '@standard-schema/spec',
  '@types/d3-array',
  '@types/d3-color',
  '@types/d3-delaunay',
  '@types/d3-format',
  '@types/d3-geo',
  '@types/d3-interpolate',
  '@types/d3-path',
  '@types/d3-scale',
  '@types/d3-shape',
  '@types/d3-time',
  '@types/d3-time-format',
  '@types/geojson',
  '@types/lodash',
  '@types/react',
  '@visx/curve',
  '@visx/event',
  '@visx/grid',
  '@visx/group',
  '@visx/point',
  '@visx/responsive',
  '@visx/scale',
  '@visx/shape',
  '@visx/vendor',
  'ajv',
  'aws-ssl-profiles',
  'better-result',
  'c12',
  'chokidar',
  'classnames',
  'confbox',
  'csstype',
  'd3-array',
  'd3-color',
  'd3-delaunay',
  'd3-format',
  'd3-geo',
  'd3-interpolate',
  'd3-path',
  'd3-scale',
  'd3-shape',
  'd3-time',
  'd3-time-format',
  'deepmerge-ts',
  'defu',
  'delaunator',
  'destr',
  'effect',
  'elkjs',
  'empathic',
  'env-paths',
  'exsolve',
  'fast-check',
  'fast-decode-uri-component',
  'fast-deep-equal',
  'fast-querystring',
  'fast-uri',
  'find-my-way',
  'foreground-child',
  'generate-function',
  'get-port-please',
  'giget',
  'graceful-fs',
  'grammex',
  'graphmatch',
  'iconv-lite',
  'internmap',
  'is-property',
  'jiti',
  'json-schema-traverse',
  'lodash',
  'long',
  'lru.min',
  'mysql2',
  'ohash',
  'pathe',
  'perfect-debounce',
  'pkg-types',
  'postgres',
  'prisma',
  'proper-lockfile',
  'pure-rand',
  'rc9',
  'react',
  'react-dom',
  'readdirp',
  'remeda',
  'require-from-string',
  'ret',
  'retry',
  'robust-predicates',
  'safe-regex2',
  'safer-buffer',
  'scheduler',
  'signal-exit',
  'sql-escaper',
  'std-env',
  'valibot',
  'zeptomatch',
];

export function unexpectedCliPrune(plan: CliPlan, expected: readonly string[] = EXPECTED_CLI_ONLY): { extra: string[]; missing: string[] } {
  const got = new Set(plan.folders.map(packageName));
  return { extra: [...got].filter((n) => !expected.includes(n)).sort(), missing: expected.filter((n) => !got.has(n)) };
}
