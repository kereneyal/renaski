import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runChain, type ChainContext, type ChainDeps } from './ai-failover';
import { createCooldownTracker } from './ai-cooldown';
import { resolveAiEngine, type AiEngineEnv, type AiProviderId } from './ai-engine';
import type { AiAttempt, AiProvider, AiRequest } from './ai-provider';
import type { AiCallRequest } from './ai-runtime';
import type { LedgerInput } from './ai-spend';
import type { AiOutcome } from './ai-usage';
import { logger } from './logger';
import { onEngineAttempt } from './ai-attempts';
import { hashShortId } from './text-utils';

// H45: the failover loop on recorded answers — no backend, no ledger, no clock of its own.

const ENV: AiEngineEnv = {
  provider: 'anthropic_api',
  hasAnthropicKey: true,
  hasOpenAiKey: true,
  openAiLocal: false,
  geminiUsable: true,
  codexUsable: true,
  classifierModel: 'claude-haiku-4-5-20251001',
  resumeModel: 'claude-opus-5',
  coverModel: '',
  openAiModel: '',
  localModel: '',
};

const REQ: AiCallRequest = { system: 'S', user: 'U', maxTokens: 100, label: 'classifier', role: 'classifier', timeoutMs: 60_000 };

const answer = (text: string): AiAttempt => ({ text, outcome: 'ok', spend: null });
const failure = (outcome: AiOutcome, provider = true): AiAttempt => ({
  text: null, outcome, spend: null, ...(provider && { failover: 'provider' as const }),
});

/** Backends that answer from a script, one entry per call, and remember what they were asked. */
function harness(
  script: Partial<Record<AiProviderId, AiAttempt[]>>,
  opts: { now?: () => number; keys?: Partial<Record<AiProviderId, string>>; unwritten?: readonly number[] } = {},
) {
  const asked: { id: AiProviderId; req: AiRequest }[] = [];
  const rows: LedgerInput[] = [];
  const cooldowns = createCooldownTracker({ threshold: 3, cooldownMs: 60_000, refusedMs: 600_000, now: opts.now ?? (() => 0) });
  const deps: ChainDeps = {
    providerFor: (id): AiProvider => ({
      name: id,
      complete: async (req) => {
        asked.push({ id, req });
        return script[id]?.shift() ?? failure('error');
      },
    }),
    // Ids from 101 on, in the order written; an attempt listed in `unwritten` (1-based) is a row the ledger lost.
    record: async (row) => {
      rows.push(row);
      return opts.unwritten?.includes(rows.length) ? null : 100 + rows.length;
    },
    cooldowns,
    now: opts.now ?? (() => 0),
  };
  const ctx: ChainContext = {
    keyFor: (id) => opts.keys?.[id],
    openAiBase: 'http://127.0.0.1:11434/v1',
    localBase: 'http://127.0.0.1:11434',
    localContextTokens: 16_384,
    billingOf: (id) => (id === 'claude_code' ? 'plan' : 'billed'),
  };
  return { asked, rows, deps, ctx, cooldowns };
}

test('the first engine that answers wins, and every attempt is on the ledger', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code'], models: {} }, ENV);
  const h = harness({ anthropic_api: [failure('timeout')], claude_code: [answer('{"ok":true}')] });
  const out = await runChain(engine, REQ, h.ctx, h.deps);
  assert.deepEqual(out && { text: out.text, providerId: out.providerId, viaFallback: out.viaFallback }, {
    text: '{"ok":true}',
    providerId: 'claude_code',
    viaFallback: true,
  });
  assert.deepEqual(h.rows.map((r) => [r.engine, r.outcome, r.billing, r.viaFallback]), [
    ['anthropic_api', 'timeout', 'billed', false],
    ['claude_code', 'ok', 'plan', true],
  ]);
});

