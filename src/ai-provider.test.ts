import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAiApiProvider, type AiRequest } from './ai-provider';

const REQUEST: AiRequest = {
  system: 'S',
  user: 'U',
  maxTokens: 20,
  label: 'classifier',
  model: 'gpt-5-mini',
  timeoutMs: 1_000,
  apiKey: 'test-key',
  baseUrl: 'https://provider.invalid/v1',
};

async function openAiAttempt(status: number, body: unknown) {
  const fetchFn = async () => new Response(
    typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'retry-after': '60', 'content-type': 'application/json' } },
  );
  return new OpenAiApiProvider('https://provider.invalid/v1', fetchFn).complete(REQUEST);
}

test('OpenAI adapter stops on invalid request and missing model 4xx responses', async () => {
  const invalid = await openAiAttempt(400, { error: { message: 'invalid request' } });
  assert.equal(invalid.outcome, 'error');
  assert.equal(invalid.failover, undefined);
  const missing = await openAiAttempt(404, { error: { message: 'model not found' } });
  assert.equal(missing.failover, undefined);
});

test('OpenAI adapter permits fallback for quota/rate-limit and transient 5xx responses', async () => {
  const limited = await openAiAttempt(429, { error: { message: 'rate limit reached' } });
  assert.equal(limited.failover, 'provider');
  const overloaded = await openAiAttempt(503, { error: { message: 'service unavailable' } });
  assert.equal(overloaded.failover, 'provider');
});

test('OpenAI adapter does not fan out a malformed successful response', async () => {
  const malformed = await openAiAttempt(200, '<html>not json</html>');
  assert.equal(malformed.outcome, 'error');
  assert.equal(malformed.failover, undefined);
});
