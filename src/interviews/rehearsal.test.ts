import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRehearsalPrompt, parseRehearsalReview, questionKey, rehearsalQuestionsFromPrep, reviewHasContent, REVIEW_SECTIONS, type RehearsalInput } from './rehearsal';
import type { PrepEvidence } from './prep';

function input(over: Partial<RehearsalInput> = {}): RehearsalInput {
  return {
    jobTitle: 'Senior Backend Engineer',
    companyName: 'Acme',
    question: 'Tell me about a time you improved performance.',
    answer: 'At PayPay I led a rewrite that cut checkout latency by 40%.',
    evidence: [{ id: 7, kind: 'achievement', text: 'Cut checkout latency 40% at PayPay.', employer: 'PayPay', role: 'Backend Lead' }],
    ...over,
  };
}

test('the prompt fences the question and the candidate answer as data', () => {
  const { user } = buildRehearsalPrompt(input());
  assert.ok(user.includes('QUESTION'), 'question is labelled');
  assert.ok(user.includes('improved performance'), 'question text carried');
  assert.ok(user.includes('CANDIDATE ANSWER'), 'answer is labelled');
  assert.ok(user.includes('cut checkout latency by 40%'), 'answer text carried');
});

test('each evidence item is listed with its [E#] tag, outside the fence', () => {
  const { user } = buildRehearsalPrompt(input());
  assert.ok(user.includes('[E7]'), 'evidence carries its id tag');
  assert.ok(user.includes('Cut checkout latency 40% at PayPay'), 'evidence text carried');
  assert.ok(user.includes('VERIFIED CANDIDATE EVIDENCE'), 'evidence is the named trusted channel');
});

test('with no evidence the prompt forbids attributing anything and flags the answer', () => {
  const { user } = buildRehearsalPrompt(input({ evidence: [] }));
  assert.ok(/do not attribute/i.test(user), 'the no-evidence guard is present');
  assert.ok(/flag every factual claim/i.test(user), 'it says to flag the answer rather than trust it');
  assert.ok(!user.includes('[E'), 'no evidence tags when there is none');
});

test('the system prompt binds facts to the evidence and forbids promoting the answer', () => {
  const { system } = buildRehearsalPrompt(input());
  assert.ok(/ONLY source for anything you state as fact about the candidate/i.test(system));
  assert.ok(/Never invent/i.test(system));
  assert.ok(/not a source of truth/i.test(system), 'the answer is not treated as fact');
  assert.ok(/do NOT repeat it as fact/i.test(system), 'unsupported claims are flagged, not promoted');
});

test('an empty answer and an empty question are named, not blank', () => {
  const { user } = buildRehearsalPrompt(input({ answer: '   ', question: '  ' }));
  assert.ok(user.includes('no answer given'));
  assert.ok(user.includes('no question given'));
});

test('evidence is capped so a huge list cannot blow the prompt', () => {
  const many: PrepEvidence[] = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, kind: 'skill', text: `Skill ${i}`, employer: null, role: null }));
  const { user } = buildRehearsalPrompt(input({ evidence: many }));
  assert.ok(user.includes('[E1]'));
  assert.ok(!user.includes('[E50]'), 'items past the cap are dropped');
});

test('parseRehearsalReview reads a valid reply, trims, defaults missing fields, ignores extras', () => {
  const reply = JSON.stringify({ structure: '  Good STAR shape.  ', risky: '- You claim scale you cannot back', extra: 'ignored' });
  const res = parseRehearsalReview(reply);
  assert.ok(res.ok);
  if (res.ok) {
    assert.equal(res.data.structure, 'Good STAR shape.');
    assert.equal(res.data.risky, '- You claim scale you cannot back');
    assert.equal(res.data.relevance, '');
    assert.equal(res.data.improved, '');
  }
});

test('parseRehearsalReview fails on a non-JSON reply', () => {
  const res = parseRehearsalReview('I could not produce JSON here.');
  assert.equal(res.ok, false);
});

test('reviewHasContent is false only when every section is blank', () => {
  const blank = Object.fromEntries(REVIEW_SECTIONS.map((s) => [s, '  '])) as Record<(typeof REVIEW_SECTIONS)[number], string>;
  assert.equal(reviewHasContent(blank), false);
  assert.equal(reviewHasContent({ ...blank, missing: '- One gap' }), true);
});

test('questionKey normalises case, whitespace and trailing punctuation so one question groups together', () => {
  assert.equal(questionKey('Why do you want this role?'), questionKey('why  do you WANT this role'));
  assert.notEqual(questionKey('Why this role?'), questionKey('Why this team?'));
});

test('rehearsalQuestionsFromPrep strips bullets, drops blanks, de-duplicates', () => {
  const text = '- Why this role?\n* Why this role\n1. Tell me about a conflict\n\n  x  \n- How do you handle failure?';
  const qs = rehearsalQuestionsFromPrep(text);
  assert.deepEqual(qs, ['Why this role?', 'Tell me about a conflict', 'How do you handle failure?']);
});

test('rehearsalQuestionsFromPrep is empty for null or empty input', () => {
  assert.deepEqual(rehearsalQuestionsFromPrep(null), []);
  assert.deepEqual(rehearsalQuestionsFromPrep(''), []);
  assert.deepEqual(rehearsalQuestionsFromPrep(undefined), []);
});
