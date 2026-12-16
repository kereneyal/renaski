import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildInterviewPrepPrompt, parseInterviewPrep, prepHasContent, PREP_SECTIONS, type PrepEvidence, type PrepInput } from './prep';

function input(over: Partial<PrepInput> = {}): PrepInput {
  return {
    jobTitle: 'Senior Backend Engineer',
    companyName: 'Acme',
    posting: 'We need someone to scale our payments platform.',
    research: [{ id: 3, subject: 'product', statement: 'Acme runs a payments API used by 200 banks.' }],
    evidence: [{ id: 7, kind: 'achievement', text: 'Cut checkout latency 40% at PayPay.', employer: 'PayPay', role: 'Backend Lead' }],
    ...over,
  };
}

test('the prompt fences the posting and the research as data', () => {
  const { user } = buildInterviewPrepPrompt(input());
  assert.ok(user.includes('JOB POSTING'), 'posting is labelled');
  assert.ok(user.includes('scale our payments platform'), 'posting text carried');
  assert.ok(user.includes('COMPANY RESEARCH'), 'research is labelled');
  assert.ok(user.includes('payments API used by 200 banks'), 'research text carried');
});

test('each evidence item is listed with its [E#] tag, outside the fence', () => {
  const { user } = buildInterviewPrepPrompt(input());
  assert.ok(user.includes('[E7]'), 'evidence carries its id tag');
  assert.ok(user.includes('Cut checkout latency 40% at PayPay'), 'evidence text carried');
  assert.ok(user.includes('VERIFIED CANDIDATE EVIDENCE'), 'evidence is the named trusted channel');
});

test('with no evidence the prompt forbids attributing anything to the candidate', () => {
  const { user } = buildInterviewPrepPrompt(input({ evidence: [] }));
  assert.ok(/do not attribute/i.test(user), 'the no-evidence guard is present');
  assert.ok(!user.includes('[E'), 'no evidence tags when there is none');
});

test('with no research the prompt forbids inventing company facts', () => {
  const { user } = buildInterviewPrepPrompt(input({ research: [] }));
  assert.ok(/no research on file/i.test(user));
});

test('an empty posting is named, not blank', () => {
  const { user } = buildInterviewPrepPrompt(input({ posting: '   ' }));
  assert.ok(user.includes('no posting text on file'));
});

test('the system prompt states the hard evidence rules', () => {
  const { system } = buildInterviewPrepPrompt(input());
  assert.ok(/ONLY source for anything you attribute to the candidate/i.test(system));
  assert.ok(/Never invent/i.test(system));
  assert.ok(/NOT claims about the candidate/i.test(system), 'questions are set apart from facts');
});

test('evidence is capped so a huge list cannot blow the prompt', () => {
  const many: PrepEvidence[] = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, kind: 'skill', text: `Skill ${i}`, employer: null, role: null }));
  const { user } = buildInterviewPrepPrompt(input({ evidence: many }));
  assert.ok(user.includes('[E1]'));
  assert.ok(!user.includes('[E50]'), 'items past the cap are dropped');
});

test('parseInterviewPrep reads a valid reply, trims, defaults missing fields, ignores extras', () => {
  const reply = JSON.stringify({ roleSummary: '  A role.  ', fitPoints: '- One', extra: 'ignored' });
  const res = parseInterviewPrep(reply);
  assert.ok(res.ok);
  if (res.ok) {
    assert.equal(res.data.roleSummary, 'A role.');
    assert.equal(res.data.fitPoints, '- One');
    assert.equal(res.data.likelyQuestions, '');
    assert.equal(res.data.questionsToAsk, '');
  }
});

test('parseInterviewPrep fails on a non-JSON reply', () => {
  const res = parseInterviewPrep('I could not produce JSON here.');
  assert.equal(res.ok, false);
});

test('prepHasContent is false only when every section is blank', () => {
  const blank = Object.fromEntries(PREP_SECTIONS.map((s) => [s, '  '])) as Record<(typeof PREP_SECTIONS)[number], string>;
  assert.equal(prepHasContent(blank), false);
  assert.equal(prepHasContent({ ...blank, fitPoints: '- A real point' }), true);
});
