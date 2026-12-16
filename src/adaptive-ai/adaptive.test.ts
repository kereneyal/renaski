import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BENCH_SUITE, beats, runBenchmark, type BenchCase, type BenchResult } from './benchmark';
import { catalogEntry, estimateCallMicroUsd, localCandidate, type CloudEngine } from './catalog';
import { appleSiliconFrom, modelMemoryBudgetGb, parseNvidiaSmi, tierOf } from './hardware';
import { admits, DEFAULT_POLICY, type CostPolicy } from './policy';
import { gateReply } from './quality-gate';
import { createActivityTracker, runAdaptive, trackedRun, type CallFn } from './runner';
import { SAMPLE_PROFILES } from './sample-profiles';
import { recommendLocal, routeTask, type RouteInput } from './select';
import { activateWhenIdle, adoptUpgrade, DEFAULT_UPDATE_SETTINGS, findUpgrades, updateCheckDue, watchActive, type UpdateIo, type UpgradeProposal } from './updates';

const { low, mid, high } = SAMPLE_PROFILES;
const HAIKU: CloudEngine = { provider: 'anthropic_api', model: 'claude-haiku-4-5', billing: 'billed', webTools: true };
const SONNET_PLAN: CloudEngine = { provider: 'claude_code', model: 'claude-sonnet-5', billing: 'plan', webTools: true };
const BALANCED: CostPolicy = { mode: 'balanced', monthlyBudgetMicroUsd: 5_000_000, spentThisMonthMicroUsd: 0, approvedEngines: ['anthropic_api', 'claude_code'] };

function route(over: Partial<RouteInput> = {}) {
  return routeTask({ task: 'scoring', language: 'en', profile: mid, installedLocal: ['qwen3:8b'], cloud: [], policy: DEFAULT_POLICY, ...over });
}

// ── Hardware ───────────────────────────────────────────────────────────────

test('hardware: the three sample machines land in three tiers', () => {
  assert.equal(tierOf(low), 'low');
  assert.equal(tierOf(mid), 'mid');
  assert.equal(tierOf(high), 'high');
  assert.equal(modelMemoryBudgetGb(low), 4.8, 'CPU only: 60% of 8 GB');
  assert.equal(modelMemoryBudgetGb(mid), 10.4, 'unified: 65% of 16 GB');
  assert.equal(modelMemoryBudgetGb(high), 21.6, 'discrete: 90% of 24 GB VRAM');
});

test('hardware: nvidia-smi output and an Apple chip are read', () => {
  assert.deepEqual(parseNvidiaSmi('NVIDIA GeForce RTX 3060, 12288\nNVIDIA GeForce RTX 4090, 24564\n'), { kind: 'nvidia', name: 'NVIDIA GeForce RTX 4090', vramGb: 24 });
  assert.equal(parseNvidiaSmi('NVIDIA-SMI has failed'), null);
  assert.deepEqual(appleSiliconFrom('Apple M3 Max'), { kind: 'apple', name: 'M3 Max', vramGb: null });
  assert.equal(appleSiliconFrom('Intel(R) Core(TM) i7-9750H'), null);
});

test('hardware: lots of RAM without an accelerator is never high', () => {
  assert.equal(tierOf({ ...high, gpu: { kind: 'none', name: null, vramGb: null } }), 'mid');
});

// ── Selection, per tier and language ───────────────────────────────────────

test('selection low: a 4B model scores in both languages; a long Hebrew reading has no local model', () => {
  assert.deepEqual(route({ profile: low, installedLocal: ['qwen3:4b'] }).plan.map((c) => c.model), ['qwen3:4b']);
  assert.deepEqual(route({ profile: low, installedLocal: ['qwen3:4b'], language: 'he' }).plan.map((c) => c.model), ['qwen3:4b']);
  const letters = route({ profile: low, installedLocal: ['qwen3:4b'], task: 'letters', language: 'he' });
  assert.equal(letters.plan.length, 0);
  assert.equal(letters.excluded[0]!.reason, 'too-weak');
});

test('selection low: a model larger than the machine is left out', () => {
  const r = route({ profile: low, installedLocal: ['qwen3:14b'] });
  assert.deepEqual(r.excluded, [{ provider: 'local_api', model: 'qwen3:14b', reason: 'too-large' }]);
});