test('a Codex usage limit falls back to the next configured scoring engine', async () => {
  const engine = resolveAiEngine({ order: ['codex_cli', 'claude_code'], models: {} }, ENV);
  const h = harness({ codex_cli: [failure('rate_limited')], claude_code: [answer('{"scores":[]}')] });
  const reasons: string[] = [];
  const out = await runChain(engine, { ...REQ, onError: (reason) => reasons.push(reason) }, h.ctx, h.deps);
  assert.equal(out?.providerId, 'claude_code');
  assert.equal(out?.viaFallback, true);
  assert.deepEqual(h.asked.map((a) => a.id), ['codex_cli', 'claude_code']);
  assert.deepEqual(h.rows.map((r) => [r.engine, r.outcome]), [['codex_cli', 'rate_limited'], ['claude_code', 'ok']]);
  assert.deepEqual(reasons, [], 'a recovered provider error must not leak into the Re-classify flash');
});

test('when every provider fails the caller gets one safe summary and no answer to overwrite an old verdict', async () => {
  const engine = resolveAiEngine({ order: ['codex_cli', 'claude_code'], models: {} }, ENV);
  const h = harness({ codex_cli: [failure('rate_limited')], claude_code: [failure('unauthorized')] });
  const reasons: string[] = [];
  const out = await runChain(engine, { ...REQ, onError: (reason) => reasons.push(reason) }, h.ctx, h.deps);
  assert.equal(out, null, 'classify-existing preserves the stored verdict when runtime returns no answer');
  assert.deepEqual(reasons, ['No configured engine answered (tried: Codex CLI, Claude Code CLI)']);
  assert.doesNotMatch(reasons[0]!, /https?:|usage limit|billing|upgrade/i);
  assert.deepEqual(h.rows.map((r) => r.engine), ['codex_cli', 'claude_code']);
});

test('a content/reply failure does not fan the same data out to another provider', async () => {
  const engine = resolveAiEngine({ order: ['codex_cli', 'claude_code'], models: {} }, ENV);
  const h = harness({ codex_cli: [failure('cut_off', false)], claude_code: [answer('must not be asked')] });
  const reasons: string[] = [];
  assert.equal(await runChain(engine, { ...REQ, onError: (reason) => reasons.push(reason) }, h.ctx, h.deps), null);
  assert.deepEqual(h.asked.map((a) => a.id), ['codex_cli']);
  assert.deepEqual(reasons, ['The engine did not return a usable answer (tried: Codex CLI)']);
});

test('ADR 1064 B8: with no engine enabled nothing is spawned, called or recorded, and the caller hears why', async () => {
  // Claude Code and Codex are installed and signed in here; neither is enabled, so neither is asked.
  const engine = resolveAiEngine(null, { ...ENV, provider: null, hasAnthropicKey: false });
  const h = harness({ claude_code: [answer('must not be asked')], codex_cli: [answer('must not be asked')] });
  const reasons: string[] = [];
  assert.equal(await runChain(engine, { ...REQ, onError: (r) => reasons.push(r) }, h.ctx, h.deps), null);
  assert.deepEqual(h.asked, []);
  assert.deepEqual(h.rows, []);
  assert.deepEqual(reasons, ['No AI engine is enabled: enable one under Settings → AI & costs']);
});

test('ADR 1064 B8: when every enabled engine is unusable here, no installed CLI stands in', async () => {
  const engine = resolveAiEngine({ order: ['openai_api'], models: {} }, { ...ENV, hasOpenAiKey: false, codexUsable: true });
  const h = harness({ claude_code: [answer('must not be asked')], codex_cli: [answer('must not be asked')] });
  assert.equal(await runChain(engine, REQ, h.ctx, h.deps), null);
  assert.deepEqual(h.asked, []);
  assert.deepEqual(h.rows, []);
});

test('strict scoring invokes nobody when no enabled engine is approved for scoring', async () => {
  const engine = resolveAiEngine({ order: ['codex_cli', 'claude_code'], models: {}, tasks: { codex_cli: ['resume-read'], claude_code: ['letters'] } }, ENV);
  const h = harness({ codex_cli: [answer('no')], claude_code: [answer('no')] });
  const reasons: string[] = [];
  assert.equal(await runChain(engine, { ...REQ, approvedOnly: true, onError: (r) => reasons.push(r) }, h.ctx, h.deps), null);
  assert.deepEqual(h.asked, []);
  assert.deepEqual(h.rows, []);
  assert.deepEqual(reasons, ['No usable engine is enabled for job scoring']);
});

