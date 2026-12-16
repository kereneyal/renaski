import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIntelligencePrompt, buildSpeakAppDebriefPrompt, debriefBudget, draftSpeakAppDebrief, groundDebrief, intelligenceBudget, parseSpeakAppDebrief } from './debrief';
import { CHARS_PER_TOKEN, CORE_PLAN, INTELLIGENCE_PLAN, OBSERVED_OVERSHOOT, QUOTE_WORDS, ceilingsText, planCount, worstCaseChars, worstCaseTokens, outputEfficiency, type PlanEntry } from './output-plan';
import type { AiRuntime } from '../ai-runtime';

// The debrief's output contract against the provider's output-token budget. Mocks only; no transcript of a person.

const EN = 'Speaker 1: Hello there.\nSpeaker 2: Hi, thanks for having me.\n'.repeat(10);
const HE = 'מראיין: שלום מועמד: היי תודה. '.repeat(40);
const TALK = [
  'Speaker 1: Thanks for coming. I will share your notes with the hiring manager.',
  'Speaker 1: If they want to progress, the next step is an interview with our group lead.',
  'Speaker 1: I will try my best to get back to you tomorrow or on Wednesday.',
].join('\n');
const CTX = { interviewDate: new Date('2026-11-16T12:00:00Z'), interviewers: 'Pat' };

test('each stage at its ceilings fits its own output budget, with the overshoot a live model showed (an estimate, not a token count)', () => {
  const stages = [
    { name: 'core', plan: CORE_PLAN, en: debriefBudget(EN).maxTokens, he: debriefBudget(HE).maxTokens },
    { name: 'intelligence', plan: INTELLIGENCE_PLAN, en: intelligenceBudget(EN).maxTokens, he: intelligenceBudget(HE).maxTokens },
  ];
  for (const { name, plan, en, he } of stages) {
    assert.ok(worstCaseTokens(false, plan) <= en * 0.6, `${name}: English at its ceilings ${worstCaseTokens(false, plan)} > 60% of ${en}`);
    assert.ok(worstCaseTokens(true, plan) <= he * 0.6, `${name}: Hebrew at its ceilings ${worstCaseTokens(true, plan)} > 60% of ${he}`);
    assert.ok(worstCaseTokens(false, plan, OBSERVED_OVERSHOOT) <= en, `${name}: English with the observed overshoot ${worstCaseTokens(false, plan, OBSERVED_OVERSHOOT)} > ${en}`);
    assert.ok(worstCaseTokens(true, plan, OBSERVED_OVERSHOOT) <= he, `${name}: Hebrew with the observed overshoot ${worstCaseTokens(true, plan, OBSERVED_OVERSHOOT)} > ${he}`);
  }
});

test('the two budgets are separate and the core one is unchanged', () => {
  assert.equal(debriefBudget(EN).maxTokens, 5_000);
  assert.equal(debriefBudget(HE).maxTokens, 10_000);
  assert.equal(intelligenceBudget(EN).maxTokens, 4_000);
  assert.equal(intelligenceBudget(HE).maxTokens, 8_000);
  assert.equal(intelligenceBudget(EN).role, 'resume');
});

test('the test would catch a stage that outgrew its budget (the single contract before the split)', () => {
  const together: PlanEntry[] = [...CORE_PLAN, ...INTELLIGENCE_PLAN];
  assert.ok(worstCaseTokens(false, together, OBSERVED_OVERSHOOT) > debriefBudget(EN).maxTokens, 'together, with the overshoot, they did not fit the one budget');
  assert.ok(worstCaseChars(together) > worstCaseChars(CORE_PLAN));
});

