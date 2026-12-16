import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GmailReadError, readGmailForReview } from './gmail-read';

test('reads only a bounded Gmail query and returns review items in memory', async () => {
  const calls: string[] = [];
  const mail = Buffer.from('From: alerts@example.com\r\nSubject: New jobs for you\r\n\r\nView job: https://jobs.example/1').toString('base64url');
  const fetched = await readGmailForReview('access', { clientId: '', query: 'from:alerts@example.com', maxMessages: 2, dailyEnabled: true }, 'from:alerts@example.com newer_than:7d', async (url) => {
    calls.push(url);
    return { ok: true, json: async () => calls.length === 1 ? { messages: [{ id: 'a' }] } : { raw: mail } };
  });
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0]?.review.kind, 'job_alert');
  assert.match(calls[0]!, /maxResults=2/);
  assert.match(calls[0]!, /newer_than/);
});

test('identifies a disabled Gmail API without retaining Google response data', async () => {
  await assert.rejects(
    () => readGmailForReview('access', { clientId: '', query: 'from:alerts@example.com', maxMessages: 2, dailyEnabled: true }, 'from:alerts@example.com newer_than:7d', async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: { status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } }),
    })),
    (error: unknown) => error instanceof GmailReadError && error.kind === 'api_disabled',
  );
});
