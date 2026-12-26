import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { CLI_PROVIDER_ENV_KEYS } from './ai-provider-parse';
import { ConfigSchema } from './config';
import { DATA_DIR_ENV } from './local/data-dir';
import { SECRET_STORE_ENV } from './secrets/store';

/*
 * `.env.example` is the one place a person reads which settings exist. These
 * tests keep it in step with the code: what `config.ts` parses, and every
 * variable read straight off `process.env`.
 */

const SRC = __dirname;
const EXAMPLE = readFileSync(join(SRC, '..', '.env.example'), 'utf8');

/** Documented in `.env.example`, read by something other than `config.ts`. */
const READ_ELSEWHERE: Record<string, string> = {
  GMAIL_AUTO_IMPORT_ENABLED: 'the Gmail import policy, read straight off process.env so the policy module needs no database setting (mail/gmail-import-policy.ts)',
  GEMINI_API_KEY: "the gemini_cli child's environment (ai-provider-parse.ts)",
  CLAUDE_CODE_OAUTH_TOKEN: "the claude_code child's environment (ai-provider-parse.ts)",
  [DATA_DIR_ENV]: 'the launcher, which reads .env itself (local/data-dir.ts)',
  APPLYPACK_NO_OPEN: 'the launcher (local/launcher.ts)',
  APPLYPACK_KEYCHAIN_SERVICE: 'the secret store and the desktop isolation check (local/desktop-mode.ts:keychainServiceFor)',
  APPLYPACK_SNAPSHOTS: 'the launcher (local/launcher.ts)',
  PRIVACY_GUARD_TERMS: 'the privacy guard, a developer tool and not the app (privacy/terms-source.ts)',
  PRIVACY_GUARD_TERMS_FILE: 'the privacy guard, a developer tool and not the app (privacy/terms-source.ts)',
  [SECRET_STORE_ENV]: 'the secret store, which each process picks at first use (secrets/store.ts)',
  APPLYPACK_BACKUP_KEY: 'the backup script, for a restore on another machine (backup/key.ts)',
};

/** Read off `process.env` and deliberately not in `.env.example`, with the reason. */
const UNDOCUMENTED: Record<string, string> = {
  DRILL_REQUIRE_PG_DUMP: "CI sets it for `npm run drill:migrations` (ADR 1067): a pg_dump comparison is required, not optional",
  RENASKI_EXPECTED_PENDING: "set by the desktop launcher for scripts/desktop-migrate.ts alone (ADR 1068): the migrations its guard expects the runner to apply, never a person's setting",
  CI: 'set by the CI runner, never by a person',
  RUNNER_TEMP: "GitHub Actions' own temp folder; `test:disposable serve` accepts a folder there for CI's throwaway server (scripts/disposable-db.ts)",
  OLLAMA_MODELS: "Ollama's own setting, read only to measure free disk where it keeps models (local-ai/pull.ts, ADR 1072); Renaski never sets it",
  PROGRAMDATA: "Windows' own (read case-insensitively there); where a Unicode folder with no short name gets this account's junctions (local/postgres.ts, ADR 1076)",
  LOCALAPPDATA: "Windows' own; the guided local set-up looks there for an installed Ollama (local-ai/pull.ts, ADR 1072)",
  SYSTEMROOT: "Windows' own; the desktop drill hands it to the launcher it starts with an otherwise empty environment (scripts/desktop-access-drill.ts)",
  NODE_TEST_CONTEXT: "set by node's own test runner; the diagnostics logger stays quiet under it (logger.ts)",
  HOME: "the system's own; the desktop build hands it to the npm it runs, with nothing else of the environment (scripts/desktop-build.ts)",
  TMPDIR: "the system's own; the desktop build hands it to the npm it runs (scripts/desktop-build.ts)",
  PATH: "the system's own; the login entry keeps it so the CLI engines are found at login (web/login-item-io.ts)",
  DEBRIEF_DIAGNOSTIC_CONFIRM: 'consent for exactly one paid diagnostic request, set by hand for one run (scripts/debrief-diagnostic-once.ts)',
  EDGE_TTS_PATH: 'optional explicit path to edge-tts executable for tutorial media generation (tutorial-studio/voice-synth.ts)',
  RENASKI_EDGE_TTS_BIN: 'alternative environment override for edge-tts binary (tutorial-studio/voice-synth.ts)',
  PYTHON_PATH: 'optional custom python interpreter for neural voice synthesis (tutorial-studio/voice-synth.ts)',
  PIPER_TTS_PATH: 'optional local Piper binary path for offline neural fallback (tutorial-studio/voice-synth.ts)',
  RENASKI_PIPER_BIN: 'alternative environment override for piper binary (tutorial-studio/voice-synth.ts)',
  DISPOSABLE_SERVER_URL: "a throwaway server's maintenance database, read only by scripts/disposable-db.ts create (CI's service container, ADR 1077)",
  RENASKI_PROBE_URL: "set by isolation/probe.ts for the one child process it starts to ask a database what it is; never by a person (ADR 1077)",
  SMOKE_DISPOSABLE_DATABASE: "set to 1 by a person for one run of the smoke script or the gated Gmail database test, to state that DATABASE_URL is a throwaway database (scripts/smoke-guard.ts)",
  GMAIL_DAILY_TEST_DATABASE_URL: 'a throwaway Postgres for the gated Gmail daily-scan database test; the suite is skipped without it (mail/gmail-daily.db.test.ts)',
  PIPER_MODELS_DIR: 'optional local directory containing Piper ONNX voice models (tutorial-studio/voice-synth.ts)',
};

