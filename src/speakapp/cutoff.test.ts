import assert from 'node:assert/strict';
import test from 'node:test';
import { anthropicMaxTokens, anthropicTokenParams } from '../ai-provider-parse';
import { buildSpeakAppDebriefPrompt, draftSpeakAppDebrief } from './debrief';
import { t } from '../i18n/t';
import { planRecovery, RECOVERY_LIMIT } from './recovery';
import { clearSpeakAppSession, consumeSpeakAppRecovery, RECOVERY_LEDGER_MAX, setSpeakAppRecoveryOffer, setSpeakAppReview, speakAppRecoveryOffer, speakAppRecoveryUsed } from './session';
import { recordingRef } from './model';

// Mocks only: no engine is asked, no transcript is real.
const EN = 'Speaker 1: Hello.\nSpeaker 2: Hi, thanks for having me.\n'.repeat(5);
const HE = 'מראיין: שלום מועמד: היי תודה. '.repeat(40);
const OK = JSON.stringify({ overview: '- hi', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [] });

interface Seen { engine?: string; thinking?: string; maxTokens: number; role: string; timeoutMs?: number }
function runtime(script: ({ text: string } | { fail: string })[]) {
  const seen: Seen[] = [];
  return {
    seen,
    complete: async (req: { engine?: string; thinking?: string; maxTokens: number; role: string; timeoutMs?: number; onError?: (r: string) => void }) => {
      seen.push({ engine: req.engine, thinking: req.thinking, maxTokens: req.maxTokens, role: req.role, timeoutMs: req.timeoutMs });
      const step = script[seen.length - 1] ?? { fail: 'none' };
      if ('fail' in step) { req.onError?.(step.fail); return null; }
      return { text: step.text, providerId: 'claude_code' as const, model: 'm', viaFallback: false, ledgerIds: [] };
    },
    unparsed: async () => {},
  };
}
const CUT = 'reply cut off at 18000 output tokens (4819 of them thinking)';

// ── what is asked: no thinking, the answer's own budget ──────────────────
test('the debrief asks for no thinking and the answer\'s own size, not the answer plus 8,000 tokens', async () => {
  const rt = runtime([{ text: OK }]);
  await draftSpeakAppDebrief(HE, rt as never);
  assert.equal(rt.seen[0]!.thinking, 'off');
  assert.equal(rt.seen[0]!.maxTokens, 10_000);
  assert.deepEqual(anthropicTokenParams(10_000, 'off'), { max_tokens: 10_000, thinking: { type: 'disabled' } });
  assert.equal(anthropicTokenParams(10_000).max_tokens, anthropicMaxTokens(10_000), 'other calls are unchanged');
  assert.equal(anthropicTokenParams(10_000).thinking, undefined);
});

test('the prompt tells the model how long the whole reply may be', () => {
  const he = buildSpeakAppDebriefPrompt(HE).system;
  const en = buildSpeakAppDebriefPrompt(EN).system;
  for (const p of [he, en]) {
    assert.match(p, /cut off and lost/);
    assert.match(p, /Every quote is at most 15 words/);
    assert.match(p, /overview at most 1000 characters/);
  }
});

// ── a cut-off reply: one call, named as cut off, not retried ─────────────
test('a cut-off reply is reported as cut off after one call, on the chain, with nothing retried', async () => {
  const rt = runtime([{ fail: CUT }]);
  const failed = await draftSpeakAppDebrief(HE, rt as never);
  assert.ok(!failed.ok && failed.reason === 'cut-off');
  assert.equal(rt.seen.length, 1);
  assert.equal(rt.seen[0]!.engine, undefined);
});

test('a timeout and a provider failure are not reported as a cut-off', async () => {
  const timeout = await draftSpeakAppDebrief(EN, runtime([{ fail: 'Request timed out.' }]) as never);
  assert.ok(!timeout.ok && timeout.reason === 'timeout');
  const none = await draftSpeakAppDebrief(EN, runtime([{ fail: 'The engine did not return a usable answer (tried: Anthropic API)' }]) as never);
  assert.ok(!none.ok && none.reason === 'no-engine');
});