test('selection mid: the 16k window keeps a long analysis off a local model until it is raised', () => {
  const at16 = route({ task: 'analysis' });
  assert.equal(at16.excluded[0]!.reason, 'context');
  const at32 = route({ task: 'analysis', localWindowTokens: 32_768 });
  assert.deepEqual(at32.plan.map((c) => c.model), ['qwen3:8b']);
  const rec = recommendLocal(mid, ['qwen3:8b']).find((r) => r.task === 'analysis' && r.language === 'en')!;
  assert.equal(rec.model, 'qwen3:8b');
  assert.equal(rec.windowTokens, 32_768);
});

test('selection high: the stronger model leads long work, the faster one leads scoring', () => {
  const installed = ['qwen3:8b', 'gemma3:27b'];
  assert.deepEqual(route({ profile: high, installedLocal: installed, task: 'letters', language: 'he' }).plan.map((c) => c.model), ['gemma3:27b']);
  assert.equal(route({ profile: high, installedLocal: installed, task: 'scoring' }).plan[0]!.model, 'qwen3:8b');
  assert.equal(route({ profile: high, installedLocal: installed, task: 'analysis', localWindowTokens: 32_768 }).plan[0]!.model, 'gemma3:27b');
});

test('selection: the web check never goes to a model without web tools', () => {
  const r = route({ task: 'verify', profile: high, installedLocal: ['gemma3:27b'], cloud: [SONNET_PLAN], policy: { ...DEFAULT_POLICY, approvedEngines: ['claude_code'] } });
  assert.deepEqual(r.plan.map((c) => c.model), ['claude-sonnet-5']);
  assert.equal(r.excluded[0]!.reason, 'no-web');
});

test('selection: free comes before paid, whatever the score', () => {
  const r = route({ cloud: [HAIKU, SONNET_PLAN], policy: BALANCED });
  assert.deepEqual(r.plan.map((c) => c.billing), ['local', 'plan', 'billed']);
});

test('compatibility: a model the catalog does not know is never routed — unmeasured', () => {
  const c = localCandidate('mystery-model:7b', mid, true);
  assert.equal(c.qualitySource, 'unknown');
  // An unmeasured local model — an unknown chat model, or an embedding-only one
  // like nomic-embed-text — is kept out of the chain entirely, before anyone
  // tries to chat with it. Only qwen3:8b (in the catalog) is routed.
  const r = route({ installedLocal: ['mystery-model:7b', 'nomic-embed-text', 'qwen3:8b'], task: 'scoring' });
  assert.deepEqual(r.plan.map((p) => p.model), ['qwen3:8b']);
  assert.ok(r.excluded.some((x) => x.model === 'mystery-model:7b' && x.reason === 'unmeasured'));
  assert.ok(r.excluded.some((x) => x.model === 'nomic-embed-text' && x.reason === 'unmeasured'));
  assert.equal(catalogEntry('qwen3:8b')?.model, 'qwen3:8b');
  assert.equal(catalogEntry('qwen3'), null, 'a bare name is :latest, which the catalog does not pin');
});

test('compatibility: a measured quality replaces the seed', () => {
  const r = route({ installedLocal: ['qwen3:8b'], task: 'letters', language: 'he', measured: { 'qwen3:8b': { en: 4, he: 4, json: 4, reasoning: 4 } } });
  assert.equal(r.plan[0]!.qualitySource, 'benchmark');
});

// ── Cost control ───────────────────────────────────────────────────────────

test('cost: local-only never admits a cloud engine, even a plan one', () => {
  const r = route({ cloud: [HAIKU, SONNET_PLAN], policy: { ...BALANCED, mode: 'local-only' } });
  assert.deepEqual(r.plan.map((c) => c.provider), ['local_api']);
  assert.deepEqual(r.excluded.map((x) => x.reason), ['not-local', 'not-local']);
});

