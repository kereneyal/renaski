/** @jsxImportSource hono/jsx */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { GmailSettingsPage, type GmailAutomaticView } from './gmail-settings';

// The project compiles JSX for the server; provide that runtime when this
// page is rendered directly rather than through Hono's app test harness.
(globalThis as unknown as { React: typeof React }).React = React;

const review = { total: 4, unseen: 2, lastScannedAt: new Date('2026-12-20T08:05:00.000Z') };

const render = (automatic: GmailAutomaticView, over: { connected?: boolean; query?: string; dailyEnabled?: boolean } = {}) => GmailSettingsPage({
  config: { clientId: 'public-desktop-client', query: over.query ?? 'from:jobs@example.com', maxMessages: 25, dailyEnabled: over.dailyEnabled ?? true },
  connection: { connected: over.connected ?? true, connectedAt: new Date('2026-10-24T08:00:00.000Z') },
  hasClientSecret: true,
  rows: [],
  automatic,
}).toString();

const storedRow = { id: 7, kind: 'rejection' as const, confidence: 'high' as const, receivedAt: new Date('2026-12-19T10:00:00.000Z'), scannedAt: new Date('2026-12-20T06:00:00.000Z'), seen: false };

const base: GmailAutomaticView = { state: 'on', hour: 7, timezone: 'UTC', last: null, review };

test('connected Gmail UI offers only a local disconnect and renders no credential or mail content', async () => {
  const html = await render(base);

  assert.match(html, /action="\/settings\/gmail\/disconnect"/);
  assert.match(html, /method="post"/);
  assert.doesNotMatch(html, /revoke|refresh-token-must-go|client-secret-must-stay|Private subject|Private body/i);
});

test('the automatic scan says it only adds to the review list, never imports', async () => {
  const html = await render(base);

  assert.match(html, /Automatic daily scan/);
  assert.match(html, /On\. Checks once a day, from 07:00/);
  assert.match(html, /never imports jobs or changes applications/);
});

test('a switched-off automatic scan is said to be off, not presented as running', async () => {
  const html = await render({ ...base, state: 'off' }, { dailyEnabled: false });
  assert.match(html, /Off\. The daily scan is turned off/);
  assert.doesNotMatch(html, /Checks once a day/);
});

test('a scan with no query, or no connection, says what is missing', async () => {
  assert.match(await render({ ...base, state: 'no-query' }, { query: '' }), /Add a Gmail search query/);
  assert.match(await render({ ...base, state: 'waiting' }, { connected: false }), /Connect Gmail to turn on/);
});

test('the last automatic run shows its time, outcome and counts, and a failed run keeps earlier results', async () => {
  const ok = await render({ ...base, last: { startedAt: new Date('2026-12-20T06:00:00.000Z'), status: 'OK', messages: 12, added: 3 } });
  assert.match(ok, /12 messages checked, 3 new for review/);
  const failed = await render({ ...base, last: { startedAt: new Date('2026-12-20T06:00:00.000Z'), status: 'FAILED', messages: null, added: null } });
  assert.match(failed, /It did not finish\. Results from earlier scans were kept/);
});

test('the review list shows counts only, and how many are new since the last visit', async () => {
  const html = await render(base);
  assert.match(html, /4 results kept for review \(last 30 days\)\. 2 new since your last visit\./);
});

test('a switched-on scan that has no successful manual scan yet says the manual scan comes first', async () => {
  const html = await render({ ...base, state: 'needs-manual' });
  assert.match(html, /Run one manual scan first/);
  assert.doesNotMatch(html, /Checks once a day/);
});

test('the review list shows only stored metadata, with a link per item and no key or mail text', async () => {
  const html = await GmailSettingsPage({
    config: { clientId: 'public-desktop-client', query: 'from:jobs@example.com', maxMessages: 25, dailyEnabled: true },
    connection: { connected: true, connectedAt: new Date('2026-10-24T08:00:00.000Z') },
    hasClientSecret: true,
    rows: [storedRow],
    automatic: base,
  }).toString();
  assert.match(html, /href="\/settings\/gmail\/review\/7"/);
  assert.match(html, /rejection/);
  assert.doesNotMatch(html, /msgKey|gmailId|Private subject|sender@/i);
  assert.doesNotMatch(html, /action="\/settings\/gmail\/review-jobs"/);
});

test('an empty review list says nothing is kept yet', async () => {
  const html = await render(base);
  assert.match(html, /No results are kept yet/);
});
