import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolatedRunVerdict, type IsolatedRunFacts } from './smoke-guard';
import { isolatedRunFacts } from './isolated-run';

const ROOT = '/tmp/renaski-run.ABC';
const good: IsolatedRunFacts = {
  runRoot: ROOT,
  temporaryRoots: ['/tmp', '/var/folders/x'],
  dataDir: `${ROOT}/data`,
  home: `${ROOT}/home`,
  tmpDir: `${ROOT}/tmp`,
  realHome: '/Users/owner',
  secretStore: 'file',
  explicitDatabaseUrl: false,
  credentialVariables: [],
};
const refused = (facts: Partial<IsolatedRunFacts>, reason: RegExp) => {
  const verdict = isolatedRunVerdict({ ...good, ...facts });
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.match(verdict.reason, reason);
};

test('an isolated run with its own folders, a file secret store and no credentials is accepted', () => {
  assert.deepEqual(isolatedRunVerdict(good), { ok: true });
});

test('refuses without a run folder, or a run folder outside the temporary folders', () => {
  refused({ runRoot: undefined }, /APPLYPACK_ISOLATED_RUN/);
  refused({ runRoot: 'relative/run' }, /absolute/);
  refused({ runRoot: '/Users/owner/Library/Application Support/Renaski' }, /not inside a temporary folder/);
  refused({ runRoot: '/tmp' }, /not inside a temporary folder/);
});

test('refuses a data folder that is the real install, or outside this run', () => {
  refused({ dataDir: '/Users/owner/Library/Application Support/Renaski' }, /APPLYPACK_DATA_DIR/);
  refused({ dataDir: ROOT }, /APPLYPACK_DATA_DIR/);
  refused({ dataDir: undefined }, /APPLYPACK_DATA_DIR/);
});

test('refuses when HOME is the real home, or outside the run', () => {
  refused({ home: '/Users/owner' }, /HOME/);
  refused({ home: '/Users/owner', realHome: '/Users/owner' }, /HOME/);
  refused({ home: undefined }, /HOME/);
});

test('refuses when TMPDIR is outside the run', () => {
  refused({ tmpDir: '/var/folders/other' }, /TMPDIR/);
});

test('refuses any explicit DATABASE_URL: an isolated run uses only its own built-in database', () => {
  refused({ explicitDatabaseUrl: true }, /DATABASE_URL is set/);
});

test('refuses a secret store other than file, so no Keychain is ever read', () => {
  refused({ secretStore: 'keychain' }, /APPLYPACK_SECRET_STORE must be file/);
  refused({ secretStore: undefined }, /APPLYPACK_SECRET_STORE must be file/);
});

test('refuses when any credential or AI-provider variable is set, and names only the variable', () => {
  const verdict = isolatedRunVerdict({ ...good, credentialVariables: ['GMAIL_REFRESH_TOKEN', 'ANTHROPIC_API_KEY'] });
  assert.equal(verdict.ok, false);
  if (!verdict.ok) {
    assert.match(verdict.reason, /GMAIL_REFRESH_TOKEN, ANTHROPIC_API_KEY/);
    assert.doesNotMatch(verdict.reason, /sk-|secret-value/);
  }
});

test('the builder reads real paths from a real temporary folder and flags credential names without their values', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-isolated-test-'));
  try {
    const run = path.join(base, 'run');
    for (const dir of ['data', 'home', 'tmp']) fs.mkdirSync(path.join(run, dir), { recursive: true });
    const facts = isolatedRunFacts({
      APPLYPACK_ISOLATED_RUN: run,
      APPLYPACK_DATA_DIR: path.join(run, 'data'),
      HOME: path.join(run, 'home'),
      TMPDIR: path.join(run, 'tmp'),
      APPLYPACK_SECRET_STORE: 'file',
      GOOGLE_CLIENT_ID: 'value-must-not-be-read',
      AI_PROVIDER: 'claude_code',
    }, { realHome: '/Users/owner' });
    assert.deepEqual(facts.credentialVariables, ['GOOGLE_CLIENT_ID']);
    assert.equal(JSON.stringify(facts).includes('value-must-not-be-read'), false);
    assert.equal(facts.explicitDatabaseUrl, false);
    const verdict = isolatedRunVerdict(facts);
    // The temporary folder is a real one here, so the verdict is decided by the credential name alone.
    assert.equal(verdict.ok, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a DATABASE_URL that config filled in from the built-in fallback is not treated as an explicit one', () => {
  const facts = isolatedRunFacts({ APPLYPACK_ISOLATED_RUN: '/tmp/x', DATABASE_URL: 'postgresql://applypack@127.0.0.1:5434/applypack' }, { explicitDatabaseUrl: false, realHome: '/Users/owner' });
  assert.equal(facts.explicitDatabaseUrl, false);
});