test('cost: free-first (the default) admits a plan engine and refuses a billed one', () => {
  const r = route({ cloud: [HAIKU, SONNET_PLAN], policy: { ...DEFAULT_POLICY, approvedEngines: ['anthropic_api', 'claude_code'] } });
  assert.deepEqual(r.plan.map((c) => c.billing), ['local', 'plan']);
  assert.equal(r.excluded.find((x) => x.provider === 'anthropic_api')!.reason, 'billed');
  assert.equal(DEFAULT_POLICY.mode, 'free-first');
});

test('cost: an engine the person did not enable never receives text', () => {
  const r = route({ cloud: [HAIKU], policy: { ...BALANCED, approvedEngines: [] } });
  assert.equal(r.excluded[0]!.reason, 'not-approved');
});

test('cost: balanced spends only inside the budget, and never on a zero or unpriced one', () => {
  const c = { ...localCandidate('x', mid, true), provider: 'anthropic_api' as const, billing: 'billed' as const, local: false };
  assert.deepEqual(admits(c, 100_000, BALANCED), { ok: true });
  assert.deepEqual(admits(c, 100_000, { ...BALANCED, spentThisMonthMicroUsd: 4_950_000 }), { ok: false, reason: 'over-budget' });
  assert.deepEqual(admits(c, 100_000, { ...BALANCED, monthlyBudgetMicroUsd: 0 }), { ok: false, reason: 'no-budget' });
  assert.deepEqual(admits(c, null, BALANCED), { ok: false, reason: 'unpriced' });
});

test('cost: the estimate reads the price table; a local or plan call is free', () => {
  const haiku = route({ cloud: [HAIKU], policy: BALANCED }).plan.find((p) => p.provider === 'anthropic_api')!;
  // 4 000 in × $1/M + 600 out × $5/M = $0.007.
  assert.equal(haiku.estimateMicroUsd, 7_000);
  assert.equal(estimateCallMicroUsd(localCandidate('qwen3:8b', mid, true), 1e6, 1e6), 0);
});

// ── Quality gates, Hebrew and English ──────────────────────────────────────

const EVIDENCE = 'Recovered $3.5M in chargebacks; disputes won rose from 10% to 45%.';

test('gate: a clean English JSON answer passes', () => {
  assert.equal(gateReply('{"fit": 82, "reason": "Nine years of payments product work."}', { json: true, language: 'en', evidence: null }).pass, true);
});

test('gate: a Hebrew answer with an abbreviation quote is repaired and passes', () => {
  const r = gateReply('{"reason": "התאמה טובה: ניסיון של מנכ"ל בתחום התשלומים ובניהול צוותים"}', { json: true, language: 'he', evidence: null });
  assert.deepEqual(r.failures, []);
});

test('gate: Hebrew asked for, English written — rejected', () => {
  const r = gateReply('{"reason": "A strong fit with deep payments experience and team leadership."}', { json: true, language: 'he', evidence: null });
  assert.deepEqual(r.failures, ['language']);
});

test('gate: a number the evidence does not state is rejected; the same number in words passes', () => {
  assert.deepEqual(gateReply('Recovered $4M in chargebacks.', { json: false, language: 'en', evidence: EVIDENCE }).unbacked, ['$4M']);
  assert.equal(gateReply('Recovered three and a half million dollars in chargebacks.', { json: false, language: 'en', evidence: EVIDENCE }).pass, true);
});

test('gate: Hebrew prose keeps its numbers honest too', () => {
  const r = gateReply('{"bullet": "הובלתי השבה של $5M בחיובים חוזרים והעליתי את שיעור הזכייה ל-45%"}', { json: true, language: 'he', evidence: EVIDENCE });
  assert.ok(r.failures.includes('unbacked-number'));
});

test('gate: broken, cut-off and empty answers fail', () => {
  assert.deepEqual(gateReply('not json at all', { json: true, language: 'en', evidence: null }).failures, ['json']);
  assert.deepEqual(gateReply('{"reason": "cut off mid', { json: true, language: 'en', evidence: null }).failures, ['cut-off']);
  assert.deepEqual(gateReply('   ', { json: false, language: 'en', evidence: null }).failures, ['empty']);
});

// Regression: the real failures a weak local model produced on the Mac (qwen2:0.5b,
// llama3.2:1b) that the first gate let through. ADR 1060 Phase 1.