/** `KEY=value` or `# KEY=value`: a setting shown, set or commented out. */
function exampleKeys(text: string): Set<string> {
  return new Set([...text.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!));
}

function sources(): string[] {
  return readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !e.name.includes('.test.'))
    .map((e) => relative(SRC, join(e.parentPath, e.name)).split(sep).join('/'));
}

test('every variable config.ts parses is in .env.example', () => {
  const documented = exampleKeys(EXAMPLE);
  const missing = Object.keys(ConfigSchema.shape).filter((k) => !documented.has(k));
  assert.deepEqual(missing, [], `add to .env.example: ${missing.join(', ')}`);
});

test('every variable .env.example names is read by the code', () => {
  const parsed = new Set(Object.keys(ConfigSchema.shape));
  const stale = [...exampleKeys(EXAMPLE)].filter((k) => !parsed.has(k) && !(k in READ_ELSEWHERE));
  assert.deepEqual(stale, [], `nothing reads: ${stale.join(', ')} — delete it, or name its reader in READ_ELSEWHERE`);
});

test('every variable read off process.env is in .env.example or has a reason not to be', () => {
  // A CLI engine's own settings pass through to its child untouched; the
  // engine's setup guide names them, not ours (docs/ai-engines.md).
  const passThrough = new Set(Object.values(CLI_PROVIDER_ENV_KEYS).flat());
  const documented = exampleKeys(EXAMPLE);
  const undocumented = new Set<string>();
  for (const file of sources()) {
    const text = readFileSync(join(SRC, file), 'utf8');
    for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
      const key = m[1]!;
      if (!documented.has(key) && !(key in UNDOCUMENTED) && !passThrough.has(key)) undocumented.add(`${key} (${file})`);
    }
  }
  assert.deepEqual([...undocumented], [], `document in .env.example, or give the reason in UNDOCUMENTED`);
});

test('the parser reads a set, an empty and a commented-out setting, and no prose', () => {
  assert.deepEqual([...exampleKeys('A_B=1\nEMPTY=\n# COMMENTED=2\n# Set it to 3 = more\n')], ['A_B', 'EMPTY', 'COMMENTED']);
});
