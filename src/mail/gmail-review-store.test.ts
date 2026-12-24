import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GmailReviewItem } from './gmail-read';
import { toReviewRow } from './gmail-review-store';

describe('toReviewRow', () => {
  it('keeps only a salted key, the suggested kind, the confidence and the mail date', () => {
    const item: GmailReviewItem = {
      gmailId: 'private-google-id',
      mail: { from: { name: 'Recruiter', address: 'private@example.com', domain: 'example.com' }, subject: 'Private subject', date: new Date('2026-12-19T10:00:00.000Z'), messageId: '<private@example.com>', text: 'Private body', links: [{ url: 'https://example.com/x', text: 'link', context: '' }] },
      review: { kind: 'rejection', confidence: 'high', reasons: ['rejection-language'] },
    };
    const row = toReviewRow('install-a', item);
    assert.deepEqual(Object.keys(row).sort(), ['confidence', 'kind', 'msgKey', 'receivedAt']);
    assert.equal(row.kind, 'rejection');
    assert.equal(row.confidence, 'high');
    assert.equal(row.receivedAt?.toISOString(), '2026-12-19T10:00:00.000Z');
    assert.match(row.msgKey, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(row).includes('private'));
  });
});
