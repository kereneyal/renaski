import { scanText as scanCredentials } from '../secret-scan';

/*
 * What may never be in a desktop payload (ADR 1064), by path and by content.
 * Pure. A finding says the path, the line and the rule — never the matched
 * value, so a report or a CI log cannot become the leak it reports.
 */

export interface ContentFinding {
  line: number;
  rule: string;
}

/** File names a Renaski install, a Postgres cluster or a developer's machine writes, and that never ship. */
const FORBIDDEN_NAMES = new Map<string, string>([
  ['db.json', 'built-in database credentials'],
  ['secrets.json', 'secret store file'],
  ['secrets.sealed.json', 'sealed secret store file (Windows)'],
  ['secret-key.json', 'wrapped protection key (Windows)'],
  ['Local State', 'Electron safeStorage key state'],
  ['applypack.pid', 'launcher lock file'],
  ['stop-requested', 'launcher stop request'],
  ['initdb-password', 'database password file'],
  ['postmaster.pid', 'Postgres runtime file'],
  ['postmaster.opts', 'Postgres runtime file'],
  ['PG_VERSION', 'Postgres data directory'],
  ['pg_hba.conf', 'Postgres data directory'],
  ['pg_ident.conf', 'Postgres data directory'],
  ['postgresql.auto.conf', 'Postgres data directory'],
  ['.privacy-terms', 'private search terms'],
  ['.privacy-term-hashes.json', 'private search term hashes'],
  ['.npmrc', 'package registry credentials'],
  ['.netrc', 'credentials'],
  ['.git-credentials', 'credentials'],
  ['credentials.json', 'credentials'],
  ['token.json', 'credentials'],
  ['id_rsa', 'SSH key'],
  ['id_ed25519', 'SSH key'],
  ['id_ecdsa', 'SSH key'],
  ['.DS_Store', 'Finder metadata (lists folder contents)'],
  ['Thumbs.db', 'Explorer thumbnail cache'],
]);

/** Extensions that are data, keys, models or personal documents. */
const FORBIDDEN_EXTENSIONS = new Map<string, string>([
  ['jcbk', 'Renaski encrypted backup'],
  ['dump', 'database dump'],
  ['pgdump', 'database dump'],
  ['backup', 'backup file'],
  ['bak', 'backup file'],
  ['sqlite', 'database file'],
  ['sqlite3', 'database file'],
  ['db', 'database file'],
  ['pem', 'key or certificate'],
  ['key', 'private key'],
  ['p12', 'key or certificate'],
  ['pfx', 'key or certificate'],
  ['cer', 'certificate'],
  ['crt', 'certificate'],
  ['der', 'certificate'],
  ['p8', 'private key'],
  ['mobileprovision', 'signing profile'],
  ['provisionprofile', 'signing profile'],
  ['keychain', 'keychain'],
  ['keychain-db', 'keychain'],
  ['gpg', 'encrypted or key file'],
  ['kdbx', 'password database'],
  ['gguf', 'AI model weights'],
  ['ggml', 'AI model weights'],
  ['safetensors', 'AI model weights'],
  ['onnx', 'AI model weights'],
  ['ckpt', 'AI model weights'],
  ['pt', 'AI model weights'],
  ['eml', 'saved email'],
  ['mbox', 'mailbox'],
  ['msg', 'saved email'],
  ['log', 'log file'],
  ['har', 'recorded web session'],
  ['pcap', 'network capture'],
  ['vtt', 'transcript or subtitles'],
  ['srt', 'transcript or subtitles'],
  ['pdf', 'document (a resume, a letter)'],
  ['doc', 'document (a resume, a letter)'],
  ['docx', 'document (a resume, a letter)'],
  ['rtf', 'document'],
  ['odt', 'document'],
  ['csv', 'table of rows (an export)'],
  ['tsv', 'table of rows (an export)'],
  ['xlsx', 'spreadsheet'],
]);