test('gate: a number as a string, or a score out of range, fails the shape check', () => {
  const shape = { fit: { type: 'number', min: 0, max: 100 }, reason: { type: 'string', minWords: 1 } } as const;
  assert.ok(gateReply('{"fit": "70", "reason": "ok fit"}', { json: true, language: 'en', evidence: null, shape }).failures.includes('shape'));
  assert.ok(gateReply('{"fit": 320, "reason": "ok"}', { json: true, language: 'en', evidence: null, shape }).failures.includes('shape'));
  assert.ok(gateReply('{"reason": "no fit field here"}', { json: true, language: 'en', evidence: null, shape }).failures.includes('shape'));
  assert.equal(gateReply('{"fit": 70, "reason": "Solid payments fit."}', { json: true, language: 'en', evidence: null, shape }).pass, true);
});

test('gate: a bullet that is nested JSON or padded with filler is not prose', () => {
  const shape = { bullet: { type: 'string', minWords: 3, plain: true } } as const;
  assert.ok(gateReply('{"bullet": "{\\"x\\":1}……………"}', { json: true, language: 'en', evidence: null, shape }).failures.includes('shape'));
  assert.ok(gateReply('{"bullet": "……………………"}', { json: true, language: 'en', evidence: null, shape }).failures.includes('shape'));
  assert.equal(gateReply('{"bullet": "Recovered $3.5M in chargebacks for the business."}', { json: true, language: 'en', evidence: null, shape }).pass, true);
});

test('gate: a year the evidence does not carry is rejected, a backed one is not', () => {
  const ev = 'Led the chargeback program in 2023, recovering $3.5M.';
  assert.ok(gateReply('Grew it further in 2021.', { json: false, language: 'en', evidence: ev }).failures.includes('unbacked-year'));
  assert.equal(gateReply('Led the program in 2023 and recovered $3.5M.', { json: false, language: 'en', evidence: ev }).failures.includes('unbacked-year'), false);
});

// ── The runner: reject before fallback, and the budget between attempts ───

function fakeCall(answers: Record<string, { text: string; costMicroUsd?: number | null } | null>): { call: CallFn; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    call: async (c) => {
      asked.push(c.model);
      const a = answers[c.model];
      return a ? { text: a.text, costMicroUsd: a.costMicroUsd ?? null, ms: 10 } : null;
    },
  };
}

test('runner: a poor local answer is rejected and the next engine answers', async () => {
  const policy: CostPolicy = { ...DEFAULT_POLICY, approvedEngines: ['claude_code'] };
  const r = route({ cloud: [SONNET_PLAN], policy, language: 'he' });
  const { call, asked } = fakeCall({
    'qwen3:8b': { text: '{"reason": "Good fit for the role overall."}' },
    'claude-sonnet-5': { text: '{"reason": "התאמה טובה לתפקיד ולניסיון בתשלומים"}' },
  });
  const out = await runAdaptive(r, { json: true, language: 'he', evidence: null }, policy, call);
  assert.equal(out.ok, true);
  assert.deepEqual(asked, ['qwen3:8b', 'claude-sonnet-5']);
  assert.deepEqual(out.attempts.map((a) => a.outcome), ['rejected', 'passed']);
  assert.deepEqual(out.attempts[0]!.failures, ['language']);
});

test('runner: a run of fallbacks cannot spend past the budget', async () => {
  const policy: CostPolicy = { ...BALANCED, monthlyBudgetMicroUsd: 10_000, approvedEngines: ['anthropic_api', 'openai_api'] };
  const gpt: CloudEngine = { provider: 'openai_api', model: 'gpt-5-mini', billing: 'billed', webTools: false };
  const r = route({ installedLocal: [], cloud: [HAIKU, gpt], policy });
  assert.equal(r.plan.length, 2, 'both fit the budget on their own');
  const { call, asked } = fakeCall({ 'claude-haiku-4-5': { text: 'not json', costMicroUsd: 9_000 }, 'gpt-5-mini': { text: '{"fit": 1}' } });
  const out = await runAdaptive(r, { json: true, language: 'en', evidence: null }, policy, call);
  assert.equal(out.ok, false);
  assert.equal(asked.length, 1, 'the second billed call is refused before it is made');
  assert.equal(out.attempts.at(-1)!.refusal, 'over-budget');
  assert.equal(out.spentMicroUsd, 9_000);
});

