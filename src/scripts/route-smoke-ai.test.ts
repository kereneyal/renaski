import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AI_KEY_ENV_VARS } from '../ai-keys';
import { LIVE_CLI_OPT_IN, SMOKE_MISSING_CLI, SMOKE_PROVIDER, executableOnPath, smokeAiSettings } from './route-smoke-ai';

const NO_BINARY = (): boolean => false;

test('no environment: CI\'s provider and CI\'s missing binary; no real CLI, not live', () => {
  const s = smokeAiSettings({}, NO_BINARY);
  assert.equal(s.AI_PROVIDER, SMOKE_PROVIDER);
  assert.equal(s.AI_PROVIDER, 'claude_code');
  assert.equal(s.CLAUDE_CODE_BIN, 'applypack-ci-no-such-binary');
  assert.equal(s.CLAUDE_CODE_BIN, SMOKE_MISSING_CLI);
  assert.equal(s.live, false);
});

test('an explicit provider the caller gave is kept as given', () => {
  assert.equal(smokeAiSettings({ AI_PROVIDER: 'openai_api' }, NO_BINARY).AI_PROVIDER, 'openai_api');
  assert.equal(smokeAiSettings({ AI_PROVIDER: '   ' }, NO_BINARY).AI_PROVIDER, 'claude_code', 'a blank value counts as not given');
});

test('a real claude on the PATH is never run without the live opt-in, even when the caller names it', () => {
  const onPath = (name: string): boolean => name === 'claude';
  const fromPath = smokeAiSettings({ CLAUDE_CODE_BIN: 'claude' }, onPath);
  assert.equal(fromPath.CLAUDE_CODE_BIN, SMOKE_MISSING_CLI);
  assert.equal(fromPath.live, false);
});

test('a missing binary that exists after all is refused, never silently used', () => {
  assert.throws(() => smokeAiSettings({}, (name) => name === SMOKE_MISSING_CLI), /expects no binary/);
});

test('the live opt-in runs the caller\'s binary, and only with the opt-in', () => {
  const live = smokeAiSettings({ [LIVE_CLI_OPT_IN]: '1', CLAUDE_CODE_BIN: '/opt/bin/claude' }, NO_BINARY);
  assert.equal(live.CLAUDE_CODE_BIN, '/opt/bin/claude');
  assert.equal(live.live, true);
  assert.equal(smokeAiSettings({ [LIVE_CLI_OPT_IN]: '1' }, NO_BINARY).CLAUDE_CODE_BIN, 'claude');
  assert.equal(smokeAiSettings({ [LIVE_CLI_OPT_IN]: 'yes', CLAUDE_CODE_BIN: '/opt/bin/claude' }, NO_BINARY).live, false, 'only the exact value 1 opts in');
});

test('no API key reaches the smoke without the live opt-in', () => {
  const s = smokeAiSettings({}, NO_BINARY);
  for (const key of Object.values(AI_KEY_ENV_VARS)) assert.ok(s.dropKeys.includes(key), key);
  assert.deepEqual(smokeAiSettings({ [LIVE_CLI_OPT_IN]: '1' }, NO_BINARY).dropKeys, []);
});

test('the PATH check finds a runnable file and not a file that is not executable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-path-'));
  try {
    fs.writeFileSync(path.join(dir, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'notes'), 'not a program', { mode: 0o644 });
    assert.equal(executableOnPath('claude', dir), true);
    assert.equal(executableOnPath('notes', dir), false);
    assert.equal(executableOnPath(SMOKE_MISSING_CLI, dir), false, 'CI\'s missing name is not on this PATH');
    assert.equal(executableOnPath('claude', `/nonexistent-${Date.now()}`), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the helper is used only by the smoke\'s own env helper, not by product code', () => {
  const src = path.resolve(__dirname, '..');
  const users: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && p !== path.join(src, 'scripts', 'route-smoke-ai.ts') && fs.readFileSync(p, 'utf8').includes('route-smoke-ai')) users.push(path.relative(src, p));
    }
  };
  walk(src);
  assert.deepEqual(users, ['scripts/route-smoke-env.ts']);
});