/** Pictures, audio and video show what a screen or a microphone held: none ships unless approved by path and hash. */
const MEDIA_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'bmp', 'tiff', 'svg', 'webm', 'mp4', 'mov', 'm4v', 'avi', 'mkv', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac']);

/**
 * Media reviewed and approved for the payload: path → SHA-256. A changed
 * file is a new file and needs a new approval.
 */
export const APPROVED_MEDIA: ReadonlyMap<string, string> = new Map([
  // The app's mark (renaski-mark.source.md): a drawn logo, no screen content.
  ['src/web/public/renaski-mark.png', '71bbf0fbadab7ec7433c158447488bc7b2bf01f9d7c04d385f1c78d0c595b9e7'],
  // Quantum Sphinx in-app brand: the symbol and two wordmarks, approved by the owner for exactly these bytes.
  ['src/web/public/brand/Renaski-Quantum-Minimal-NB3-Recovery-Candidate-01.svg', '55c917bbcb3d9ee98d3a8cc915f2c832466ec5c3b3b2352ddc89e5c8a1c7c87a'],
  ['src/web/public/brand/W2-A-balanced-quantum-purple-on-white.svg', '43f986c9548184fe7d1757d580283e769cd16f28070a9228db93d5b49a25eff6'],
  ['src/web/public/brand/W2-A-balanced-white-on-quantum-black.svg', 'e442e7ab8491183e7c0e4ebbb7639f0044618c3a526faaa2c4d3da3b603b4845'],
]);

/**
 * The approved hash for a media file, found by the path it has in the
 * repository: a payload keeps those paths under its own app folder
 * (`…/Resources/app/src/web/public/renaski-mark.png`), so the repository path
 * may be the whole path or its end.
 */
function approvedMediaHash(path: string): string | undefined {
  for (const [approved, hash] of APPROVED_MEDIA) if (path === approved || path.endsWith(`/${approved}`)) return hash;
  return undefined;
}

/** Folder names that hold a repository's history, an agent's state, a database cluster, a model store or local output. */
const FORBIDDEN_SEGMENTS = new Map<string, string>([
  ['.git', 'git metadata'],
  ['.claude', 'agent state'],
  ['.worktrees', 'git worktrees'],
  ['.ollama', 'local model store'],
  ['.lmstudio', 'local model store'],
  ['.cache', 'cache'],
  ['snapshots', 'database snapshots'],
  ['logs', 'logs'],
  ['pg_wal', 'Postgres data directory'],
  ['pg_xact', 'Postgres data directory'],
  ['pg_multixact', 'Postgres data directory'],
  ['pg_tblspc', 'Postgres data directory'],
  ['.privacy', 'private terms'],
]);

/**
 * SQL ships in two places: Prisma's migrations, and the scripts the bundled
 * Postgres itself reads — `initdb` runs the ones in share/postgresql, and
 * `CREATE EXTENSION` the ones in its extension/ folder.
 */
const MIGRATION_SQL = /(^|\/)prisma\/migrations\/[^/]+\/migration\.sql$/;
const POSTGRES_OWN_SQL = /(^|\/)node_modules\/@embedded-postgres\/[^/]+\/native\/share\/postgresql\/(?:extension\/)?[^/]+\.sql$/;
/** The Windows bundle has the same scripts straight under native/share; the exception is that package's alone. */
const POSTGRES_OWN_SQL_WINDOWS = /(^|\/)node_modules\/@embedded-postgres\/windows-x64\/native\/share\/(?:extension\/)?[^/]+\.sql$/;
/** An Ollama blob is named by its digest and carries no extension. */
const MODEL_BLOB = /(^|\/)blobs\/sha256[-:][0-9a-f]{16,}$/;

/**
 * The Prisma CLI and every Prisma engine (ADR 1069, ADR 1071). The desktop app migrates with the runner (ADR 1068)
 * and, since Prisma 7, queries through the generated client and the `pg` driver adapter: no native engine ships at
 * all. The CLI's packages (the CLI, the schema engine's package and its fetcher, the engines' version record, Prisma's
 * local development server and Studio), the old generated-client folder, any query / schema / migration /
 * introspection / format engine by its file name wherever it sits, and the query compilers for the databases
 * Renaski does not use (only PostgreSQL's ships).
 */