test('strict scoring skips an unusable approved engine and never invokes an unapproved usable one', async () => {
  const strictEnv = { ...ENV, codexUsable: false };
  const engine = resolveAiEngine({ order: ['codex_cli', 'claude_code'], models: {}, tasks: { codex_cli: ['scoring'], claude_code: ['resume-read'] } }, strictEnv);
  const h = harness({ claude_code: [answer('must not be asked')] });
  assert.equal(await runChain(engine, { ...REQ, approvedOnly: true }, h.ctx, h.deps), null);
  assert.deepEqual(h.asked, []);
});

test('a generic parser failure is not provider failover eligible', async () => {
  const engine = resolveAiEngine({ order: ['codex_cli', 'claude_code'], models: {} }, ENV);
  const h = harness({ codex_cli: [failure('error', false)], claude_code: [answer('must not be asked')] });
  assert.equal(await runChain(engine, REQ, h.ctx, h.deps), null);
  assert.deepEqual(h.asked.map((a) => a.id), ['codex_cli']);
});

test('failover follows configured priority once and never loops over a duplicate engine', async () => {
  const engine = resolveAiEngine({ order: ['codex_cli', 'gemini_cli', 'claude_code'], models: {} }, ENV);
  const h = harness({ codex_cli: [failure('timeout')], gemini_cli: [failure('unreachable')], claude_code: [answer('ok')] });
  // Exercise the defensive de-duplication independently of config parsing.
  const duplicate = { ...engine, chainFor: () => ['codex_cli', 'gemini_cli', 'codex_cli', 'claude_code'] as AiProviderId[] };
  const out = await runChain(duplicate, REQ, h.ctx, h.deps);
  assert.equal(out?.providerId, 'claude_code');
  assert.deepEqual(h.asked.map((a) => a.id), ['codex_cli', 'gemini_cli', 'claude_code']);
});

test('the answer carries its ledger rows, the failed attempts first and the answer last (#463, #483)', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code', 'gemini_cli'], models: {} }, ENV);
  const script = () => ({ anthropic_api: [failure('timeout')], claude_code: [failure('rate_limited')], gemini_cli: [answer('{}')] });
  const h = harness(script());
  assert.deepEqual((await runChain(engine, { ...REQ, subject: { jobId: 7 } }, h.ctx, h.deps))?.ledgerIds, [101, 102, 103]);
  assert.deepEqual(h.rows.map((r) => r.jobId), [7, 7, 7], 'a call that knows its posting names it on every attempt');
  // A row the ledger could not write is left out — the answer's too, which is why ai-ledger.ts:markUnparsed turns an `ok` row only.
  const lost = harness(script(), { unwritten: [3] });
  assert.deepEqual((await runChain(engine, REQ, lost.ctx, lost.deps))?.ledgerIds, [101, 102]);
  // No engine answered: nothing to hand back, and the caller has no reply to judge.
  const none = harness({ anthropic_api: [failure('timeout')], claude_code: [failure('error')] });
  assert.equal(await runChain(resolveAiEngine({ order: ['anthropic_api', 'claude_code'], models: {} }, ENV), REQ, none.ctx, none.deps), null);
});

test('each engine gets its own key and model, and the OpenAI-compatible one its server', async () => {
  const engine = resolveAiEngine({ order: ['openai_api'], models: { openai_api: { classifier: 'llama3.1:8b' } } }, ENV);
  const h = harness({ openai_api: [answer('x')] }, { keys: { openai_api: 'sk-local' } });
  await runChain(engine, REQ, h.ctx, h.deps);
  const [call] = h.asked;
  assert.equal(call?.req.apiKey, 'sk-local');
  assert.equal(call?.req.model, 'llama3.1:8b');
  assert.equal(call?.req.baseUrl, 'http://127.0.0.1:11434/v1');
});

test('a refused key is left alone on the next call, and tried again once it changes (H40)', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code'], models: {} }, ENV);
  const keys: Partial<Record<AiProviderId, string>> = { anthropic_api: 'sk-ant-old' };
  const h = harness(
    { anthropic_api: [failure('unauthorized'), answer('from the new key')], claude_code: [answer('a'), answer('b')] },
    { keys },
  );
  await runChain(engine, REQ, h.ctx, h.deps);
  await runChain(engine, REQ, h.ctx, h.deps);
  assert.deepEqual(h.asked.map((a) => a.id), ['anthropic_api', 'claude_code', 'claude_code']);
  keys.anthropic_api = 'sk-ant-new';
  const out = await runChain(engine, REQ, h.ctx, h.deps);
  assert.equal(out?.text, 'from the new key');
});

