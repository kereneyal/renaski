/*
 * What a desktop payload may carry (ADR 1064), as an explicit list. Pure: the
 * stage script hands it the clean checkout's tracked files and the build's
 * output, and copies only what `selectPayload` returns. Nothing outside these
 * rules is ever copied, whatever the folder holds; the forbidden rules
 * (`rules.ts`) run on top, so an allowed path that is also forbidden is a
 * refusal, never a copy.
 */

/**
 * Where a payload file must come from: tracked by git; written by `npm run
 * build` and never tracked; or installed by `npm ci --omit=dev` from the
 * tracked lockfile for the target architecture (`node_modules/` only).
 */
export type PayloadOrigin = 'git' | 'build' | 'install';

interface AllowRule {
  /** An exact path, or a folder when it ends with `/`. */
  path: string;
  origin: PayloadOrigin;
  why: string;
  /** Paths under `path` that stay out, each with its reason. */
  except?: readonly { re: RegExp; why: string }[];
}

/**
 * The scripts a desktop install runs: the launcher's daily backup
 * (`local/launcher.ts:takeSnapshot`), the erase / export command, the
 * Docker import, the upgrade guard's reader and the migration step
 * (`desktop-migrate`, ADR 1068) with the two runner modules it loads. The
 * runner's CLI, its data and its drill stay developer tools.
 */
const RUNTIME_SCRIPTS = ['backup', 'data', 'db-import', 'migration-state', 'desktop-migrate', 'migration-runner/plan', 'migration-runner/runner'] as const;

