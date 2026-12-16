import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildGenerateStoriesPrompt, parseGeneratedStories, groundGeneratedStories, linkClaimsToStory } from './generate';
import type { CareerItemRecord } from '../career/store';

const ITEM1 = { id: 1, kind: 'achievement', text: 'Led migration saving 40% infra cost at Acme', employer: 'Acme', role: 'Staff Engineer' } as unknown as CareerItemRecord;

describe('buildGenerateStoriesPrompt', () => {
  it('fences career evidence', () => {
    const { system, user } = buildGenerateStoriesPrompt([ITEM1], []);
    assert.ok(user.includes('[E1]'), 'item id missing from user prompt');
    assert.ok(user.includes('CAREER EVIDENCE'), 'fence label missing');
    assert.ok(user.includes('Acme'), 'employer missing from evidence');
    assert.ok(!system.includes('Acme'), 'evidence leaked into system prompt');
  });

  it('fences existing story titles', () => {
    const { user } = buildGenerateStoriesPrompt([ITEM1], ['A prior story title']);
    assert.ok(user.includes('EXISTING STORIES'), 'existing stories fence label missing');
    assert.ok(user.includes('A prior story title'), 'existing title missing from user prompt');
  });

  it('shows (none yet) when no stories exist', () => {
    const { user } = buildGenerateStoriesPrompt([ITEM1], []);
    assert.ok(user.includes('(none yet)'));
  });

  it('shows no-items placeholder when items array is empty', () => {
    const { user } = buildGenerateStoriesPrompt([], []);
    assert.ok(user.includes('(no verified Career Master items)'));
  });
});

describe('parseGeneratedStories', () => {
  it('parses a valid array', () => {
    const json = JSON.stringify([{ title: 'Test', result: 'Outcome', competencies: ['delivery'], careerItemIds: [1] }]);
    const result = parseGeneratedStories(json);
    assert.ok(result.ok);
    if (!result.ok) throw new Error('expected ok');
    assert.equal(result.data.length, 1);
    const story = result.data[0];
    assert.ok(story);
    assert.equal(story.title, 'Test');
  });

  it('extracts JSON wrapped in prose', () => {
    const json = JSON.stringify([{ title: 'T', result: 'R', competencies: [], careerItemIds: [2] }]);
    const result = parseGeneratedStories(`Here are the stories:\n${json}\nDone.`);
    assert.ok(result.ok);
  });

  it('returns failure for non-array JSON', () => {
    const result = parseGeneratedStories('{"title":"bad"}');
    assert.ok(!result.ok);
  });

  it('returns failure for empty string', () => {
    const result = parseGeneratedStories('');
    assert.ok(!result.ok);
  });
});

