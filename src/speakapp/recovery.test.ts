import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSpeakAppDebriefPrompt, debriefBudget, draftSpeakAppDebrief, groundDebrief, normalizeBriefNames, type InterviewIntelligenceBrief, type SpeakAppDebriefFields } from './debrief';
import { currentEmployerOf, monthIndex } from './employers';
import { annotateCalculatedCompensation, normalizeCurrentEmployer, soundsLikeEmployer, stripUnspokenTiming } from './grounding';
import { recallStageItems } from './structured';

// Sanitized fixtures shaped like the two live runs; the Career Master rows copy its real date format ("May 2026", no end).
const MON = new Date('2026-11-16T12:00:00Z');
const EN = [
  'Speaker 1: Hello, my name is Dana, I am the recruiter looking after a few positions.',
  'Speaker 1: So if he wants to progress, the next step is a 30 minutes interview with our group POM, Group Product Operation Manager.',
  'Speaker 1: After that, 30 minutes interview with the hiring manager, focused on collaboration and team fit.',
  'Speaker 1: After we have a case study, and we do normally two hours. The first hour you work on the case.',
  'Speaker 1: And then, as a final step, you will meet with actually the head of finance, who will be your main stakeholder.',
  'Speaker 1: So the max range for a staff PM is between 360,000 and 480,000 shekels. Let me divide this by 12. Yeah, would be close to 40,000 shekels per month basically.',
  'Speaker 2: I am currently making 38,000 a month plus a yearly bonus. Today I work at the Sevners.',
  'Speaker 1: And I will try my best to get back to you tomorrow or on Wednesday, okay?',
].join('\n');
const base = (o: Partial<SpeakAppDebriefFields>): SpeakAppDebriefFields => ({ overview: '', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [], ...o });
const CTX = { interviewDate: MON, interviewers: 'Dana', currentEmployer: 'The7ers', employers: ['Harbor Systems', 'Acme Payments', 'Orbit Labs', 'The7ers', 'Northwind Retail'] };

// ── A. interview stages, whatever the model listed ───────────────────────
test('Group POM is a proposed stage with its duration, independent of the model\'s arrays', () => {
  const items = recallStageItems(EN, CTX, [], 'en');
  const pom = items.find((i) => /group POM/i.test(i.action));
  assert.ok(pom, 'Group POM is present');
  assert.match(pom.action, /\(30 min\)/);
  assert.equal(pom.confidence, 'conditional', 'a proposed stage is not a booking');
  assert.match(pom.quote, /^So if he wants to progress, the next step is a 30 minutes interview/);
  assert.match(items.find((i) => /hiring manager/i.test(i.action))!.action, /\(30 min\)/);
  assert.match(items.find((i) => /case study/i.test(i.action))!.action, /\(2 h\)/);
  assert.doesNotMatch(items.find((i) => /head of finance/i.test(i.action))!.action, /\d/, 'no duration where none was said');
});

test('a stage the model already listed is not added twice', () => {
  const given = [{ action: 'Schedule Group Product Operation Manager call (30 min)', quote: 'the next step is a 30 minutes interview with our group POM', confidence: 'conditional' as const }];
  const items = recallStageItems(EN, CTX, given, 'en');
  assert.equal(items.some((i) => /group POM/i.test(i.action)), false);
  assert.equal(items.length, 3);
});

test('Hebrew: a stage the speaker lays out is recalled with its duration only when stated', () => {
  const he = 'אחרי זה יש פגישה של 30 דקות עם ה-CMO וה-CTO, אחד אחרי השני.\nואז יש פגישה עם המנכ"ל.';
  const items = recallStageItems(he, {}, [], 'he');
  assert.match(items[0]!.action, /^שלב מוצע: CMO וה-CTO \(30 דק׳\)/);
  assert.doesNotMatch(items[1]!.action, /\d/);
});

// ── B. the current employer, from the real Career Master shape ───────────
test('the current employer is read from the real date format, and undated achievements say nothing', () => {
  const items = [
    { employer: 'Harbor Systems', startDate: 'Jan 2015', endDate: 'Nov 2021' },
    { employer: 'Acme Payments', startDate: 'Dec 2023', endDate: 'May 2026' },
    { employer: 'The7ers', startDate: 'May 2026', endDate: null },
    { employer: 'Northwind Retail', startDate: null, endDate: null },
    { employer: null, startDate: null, endDate: null },
  ];
  assert.equal(currentEmployerOf(items), 'The7ers');
  assert.equal(currentEmployerOf(items.slice(0, 2)), undefined);
  assert.ok(monthIndex('May 2026') > monthIndex('Dec 2023') && monthIndex('Jan 2015') < monthIndex('Nov 2021'));
});