const ALLOW_RULES: readonly AllowRule[] = [
  { path: 'package.json', origin: 'git', why: 'name, version and the dependency list' },
  { path: 'package-lock.json', origin: 'git', why: 'the exact dependency tree the runtime is installed from' },
  { path: 'LICENSE', origin: 'git', why: 'licence' },
  { path: 'THIRD_PARTY_NOTICES.md', origin: 'git', why: 'third-party licences' },
  { path: 'src/web/LICENSE-lucide.txt', origin: 'git', why: 'the ISC notice for the icon paths compiled into dist/web/icons.js: a notice that has to travel with them' },
  { path: 'prisma/schema.prisma', origin: 'git', why: 'the schema the client and migrations follow' },
  {
    path: 'node_modules/',
    origin: 'install',
    why: 'production dependencies, installed from package-lock.json for the target architecture, with the native parts the build prepared (Postgres links); the Prisma CLI, its schema engine and the query compilers of other databases are removed before staging, and no Prisma engine ships (ADR 1069, ADR 1071)',
    except: [
      { re: /^node_modules\/\.bin\//, why: 'command shims: the app runs no package script' },
      { re: /^node_modules\/\.package-lock\.json$/, why: "npm's own record of this install, with registry addresses" },
      { re: /^node_modules\/\.cache\//, why: 'a cache' },
      // What a publisher left in a package that is not the package: reviewed hit by hit (P1-4), each one named.
      { re: /^node_modules\/(?:@[^/]+\/)?[^/]+\/\.(?:github|claude)\//, why: "a publisher's repository settings and artwork (.github), or stray agent settings (.claude), published by accident" },
      { re: /^node_modules\/pino-pretty\/demo\.png$/, why: "a screenshot in pino-pretty's package" },
      // Documentation and type declarations: read by people and by the TypeScript compiler, loaded by nothing at run time.
      // Their examples hold home folders and key headers, which the gate would have to excuse one by one.
      { re: /\.d\.[cm]?ts$/, why: 'type declarations: nothing loads them at run time' },
      { re: /(?:^|\/)(?:README|CHANGELOG|HISTORY)(?:[-_.][^/]*)?$/i, why: 'a package’s readme or changelog: documentation, not code (its LICENSE stays)' },
      { re: /^node_modules\/embedded-postgres\/docs\//, why: "the wrapper package's README artwork (since 16.16.0-beta.19): documentation, not code, and unapproved media" },
    ],
  },
  {
    path: 'desktop/dist/',
    origin: 'build',
    why: 'the Electron main process, compiled (desktop/): the app starts here',
    except: [{ re: /\.map$/, why: 'source maps' }],
  },
  { path: 'prisma/migrations/', origin: 'git', why: 'the migration runner applies these on every start (desktop-migrate.js, ADR 1068)' },
  {
    path: 'src/web/public/',
    origin: 'git',
    why: 'browser modules, styles, fonts and vendored viewers, served from this path (web/app.ts:serveStatic)',
    except: [{ re: /^src\/web\/public\/help\//, why: 'tutorial media: not approved for packaging (privacy and licensing review pending)' }],
  },
  {
    path: 'dist/',
    origin: 'build',
    why: 'the compiled application',
    except: [
      { re: /\.map$/, why: 'source maps: debugging aid, not needed at runtime' },
      { re: /\.test\.js$/, why: 'compiled tests' },
      { re: /^dist\/isolation\//, why: 'test isolation (ADR 1077): test and drill tooling, never part of the app' },
      { re: /(^|\/)fixtures\//, why: 'test fixtures' },
      { re: /^dist\/location-corpus\.json$/, why: 'a test corpus, read by tests only' },
      { re: /^dist\/tutorial-studio\//, why: 'the tutorial capture tool: a developer tool that names local paths' },
      { re: /^dist\/packaging\//, why: 'this gate: a build tool, not part of the app' },
      { re: /^dist\/desktop-shell\//, why: "the shell's policy, shipped with desktop/dist" },
      {
        re: new RegExp(`^dist/scripts/(?!(?:${RUNTIME_SCRIPTS.join('|')})\\.js$)`),
        why: 'developer and operator scripts: only the ones a desktop install runs are kept',
      },
    ],
  },
];

export interface PayloadCandidate {
  /** Forward-slash path relative to the checkout's root. */
  path: string;
  origin: PayloadOrigin;
  /** Set on a symbolic link: where it points, as written. Only an `install` link is ever included. */
  link?: string;
}

export interface PayloadSelection {
  included: string[];
  /** The included paths that are links, with their targets. */
  includedLinks: Map<string, string>;
  /** A path some rule names but that stays out, with the reason — never a refusal. */
  excluded: { path: string; why: string }[];
  /** A path the rules allow that came from the wrong place: a tracked file under `dist/`, a built file elsewhere. */
  wrongOrigin: string[];
}

function ruleFor(path: string): AllowRule | undefined {
  return ALLOW_RULES.find((rule) => (rule.path.endsWith('/') ? path.startsWith(rule.path) : path === rule.path));
}

/** Which candidates go into the payload. A path no rule names is simply not taken. */
export function selectPayload(candidates: readonly PayloadCandidate[]): PayloadSelection {
  const included: string[] = [];
  const includedLinks = new Map<string, string>();
  const excluded: { path: string; why: string }[] = [];
  const wrongOrigin: string[] = [];
  for (const { path, origin, link } of candidates) {
    const rule = ruleFor(path);
    if (!rule) continue;
    const exception = rule.except?.find(({ re }) => re.test(path));
    if (exception) {
      excluded.push({ path, why: exception.why });
      continue;
    }
    if (rule.origin !== origin) {
      wrongOrigin.push(path);
      continue;
    }
    // A link rides along only inside the installed dependencies, where a package ships its own (Postgres's libraries).
    if (link !== undefined && origin !== 'install') {
      wrongOrigin.push(path);
      continue;
    }
    included.push(path);
    if (link !== undefined) includedLinks.set(path, link);
  }
  return { included: included.sort(), includedLinks, excluded, wrongOrigin };
}

/** The rules as lines, for the stage script's report and the ADR's reader. */
export function describeAllowlist(): string[] {
  return ALLOW_RULES.map((rule) => `${rule.path} (${rule.origin}): ${rule.why}`);
}
