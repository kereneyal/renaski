import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configState, engineHealth, HEALTH_STALE_MS, readResetTimes, recoveryLinks, healthOfOutcome } from './ai-provider-health';
import { failureKind, failureOutcome } from './ai-provider-parse';

const NOW = new Date('2026-12-24T12:00:00Z');
const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000);
const row = (outcome: string, minutesAgo: number) => ({ engine: 'anthropic_api', outcome, at: at(minutesAgo) });
const base = { configured: true, enabled: true, attempts: [], lastOkAt: null, resetAt: null, now: NOW };

test('the provider failures are told apart, and a credit error is no unusable reply', () => {
  const cases: [number | null, string, string][] = [
    [400, 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.', 'credits'],
    [429, 'You exceeded your current quota, please check your plan and billing details.', 'credits'],
    [402, 'Insufficient credits', 'credits'],
    [null, "You've hit your usage limit. Upgrade or try again later.", 'quota'],
    [429, 'Rate limit reached for requests', 'transient'],
    [529, 'Overloaded', 'transient'],
    [503, 'Service unavailable', 'transient'],
    [401, 'invalid x-api-key', 'auth'],
    [400, 'messages: text content blocks must be non-empty', 'other'],
    [404, 'model: claude-nonexistent not found', 'other'],
  ];
  for (const [status, message, kind] of cases) assert.equal(failureKind(status, message), kind, message);
  assert.equal(failureOutcome('credits'), 'no_credits');
  assert.equal(failureOutcome('quota'), 'quota_exceeded');
  assert.equal(failureOutcome('transient'), 'rate_limited');
  assert.equal(failureOutcome('auth'), 'unauthorized');
});

test('configuration and health are separate answers', () => {
  assert.equal(configState(false, false), 'not_configured');
  assert.equal(configState(true, false), 'disabled');
  assert.equal(configState(false, true), 'config_required');
  assert.equal(engineHealth({ ...base }).status, 'unknown');
  assert.equal(engineHealth({ ...base }).stale, true);
});

test('the newest observation decides; a reply the model got wrong still means the provider answered', () => {
  const h = engineHealth({ ...base, attempts: [row('no_credits', 5), row('ok', 60)], lastOkAt: at(60) });
  assert.equal(h.status, 'no_credits');
  assert.equal(h.lastFailureAt?.getTime(), at(5).getTime());
  assert.equal(h.lastOkAt?.getTime(), at(60).getTime());
  assert.equal(h.stale, false);
  assert.equal(engineHealth({ ...base, attempts: [row('unparsed', 1), row('no_credits', 5)] }).status, 'available');
  for (const [o, s] of [['quota_exceeded', 'quota_exceeded'], ['rate_limited', 'rate_limited'], ['unauthorized', 'auth_failed'], ['timeout', 'unavailable'], ['unreachable', 'unavailable'], ['too_large', 'unsupported']] as const) {
    assert.equal(engineHealth({ ...base, attempts: [row(o, 1)] }).status, s);
  }
});

test('a later answer is recovery: an empty account is not disabled for good', () => {
  assert.equal(engineHealth({ ...base, attempts: [row('ok', 1), row('no_credits', 30)], lastOkAt: at(1) }).status, 'available');
});

test('a credential change sets earlier observations aside', () => {
  const h = engineHealth({ ...base, attempts: [row('no_credits', 30)], lastOkAt: at(90), resetAt: at(10) });
  assert.equal(h.status, 'unknown');
  assert.equal(h.lastFailureAt, null);
  assert.equal(h.lastOkAt, null);
  assert.deepEqual(Object.keys(readResetTimes({ anthropic_api: at(10).toISOString(), bad: 3, also: 'not a date' })), ['anthropic_api']);
  assert.deepEqual(readResetTimes(['x']), {});
});

test('an old observation is last known, not now', () => {
  const minutes = HEALTH_STALE_MS / 60_000 + 5;
  assert.equal(engineHealth({ ...base, attempts: [row('ok', minutes)] }).stale, true);
});

test('recovery links come from our own table, by status and by server', () => {
  assert.deepEqual(recoveryLinks('anthropic_api', 'no_credits', ''), [
    { kind: 'credits', href: 'https://platform.claude.com/settings/billing' },
    { kind: 'usage', href: 'https://platform.claude.com/usage' },
  ]);
  assert.deepEqual(recoveryLinks('anthropic_api', 'auth_failed', '').map((l) => l.kind), ['credentials']);
  assert.equal(recoveryLinks('openai_api', 'no_credits', 'https://api.openai.com/v1')[0]?.href, 'https://platform.openai.com/settings/organization/billing/overview');
  assert.equal(recoveryLinks('openai_api', 'no_credits', 'https://openrouter.ai/api/v1')[0]?.href, 'https://openrouter.ai/settings/credits');
  assert.deepEqual(recoveryLinks('openai_api', 'no_credits', 'http://127.0.0.1:1234/v1'), []);
  assert.deepEqual(recoveryLinks('local_api', 'unavailable', ''), []);
  assert.deepEqual(recoveryLinks('anthropic_api', 'available', ''), []);
  for (const link of recoveryLinks('anthropic_api', 'no_credits', '')) assert.match(link.href, /^https:\/\//);
  assert.equal(healthOfOutcome('ok'), null);
  assert.equal(healthOfOutcome('no_credits'), 'no_credits');
});
