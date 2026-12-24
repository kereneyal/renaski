import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GmailReadError, listGmailMessageIds, readGmailForReview, readGmailMessage, readGmailMessageTimed } from './gmail-read';

test('reads only a bounded Gmail query and returns review items in memory', async () => {
  const calls: string[] = [];
  const mail = Buffer.from('From: alerts@example.com\r\nSubject: New jobs for you\r\n\r\nView job: https://jobs.example/1').toString('base64url');
  const fetched = await readGmailForReview('access', { clientId: '', query: 'from:alerts@example.com', maxMessages: 2, dailyEnabled: true, manualScanOkAt: null }, 'from:alerts@example.com newer_than:7d', async (url) => {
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
    () => readGmailForReview('access', { clientId: '', query: 'from:alerts@example.com', maxMessages: 2, dailyEnabled: true, manualScanOkAt: null }, 'from:alerts@example.com newer_than:7d', async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: { status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } }),
    })),
    (error: unknown) => error instanceof GmailReadError && error.kind === 'api_disabled',
  );
});

test('lists message ids only, without fetching any message content', async () => {
  const calls: string[] = [];
  const ids = await listGmailMessageIds('access', { clientId: '', query: 'q', maxMessages: 3, dailyEnabled: false, manualScanOkAt: null }, 'from:alerts@example.com', async (url) => {
    calls.push(url);
    return { ok: true, json: async () => ({ messages: [{ id: 'a' }, { id: 'b' }] }) };
  });
  assert.deepEqual(ids, ['a', 'b']);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /maxResults=3/);
});

test('an unreadable single message is reported as null, not as content', async () => {
  const item = await readGmailMessage('access', 'a', async () => ({ ok: true, json: async () => ({}) }));
  assert.equal(item, null);
});

test('a message carries Gmail receive time, read from internalDate; a missing time reads as the epoch', async () => {
  const raw = Buffer.from('From: Synthetic <synthetic@example.com>\r\nSubject: Synthetic\r\n\r\nSynthetic body\r\n').toString('base64url');
  const timed = await readGmailMessageTimed('access', 'a', async () => ({ ok: true, json: async () => ({ raw, internalDate: '1798000000000' }) }));
  assert.equal(timed?.receivedAt.getTime(), 1798000000000);
  const untimed = await readGmailMessageTimed('access', 'b', async () => ({ ok: true, json: async () => ({ raw }) }));
  assert.equal(untimed?.receivedAt.getTime(), 0);
  const plain = await readGmailMessage('access', 'c', async () => ({ ok: true, json: async () => ({ raw }) }));
  assert.equal(plain?.gmailId, 'c');
});