// ── the recovery the person may authorise ────────────────────────────────
test('after a cut-off, the engine the chain reported is never offered again', () => {
  const chain = ['anthropic_api', 'codex_cli', 'claude_code'] as const;
  assert.deepEqual(planRecovery({ reason: 'cut-off', cutOffEngine: 'anthropic_api', tried: ['anthropic_api'], chain, used: 0 }), { ok: true, engine: 'codex_cli' });
  assert.deepEqual(planRecovery({ reason: 'cut-off', cutOffEngine: 'anthropic_api', tried: ['anthropic_api'], chain: ['anthropic_api'], used: 0 }), { ok: false, why: 'no-alternative' });
  assert.deepEqual(planRecovery({ reason: 'timeout', cutOffEngine: 'anthropic_api', tried: ['anthropic_api'], chain, used: 0 }), { ok: false, why: 'not-cut-off' });
  assert.deepEqual(planRecovery({ reason: 'cut-off', cutOffEngine: undefined, tried: [], chain, used: 0 }), { ok: false, why: 'engine-unknown' });
});

test('the first engine skipped, cooling or unavailable: the failed one is the one that ran, not chain[0]', async () => {
  // anthropic_api never ran (cooling down); codex_cli ran and was cut off.
  const calls: string[] = [];
  const rt = { complete: async (req: { onAttempt?: (a: { engine: string; outcome: string }) => void; onError?: (r: string) => void }) => { calls.push('call'); req.onAttempt?.({ engine: 'codex_cli', outcome: 'cut_off' }); req.onError?.(CUT); return null; }, unparsed: async () => {} };
  const r = await draftSpeakAppDebrief(HE, rt as never);
  assert.ok(!r.ok);
  assert.deepEqual(r.tried, ['codex_cli']);
  assert.equal(r.cutOffEngine, 'codex_cli');
  const chain = ['anthropic_api', 'codex_cli', 'claude_code'] as const;
  const plan = planRecovery({ reason: r.reason, cutOffEngine: r.cutOffEngine, tried: r.tried ?? [], chain, used: 0 });
  assert.deepEqual(plan, { ok: true, engine: 'claude_code' }, 'not codex_cli (it failed) and not the cooling first engine while another is behind');
  // Nothing left behind: the engine in front may be offered, never the one that failed.
  assert.deepEqual(planRecovery({ reason: 'cut-off', cutOffEngine: 'codex_cli', tried: ['codex_cli'], chain: ['anthropic_api', 'codex_cli'], used: 0 }), { ok: true, engine: 'anthropic_api' });
  assert.equal(calls.length, 1);
});

test('an engine that failed earlier in the same call is not offered either', () => {
  assert.deepEqual(
    planRecovery({ reason: 'cut-off', cutOffEngine: 'codex_cli', tried: ['anthropic_api', 'codex_cli'], chain: ['anthropic_api', 'codex_cli', 'claude_code'], used: 0 }),
    { ok: true, engine: 'claude_code' },
  );
  assert.deepEqual(planRecovery({ reason: 'cut-off', cutOffEngine: 'codex_cli', tried: ['anthropic_api', 'codex_cli'], chain: ['anthropic_api', 'codex_cli'], used: 0 }), { ok: false, why: 'no-alternative' });
});

test('successful fallback: the pinned engine is the only one asked, once', async () => {
  const rt = runtime([{ text: OK }]);
  const r = await draftSpeakAppDebrief(EN, rt as never, undefined, { engine: 'codex_cli' });
  assert.ok(r.ok);
  assert.equal(rt.seen.length, 1);
  assert.equal(rt.seen[0]!.engine, 'codex_cli');
});

