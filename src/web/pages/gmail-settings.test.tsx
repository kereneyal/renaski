/** @jsxImportSource hono/jsx */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { GmailSettingsPage } from './gmail-settings';

// The project compiles JSX for the server; provide that runtime when this
// page is rendered directly rather than through Hono's app test harness.
(globalThis as unknown as { React: typeof React }).React = React;

test('connected Gmail UI offers only a local disconnect and renders no credential or mail content', async () => {
  const page = GmailSettingsPage({
    config: { clientId: 'public-desktop-client', query: 'from:jobs@example.com', maxMessages: 25, dailyEnabled: true },
    connection: { connected: true, connectedAt: new Date('2026-10-24T08:00:00.000Z') },
    hasClientSecret: true,
    items: [],
    suggestions: new Map(),
  });
  const html = await page.toString();

  assert.match(html, /action="\/settings\/gmail\/disconnect"/);
  assert.match(html, /method="post"/);
  assert.doesNotMatch(html, /revoke|refresh-token-must-go|client-secret-must-stay|Private subject|Private body/i);
});