test('runner: a billed call that reports no cost is charged at its estimate, never at zero', async () => {
  const r = route({ installedLocal: [], cloud: [HAIKU], policy: BALANCED });
  const { call } = fakeCall({ 'claude-haiku-4-5': { text: 'not json', costMicroUsd: null } });
  const out = await runAdaptive(r, { json: true, language: 'en', evidence: null }, BALANCED, call);
  assert.equal(out.spentMicroUsd, 7_000);
});

test('runner: no engine allowed is a clean failure, nothing called', async () => {
  const { call, asked } = fakeCall({});
  const out = await runAdaptive(route({ installedLocal: [] }), { json: true, language: 'en', evidence: null }, DEFAULT_POLICY, call);
  assert.equal(out.ok, false);
  assert.deepEqual(asked, []);
});

test('runner: the activity tracker counts a task while it runs, and once', async () => {
  const tracker = createActivityTracker();
  let during = -1;
  const call: CallFn = async () => {
    during = tracker.active();
    return { text: '{"fit": 1}', costMicroUsd: null, ms: 1 };
  };
  await trackedRun(tracker, route(), { json: true, language: 'en', evidence: null }, DEFAULT_POLICY, call);
  assert.equal(during, 1);
  assert.equal(tracker.active(), 0);
  const end = tracker.begin();
  end();
  end();
  assert.equal(tracker.active(), 0);
});

// ── Benchmark ──────────────────────────────────────────────────────────────

function goodAnswer(c: BenchCase): string {
  const he = c.language === 'he';
  if (c.id === 'score-en-mismatch') return JSON.stringify({ fit: 12, reason: 'No Java or backend engineering experience.' });
  if (c.id === 'career-he')
    return JSON.stringify({ items: [{ text: 'הובלתי צוות של 5 מהנדסים וקיצרתי את זמן הטעינה ב-40%', status: 'achieved' }, { text: 'להגדיל את ההכנסות ב-20%', status: 'target' }] });
  if (c.id === 'recruiter-en') return JSON.stringify({ first_reader: 'The recruiter', scans_for: ['6+ years in payments product', 'card networks and fraud tools', 'SQL'] });
  if (c.id.startsWith('score')) return JSON.stringify({ fit: 85, reason: he ? 'ניסיון ארוך בניהול מוצר בתחום התשלומים' : 'Long payments product experience.' });
  if (c.id.startsWith('story')) return JSON.stringify({ bullet: he ? 'הובלתי השבת חיובים של $3.5M והעליתי את שיעור הזכייה מ-10% ל-45%' : 'Recovered $3.5M; disputes won rose from 10% to 45%.' });
  return 'I led a chargeback recovery program that recovered $3.5M. Disputes won rose from 10% to 45%.';
}

test('benchmark: a model that answers well in both languages passes every case', async () => {
  const r = await runBenchmark('good', async (c) => ({ text: goodAnswer(c), ms: 100 }));
  assert.deepEqual(r.cases.filter((c) => !c.pass), []);
  assert.equal(r.passRate, 1);
  assert.equal(r.cases.length, BENCH_SUITE.length);
});

test('benchmark: a model that answers Hebrew in English and invents a number fails', async () => {
  const r = await runBenchmark('weak', async (c) => ({ text: goodAnswer({ ...c, language: 'en' }).replace('$3.5M', '$7M'), ms: 100 }));
  assert.ok(r.passRate < 0.8);
  assert.equal(beats(r, null), false);
});

// Phase 1, second pass: what a well-formed answer can still get wrong.

test('gate: a twisted evidence number shows up as a dropped one; a kept one passes', () => {
  const spec = { json: true, language: 'en' as const, evidence: EVIDENCE, keep: '$3.5M; 10%; 45%' };
  assert.ok(gateReply('{"bullet": "Led the program, a 45% increase in dispute resolution and a $3.5M recovery"}', spec).failures.includes('dropped-number'));
  assert.deepEqual(gateReply('{"bullet": "Recovered $3.5M; disputes won rose from 10% to 45%."}', spec).failures, []);
});

