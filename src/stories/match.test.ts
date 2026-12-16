import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audienceFor, rewardedCompetencies } from './audiences';
import { postingTerms, rankStories } from './match';
import type { StoryEvidence, StoryLike } from './model';

const EVIDENCE: StoryEvidence[] = [
  { source: 'career', id: 1, text: 'Re-architected the event pipeline on Kafka, p99 from 2s to 200ms', level: 'verified' },
  { source: 'career', id: 2, text: 'Grew enterprise revenue 25% by redesigning onboarding with sales', level: 'verified' },
  { source: 'career', id: 3, text: 'Resolved a long-running conflict between product and support', level: 'user_confirmed' },
];

const base = { situation: null, challenge: 'x', task: null, lessons: null, claimIds: [] as number[] };
const STORIES: (StoryLike & { id: number })[] = [
  { ...base, id: 10, title: 'Event pipeline', action: 'I redesigned the architecture on Kafka', result: 'p99 from 2s to 200ms', competencies: ['technical_depth', 'problem_solving'], careerItemIds: [1], status: 'verified' },
  { ...base, id: 11, title: 'Onboarding revenue', action: 'I partnered with sales on onboarding', result: 'Enterprise revenue grew 25%', competencies: ['business_impact', 'strategy', 'customer_focus'], careerItemIds: [2], status: 'verified' },
  { ...base, id: 12, title: 'Product vs support', action: 'I ran joint reviews', result: 'The two teams agreed on one queue', competencies: ['conflict_resolution', 'collaboration', 'communication'], careerItemIds: [3], status: 'verified' },
  { ...base, id: 13, title: 'Archived', action: 'I did', result: 'It worked', competencies: ['technical_depth'], careerItemIds: [1], status: 'archived' },
  { ...base, id: 14, title: 'Inflated', action: 'I tuned Kafka', result: 'Cut costs by 90%', competencies: ['technical_depth', 'problem_solving'], careerItemIds: [1], status: 'draft' },
];

test('different interviewer functions rank the same bank differently (scenario 7)', () => {
  const top = (audience: Parameters<typeof rankStories>[2]['audience']) => rankStories(STORIES, EVIDENCE, { audience, terms: [] })[0]!.story.id;
  assert.equal(top('cto_vp_rnd'), 10);
  assert.equal(top('ceo_founder'), 11);
  assert.equal(top('product_peer'), 12);
});

test('archived stories are never offered, and an unbacked number takes evidence to zero', () => {
  const ranked = rankStories(STORIES, EVIDENCE, { audience: 'cto_vp_rnd', terms: [] });
  assert.ok(!ranked.some((m) => m.story.id === 13));
  const inflated = ranked.find((m) => m.story.id === 14)!;
  assert.equal(inflated.parts.evidence, 0);
  assert.ok(inflated.reasons.some((r) => r.code === 'unbacked'));
  assert.ok(ranked.findIndex((m) => m.story.id === 14) > ranked.findIndex((m) => m.story.id === 10));
});

test('posting terms count toward relevance and are named in the reasons', () => {
  const ranked = rankStories(STORIES, EVIDENCE, { audience: 'hiring_manager', terms: ['Kafka', 'onboarding'] });
  const pipeline = ranked.find((m) => m.story.id === 10)!;
  assert.deepEqual(pipeline.reasons.find((r) => r.code === 'terms'), { code: 'terms', terms: ['Kafka'] });
});

test('an unknown interviewer falls back to the round kind, then to "other" (scenario 8)', () => {
  assert.deepEqual(audienceFor({ interviewerRole: null, interviewers: null, roundKind: 'references' }), { audience: 'other', inferred: true });
  assert.equal(audienceFor({ interviewerRole: null, interviewers: null, roundKind: 'hr' }).audience, 'hr');
  assert.equal(audienceFor({ interviewerRole: 'VP R&D', interviewers: null, roundKind: 'hr' }).audience, 'cto_vp_rnd');
  assert.equal(audienceFor({ interviewerRole: null, interviewers: 'Dana Levi (Co-founder & CEO)', roundKind: 'onsite' }).audience, 'ceo_founder');
  assert.equal(audienceFor({ interviewerRole: 'Engineering Manager', interviewers: null, roundKind: 'screen' }).audience, 'hiring_manager');
  assert.equal(audienceFor({ interviewerRole: 'Senior Product Manager', interviewers: null, roundKind: 'screen' }).audience, 'product_peer');
  assert.equal(rewardedCompetencies('cto_vp_rnd')[0], 'technical_depth');
});

test('posting terms come from the brief, else the title', () => {
  assert.deepEqual(postingTerms(['React', 'React', 'GraphQL'], 'x'), ['React', 'GraphQL']);
  assert.deepEqual(postingTerms(null, 'Senior Backend Engineer (Go)'), ['Backend', 'Engineer', 'Go']);
});
