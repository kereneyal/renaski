/** @jsxImportSource hono/jsx */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { GmailReviewItemPage } from './gmail-review-item';

(globalThis as unknown as { React: typeof React }).React = React;

const found = {
  status: 'found' as const,
  rowId: 7,
  item: {
    gmailId: 'private-google-id',
    mail: { from: { name: 'Recruiter', address: 'private@example.com', domain: 'example.com' }, subject: 'Opened subject', date: new Date('2026-12-19T10:00:00.000Z'), messageId: null, text: 'Opened body text', links: [] },
    review: { kind: 'job_alert' as const, confidence: 'high' as const, reasons: [] },
  },
  suggestions: [],
};

test('an opened item shows its content once, says it is not stored, and offers the import only for job alerts', async () => {
  const html = GmailReviewItemPage({ state: found }).toString();
  assert.match(html, /Opened subject/);
  assert.match(html, /Opened body text/);
  assert.match(html, /not stored on this computer/);
  assert.match(html, /action="\/settings\/gmail\/review\/7\/jobs"/);
  assert.doesNotMatch(html, /private-google-id|private@example\.com/);
});

test('a message that is no longer available is said so, with no guessed content and no import form', async () => {
  const html = GmailReviewItemPage({ state: { status: 'unavailable' } }).toString();
  assert.match(html, /no longer available/);
  assert.match(html, /no job or application was created/);
  assert.doesNotMatch(html, /action="\/settings\/gmail\/review/);
});

test('a non-job item offers no job import', async () => {
  const other = { ...found, item: { ...found.item, review: { kind: 'rejection' as const, confidence: 'high' as const, reasons: [] } } };
  assert.doesNotMatch(GmailReviewItemPage({ state: other }).toString(), /review\/7\/jobs/);
});

test('a missing connection and a failed Gmail read each get a plain message, with no detail', async () => {
  assert.match(GmailReviewItemPage({ state: { status: 'not-connected' } }).toString(), /Connect Gmail and save a search/);
  assert.match(GmailReviewItemPage({ state: { status: 'failed' } }).toString(), /kept results were not changed/);
});