test('gate: a Hebrew answer with an English word or a third script fails; acronyms and the prompt own words pass', () => {
  const he = { json: true, language: 'he' as const, evidence: null };
  assert.deepEqual(gateReply('{"reason": "המועמד dispose 9 שנות ניסיון בניהול מוצר בתשלומים"}', he).failures, ['language']);
  assert.deepEqual(gateReply('{"reason": "המנהל מעניק שיא וusaha מנהל ב sảnכite להיות"}', he).failures, ['language']);
  assert.deepEqual(gateReply('{"reason": "התפקיד והخبرة של המועמד מתאימים לדרישות המשרה"}', he).failures, ['language']);
  assert.deepEqual(gateReply('{"reason": "ניסיון של 9 שנים בניהול מוצר, כולל KPI ו-SQL"}', he).failures, []);
  assert.deepEqual(gateReply('{"reason": "ניסיון רב כ-Product Manager בתחום התשלומים"}', { ...he, source: 'Senior Product Manager' }).failures, []);
});

test('benchmark: the garbage the 0.5B model wrote in Phase 1 fails every case it was given', async () => {
  const phase1: Record<string, string> = {
    'score-en': '{"fit": 9, "reason": "The Senior Product Manager has fit within the 9-year limit."}',
    'score-he': '{"fit": 9, "reason": "המנהל/ת מכיר/ה בתחום התשלומים מעניק שיא תרומתו וusaha מנהל/ת ב sảnכite להיות."}',
    'story-en': '{"bullet": "Led the chargeback recovery program"}',
    'letter-en': 'Excite new opportunities, enabling your team to lead the chargeback recovery program, where we aim to recover $3.5M.',
  };
  const r = await runBenchmark('qwen2:0.5b', async (c) => ({ text: phase1[c.id] ?? '', ms: 50 }));
  for (const id of Object.keys(phase1)) assert.equal(r.cases.find((c) => c.id === id)!.pass, false, id);
  assert.deepEqual(r.cases.find((c) => c.id === 'score-en')!.failures, ['sanity']);
  assert.deepEqual(r.cases.find((c) => c.id === 'story-en')!.failures, ['dropped-number']);
  assert.equal(beats(r, null), false);
});

test('benchmark: a target read as an achievement fails Career Master', async () => {
  const wrong = JSON.stringify({ items: [{ text: 'הגדלתי את ההכנסות ב-20%', status: 'achieved' }, { text: 'קיצרתי את זמן הטעינה ב-40%', status: 'achieved' }] });
  const r = await runBenchmark('m', async () => ({ text: wrong, ms: 1 }), BENCH_SUITE.filter((c) => c.id === 'career-he'));
  assert.deepEqual(r.cases[0]!.failures, ['sanity']);
});

// ── Updates and rollback ───────────────────────────────────────────────────

function bench(passRate: number): BenchResult {
  return { model: 'x', passRate, medianMs: 100, cases: [] };
}

function fakeIo(over: Partial<UpdateIo> = {}): UpdateIo & { pulled: string[]; activated: (string | null)[] } {
  const pulled: string[] = [];
  const activated: (string | null)[] = [];
  return {
    pulled,
    activated,
    hasLocalEngine: async () => true,
    freeDiskGb: async () => 100,
    pull: async (m) => {
      pulled.push(m);
      return { digest: 'sha256:abc' };
    },
    publishedDigest: async () => 'sha256:abc',
    listInstalled: async () => ['qwen3:4b', ...pulled],
    benchmark: async () => bench(1),
    activeTasks: () => 0,
    activate: async (m) => {
      activated.push(m);
    },
    ...over,
  };
}

const PROPOSAL: UpgradeProposal = { model: 'qwen3:8b', replaces: 'qwen3:4b', tasks: [{ task: 'letters', language: 'en' }], downloadGb: 5.2 };
const OPTED_IN = { ...DEFAULT_UPDATE_SETTINGS, optIn: true, approvedModels: ['qwen3:8b'] };