test('The7ers stays the current employer in summary, follow-ups and intelligence; quotes are untouched', () => {
  assert.equal(soundsLikeEmployer('Sevners', 'The7ers'), true);
  assert.equal(soundsLikeEmployer('Acme', 'The7ers'), false);
  const out = groundDebrief(EN, base({ overview: '- Candidate is currently at Sevners, previously Acme Payments\n- Said "Today I work at the Sevners" in the call' }), CTX);
  assert.match(out.fields.overview, /currently at The7ers \[transcript: Sevners\], previously Acme Payments/);
  assert.match(out.fields.overview, /"Today I work at the Sevners"/);
  const brief: InterviewIntelligenceBrief = {
    recruiterSignals: [], performance: { strengths: [{ text: 'Reframe the Sevners move as deliberate', label: 'recommendation', quote: 'Today I work at the Sevners' }], weakExplanations: [], unsupportedClaims: [], missedOpportunities: [] },
    hiringRisks: [], nextRoundPrep: { recommendations: [], likelyQuestions: [], recommendedStories: [], specificImprovements: [] },
  };
  const n = normalizeBriefNames(brief, EN, CTX)!;
  assert.match(n.performance.strengths[0]!.text, /The7ers/);
  assert.equal(n.performance.strengths[0]!.quote, 'Today I work at the Sevners');
  // A real earlier employer is never rewritten outside a "currently at" phrase.
  assert.equal(normalizeCurrentEmployer('Previously at Acme Payments and Orbit Labs', CTX), 'Previously at Acme Payments and Orbit Labs');
  assert.equal(normalizeCurrentEmployer('currently at Acme Payments', CTX), 'currently at The7ers [transcript: Acme Payments]');
});

// ── C. a tentative promise is not a deadline ─────────────────────────────
test('"I will try my best … tomorrow or on Wednesday" is tentative, dated Nov 17–18, with no invented "end of day"', () => {
  const out = groundDebrief(EN, base({ followUps: '- Recruiter to get back by end of day Wednesday [confirmed]' }), CTX);
  const promise = out.fields.followUpItems!.find((i) => /try my best/.test(i.quote))!;
  assert.equal(promise.confidence, 'conditional');
  assert.doesNotMatch(out.fields.followUps, /end of day/i);
  assert.match(out.fields.followUps, /2026-11-17[^\n]*2026-11-18/);
  assert.equal(stripUnspokenTiming('Reply by end of day Friday', 'we will reply on Friday'), 'Reply Friday');
  assert.equal(stripUnspokenTiming('Reply by end of day', 'we will reply at the end of day'), 'Reply by end of day', 'timing that was said stays');
});

test('Hebrew hedges are tentative too', () => {
  const he = 'אשתדל לחזור אליך מחר או ביום רביעי.';
  const items = groundDebrief(he, base({}), { interviewDate: MON }).fields.followUpItems ?? [];
  assert.equal(items[0]?.confidence, 'conditional');
  assert.match(items[0]?.expectedDate ?? '', /מחר \(2026-11-17\)[^]*רביעי \(2026-11-18\)/);
});

// ── D. a calculated figure is not an offer ───────────────────────────────
test('a monthly equivalent the recruiter calculated is not promoted to a base salary', () => {
  const line = '- Base salary: 40,000 ILS per month (staff PM range: 360,000–480,000 ILS annually)';
  const out = annotateCalculatedCompensation(line, EN);
  assert.match(out, /Salary range equivalent: 40,000 ILS per month/);
  assert.match(out, /\[approx\., calculated in the call; not an offer\]$/);
  assert.equal(annotateCalculatedCompensation('- Current salary: 38,000 ILS per month plus annual bonus', EN), '- Current salary: 38,000 ILS per month plus annual bonus');
  assert.equal(annotateCalculatedCompensation(out, EN), out, 'noted once');
  const draft = groundDebrief(EN, base({ terms: line }), CTX).fields.terms;
  assert.match(draft, /not an offer/);
});

// ── E. the Hebrew path: routing, cut-off, no extra paid call ─────────────
test('Hebrew keeps the validated slot unless the strong one is chosen, and the budget is bounded', () => {
  const he = 'מראיין: שלום מועמד: היי '.repeat(30);
  assert.equal(debriefBudget(he).role, 'resume');
  assert.equal(debriefBudget(he, { timeoutMs: 120_000, nonLatinFactor: 2.5, nonLatinRole: 'cover' }).role, 'cover');
  assert.equal(debriefBudget(he).maxTokens, 10_000);
});

const runtimeFailing = (reason: string) => {
  const calls: unknown[] = [];
  return { calls, complete: async (req: { onError?: (r: string) => void }) => { calls.push(req); req.onError?.(reason); return null; }, unparsed: async () => {} };
};

test('a reply cut off at the output limit is reported as cut off, after exactly one call', async () => {
  const rt = runtimeFailing('reply cut off at 18000 output tokens (4451 of them thinking)');
  const r = await draftSpeakAppDebrief(EN, rt as never);
  assert.deepEqual(r, { ok: false, reason: 'cut-off', tried: [] });
  assert.equal(rt.calls.length, 1, 'no hidden second paid call');
});

test('any other engine failure stays "no engine"', async () => {
  const rt = runtimeFailing('The engine did not return a usable answer (tried: Anthropic API)');
  assert.deepEqual(await draftSpeakAppDebrief(EN, rt as never), { ok: false, reason: 'no-engine', tried: [] });
});

// ── structured contract ──────────────────────────────────────────────────
test('the prompt asks for the arrays in the field list it says is exact', () => {
  const p = buildSpeakAppDebriefPrompt('x');
  const exact = /exactly these fields: ([^.]*)\./.exec(p.system)![1]!;
  assert.match(exact, /followUpItems/);
  assert.match(exact, /feedbackItems/);
});