test('an engine in cooldown is skipped, unless nothing else is left to try', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code'], models: {} }, ENV);
  const h = harness({ claude_code: [answer('one'), answer('two')] });
  for (let i = 0; i < 3; i++) h.cooldowns.failure('anthropic_api');
  await runChain(engine, REQ, h.ctx, h.deps);
  assert.deepEqual(h.asked.map((a) => a.id), ['claude_code']);

  const alone = resolveAiEngine({ order: ['anthropic_api'], models: {} }, ENV);
  await runChain(alone, REQ, h.ctx, h.deps);
  assert.deepEqual(h.asked.map((a) => a.id), ['claude_code', 'anthropic_api']);
});

test('a local server that is down costs the chain no warning, and nothing while it rests (#571)', async (t) => {
  const engine = resolveAiEngine({ order: ['local_api', 'claude_code'], models: {} }, ENV);
  const down = failure('unreachable');
  const h = harness({ local_api: [down, down, down], claude_code: [answer('1'), answer('2'), answer('3'), answer('4')] });
  const lines: string[] = [];
  for (const level of ['error', 'warn', 'info'] as const) {
    t.mock.method(logger, level, (_fields: unknown, message: string) => void lines.push(`${level} ${message}`));
  }
  for (let call = 0; call < 4; call++) assert.ok(await runChain(engine, REQ, h.ctx, h.deps));
  // The fourth call finds the engine resting after three failures and goes straight on.
  assert.deepEqual(h.asked.map((a) => a.id), ['local_api', 'claude_code', 'local_api', 'claude_code', 'local_api', 'claude_code', 'claude_code']);
  const perCall = ['info ai: engine failed, trying next', 'info ai: served by fallback engine'];
  assert.deepEqual(lines, [...perCall, ...perCall, ...perCall]);
  assert.equal(h.rows.at(-1)?.viaFallback, true);
});

test('a chain where every engine failed is still an error', async (t) => {
  const engine = resolveAiEngine({ order: ['local_api'], models: {} }, ENV);
  const h = harness({ local_api: [failure('unreachable')] });
  const errors: string[] = [];
  t.mock.method(logger, 'error', (_fields: unknown, message: string) => void errors.push(message));
  assert.equal(await runChain(engine, REQ, h.ctx, h.deps), null);
  assert.deepEqual(errors, ['ai: every eligible engine in the chain failed']);
});

test('a web-tools call goes to an engine that has the tools first', async () => {
  const engine = resolveAiEngine({ order: ['openai_api', 'claude_code'], models: {} }, ENV);
  const h = harness({ claude_code: [answer('researched')] });
  const out = await runChain(engine, { ...REQ, webTools: true }, h.ctx, h.deps);
  assert.deepEqual(h.asked.map((a) => a.id), ['claude_code']);
  assert.equal(h.asked[0]?.req.webTools, true);
  // The engine the AI tab names for the web check is not its own fallback.
  assert.equal(out?.viaFallback, false);
});

test('the chain stops at its deadline, and an attempt never gets more than the time left', async () => {
  let clock = 0;
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code', 'gemini_cli'], models: {} }, ENV);
  const h = harness({}, { now: () => clock });
  // Each failure takes 50 s of a 120 s chain (2 × 60 s).
  h.deps.providerFor = (id) => ({
    name: id,
    complete: async (req) => {
      h.asked.push({ id, req });
      clock += 50_000;
      return failure('timeout');
    },
  });
  const out = await runChain(engine, REQ, h.ctx, h.deps);
  assert.equal(out, null);
  assert.deepEqual(h.asked.map((a) => [a.id, a.req.timeoutMs]), [
    ['anthropic_api', 60_000],
    ['claude_code', 60_000],
    ['gemini_cli', 20_000],
  ]);
});

