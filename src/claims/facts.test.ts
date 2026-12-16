import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimFacts } from './facts';
import { factCheck } from '../resume/fact-check';
import { ClaimFieldsSchema, type ClaimRecord } from './model';

const claim = (id: number, over: Record<string, unknown> = {}, status: ClaimRecord['verificationStatus'] = 'verified'): ClaimRecord => ({
  ...ClaimFieldsSchema.parse({ type: 'achievement', canonicalText: 'Cut p95 latency by 40% at Acme', skills: ['Kafka'], employer: 'Acme', ...over }),
  id,
  verificationStatus: status,
  origin: 'user',
  confidence: null,
  version: 1,
});

test('a verified fact supports what it says, and only that (ADR 1006 → ADR 0020)', () => {
  const facts = claimFacts([claim(1)], []);
  assert.deepEqual(facts.map((f) => f.term), ['kafka']);
  const sources = facts.map((f) => `${f.term} — ${f.note}`);
  assert.equal(factCheck({ text: 'At Acme I cut p95 latency by 40%.', sources, facts }).verdict, 'pass');
  assert.equal(factCheck({ text: 'At Acme I cut p95 latency by 70%.', sources, facts }).verdict, 'block');
});

test('drafts, rejected, confidential and not-for-outside facts support nothing', () => {
  assert.deepEqual(claimFacts([claim(1, {}, 'draft'), claim(2, {}, 'rejected'), claim(3, { sensitivity: 'confidential' }), claim(4, { externalUseAllowed: false })], []), []);
});

test('the person\'s own answer about a term wins over a claim', () => {
  assert.deepEqual(claimFacts([claim(1)], [{ term: 'Kafka', status: 'denied', note: null }]), []);
});

test('a fact with no skill is carried by its role or employer; two facts on one term share it', () => {
  const facts = claimFacts([claim(1, { skills: [], role: 'Team Lead' }), claim(2, { skills: ['team lead'], canonicalText: 'Led 5' })], []);
  assert.equal(facts.length, 1);
  assert.match(facts[0]!.note!, /claim #1: .* \| claim #2: Led 5/);
});