test('each prompt states exactly the ceilings of its plan, in both languages', () => {
  for (const [part, plan, build] of [['core', CORE_PLAN, buildSpeakAppDebriefPrompt], ['intelligence', INTELLIGENCE_PLAN, buildIntelligencePrompt]] as const) {
    const text = ceilingsText(part);
    for (const entry of plan) {
      const n = ['overview', 'questionsAsked', 'terms'].includes(entry.field) ? `${entry.chars}` : `${planCount(entry.field)}`;
      const name = entry.field === 'performance' ? 'each performance list' : entry.field;
      assert.ok(text.includes(`${name} at most ${n}`), `${part}: ${name} at most ${n}`);
    }
    assert.match(text, new RegExp(`at most ${QUOTE_WORDS} words`));
    for (const transcript of [EN, HE]) assert.ok(build(transcript).system.includes(text), part);
  }
});

test('the prompt no longer asks for the duplicate summaries, and no ceiling is left over', () => {
  const p = buildSpeakAppDebriefPrompt(EN).system;
  assert.match(p, /exactly these fields: overview, questionsAsked, terms, followUpItems, feedbackItems, factSuggestions\./);
  assert.doesNotMatch(p, /followUps itself|feedback itself|under 3000 characters|up to 12 items|at most 25 words|intelligence|topInsights|recruiterSignals/i);
});

test('a reply without the duplicate summaries parses, and the app builds both texts from the items', () => {
  const reply = JSON.stringify({
    overview: '- Recruiter screen',
    questionsAsked: '',
    terms: '',
    followUpItems: [
      { action: 'Recruiter to get back', owner: 'recruiter', expectedDate: 'tomorrow or on Wednesday', quote: 'I will try my best to get back to you tomorrow or on Wednesday', confidence: 'conditional' },
      { action: 'Interview with the group lead if the hiring manager wants to progress', quote: 'the next step is an interview with our group lead', confidence: 'conditional' },
    ],
    feedbackItems: [],
    factSuggestions: [],
  });
  const parsed = parseSpeakAppDebrief(reply);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const { fields, report } = groundDebrief(TALK, parsed.data, CTX);
  assert.equal(fields.followUpItems?.length, 2, 'both stated next steps survive');
  assert.match(fields.followUps, /group lead/);
  assert.match(fields.followUps, /Wednesday/);
  assert.equal(report.followUpFallback, false);
});

test('a stated commitment the model left out is still recalled from the transcript', () => {
  const parsed = parseSpeakAppDebrief(JSON.stringify({ overview: '- Screen', questionsAsked: '', terms: '', followUpItems: [], feedbackItems: [], factSuggestions: [] }));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const { fields, report } = groundDebrief(TALK, parsed.data, CTX);
  assert.ok(report.recalled > 0);
  assert.ok((fields.followUpItems ?? []).length > 0);
});

test('a reply that fills the plan to its ceilings is far below the budget, and one over it is a clear failure, not a truncated draft', async () => {
  // A realistic reply uses about 60% of each ceiling.
  const realistic = Math.ceil(worstCaseChars() * 0.6);
  assert.ok(realistic / CHARS_PER_TOKEN.latin < debriefBudget(EN).maxTokens * 0.6);
  assert.ok(realistic / CHARS_PER_TOKEN.nonLatin < debriefBudget(HE).maxTokens * 0.6);
  const runtime: Pick<AiRuntime, 'complete' | 'unparsed'> = {
    complete: async () => ({ text: '{"overview": "- a long reply cut off in the mid', providerId: 'anthropic_api', model: 'm', viaFallback: false, ledgerIds: [] }),
    unparsed: async () => undefined,
  };
  const res = await draftSpeakAppDebrief(EN, runtime, undefined, { singleAttempt: true, engine: 'anthropic_api' });
  assert.equal(res.ok, false, 'no half-parsed draft is returned');
});

test('output efficiency is the share of the reply that reached the draft, as a number only', () => {
  assert.equal(outputEfficiency(8_000, 5_200), 0.65);
  assert.equal(outputEfficiency(1_000, 1_400), 1, 'recalled items cannot push it past 1');
  assert.equal(outputEfficiency(0, 10), 0);
});
