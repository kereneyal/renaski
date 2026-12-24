import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStoredReviewItem } from './gmail-review-open';
import { reviewKey } from './gmail-daily';
import { GmailReadError } from './gmail-read';

const config = { clientId: '', query: 'from:alerts@example.com', maxMessages: 5, dailyEnabled: false, manualScanOkAt: null };
const raw = (subject: string) => Buffer.from(`From: alerts@example.com\r\nSubject: ${subject}\r\n\r\nView job: https://jobs.example/1`).toString('base64url');

/** A fake Gmail: list returns ids, raw returns content per id. Records every URL. */
function fakeGmail(ids: string[], rawById: Record<string, string | null>, failList?: number) {
  const calls: string[] = [];
  const fetcher = async (url: string) => {
    calls.push(url);
    if (failList !== undefined && url.includes('/messages?')) return { ok: false, status: failList, json: async () => ({ error: { details: [] } }) };
    if (url.includes('/messages?')) return { ok: true, json: async () => ({ messages: ids.map((id) => ({ id })) }) };
    const id = decodeURIComponent(url.split('/messages/')[1]!.split('?')[0]!);
    const body = rawById[id];
    return { ok: true, json: async () => (body === null || body === undefined ? {} : { raw: body }) };
  };
  return { calls, fetcher };
}

test('opens the one message whose salted key matches, fetching only that message', async () => {
  const target = reviewKey('install-a', 'g-2');
  const { calls, fetcher } = fakeGmail(['g-1', 'g-2', 'g-3'], { 'g-2': raw('Job alert: second') });
  const opened = await openStoredReviewItem({ accessToken: 'token', config, query: config.query, instanceId: 'install-a', msgKey: target, fetcher });
  assert.equal(opened.status, 'found');
  if (opened.status === 'found') {
    assert.equal(opened.item.gmailId, 'g-2');
    assert.equal(opened.item.mail.subject, 'Job alert: second');
  }
  const rawCalls = calls.filter((url) => !url.includes('/messages?'));
  assert.equal(rawCalls.length, 1, 'exactly one message is fetched, not the whole list');
  assert.match(rawCalls[0]!, /\/g-2\?format=raw$/);
});

test('a message that no longer matches the saved query is unavailable, and nothing is guessed', async () => {
  const { calls, fetcher } = fakeGmail(['g-1'], { 'g-1': raw('x') });
  const opened = await openStoredReviewItem({ accessToken: 'token', config, query: config.query, instanceId: 'install-a', msgKey: reviewKey('install-a', 'gone'), fetcher });
  assert.deepEqual(opened, { status: 'unavailable' });
  assert.equal(calls.filter((url) => !url.includes('/messages?')).length, 0, 'no message is fetched when none matches');
});

test('a matching message whose content cannot be read is unavailable, not guessed', async () => {
  const { fetcher } = fakeGmail(['g-1'], { 'g-1': null });
  const opened = await openStoredReviewItem({ accessToken: 'token', config, query: config.query, instanceId: 'install-a', msgKey: reviewKey('install-a', 'g-1'), fetcher });
  assert.deepEqual(opened, { status: 'unavailable' });
});

test('a key from another install never matches, so one install cannot open another install’s rows', async () => {
  const { fetcher } = fakeGmail(['g-1'], { 'g-1': raw('x') });
  const opened = await openStoredReviewItem({ accessToken: 'token', config, query: config.query, instanceId: 'install-b', msgKey: reviewKey('install-a', 'g-1'), fetcher });
  assert.deepEqual(opened, { status: 'unavailable' });
});

test('a Gmail failure while listing propagates as a read error, so the caller keeps every stored row', async () => {
  const { fetcher } = fakeGmail([], {}, 429);
  await assert.rejects(
    () => openStoredReviewItem({ accessToken: 'token', config, query: config.query, instanceId: 'install-a', msgKey: reviewKey('install-a', 'g-1'), fetcher }),
    (error: unknown) => error instanceof GmailReadError && error.kind === 'quota',
  );
});

test('the open path makes only GET requests', async () => {
  const methods: string[] = [];
  const fetcher = async (_url: string, init: RequestInit) => {
    methods.push(String(init.method ?? 'GET'));
    return { ok: true, json: async () => ({ messages: [] }) };
  };
  await openStoredReviewItem({ accessToken: 'token', config, query: config.query, instanceId: 'install-a', msgKey: 'x', fetcher });
  assert.ok(methods.every((method) => method === 'GET'));
});
