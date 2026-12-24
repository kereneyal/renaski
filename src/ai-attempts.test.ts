import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSetbackMemory, engineAttempted, onEngineAttempt, summarizeAttempts } from './ai-attempts';

test('a run hears its own attempts and nobody else does', async () => {
  const heard: string[] = [];
  engineAttempted({ engine: 'codex_cli', outcome: 'ok' });
  await onEngineAttempt((a) => heard.push(`${a.engine}:${a.outcome}`), async () => {
    engineAttempted({ engine: 'anthropic_api', outcome: 'no_credits' });
  });
  assert.deepEqual(heard, ['anthropic_api:no_credits']);
});

test('who failed and who answered', () => {
  assert.deepEqual(
    summarizeAttempts([
      { engine: 'anthropic_api', outcome: 'no_credits' },
      { engine: 'codex_cli', outcome: 'ok' },
    ]),
    { setbacks: [{ engine: 'anthropic_api', status: 'no_credits' }], servedBy: 'codex_cli' },
  );
  // A reply-level failure is not the provider's trouble.
  assert.deepEqual(summarizeAttempts([{ engine: 'anthropic_api', outcome: 'unparsed' }]), { setbacks: [], servedBy: null });
  // Answered later in the same run: no setback.
  assert.deepEqual(summarizeAttempts([{ engine: 'anthropic_api', outcome: 'rate_limited' }, { engine: 'anthropic_api', outcome: 'ok' }]).setbacks, []);
});

test('the same unresolved problem is told once, and again after the engine recovered', () => {
  const memory = createSetbackMemory();
  const s = [{ engine: 'anthropic_api' as const, status: 'no_credits' as const }];
  assert.equal(memory.fresh(s).length, 1);
  assert.equal(memory.fresh(s).length, 0);
  assert.equal(memory.fresh([{ engine: 'anthropic_api', status: 'auth_failed' }]).length, 1);
  memory.answered('anthropic_api');
  assert.equal(memory.fresh(s).length, 1);
});