describe('groundGeneratedStories', () => {
  it('drops stories with no result', () => {
    const raw = [{ title: 'No result', result: null, competencies: [], careerItemIds: [1] }];
    const out = groundGeneratedStories(raw, new Set([1]));
    assert.equal(out.length, 0);
  });

  it('drops stories with no valid careerItemIds', () => {
    const raw = [{ title: 'Unknown ids', result: 'Some outcome', competencies: [], careerItemIds: [99] }];
    const out = groundGeneratedStories(raw, new Set([1, 2]));
    assert.equal(out.length, 0);
  });

  it('filters out invalid careerItemIds while keeping valid ones', () => {
    const raw = [{ title: 'Mixed', result: 'Outcome', competencies: ['delivery'], careerItemIds: [1, 99] }];
    const out = groundGeneratedStories(raw, new Set([1, 2]));
    assert.equal(out.length, 1);
    assert.ok(out[0]);
    assert.deepEqual(out[0].careerItemIds, [1]);
  });

  it('keeps stories with result and valid ids', () => {
    const raw = [
      { title: 'Good', result: 'Outcome', competencies: ['problem-solving'], careerItemIds: [1, 2], situation: 'Ctx', action: 'I did X', lessons: null },
    ];
    const out = groundGeneratedStories(raw, new Set([1, 2]));
    assert.equal(out.length, 1);
    assert.ok(out[0]);
    assert.equal(out[0].title, 'Good');
    assert.equal(out[0].result, 'Outcome');
    assert.deepEqual(out[0].claimIds, []);
  });

  it('trims whitespace from text fields', () => {
    const raw = [{ title: '  Padded  ', result: '  Result  ', competencies: [], careerItemIds: [1] }];
    const out = groundGeneratedStories(raw, new Set([1]));
    assert.ok(out[0]);
    assert.equal(out[0].title, 'Padded');
    assert.equal(out[0].result, 'Result');
  });

  it('deduplicates against existingTitles by Jaccard similarity', () => {
    // 4 of 5 candidate words overlap with existing → Jaccard = 4/6 ≈ 0.67 ≥ 0.5
    const raw = [{ title: 'Led migration saving infrastructure costs', result: 'Outcome', competencies: [], careerItemIds: [1] }];
    const existing = ['Led migration saving infrastructure costs before deadline'];
    const out = groundGeneratedStories(raw, new Set([1]), existing);
    assert.equal(out.length, 0);
  });

  it('keeps stories with low title similarity to existing', () => {
    const raw = [{ title: 'Built payment integration from scratch', result: 'Outcome', competencies: [], careerItemIds: [1] }];
    const existing = ['Led migration saving infrastructure cost'];
    const out = groundGeneratedStories(raw, new Set([1]), existing);
    assert.equal(out.length, 1);
  });

  it('deduplicates within the batch', () => {
    const raw = [
      { title: 'Led team migration project delivery', result: 'Outcome A', competencies: [], careerItemIds: [1] },
      { title: 'Led team migration project delivery process', result: 'Outcome B', competencies: [], careerItemIds: [2] },
    ];
    const out = groundGeneratedStories(raw, new Set([1, 2]));
    assert.equal(out.length, 1);
  });

  it('populates claimIds from verified claims whose text matches narrative', () => {
    const raw = [{ title: 'Reduced deployment time', result: 'Saved 40% deployment time at Acme', action: 'I automated CI pipeline', competencies: [], careerItemIds: [1] }];
    const claims = [
      { id: 10, canonicalText: 'Automated CI pipeline reducing deployment time by 40%' },
      { id: 11, canonicalText: 'Developed mobile app unrelated to this story' },
    ];
    const out = groundGeneratedStories(raw, new Set([1]), [], claims);
    assert.ok(out[0]);
    assert.ok(out[0].claimIds.includes(10), 'should link matching claim');
    assert.ok(!out[0].claimIds.includes(11), 'should not link unrelated claim');
  });

  it('leaves claimIds empty when no claims match narrative', () => {
    const raw = [{ title: 'Built analytics dashboard', result: 'Improved visibility', competencies: [], careerItemIds: [1] }];
    const claims = [{ id: 20, canonicalText: 'Negotiated vendor contracts saving budget' }];
    const out = groundGeneratedStories(raw, new Set([1]), [], claims);
    assert.ok(out[0]);
    assert.deepEqual(out[0].claimIds, []);
  });
});

describe('linkClaimsToStory', () => {
  const baseDraft = {
    title: 'Reduced deployment time',
    situation: null,
    challenge: null,
    task: null,
    action: 'I automated the CI pipeline',
    result: 'Saved 40% on deployment time at Acme',
    lessons: null,
    competencies: [],
    careerItemIds: [1],
  };

  it('links claims with 60%+ word overlap in narrative', () => {
    const claims = [{ id: 5, canonicalText: 'Automated CI pipeline reducing deployment time' }];
    const ids = linkClaimsToStory(baseDraft, claims);
    assert.ok(ids.includes(5));
  });

  it('does not link claims with low overlap', () => {
    const claims = [{ id: 6, canonicalText: 'Negotiated vendor contracts for cost reduction' }];
    const ids = linkClaimsToStory(baseDraft, claims);
    assert.deepEqual(ids, []);
  });

  it('caps at MAX_CLAIM_LINKS (5)', () => {
    const claims = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      canonicalText: `Automated CI pipeline reducing deployment time saved forty percent acme ${i}`,
    }));
    const ids = linkClaimsToStory(baseDraft, claims);
    assert.ok(ids.length <= 5);
  });
});