const CLI_PACKAGES = /(?:^|\/)node_modules\/(?:prisma|\.prisma|@prisma\/(?:engines|engines-version|fetch-engine|dev|studio-core))(?:\/|$)/;
const ENGINE = /^(?:libquery_engine|query_engine|schema-engine|migration-engine|introspection-engine|prisma-fmt)(?:[-_.]|$)/;
const OTHER_QUERY_COMPILER = /(?:^|\/)node_modules\/@prisma\/client\/runtime\/query_compiler_[a-z]+_bg\.(?!postgresql\.)[a-z]+\./;

/** Why a path is the Prisma CLI, a Prisma engine, or a query compiler for another database, or null. */
export function cliOrEngine(path: string): string | null {
  if (CLI_PACKAGES.test(path)) return 'the Prisma CLI and its engines: the desktop app migrates with its own runner (ADR 1069)';
  if (ENGINE.test(path.split('/').at(-1) ?? path)) return 'a Prisma engine: the desktop app ships none, it queries through the pg driver adapter (ADR 1071)';
  if (OTHER_QUERY_COMPILER.test(path)) return "a Prisma query compiler for a database other than PostgreSQL: the app's client loads PostgreSQL's only (ADR 1071)";
  return null;
}

/**
 * The TypeScript compiler. It reaches the production install only as @prisma/client's optional peer, which the
 * repository's own devDependency satisfies, and with it the native `tsc` for the build's CPU (whether npm installs that
 * one depends on npm's version). Nothing the app runs loads either. Matched by the path a file sits at, never by an
 * SBOM name: the package, any `@typescript/typescript-<platform>` native package, nested or not, and the `tsc` /
 * `tsserver` launchers.
 */
const TYPESCRIPT_TOOLCHAIN = /(?:^|\/)node_modules\/(?:typescript|@typescript\/typescript-[^/]+)(?:\/|$)|(?:^|\/)node_modules\/\.bin\/(?:tsc|tsserver)$/;

/** Why a path is the TypeScript compiler, or null. */
export function typeScriptToolchain(path: string): string | null {
  return TYPESCRIPT_TOOLCHAIN.test(path) ? 'the TypeScript compiler: an optional peer of @prisma/client that nothing in the app loads' : null;
}

/** Whether a path may not ship, and why; `sha256` is the file's, for approved media. Null when the path is fine. */
export function forbiddenPath(path: string, sha256?: string): string | null {
  const cli = cliOrEngine(path);
  if (cli) return `forbidden: ${cli}`;
  const ts = typeScriptToolchain(path);
  if (ts) return `forbidden: ${ts}`;
  const segments = path.split('/');
  const base = segments.at(-1) ?? path;
  for (const segment of segments.slice(0, -1)) {
    const why = FORBIDDEN_SEGMENTS.get(segment);
    if (why) return `forbidden folder "${segment}": ${why}`;
  }
  const named = FORBIDDEN_NAMES.get(base);
  if (named) return `forbidden file: ${named}`;
  // A key file set aside, or one being written: it holds the wrapped key all the same.
  if (/^secret-key\.json\.(?:unusable-.+|partial)$/.test(base)) return 'forbidden file: wrapped protection key (Windows)';
  if (base === '.env' || base.startsWith('.env.')) return 'forbidden file: environment file';
  if (MODEL_BLOB.test(path)) return 'forbidden file: AI model blob';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  if (ext === 'sql' && !MIGRATION_SQL.test(path) && !POSTGRES_OWN_SQL.test(path) && !POSTGRES_OWN_SQL_WINDOWS.test(path)) return 'forbidden file: SQL outside prisma/migrations and the bundled Postgres’s own folders';
  const kind = FORBIDDEN_EXTENSIONS.get(ext);
  if (kind) return `forbidden file type .${ext}: ${kind}`;
  if (MEDIA_EXTENSIONS.has(ext)) {
    const approved = approvedMediaHash(path);
    if (!approved) return `media file not approved for packaging (.${ext})`;
    if (sha256 !== approved) return 'approved media file changed since its approval';
  }
  return null;
}

