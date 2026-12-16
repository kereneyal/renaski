import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { runChain, type ChainContext, type ChainDeps } from './ai-failover';
import { createCooldownTracker } from './ai-cooldown';
import { resolveAiEngine, type AiEngineEnv, type AiProviderId } from './ai-engine';
import { getAiProviderById, OpenAiApiProvider, type AiAttempt, type AiProvider, type AiRequest } from './ai-provider';
import type { AiCallRequest, AiRuntime } from './ai-runtime';
import { askForJson } from './ai-json';
import { draftSpeakAppDebrief } from './speakapp/debrief';
import type { LedgerInput } from './ai-spend';
import type { AiOutcome } from './ai-usage';
import { logger } from './logger';

// These tests make providers fail on purpose: a stack trace per failure in the runner's stream once broke its parser ("Unable to deserialize cloned data").
logger.level = 'silent';

// Strict single-attempt mode (controlled paid tests): mocks only, no network, no paid call, no transcript text.

const ENV: AiEngineEnv = {
  provider: 'anthropic_api', hasAnthropicKey: true, hasOpenAiKey: true, openAiLocal: false,
  geminiUsable: true, codexUsable: true, classifierModel: 'claude-haiku-4-5-20251001', resumeModel: 'claude-haiku-4-5-20251001',
  coverModel: '', openAiModel: '', localModel: '',
};
const REQ: AiCallRequest = { system: 'S', user: 'U', maxTokens: 100, label: 'interview-debrief', role: 'resume', timeoutMs: 60_000 };
const failure = (outcome: AiOutcome, provider = true): AiAttempt => ({ text: null, outcome, spend: null, ...(provider && { failover: 'provider' as const }) });
const answer = (text: string): AiAttempt => ({ text, outcome: 'ok', spend: null });

function harness(script: Partial<Record<AiProviderId, AiAttempt[]>>) {
  const asked: { id: AiProviderId; req: AiRequest }[] = [];
  const rows: LedgerInput[] = [];
  const deps: ChainDeps = {
    providerFor: (id): AiProvider => ({ name: id, complete: async (req) => { asked.push({ id, req }); return script[id]?.shift() ?? failure('error'); } }),
    record: async (row) => { rows.push(row); return 100 + rows.length; },
    cooldowns: createCooldownTracker({ threshold: 3, cooldownMs: 60_000, refusedMs: 600_000, now: () => 0 }),
    now: () => 0,
  };
  const ctx: ChainContext = {
    keyFor: () => 'k', openAiBase: 'http://127.0.0.1:1/v1', localBase: 'http://127.0.0.1:1', localContextTokens: 16_384, billingOf: () => 'billed',
  };
  return { asked, rows, deps, ctx };
}
const engine = () => resolveAiEngine({ order: ['anthropic_api', 'codex_cli'], models: {} }, ENV);

// ── The chain ────────────────────────────────────────────────────────────────
test('single attempt without a named engine sends nothing', async () => {
  const h = harness({ anthropic_api: [answer('x')] });
  const reasons: string[] = [];
  const out = await runChain(engine(), { ...REQ, singleAttempt: true, onError: (r) => reasons.push(r) }, h.ctx, h.deps);
  assert.equal(out, null);
  assert.equal(h.asked.length, 0);
  assert.equal(h.rows.length, 0);
  assert.equal(reasons.length, 1);
});

test('single attempt with web tools is refused: a web-tool turn is resumed as further paid requests', async () => {
  const h = harness({ anthropic_api: [answer('x')] });
  assert.equal(await runChain(engine(), { ...REQ, singleAttempt: true, engine: 'anthropic_api', webTools: true }, h.ctx, h.deps), null);
  assert.equal(h.asked.length, 0);
});

test('single attempt: a provider-eligible failure is not failed over, even with two engines configured', async () => {
  const h = harness({ anthropic_api: [failure('rate_limited')], codex_cli: [answer('must not be asked')] });
  const attempts: string[] = [];
  const out = await runChain(engine(), { ...REQ, singleAttempt: true, engine: 'anthropic_api', onAttempt: (a) => attempts.push(`${a.engine}:${a.outcome}`) }, h.ctx, h.deps);
  assert.equal(out, null);
  assert.deepEqual(h.asked.map((a) => a.id), ['anthropic_api']);
  assert.equal(h.asked[0]!.req.singleAttempt, true, 'the flag reaches the provider');
  assert.deepEqual(attempts, ['anthropic_api:rate_limited'], 'one attempt, correctly recorded');
  assert.equal(h.rows.length, 1, 'one ledger row');
});

test('single attempt: cut-off and timeout end the call after one request', async () => {
  for (const outcome of ['cut_off', 'timeout'] as const) {
    const h = harness({ anthropic_api: [failure(outcome, outcome === 'timeout')], codex_cli: [answer('no')] });
    assert.equal(await runChain(engine(), { ...REQ, singleAttempt: true, engine: 'anthropic_api' }, h.ctx, h.deps), null);
    assert.equal(h.asked.length, 1, outcome);
  }
});

test('single attempt: a good reply is returned after exactly one request', async () => {
  const h = harness({ anthropic_api: [answer('{"ok":true}')] });
  const out = await runChain(engine(), { ...REQ, singleAttempt: true, engine: 'anthropic_api' }, h.ctx, h.deps);
  assert.equal(out?.text, '{"ok":true}');
  assert.equal(h.asked.length, 1);
});

