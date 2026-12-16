import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimNames, keywordGaps, tailoring } from './model';
import { ClaimFieldsSchema, type ClaimRecord } from '../claims/model';
import type { MatchKeyword } from '../resume/prompts';

const claim = (id: number, over: Record<string, unknown> = {}, status: ClaimRecord['verificationStatus'] = 'verified'): ClaimRecord => ({
  ...ClaimFieldsSchema.parse({ type: 'achievement', canonicalText: 'Cut p95 latency by 40% at Acme', skills: [], ...over }),
  id,
  verificationStatus: status,
  origin: 'user',
  confidence: null,
  version: 1,
});

const kw = (term: string, over: Partial<MatchKeyword> = {}): MatchKeyword =>
  ({ term, priority: 1, requirement: 'must', primary: false, status: 'cannot_claim', aliases: [], where: null, note: null, ...over }) as MatchKeyword;

test('gaps are the terms the resume does not spell, hardest first; context, ignored rows and the title are out', () => {
  const { gaps, present } = keywordGaps(
    [
      kw('Kafka', { requirement: 'nice' }),
      kw('Go', { status: 'present' }),
      kw('Terraform', { requirement: 'preferred' }),
      kw('Kubernetes', { primary: true }),
      kw('Docker'),
      kw('Jira', { requirement: 'context' }),
      kw('Redis', { override: { excluded: true } }),
      kw('Backend Engineer', { priority: 2 }),
      kw('GraphQL', { requirement: 'nice', override: { requirement: 'must' } }),
    ],
    'Backend Engineer',
  );
  assert.deepEqual(gaps.map((g) => g.term), ['Kubernetes', 'Docker', 'GraphQL', 'Terraform', 'Kafka']);
  assert.equal(present, 1);
});

test('a claim names a term by a skill or by its own words, on whole words', () => {
  assert.equal(claimNames(claim(1, { skills: ['Kafka'] }), 'kafka'), true);
  assert.equal(claimNames(claim(1, { canonicalText: 'Moved billing to Kubernetes at Acme' }), 'Kubernetes'), true);
  assert.equal(claimNames(claim(1, { canonicalText: 'Wrote JavaScript for five years' }), 'Java'), false);
});

test('only verified claims usable outside back a gap; a private one is named, never quoted', () => {
  const view = tailoring(
    [kw('Kubernetes'), kw('Terraform'), kw('Kafka')],
    'Engineer',
    [
      claim(1, { canonicalText: 'Moved billing to Kubernetes at Acme, cutting cost 30%' }),
      claim(2, { skills: ['Terraform'], sensitivity: 'confidential' }),
      claim(3, { skills: ['Kafka'] }, 'draft'),
      claim(4, { skills: ['Kafka'], externalUseAllowed: false }),
    ],
  );
  assert.deepEqual(
    view.gaps.map((g) => [g.term, g.state, g.claimIds, g.privateIds]),
    [
      ['Kafka', 'private', [], [4]],
      ['Kubernetes', 'backed', [1], []],
      ['Terraform', 'private', [], [2]],
    ],
  );
  assert.equal(view.lines.some((l) => l.claimIds.some((id) => id !== 1)), false);
});

test('the draft quotes claims verbatim, the approved wording first, and proposes nothing unbacked', () => {
  const view = tailoring(
    [kw('Kubernetes'), kw('Helm', { aliases: ['helm charts'] }), kw('Rust'), kw('Kafka', { requirement: 'nice' })],
    'Engineer',
    [
      claim(1, { type: 'experience', canonicalText: 'Ran Kubernetes and Helm for 40 services', approvedVariants: ['Operated Kubernetes and Helm for 40 services'] }),
      claim(2, { type: 'skill', canonicalText: 'Kafka', skills: ['Kafka'] }),
      claim(3, { type: 'achievement', canonicalText: 'Cut deploy time 50% with Kafka streams' }),
    ],
  );
  assert.equal(view.gaps.find((g) => g.term === 'Rust')?.state, 'unbacked');
  assert.deepEqual(view.lines, [
    { kind: 'skills', text: 'Helm, Kubernetes, Kafka', terms: ['Helm', 'Kubernetes', 'Kafka'], claimIds: [1, 2, 3] },
    { kind: 'bullet', text: 'Operated Kubernetes and Helm for 40 services', terms: ['Helm', 'Kubernetes'], claimIds: [1] },
  ]);
  assert.equal(view.lines.some((l) => l.text.includes('Rust')), false);
});

test('no backed gap, no draft', () => {
  assert.deepEqual(tailoring([kw('Rust')], 'Engineer', [claim(1)]).lines, []);
  assert.deepEqual(tailoring([], 'Engineer', []), { gaps: [], present: 0, lines: [] });
});