test('failed fallback: it stays failed, with no second engine behind it', async () => {
  const rt = runtime([{ fail: CUT }, { text: OK }]);
  const r = await draftSpeakAppDebrief(HE, rt as never, undefined, { engine: 'codex_cli' });
  assert.ok(!r.ok && r.reason === 'cut-off');
  assert.equal(rt.seen.length, 1, 'the second scripted answer is never asked for');
  assert.equal(rt.seen[0]!.engine, 'codex_cli');
});

const REF_A = recordingRef('recording-a');
const REF_B = recordingRef('recording-b');
const review = (id: string) => setSpeakAppReview({ recording: { id, title: 't', date: null, status: 'done' } as never, transcript: 'x', complete: true, readAt: new Date() });

test('the allowance is kept per recording: Review again, reconnect and other recordings do not reset or share it', () => {
  review('recording-a');
  setSpeakAppRecoveryOffer({ roundId: 3, engine: 'codex_cli', engineLabel: 'Codex' });
  consumeSpeakAppRecovery(REF_A);
  assert.equal(speakAppRecoveryUsed(REF_A), RECOVERY_LIMIT);
  assert.equal(speakAppRecoveryOffer(), null, 'the offer goes with its use');
  review('recording-a'); // the same recording reviewed again
  assert.equal(speakAppRecoveryUsed(REF_A), RECOVERY_LIMIT);
  clearSpeakAppSession(); // disconnect / reconnect
  assert.equal(speakAppRecoveryUsed(REF_A), RECOVERY_LIMIT);
  assert.equal(speakAppRecoveryUsed(REF_B), 0, 'another recording has its own');
  assert.deepEqual(planRecovery({ reason: 'cut-off', cutOffEngine: 'anthropic_api', tried: ['anthropic_api'], chain: ['anthropic_api', 'codex_cli'], used: speakAppRecoveryUsed(REF_A) }), { ok: false, why: 'budget-exhausted' });
  assert.deepEqual(planRecovery({ reason: 'cut-off', cutOffEngine: 'anthropic_api', tried: ['anthropic_api'], chain: ['anthropic_api', 'codex_cli'], used: speakAppRecoveryUsed(REF_B) }), { ok: true, engine: 'codex_cli' });
});

test('the cut-off, timeout and recovery messages are distinct and worded', () => {
  const keys = ['speakapp.debriefCutOff', 'speakapp.debriefTimeout', 'speakapp.debriefRecoverHint', 'speakapp.debriefRecoverButton', 'speakapp.debriefRecoverRefused'];
  for (const k of keys) assert.notEqual(t(k as never, { engine: 'X' }), k);
  assert.notEqual(t('speakapp.debriefCutOff'), t('speakapp.debriefTimeout'));
});

// ── follow-up completeness: up to twelve, the important first, counted when cut ──
import { groundDebrief, type SpeakAppDebriefFields } from './debrief';
import { prioritizeFollowUps, type FollowUpItem } from './structured';

const TALK = [
  'Speaker 1: Hello, my name is Dana, I am the recruiter.',
  'Speaker 1: So the next step is a 30 minutes interview with our group POM, Group Product Operation Manager.',
  'Speaker 1: After that, 30 minutes interview with the hiring manager, focused on collaboration and team fit.',
  'Speaker 1: And then, as a final step, you will meet with the head of finance, who will be your main stakeholder.',
  'Speaker 1: And I will try my best to get back to you tomorrow or on Wednesday, okay?',
  'Speaker 1: I will send you the job description today.',
  ...Array.from({ length: 14 }, (_, i) => `Speaker 1: Please send me document number ${i + 1} before the next call.`),
].join('\n');
const fields = (o: Partial<SpeakAppDebriefFields>): SpeakAppDebriefFields => ({ overview: '', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [], ...o });
const CTX = { interviewDate: new Date('2026-11-16T12:00:00Z'), interviewers: 'Dana' };

