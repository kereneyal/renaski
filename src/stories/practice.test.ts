import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_QUESTIONS, awaitingAnswer, buildPracticeFeedbackPrompt, buildPracticeTurnPrompt, firstQuestion, groundFeedback, parsePracticeFeedback, parsePracticeTurn, questionsAsked, readAnswer, type PracticeContext, type PracticeTurn } from './practice';

const CTX: PracticeContext = {
  jobTitle: 'Senior Backend Engineer',
  companyName: 'Acme',
  roundKind: 'technical',
  audience: 'cto_vp_rnd',
  language: 'en',
  storiesText: '[S7] Checkout latency\n  outcome: Latency fell by 40% for 2M monthly users',
  support: 'Checkout timed out at peak. I moved the hot path to a cache. Latency fell by 40% for 2M monthly users.',
  focusTerms: ['cache', 'latency'],
  posting: 'Scale our checkout.',
};

test('the first question needs no model: the pack\'s mapped question, else a likely one, else an opener', () => {
  const brief = { winningPoint: '', competencies: [], interviewerPriorities: [], strengths: [], gaps: [], likelyQuestions: ['Likely Q'] };
  const content = { introduction: { text: '', quality: { overall: 0, dims: { relevance: 0, evidence: 0, impact: 0, structure: 0, clarity: 0 }, issues: [], blocked: false } }, stories: [], questionMap: [{ question: 'Unmapped', storyId: null }, { question: 'Mapped Q', storyId: 7 }], talkingPoints: [], objections: [], questionsToAsk: [], cheatSheet: [] };
  assert.equal(firstQuestion({ brief, pack: content }), 'Mapped Q');
  assert.equal(firstQuestion({ brief, pack: { ...content, questionMap: [] } }), 'Likely Q');
  assert.match(firstQuestion(null), /project you are proud of/);
});

test('an answer is read on arrival: an invented number is flagged at once (scenario 3, 12)', () => {
  const turn = readAnswer('We cut latency by 70%.', CTX);
  assert.equal(turn.quality?.blocked, true);
  const codes = turn.quality!.issues.map((i) => i.code);
  assert.ok(codes.includes('unbacked_number') && codes.includes('no_personal'));
});

test('the next-turn prompt carries the code check so the interviewer can probe it, and closes on the last turn', () => {
  const turns: PracticeTurn[] = [{ role: 'interviewer', text: 'Tell me about latency.', kind: 'question' }, readAnswer('We cut latency by 70%.', CTX)];
  const { system, user } = buildPracticeTurnPrompt(CTX, turns);
  assert.match(user, /code check: .*unbacked_number 70%/);
  assert.match(system, /ONE follow-up/);
  assert.match(system, /never invent a detail/);
  const many: PracticeTurn[] = Array.from({ length: MAX_QUESTIONS - 1 }, (): PracticeTurn[] => [{ role: 'interviewer', text: 'Q', kind: 'question' }, { role: 'candidate', text: 'A' }]).flat();
  assert.match(buildPracticeTurnPrompt(CTX, many).system, /last turn/);
});

test('different functions get a different simulated interviewer (scenario 7)', () => {
  assert.notEqual(buildPracticeTurnPrompt({ ...CTX, audience: 'hr' }, []).system, buildPracticeTurnPrompt(CTX, []).system);
});

test('turn state: who speaks next, how many questions were asked', () => {
  const turns: PracticeTurn[] = [{ role: 'interviewer', text: 'Q1', kind: 'question' }];
  assert.equal(awaitingAnswer(turns), true);
  turns.push({ role: 'candidate', text: 'A1' });
  assert.equal(awaitingAnswer(turns), false);
  turns.push({ role: 'interviewer', text: 'Thanks', kind: 'wrap_up' });
  assert.equal(awaitingAnswer(turns), false);
  assert.equal(questionsAsked(turns), 1);
  const p = parsePracticeTurn('{"kind":"nonsense","text":"Why?"}');
  assert.deepEqual(p.ok && p.data, { kind: 'question', text: 'Why?' });
});

test('feedback rewrites that add a number are dropped; unbacked numbers come from the code', () => {
  const turns: PracticeTurn[] = [{ role: 'interviewer', text: 'Q', kind: 'question' }, readAnswer('We cut latency by 70%.', CTX), { role: 'interviewer', text: 'Q2', kind: 'follow_up' }, readAnswer('I moved the hot path to a cache.', CTX)];
  const parsed = parsePracticeFeedback(
    JSON.stringify({
      summary: 'Solid.',
      areas: { relevance: { note: 'ok', suggestion: 'tie to scale' } },
      rewrites: [
        { answer: 1, suggestion: 'I moved the hot path to a cache and latency fell by 40% for 2M monthly users.' },
        { answer: 2, suggestion: 'I cut costs by 90%.' },
        { answer: 9, suggestion: 'No such answer.' },
      ],
    }),
  );
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const fb = groundFeedback(parsed.data, turns, CTX);
  assert.deepEqual(fb.rewrites.map((r) => r.answer), [0]);
  assert.deepEqual(fb.unbacked, ['70%']);
  assert.equal(fb.areas.grounding.note, '');
  assert.match(buildPracticeFeedbackPrompt(CTX, turns).system, /never what happened/);
});
