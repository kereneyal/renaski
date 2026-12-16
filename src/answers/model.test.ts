import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factCheck } from '../resume/fact-check';
import {
  AnswerFieldsSchema,
  answerHash,
  answerSources,
  approvalBlockers,
  editUndoesApproval,
  isApproved,
  isStatementTopic,
  nextAnswerStatus,
  normalizeAnswer,
  parseClaimIds,
  type AnswerFields,
} from './model';

const base = (over: Partial<AnswerFields> = {}): AnswerFields =>
  AnswerFieldsSchema.parse({ question: 'Why do you want this role?', topic: 'motivation', text: 'I like building tools people use.', ...over });

test('a statement of terms is always sensitive', () => {
  assert.equal(normalizeAnswer(base({ topic: 'salary', sensitive: false })).sensitive, true);
  assert.equal(normalizeAnswer(base({ topic: 'work_authorization' })).sensitive, true);
  assert.equal(normalizeAnswer(base({ topic: 'motivation' })).sensitive, false);
  assert.equal(normalizeAnswer(base({ topic: 'motivation', sensitive: true })).sensitive, true);
  assert.equal(isStatementTopic('experience'), false);
});

test('linked claims are deduplicated and ordered', () => {
  assert.deepEqual(normalizeAnswer(base({ claimIds: [5, 2, 5] })).claimIds, [2, 5]);
});

test('the approval binds to the exact words', () => {
  const text = 'I like building tools people use.';
  const approved = { status: 'approved' as const, approvedHash: answerHash(text), text };
  assert.equal(isApproved(approved), true);
  assert.equal(isApproved({ ...approved, text: `${text}  ` }), true, 'trailing space is not a word');
  assert.equal(isApproved({ ...approved, text: 'I like building tools people love.' }), false);
  assert.equal(isApproved({ ...approved, status: 'draft' }), false);
  // NFC: a precomposed and a combining é are the same words.
  assert.equal(answerHash('café'), answerHash('café'));
});

test('an edit of the words, topic or links undoes the approval; the question alone does not', () => {
  const a = normalizeAnswer(base());
  assert.equal(editUndoesApproval(a, normalizeAnswer(base({ question: 'Why us?' }))), false);
  assert.equal(editUndoesApproval(a, normalizeAnswer(base({ text: 'Something else.' }))), true);
  assert.equal(editUndoesApproval(a, normalizeAnswer(base({ claimIds: [1] }))), true);
  assert.equal(editUndoesApproval(a, normalizeAnswer(base({ topic: 'other' }))), true);
});

test('moves', () => {
  assert.equal(nextAnswerStatus('draft', 'approve'), 'approved');
  assert.equal(nextAnswerStatus('approved', 'approve'), null);
  assert.equal(nextAnswerStatus('retired', 'approve'), null);
  assert.equal(nextAnswerStatus('approved', 'retire'), 'retired');
  assert.equal(nextAnswerStatus('retired', 'restore'), 'draft');
  assert.equal(nextAnswerStatus('draft', 'restore'), null);
});

test('a linked claim that is gone or not verified blocks the approval', () => {
  const a = base({ claimIds: [1, 2, 3] });
  const blockers = approvalBlockers(a, [{ id: 1, verificationStatus: 'verified' }, { id: 2, verificationStatus: 'draft' }], null);
  assert.deepEqual(blockers, [
    { kind: 'claim_unverified', claimId: 2 },
    { kind: 'claim_missing', claimId: 3 },
  ]);
});

test('an answer that invents a figure is blocked by the fact gate; one the claims ground passes', () => {
  const claims: Parameters<typeof answerSources>[0] = [
    { verificationStatus: 'verified', sensitivity: 'normal', externalUseAllowed: true, canonicalText: 'Cut CI time by 40% at Acme', approvedVariants: [] },
    { verificationStatus: 'verified', sensitivity: 'confidential', externalUseAllowed: false, canonicalText: 'Grew revenue by 300%', approvedVariants: [] },
    { verificationStatus: 'draft', sensitivity: 'normal', externalUseAllowed: true, canonicalText: 'Led 12 engineers', approvedVariants: [] },
  ];
  const sources = answerSources(claims);
  assert.deepEqual(sources, ['Cut CI time by 40% at Acme']);
  const grounded = base({ topic: 'experience', text: 'At Acme I cut CI time by 40%.' });
  assert.deepEqual(approvalBlockers(grounded, [], factCheck({ text: grounded.text, sources })), []);
  const invented = base({ topic: 'experience', text: 'I grew revenue by 300% and led 12 engineers.' });
  const blockers = approvalBlockers(invented, [], factCheck({ text: invented.text, sources }));
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0]?.kind, 'fact');
});

test('claim ids from a typed list', () => {
  assert.deepEqual(parseClaimIds('12, #14 15;12 x -3 0'), [12, 14, 15]);
  assert.deepEqual(parseClaimIds(''), []);
});

test('the schema refuses an empty answer', () => {
  assert.equal(AnswerFieldsSchema.safeParse({ question: 'q', topic: 'other', text: '  ' }).success, false);
  assert.equal(AnswerFieldsSchema.safeParse({ question: 'q', topic: 'pets', text: 'x' }).success, false);
});
