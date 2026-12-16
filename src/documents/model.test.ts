import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimsUsed, fileHash, isDocApproved, keptClaimIds, nextDocStatus, nextVersion } from './model';

const CLAIMS = [
  { id: 1, canonicalText: 'Led a team of 5 developers at Smoke Co', approvedVariants: ['Managed five engineers'] },
  { id: 2, canonicalText: 'Cut CI time by 40% with build caching', approvedVariants: [] },
  { id: 3, canonicalText: 'הובלתי מעבר ל-Kubernetes בשלושה צוותים', approvedVariants: [] },
  { id: 4, canonicalText: 'Go', approvedVariants: [] },
];

test('a claim written whole, in one of its wordings, or filling a line is used', () => {
  const text = 'Jane Doe\n• Managed five engineers\n• Reduced CI time by 40% through build caching\n• Python';
  assert.deepEqual(claimsUsed(text, CLAIMS), [1, 2]);
});

test('Hebrew claims are found the same way', () => {
  assert.deepEqual(claimsUsed('ניסיון\nהובלתי מעבר ל-Kubernetes בשלושה צוותים שונים', CLAIMS), [3]);
});

test('a one-word claim counts only as a whole word, and words spread over lines do not add up', () => {
  assert.deepEqual(claimsUsed('Google\nGo', CLAIMS), [4]);
  assert.deepEqual(claimsUsed('Golang', CLAIMS), []);
  assert.deepEqual(claimsUsed('Cut costs\nCI was slow\nbuild time', CLAIMS), []);
});

test('the hash is of the exact bytes', () => {
  assert.equal(fileHash(Buffer.from('a')), fileHash(Buffer.from('a')));
  assert.notEqual(fileHash(Buffer.from('a')), fileHash(Buffer.from('a ')));
});

test('versions count up per kind; moves follow the life of a document', () => {
  assert.equal(nextVersion([]), 1);
  assert.equal(nextVersion([1, 3, 2]), 4);
  assert.equal(nextDocStatus('draft', 'approve'), 'approved');
  assert.equal(nextDocStatus('approved', 'mark_sent'), 'sent');
  assert.equal(nextDocStatus('draft', 'mark_sent'), null);
  assert.equal(nextDocStatus('sent', 'unapprove'), null);
  assert.equal(isDocApproved({ status: 'approved', approvedHash: 'x', sha256: 'x' }), true);
  assert.equal(isDocApproved({ status: 'approved', approvedHash: 'x', sha256: 'y' }), false);
});

test('a form names only claims that exist', () => {
  assert.deepEqual(keptClaimIds(['1', '2', '2', 'x', '9'], new Set([1, 2])), [1, 2]);
});