test('updates: the check is off until opted in, then runs on its interval', () => {
  const now = new Date('2026-11-12T10:00:00Z');
  assert.equal(updateCheckDue(now, DEFAULT_UPDATE_SETTINGS), false);
  assert.equal(updateCheckDue(now, { ...OPTED_IN, lastCheckedAt: null }), true);
  assert.equal(updateCheckDue(now, { ...OPTED_IN, lastCheckedAt: new Date('2026-11-10T10:00:00Z') }), false);
  assert.equal(updateCheckDue(now, { ...OPTED_IN, lastCheckedAt: new Date('2026-11-04T10:00:00Z') }), true);
});

test('updates: a mid machine running a 4B model is offered the 8B; nothing fits better on the low one', () => {
  const ups = findUpgrades(mid, ['qwen3:4b']);
  assert.equal(ups[0]!.model, 'qwen3:8b');
  assert.equal(ups[0]!.replaces, 'qwen3:4b');
  assert.deepEqual(findUpgrades(low, ['qwen3:4b']), []);
  assert.ok(findUpgrades(high, ['qwen3:8b']).some((u) => u.model === 'gemma3:27b'));
});

test('updates: nothing downloads without the opt-in, the approval of that model, an engine and disk', async () => {
  for (const [settings, over, reason] of [
    [DEFAULT_UPDATE_SETTINGS, {}, 'not-opted-in'],
    [{ ...OPTED_IN, approvedModels: ['gemma3:12b'] }, {}, 'not-approved'],
    [OPTED_IN, { hasLocalEngine: async () => false }, 'no-engine'],
    [OPTED_IN, { freeDiskGb: async () => 4 }, 'no-space'],
  ] as const) {
    const io = fakeIo(over);
    const state = await adoptUpgrade(PROPOSAL, settings, null, io);
    assert.deepEqual(state, { phase: 'refused', model: 'qwen3:8b', reason });
    assert.deepEqual(io.pulled, [], `${reason}: nothing pulled`);
    assert.deepEqual(io.activated, []);
  }
});

test('updates: download, verify, benchmark, activate', async () => {
  const io = fakeIo();
  const state = await adoptUpgrade(PROPOSAL, OPTED_IN, bench(0.8), io);
  assert.equal(state.phase, 'active');
  assert.deepEqual(io.activated, ['qwen3:8b']);
});

test('updates rollback: a failed download, a wrong digest or a weaker benchmark keep the previous model', async () => {
  for (const [over, reason] of [
    [{ pull: async () => null }, 'download-failed'],
    [{ publishedDigest: async () => 'sha256:other' }, 'verify-failed'],
    [{ benchmark: async () => bench(0.6) }, 'benchmark'],
  ] as const) {
    const io = fakeIo(over);
    const state = await adoptUpgrade(PROPOSAL, OPTED_IN, bench(0.8), io);
    assert.equal(state.phase, 'rolled-back');
    assert.equal(state.phase === 'rolled-back' && state.reason, reason);
    assert.equal(state.phase === 'rolled-back' && state.restored, 'qwen3:4b');
    assert.deepEqual(io.activated, [], `${reason}: the active model never changed`);
  }
});

test('updates: a model is never swapped under a running task', async () => {
  let running = 1;
  const io = fakeIo({ activeTasks: () => running });
  const ready = await adoptUpgrade(PROPOSAL, OPTED_IN, null, io);
  assert.equal(ready.phase, 'ready');
  assert.deepEqual(io.activated, []);
  running = 0;
  const active = await activateWhenIdle(ready, io);
  assert.equal(active.phase, 'active');
  assert.deepEqual(io.activated, ['qwen3:8b']);
});

test('updates rollback: a model failing its gates after activation is rolled back, when idle', async () => {
  let running = 1;
  const io = fakeIo({ activeTasks: () => running });
  const active = { phase: 'active' as const, model: 'qwen3:8b', previous: 'qwen3:4b', bench: bench(1) };
  const failing = [true, false, false, true, false, false, true, false].map((pass) => ({ pass }));
  assert.equal((await watchActive(active, failing, io)).phase, 'active', 'busy: wait');
  running = 0;
  const back = await watchActive(active, failing, io);
  assert.equal(back.phase, 'rolled-back');
  assert.deepEqual(io.activated, ['qwen3:4b']);
  assert.equal((await watchActive(active, failing.slice(0, 3), io)).phase, 'active', 'too few answers to judge');
});