test('normal mode is unchanged: a provider-eligible failure falls over, and the flag is not sent', async () => {
  const h = harness({ anthropic_api: [failure('rate_limited')], codex_cli: [answer('{"ok":true}')] });
  const out = await runChain(engine(), REQ, h.ctx, h.deps);
  assert.equal(out?.providerId, 'codex_cli');
  assert.deepEqual(h.asked.map((a) => a.id), ['anthropic_api', 'codex_cli']);
  assert.equal(h.asked[0]!.req.singleAttempt, undefined);
});

// ── JSON parsing ─────────────────────────────────────────────────────────────
function counting(texts: string[]): { ai: Pick<AiRuntime, 'complete' | 'unparsed'>; calls: AiCallRequest[] } {
  const calls: AiCallRequest[] = [];
  return {
    calls,
    ai: {
      complete: async (req) => { calls.push(req); const text = texts.shift(); return text === undefined ? null : { text, providerId: 'anthropic_api', model: 'm', viaFallback: false, ledgerIds: [] }; },
      unparsed: async () => undefined,
    },
  };
}
const parse = (text: string) => (text === 'good' ? { ok: true as const, data: 1 } : { ok: false as const, error: 'bad' });

test('single attempt: a reply that does not parse is not asked for again', async () => {
  const c = counting(['junk', 'good']);
  assert.equal(await askForJson(c.ai, { ...REQ, singleAttempt: true }, parse), null);
  assert.equal(c.calls.length, 1);
});

test('normal mode still asks once more for a reply that did not parse', async () => {
  const c = counting(['junk', 'good']);
  assert.equal((await askForJson(c.ai, REQ, parse))?.data, 1);
  assert.equal(c.calls.length, 2);
});

// ── The debrief pipeline ─────────────────────────────────────────────────────
test('debrief: single attempt without an engine sends nothing', async () => {
  const c = counting(['x']);
  const res = await draftSpeakAppDebrief('Speaker 1: hello there', c.ai, undefined, { singleAttempt: true });
  assert.equal(res.ok, false);
  assert.equal(c.calls.length, 0);
});

test('debrief: single attempt with an engine makes one call, with the flag and the engine, and no second parse', async () => {
  const c = counting(['not json at all', 'not json either']);
  const res = await draftSpeakAppDebrief('Speaker 1: hello there', c.ai, undefined, { singleAttempt: true, engine: 'anthropic_api' });
  assert.equal(res.ok, false);
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0]!.singleAttempt, true);
  assert.equal(c.calls[0]!.engine, 'anthropic_api');
});

test('debrief: without the option the request carries no single-attempt flag (normal behaviour)', async () => {
  const c = counting(['x', 'y']);
  await draftSpeakAppDebrief('Speaker 1: hello there', c.ai, undefined, {});
  assert.equal(c.calls[0]!.singleAttempt, undefined);
  assert.equal(c.calls.length, 2);
});

// ── The providers ────────────────────────────────────────────────────────────
const PROVIDER_REQ: AiRequest = { system: 'S', user: 'U', maxTokens: 50, label: 'interview-debrief', model: 'm', apiKey: 'k', timeoutMs: 60_000 };

test('OpenAI-compatible provider: a transient 503 is retried once normally and never in single-attempt mode', async () => {
  let calls = 0;
  const fetchFn = (async () => { calls++; return new Response('{"error":{"message":"overloaded"}}', { status: 503, headers: { 'retry-after-ms': '1', 'content-type': 'application/json' } }); }) as unknown as typeof fetch;
  await new OpenAiApiProvider('https://provider.invalid/v1', fetchFn).complete({ ...PROVIDER_REQ, singleAttempt: true });
  assert.equal(calls, 1);
  calls = 0;
  await new OpenAiApiProvider('https://provider.invalid/v1', fetchFn).complete(PROVIDER_REQ);
  assert.equal(calls, 2, 'normal mode keeps its one retry');
});

test('Anthropic provider: a dropped connection is retried once normally and never in single-attempt mode', async () => {
  let calls = 0;
  const provider = getAiProviderById('anthropic_api') as unknown as { cached: unknown; complete(r: AiRequest): Promise<AiAttempt> };
  provider.cached = {
    key: 'k',
    client: { messages: { create: async () => { calls++; throw new Anthropic.APIConnectionError({ message: 'socket hang up' }); } } },
  };
  await provider.complete({ ...PROVIDER_REQ, singleAttempt: true });
  assert.equal(calls, 1);
  calls = 0;
  // retryWait's default is a short wait; normal mode retries once.
  await provider.complete({ ...PROVIDER_REQ, timeoutMs: 60_000 });
  assert.equal(calls, 2);
});

test('CLI provider: the one rate-limit retry is skipped in single-attempt mode', async () => {
  const provider = getAiProviderById('codex_cli') as unknown as { waitedToRetry(r: AiRequest, out: unknown, attempt: number, deadline: number): Promise<boolean> };
  const limited = { rateLimited: true, error: 'rate limit exceeded, overloaded', code: 1 };
  assert.equal(await provider.waitedToRetry({ ...PROVIDER_REQ, singleAttempt: true }, limited, 0, Date.now() + 60_000), false);
  assert.equal(await provider.waitedToRetry(PROVIDER_REQ, limited, 0, Date.now() + 60_000), true, 'normal mode keeps its one retry');
});