/** User names that only ever appear as examples; any other name under a home folder is a real machine's. */
const EXAMPLE_USERS = new Set([
  'runner', 'user', 'username', 'you', 'me', 'name', 'someone', 'example', 'shared', 'public', 'default',
  'jane', 'john', 'sam', 'alice', 'bob', 'node', 'test', 'testuser', 'a', 'e', 'x', 'foo', 'bar',
]);
// A home folder starts a path: "/home/privacy" inside a URL ("quad9.net/home/privacy/") is not one.
const HOME_PATH = /(?:(?<![A-Za-z0-9._~-])(?:\/Users\/|\/home\/)|[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/))([A-Za-z0-9._-]+)/g;

/** A Postgres URL with a password in it; only a random-looking one is a real credential (`db.json` writes 43 characters). */
const DB_URL = /postgres(?:ql)?:\/\/[^\s:@/'"`]+:([^\s@/'"`]+)@/g;
const MIN_DB_PASSWORD = 16;
const MIN_DB_PASSWORD_DISTINCT = 10;

function realDbPassword(password: string): boolean {
  if (/[${}]/.test(password)) return false; // a template, not a value
  return password.length >= MIN_DB_PASSWORD && new Set(password).size >= MIN_DB_PASSWORD_DISTINCT;
}

/**
 * A finding the gate would raise on a third-party file that was read and is
 * not one: the file's path, its hash (a new version of the package is a new
 * file and is read again) and the rule it is excused from, with the reason.
 */
const APPROVED_FINDINGS: readonly { path: string; sha256: string; rule: string; why: string }[] = [
  {
    path: 'node_modules/jose/dist/webapi/key/import.js',
    sha256: 'ab2f57a9db99e8d48451a8d0a8adf75379381f65b0e3e28ba6c02aa5bb3ee5fa',
    rule: 'credential: private key',
    why: 'jose 6.2.13 checks that a string it is handed starts with a PKCS#8 header: the header’s text, no key',
  },
];

/** Whether a finding on this file is one of the approved ones. */
export function findingApproved(path: string, sha256: string, rule: string): boolean {
  return APPROVED_FINDINGS.some((a) => a.rule === rule && a.sha256 === sha256 && (path === a.path || path.endsWith(`/${a.path}`)));
}

/** Credentials, a real database password, a developer's home folder: every finding in one text. */
export function contentFindings(text: string): ContentFinding[] {
  const findings: ContentFinding[] = scanCredentials('', text).map((f) => ({ line: f.line, rule: `credential: ${f.kind}` }));
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(HOME_PATH)) {
      if (!EXAMPLE_USERS.has(m[1]!.toLowerCase())) {
        findings.push({ line: i + 1, rule: 'developer home path' });
        break;
      }
    }
    for (const m of line.matchAll(DB_URL)) {
      if (realDbPassword(m[1]!)) {
        findings.push({ line: i + 1, rule: 'database URL with a password' });
        break;
      }
    }
  });
  return findings.sort((a, b) => a.line - b.line);
}

/** Runs of printable ASCII in a binary file, one per line — what `strings` shows, and where a path or a key hides. */
export function printableRuns(bytes: Uint8Array, minLength = 6): string {
  const runs: string[] = [];
  let start = -1;
  for (let i = 0; i <= bytes.length; i++) {
    const b = i < bytes.length ? bytes[i]! : 0;
    const printable = b >= 0x20 && b <= 0x7e;
    if (printable && start < 0) start = i;
    if (!printable && start >= 0) {
      if (i - start >= minLength) runs.push(Buffer.from(bytes.subarray(start, i)).toString('latin1'));
      start = -1;
    }
  }
  return runs.join('\n');
}
