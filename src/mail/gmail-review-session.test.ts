import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { clearGmailReviewItems, gmailReviewItems, setGmailReviewItems } from './gmail-review-session';

afterEach(clearGmailReviewItems);

test('clears transient Gmail ids and mail content on local disconnect', () => {
  setGmailReviewItems([{
    gmailId: 'private-google-id',
    mail: {
      from: { name: 'Recruiter', address: 'private@example.com', domain: 'example.com' },
      subject: 'Private application result',
      date: null,
      messageId: '<private@example.com>',
      text: 'Private message body',
      links: [],
    },
    review: { kind: 'rejection', confidence: 'high', reasons: ['rejection-language'] },
  }]);

  clearGmailReviewItems();
  assert.deepEqual(gmailReviewItems(), []);
  clearGmailReviewItems();
  assert.deepEqual(gmailReviewItems(), []);
});