test('an engine that cannot be built is passed over, not fatal', async () => {
  const engine = resolveAiEngine({ order: ['codex_cli', 'claude_code'], models: {} }, ENV);
  const h = harness({ claude_code: [answer('ok')] });
  const build = h.deps.providerFor;
  h.deps.providerFor = (id) => {
    if (id === 'codex_cli') throw new Error('not on this host');
    return build(id);
  };
  const out = await runChain(engine, REQ, h.ctx, h.deps);
  assert.equal(out?.providerId, 'claude_code');
  assert.deepEqual(h.rows.map((r) => r.engine), ['codex_cli', 'claude_code']);
  assert.equal(h.rows[0]?.outcome, 'error');
});

test('the local engine gets its server, its window, JSON, and three times the clock (ADR 0057)', async () => {
  let clock = 0;
  const engine = resolveAiEngine({ order: ['local_api', 'claude_code'], models: { local_api: { classifier: 'llama3.1:8b' } } }, ENV);
  const h = harness({}, { now: () => clock });
  h.deps.providerFor = (id) => ({
    name: id,
    complete: async (req) => {
      h.asked.push({ id, req });
      clock += req.timeoutMs ?? 0;
      return id === 'claude_code' ? answer('ok') : failure('timeout');
    },
  });
  const out = await runChain(engine, { ...REQ, json: true }, h.ctx, h.deps);
  assert.equal(out?.providerId, 'claude_code');
  const [local, cloud] = h.asked;
  assert.equal(local?.req.baseUrl, 'http://127.0.0.1:11434');
  assert.equal(local?.req.contextTokens, 16_384);
  assert.equal(local?.req.json, true);
  assert.equal(local?.req.timeoutMs, 180_000);
  // The chain's deadline grew with it: the engine behind still gets its own minute.
  assert.equal(cloud?.req.timeoutMs, 60_000);
  assert.equal(cloud?.req.contextTokens, undefined);
});

test('a call goes to the engines that take its task, and "fallback" is read against the first of those (ADR 0060)', async () => {
  const engine = resolveAiEngine({ order: ['openai_api', 'claude_code'], models: {}, tasks: { openai_api: ['scoring'] } }, ENV);
  const letter = harness({ claude_code: [answer('Dear team')] });
  const out = await runChain(engine, { ...REQ, label: 'cover-letter', role: 'cover' }, letter.ctx, letter.deps);
  assert.deepEqual(letter.asked.map((a) => a.id), ['claude_code']);
  assert.equal(out?.viaFallback, false);
  assert.equal(letter.rows[0]?.viaFallback, false);
  const score = harness({ openai_api: [failure('error')], claude_code: [answer('{}')] });
  const scored = await runChain(engine, REQ, score.ctx, score.deps);
  assert.deepEqual(score.asked.map((a) => a.id), ['openai_api', 'claude_code']);
  assert.equal(scored?.viaFallback, true);
});

test('a task no engine takes still gets an answer from the chain', async () => {
  const engine = resolveAiEngine({ order: ['openai_api', 'claude_code'], models: {}, tasks: { openai_api: ['scoring'], claude_code: ['scoring'] } }, ENV);
  const h = harness({ openai_api: [answer('Dear team')] });
  await runChain(engine, { ...REQ, label: 'cover-letter', role: 'cover' }, h.ctx, h.deps);
  assert.deepEqual(h.asked.map((a) => a.id), ['openai_api']);
});

test('a call that names its engine goes to that engine alone, in the list or not, and nothing stands in (#412)', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code'], models: { local_api: { classifier: 'gemma4:e4b' } } }, ENV);
  const h = harness({ local_api: [failure('timeout'), answer('{"scores":[]}')] });
  assert.equal(await runChain(engine, { ...REQ, engine: 'local_api' }, h.ctx, h.deps), null);
  const out = await runChain(engine, { ...REQ, engine: 'local_api' }, h.ctx, h.deps);
  assert.deepEqual(h.asked.map((a) => [a.id, a.req.model, a.req.baseUrl]), [
    ['local_api', 'gemma4:e4b', 'http://127.0.0.1:11434'],
    ['local_api', 'gemma4:e4b', 'http://127.0.0.1:11434'],
  ]);
  assert.equal(out?.viaFallback, false);
  assert.deepEqual(h.rows.map((r) => [r.engine, r.outcome, r.viaFallback]), [
    ['local_api', 'timeout', false],
    ['local_api', 'ok', false],
  ]);
});