test('explicit commitments and confirmed steps come before proposals and generic suggestions', () => {
  const item = (action: string, confidence: FollowUpItem['confidence'], source?: FollowUpItem['source']): FollowUpItem => ({ action, quote: action, confidence, ...(source && { source }) });
  const ranked = prioritizeFollowUps([item('maybe', 'uncertain'), item('stage', 'conditional', 'stage'), item('sure', 'confirmed'), item('promise', 'conditional', 'promise'), item('also', 'conditional')]);
  assert.deepEqual(ranked.map((i) => i.action), ['promise', 'sure', 'stage', 'also', 'maybe']);
});

test('a draft holds up to twelve follow-ups, the promise and the stages kept, the surplus counted not hidden', () => {
  const given = Array.from({ length: 12 }, (_, i) => ({ action: `Send document number ${i + 1}`, quote: `Please send me document number ${i + 1} before the next call.`, confidence: 'uncertain' as const }));
  const { fields: out, report } = groundDebrief(TALK, fields({ followUpItems: given }), CTX);
  assert.equal(out.followUpItems!.length, 12);
  assert.ok(out.followUpItems!.some((i) => i.source === 'promise'), 'the promise to be in touch survives');
  assert.ok(out.followUpItems!.some((i) => /group POM/i.test(i.action)), 'a stage the speaker laid out survives');
  assert.ok(report.followUpTruncated > 0, 'the surplus is counted');
  assert.equal(report.followUpItems, 12);
  assert.doesNotMatch(JSON.stringify(report), /document number|Dana/);
});

test('unsupported items are counted as dropped, and never added to make room', () => {
  const given = [
    { action: 'Send document number 1', quote: 'Please send me document number 1 before the next call.', confidence: 'uncertain' as const },
    { action: 'Meet the board on Friday', quote: 'the board meets on Friday and decides', confidence: 'confirmed' as const },
  ];
  const { fields: out, report } = groundDebrief(TALK, fields({ followUpItems: given }), CTX);
  assert.equal(report.followUpDropped, 1);
  assert.ok(!out.followUpItems!.some((i) => /board/.test(i.action)));
});

test('the prompt asks for the important structured items first, within the plan', () => {
  const p = buildSpeakAppDebriefPrompt('x').system;
  assert.match(p, /followUpItems at most 8 \(explicit commitments and confirmed next steps first/);
  assert.match(p, /feedbackItems at most 5/);
  assert.match(p, /Do NOT write followUps or feedback/);
});

test('feedback holds up to twelve quoted items and counts the rest', () => {
  const items = Array.from({ length: 14 }, (_, i) => ({ text: `Asked for document ${i + 1}`, speakerRole: 'unknown' as const, quote: `Please send me document number ${i + 1} before the next call.` }));
  const { fields: out, report } = groundDebrief(TALK, fields({ feedbackItems: items }), CTX);
  assert.equal(out.feedbackItems!.length, 12);
  assert.equal(report.feedbackTruncated, 2);
  assert.equal(report.feedbackDropped, 0);
});

test('a full ledger fails closed: no recording is ever forgotten, and unknown ones get no recovery', () => {
  const first = recordingRef('ledger-first');
  consumeSpeakAppRecovery(first);
  for (let i = 0; i < RECOVERY_LEDGER_MAX; i++) consumeSpeakAppRecovery(recordingRef(`ledger-${i}`));
  assert.equal(speakAppRecoveryUsed(first), RECOVERY_LIMIT, 'the oldest entry was not evicted');
  const stranger = recordingRef('ledger-stranger');
  assert.ok(speakAppRecoveryUsed(stranger) >= RECOVERY_LIMIT, 'a recording the full ledger cannot hold is refused');
  consumeSpeakAppRecovery(stranger);
  assert.ok(speakAppRecoveryUsed(stranger) >= RECOVERY_LIMIT);
  assert.deepEqual(planRecovery({ reason: 'cut-off', cutOffEngine: 'anthropic_api', tried: ['anthropic_api'], chain: ['anthropic_api', 'codex_cli'], used: speakAppRecoveryUsed(stranger) }), { ok: false, why: 'budget-exhausted' });
});
