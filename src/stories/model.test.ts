import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clarifications, displayOf, draftsFromCareer, missingParts, statusAfterEdit, unbackedStoryNumbers, verifyBlockers, type StoryEvidence, type StoryLike } from './model';

const EVIDENCE: StoryEvidence[] = [
  { source: 'career', id: 1, text: 'Cut checkout latency by 40% for 2M monthly users', level: 'verified' },
  { source: 'career', id: 2, text: 'Led the migration to Kubernetes', level: 'user_confirmed' },
  { source: 'claim', id: 9, text: 'Hired and mentored 4 engineers', level: 'verified' },
];

const story = (over: Partial<StoryLike> = {}): StoryLike => ({
  title: 'Checkout latency',
  situation: 'Payments team at Acme',
  challenge: 'Checkout was timing out at peak',
  task: 'I owned the checkout service',
  action: 'I profiled the service and moved the hot path to a cache',
  result: 'Latency fell by 40% for 2M monthly users',
  lessons: 'Measure before optimising',
  competencies: ['technical_depth'],
  careerItemIds: [1],
  claimIds: [],
  status: 'draft',
  ...over,
});

test('a complete story backed by its evidence can be verified', () => {
  assert.deepEqual(verifyBlockers(story(), EVIDENCE), []);
  assert.equal(displayOf(story(), EVIDENCE), 'draft');
});

test('a number no linked evidence states blocks verification (scenario 3: no fabricated metrics)', () => {
  const s = story({ result: 'Latency fell by 60% and revenue grew $3M' });
  const blockers = verifyBlockers(s, EVIDENCE);
  assert.deepEqual(
    blockers.map((b) => (b.code === 'unbacked_number' ? b.number : b.code)),
    ['60%', '$3M'],
  );
  assert.equal(displayOf(s, EVIDENCE), 'incomplete');
});

test('a number backed only by evidence the story does NOT link still blocks', () => {
  // "4 engineers" is in claim 9, which this story does not link.
  assert.deepEqual(unbackedStoryNumbers(story({ result: 'I mentored 4 engineers' }), EVIDENCE.filter((e) => e.id === 1)), ['4']);
});

test('no evidence, no action or no outcome keep a story from being verified (scenario 2: clarification)', () => {
  const s = story({ careerItemIds: [], action: null, result: null });
  const codes = verifyBlockers(s, EVIDENCE).map((b) => (b.code === 'missing_part' ? b.part : b.code));
  assert.deepEqual(codes, ['action', 'result', 'no_evidence']);
  const asks = clarifications(s, EVIDENCE).map((q) => q.code);
  assert.equal(asks[0], 'evidence');
  assert.ok(asks.includes('action') && asks.includes('result'));
  assert.ok(asks.length <= 4, 'asks only the essentials');
});

test('an action told as "we" asks for the personal contribution', () => {
  const asks = clarifications(story({ action: 'We profiled the service and added a cache' }), EVIDENCE).map((q) => q.code);
  assert.ok(asks.includes('personal'));
});

test('an unbacked number is the first question, naming the number', () => {
  const [first] = clarifications(story({ result: 'Saved 70% of costs' }), EVIDENCE);
  assert.deepEqual(first, { code: 'unbacked', number: '70%' });
});

test('missing parts are listed in telling order', () => {
  assert.deepEqual(missingParts(story({ situation: null, lessons: '  ' })), ['situation', 'lessons']);
});

test('editing a verified story\'s facts returns it to draft; other edits keep it verified (scenario 10)', () => {
  const verified = story({ status: 'verified' });
  const { status: _s, ...same } = verified;
  assert.equal(statusAfterEdit(verified, { ...same, competencies: ['leadership'] }), 'verified');
  assert.equal(statusAfterEdit(verified, { ...same, result: 'Latency fell a lot' }), 'draft');
  assert.equal(statusAfterEdit(verified, { ...same, careerItemIds: [1, 2] }), 'draft');
  assert.equal(statusAfterEdit(story({ status: 'archived' }), { ...same, result: 'x' }), 'archived');
});

test('drafts from Career Master copy the item verbatim and invent nothing (scenario 1: reuse)', () => {
  const drafts = draftsFromCareer(
    [
      { id: 1, kind: 'achievement', text: 'Cut checkout latency by 40% for 2M monthly users', employer: 'Acme', role: 'Senior Engineer' },
      { id: 2, kind: 'role', text: 'Senior Engineer at Acme', employer: 'Acme', role: 'Senior Engineer' },
      { id: 3, kind: 'project', text: 'Built the internal feature-flag platform used by 30 teams', employer: null, role: null },
    ],
    [{ careerItemIds: [3] }],
  );
  assert.equal(drafts.length, 1, 'a role is no story, and an item already in a story is skipped');
  const [d] = drafts;
  assert.equal(d!.result, 'Cut checkout latency by 40% for 2M monthly users');
  assert.equal(d!.situation, 'Senior Engineer · Acme');
  assert.deepEqual(d!.careerItemIds, [1]);
  assert.ok(d!.title.startsWith('Cut checkout latency'));
  assert.deepEqual(unbackedStoryNumbers({ ...story(), ...d!, challenge: null, task: null, action: null, lessons: null }, EVIDENCE.filter((e) => e.id === 1)), []);
});