test('the ledger times the engine, not the wait for its one slot on a local server (#564)', async () => {
  let clock = 0;
  const engine = resolveAiEngine({ order: ['local_api'], models: { local_api: { classifier: 'gemma4:e4b' } } }, ENV);
  const h = harness({}, { now: () => clock });
  h.deps.providerFor = (id) => ({
    name: id,
    complete: async () => {
      // Behind two scoring calls for 4.5 s, then 1.2 s of its own.
      clock += 4_500 + 1_200;
      return { ...answer('{"ok":true}'), queuedMs: 4_500 };
    },
  });
  await runChain(engine, REQ, h.ctx, h.deps);
  assert.deepEqual(h.rows.map((r) => [r.engine, r.outcome, r.durationMs]), [['local_api', 'ok', 1_200]]);
});

// ADR 1060 phase 2: the adaptive policy narrows the chain; off, nothing changes.

test('adaptive: an admit filter removes engines before any is asked', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code'], models: {} }, ENV);
  const h = harness({ anthropic_api: [answer('billed')], claude_code: [answer('plan')] });
  const out = await runChain(engine, REQ, { ...h.ctx, admit: (chain) => chain.filter((id) => id !== 'anthropic_api') }, h.deps);
  assert.equal(out?.providerId, 'claude_code');
  assert.deepEqual(h.asked.map((a) => a.id), ['claude_code']);
});

test('adaptive: when every engine is left out the call fails and nothing is sent', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code'], models: {} }, ENV);
  const h = harness({ anthropic_api: [answer('x')], claude_code: [answer('y')] });
  assert.equal(await runChain(engine, REQ, { ...h.ctx, admit: () => [] }, h.deps), null);
  assert.deepEqual(h.asked, []);
});

test('adaptive: a one-engine call (Test, trial) is the person\'s own click and is not filtered', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'claude_code'], models: {} }, ENV);
  const h = harness({ anthropic_api: [answer('x')] });
  const out = await runChain(engine, { ...REQ, engine: 'anthropic_api' }, { ...h.ctx, admit: () => [] }, h.deps);
  assert.equal(out?.providerId, 'anthropic_api');
});

test('an Anthropic account out of credits hands the call to Codex, and the run hears both', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'codex_cli'], models: {} }, ENV);
  const h = harness({ anthropic_api: [failure('no_credits')], codex_cli: [answer('{"verdict":"legit"}')] }, { keys: { anthropic_api: 'sk-test' } });
  const heard: { engine: string; outcome: string }[] = [];
  const out = await onEngineAttempt((a) => heard.push(a), () => runChain(engine, REQ, h.ctx, h.deps));
  assert.equal(out?.providerId, 'codex_cli');
  assert.deepEqual(heard, [
    { engine: 'anthropic_api', outcome: 'no_credits' },
    { engine: 'codex_cli', outcome: 'ok' },
  ]);
  // Known empty: the next call does not ask it again until the cooldown or a new key.
  assert.notEqual(h.cooldowns.blockedUntil('anthropic_api', hashShortId('sk-test')), null);
  const second = harness({ codex_cli: [answer('{}')] });
  second.deps.cooldowns = h.cooldowns;
  await runChain(engine, REQ, { ...second.ctx, keyFor: (id) => (id === 'anthropic_api' ? 'sk-test' : undefined) }, second.deps);
  assert.deepEqual(second.asked.map((a) => a.id), ['codex_cli']);
});

test('an engine left out of the chain is never asked, whatever the first one said', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api'], models: {} }, ENV);
  const h = harness({ anthropic_api: [failure('no_credits')], codex_cli: [answer('{}')] });
  const out = await runChain(engine, REQ, h.ctx, h.deps);
  assert.equal(out, null);
  assert.deepEqual(h.asked.map((a) => a.id), ['anthropic_api']);
});

test('an unusable reply stops the chain: the same content is not fanned out', async () => {
  const engine = resolveAiEngine({ order: ['anthropic_api', 'codex_cli'], models: {} }, ENV);
  const h = harness({ anthropic_api: [failure('unparsed', false)], codex_cli: [answer('{}')] });
  assert.equal(await runChain(engine, REQ, h.ctx, h.deps), null);
  assert.deepEqual(h.asked.map((a) => a.id), ['anthropic_api']);
});
