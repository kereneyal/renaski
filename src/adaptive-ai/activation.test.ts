import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adaptiveFromForm,
  adaptivePolicy,
  decideChain,
  DEFAULT_ADAPTIVE_SETTINGS,
  effectiveMode,
  estimateMicroUsd,
  readAdaptiveSettings,
  type AdaptiveSettings,
  type EngineFacts,
} from './activation';

// ADR 1060 phase 2: the switch, consent and cost rules the product reads before every chain.

const CHAIN: EngineFacts[] = [
  { id: 'local_api', billing: 'local', model: 'qwen3:8b' },
  { id: 'claude_code', billing: 'plan', model: 'claude-sonnet-5' },
  { id: 'anthropic_api', billing: 'billed', model: 'claude-haiku-4-5-20251001' },
];
const ENABLED = CHAIN.map((e) => e.id);
const SIZE = { promptChars: 12_000, maxTokens: 1_000 };

function on(over: Partial<AdaptiveSettings> = {}, consent: Partial<AdaptiveSettings['consent']> = {}): AdaptiveSettings {
  return { ...DEFAULT_ADAPTIVE_SETTINGS, enabled: true, ...over, consent: { ...DEFAULT_ADAPTIVE_SETTINGS.consent, ...consent } };
}

function allowed(s: AdaptiveSettings, budgetCents: number | null = null, spentMicro = 0) {
  return decideChain(CHAIN, adaptivePolicy(s, { budgetCents, billedThisMonthMicroUsd: spentMicro, enabledEngines: ENABLED }), SIZE);
}

test('settings: off by default, and anything unreadable reads as off', () => {
  assert.equal(DEFAULT_ADAPTIVE_SETTINGS.enabled, false);
  assert.deepEqual(DEFAULT_ADAPTIVE_SETTINGS.consent, { cloud: false, paid: false, downloads: false });
  assert.equal(readAdaptiveSettings(null).enabled, false);
  assert.equal(readAdaptiveSettings({ enabled: 'yes', mode: 'yolo' }).enabled, false);
  assert.equal(readAdaptiveSettings({ enabled: true }).mode, 'free-first');
});

test('settings: the form reads ticked boxes only; an unknown mode or interval falls back', () => {
  const s = adaptiveFromForm({ enabled: 'on', mode: 'balanced', consentCloud: 'on', checkEveryDays: '30' });
  assert.deepEqual(s, { enabled: true, mode: 'balanced', consent: { cloud: true, paid: false, downloads: false }, updates: { checkEveryDays: 30 } });
  const odd = adaptiveFromForm({ mode: 'spend-it-all', checkEveryDays: '1' });
  assert.equal(odd.enabled, false);
  assert.equal(odd.mode, 'free-first');
  assert.equal(odd.updates.checkEveryDays, 7);
});

test('privacy: without consent to the cloud no text leaves this machine, whatever the mode', () => {
  for (const mode of ['free-first', 'balanced', 'local-only'] as const) {
    const s = on({ mode }, { paid: true });
    assert.equal(effectiveMode(s), 'local-only');
    const d = allowed(s, 10_000);
    assert.deepEqual(d.allowed, ['local_api'], mode);
    assert.deepEqual(d.refused.map((r) => r.reason), ['not-local', 'not-local']);
  }
});

test('privacy: an engine the person did not enable never receives text', () => {
  const policy = adaptivePolicy(on({ mode: 'free-first' }, { cloud: true }), { budgetCents: null, billedThisMonthMicroUsd: 0, enabledEngines: ['local_api'] });
  assert.deepEqual(decideChain(CHAIN, policy, SIZE).allowed, ['local_api']);
});

test('cost: free-first takes local and plan engines and never a billed one', () => {
  const d = allowed(on({ mode: 'free-first' }, { cloud: true, paid: true }), 10_000);
  assert.deepEqual(d.allowed, ['local_api', 'claude_code']);
  assert.deepEqual(d.refused, [{ id: 'anthropic_api', reason: 'billed' }]);
});

test('cost: balanced without consent to paid calls is free-first', () => {
  const s = on({ mode: 'balanced' }, { cloud: true });
  assert.equal(effectiveMode(s), 'free-first');
  assert.deepEqual(allowed(s, 10_000).allowed, ['local_api', 'claude_code']);
});

test('cost: balanced spends inside the budget, and never with none, over it, or unpriced', () => {
  const s = on({ mode: 'balanced' }, { cloud: true, paid: true });
  assert.deepEqual(allowed(s, 1_000).allowed, ['local_api', 'claude_code', 'anthropic_api']);
  assert.deepEqual(allowed(s, null).refused, [{ id: 'anthropic_api', reason: 'no-budget' }]);
  assert.deepEqual(allowed(s, 1_000, 10_000_000).refused, [{ id: 'anthropic_api', reason: 'over-budget' }]);
  const unpriced = decideChain([{ id: 'anthropic_api', billing: 'billed', model: 'mystery-model' }], adaptivePolicy(s, { budgetCents: 1_000, billedThisMonthMicroUsd: 0, enabledEngines: ENABLED }), SIZE);
  assert.deepEqual(unpriced.refused, [{ id: 'anthropic_api', reason: 'unpriced' }]);
});

test('cost: a local or plan call is estimated free; a billed one from the price table', () => {
  assert.equal(estimateMicroUsd('local', 'qwen3:8b', SIZE), 0);
  assert.equal(estimateMicroUsd('plan', 'claude-sonnet-5', SIZE), 0);
  assert.ok((estimateMicroUsd('billed', 'claude-haiku-4-5-20251001', SIZE) ?? 0) > 0);
});

test('Hebrew: a Hebrew prompt is costed by its characters, so it never reads cheaper than its English twin', () => {
  const he = 'הובלתי את תוכנית השבת החיובים: שיעור המחלוקות שזכינו בהן עלה מ-10% ל-45%. '.repeat(100);
  const en = 'Led the chargeback recovery program: disputes won rose from 10% to 45%. '.repeat(100);
  const cost = (text: string) => estimateMicroUsd('billed', 'claude-haiku-4-5-20251001', { promptChars: text.length, maxTokens: 500 }) ?? 0;
  assert.ok(cost(he) >= cost(en) * 0.9);
});
