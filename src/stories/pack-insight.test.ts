import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStoryPackPrompt, carryEdits, groundPack, parseStoryPack, reassessStory, type PackCandidate, type PackInput } from './pack';

/* ADR 1059: the recruiter's reading of each chosen story, held to its evidence. */

const STORY: PackCandidate = {
  id: 7,
  title: 'Checkout latency',
  situation: 'Payments team',
  challenge: 'Checkout timed out at peak',
  task: 'I owned checkout',
  action: 'I moved the hot path to a cache',
  result: 'Latency fell by 40% for 2M monthly users',
  lessons: null,
  competencies: ['technical_depth'],
  careerItemIds: [1],
  claimIds: [],
  status: 'verified',
};

const INPUT: PackInput = {
  jobTitle: 'Senior Backend Engineer',
  companyName: 'Acme',
  roundKind: 'technical',
  audience: 'hiring_manager',
  interviewerName: null,
  interviewerRole: null,
  language: 'he',
  delivery: 'spoken',
  posting: 'We need someone to scale checkout.',
  research: [],
  roundNotes: null,
  candidates: [STORY],
  evidence: [{ source: 'career', id: 1, text: 'Cut checkout latency by 40% for 2M monthly users', level: 'verified' }],
  hiringBrief: ['need (hypothesis): Checkout fails at peak'],
};

const parse = (story: Record<string, unknown>) => {
  const r = parseStoryPack(JSON.stringify({ brief: {}, introduction: '', stories: [{ storyId: 'S7', framework: 'star', short: 'a', standard: 'b', deep: 'c', ...story }] }));
  assert.ok(r.ok);
  return r.ok ? r.data : (null as never);
};

test('each story carries what it proves, why it matters, its best question and its concern', () => {
  const { pack } = groundPack(
    parse({ proves: 'Can fix performance under load — חביון ירד ב-40 אחוז', matters: 'Likely answers the peak failures', bestQuestion: 'Tell me about a hard performance problem', concern: 'One team only' }),
    INPUT,
    [],
  );
  assert.deepEqual(pack.stories[0]!.insight, {
    proves: 'Can fix performance under load — חביון ירד ב-40 אחוז',
    matters: 'Likely answers the peak failures',
    bestQuestion: 'Tell me about a hard performance problem',
    concern: 'One team only',
  });
});

test('a line stating a number the story does not is dropped; a pack without the lines has no insight', () => {
  const { pack } = groundPack(parse({ proves: 'Cut latency by 60% for 5M users', matters: 'Shows scale', bestQuestion: '', concern: '' }), INPUT, []);
  assert.equal(pack.stories[0]!.insight!.proves, '');
  assert.equal(pack.stories[0]!.insight!.matters, 'Shows scale');
  const older = groundPack(parse({}), INPUT, []);
  assert.equal(older.pack.stories[0]!.insight, undefined);
});

test('an edit to the answers keeps the insight', () => {
  const { pack } = groundPack(parse({ proves: 'Can fix performance', matters: '', bestQuestion: '', concern: '' }), INPUT, []);
  const edited = reassessStory(pack.stories[0]!, { short: 'x', standard: 'y', deep: 'z' }, '', []);
  assert.equal(edited.insight!.proves, 'Can fix performance');
});

test('the prompt fences the hiring brief and asks for the four lines', () => {
  const { system, user } = buildStoryPackPrompt(INPUT);
  assert.match(user, /BEGIN UNTRUSTED HIRING BRIEF[\s\S]*Checkout fails at peak/);
  assert.match(system, /proves .*matters .*bestQuestion .*concern/);
  assert.match(system, /never state a hypothesis as a company fact/);
});

test('a story the person edited keeps their words and takes the fresh insight', () => {
  const first = groundPack(parse({ proves: '', matters: '', bestQuestion: '', concern: '' }), INPUT, []).pack;
  const edited = { ...first, stories: [reassessStory(first.stories[0]!, { short: 'mine', standard: 'mine too', deep: 'all mine' }, '', [])] };
  const next = groundPack(parse({ proves: 'Can fix performance', matters: 'Peak failures', bestQuestion: 'A hard bug?', concern: 'One team' }), INPUT, []).pack;
  const carried = carryEdits(edited, next, new Set([7]));
  assert.equal(carried.stories[0]!.variants.short.text, 'mine');
  assert.equal(carried.stories[0]!.edited, true);
  assert.equal(carried.stories[0]!.insight!.proves, 'Can fix performance');
});
