/** @jsxImportSource hono/jsx */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { GmailImportApprovalPanel, type ImportPanelProps } from './gmail-import-approval';
import type { ImportPanelView, StoredPreviewSummary } from '../../mail/gmail-import-approval';

// The project compiles JSX for the server; provide that runtime when a page is rendered directly.
(globalThis as unknown as { React: typeof React }).React = React;

/* Synthetic panel states only. Invented names, links and counts. */

const summary = (candidates: number, over: Partial<StoredPreviewSummary> = {}): StoredPreviewSummary => ({
  window: { start: '2026-12-21T09:00:00.000Z', end: '2026-12-22T09:00:00.000Z', cursorAt: null },
  messagesBySource: { indeed: 2, linkedin: 1, himalayas: 0, glassdoor: 0, other: 3 },
  counts: { messages: 6, candidates: candidates + 1, imported: candidates, review: 1, rejected: 2, duplicate: 1, failed: 0 },
  refused: { unresolvedEmployer: 1, URL_INVALID: 1 },
  wouldWrite: candidates,
  remaining: false,
  candidates: Array.from({ length: candidates }, (_, i) => ({
    title: `Synthetic role ${i + 1}`,
    employer: `Synthetic Works ${i + 1} Ltd`,
    location: i % 2 === 0 ? 'Remote' : '',
    source: 'indeed' as const,
    url: `https://www.indeed.com/viewjob?jk=synthe2ecand${i + 1}`,
  })),
  candidatesTruncated: false,
  ...over,
});

const FINGERPRINT = 'a'.repeat(64);
const validView = (candidates: number, over: Partial<StoredPreviewSummary> = {}): ImportPanelView => ({
  status: 'valid',
  approved: false,
  preview: { id: 42, fingerprint: FINGERPRINT, expiresAt: new Date('2026-12-22T10:00:00.000Z'), summary: summary(candidates, over) },
});
const props = (view: ImportPanelView, flagOn = true): ImportPanelProps => ({ view, flagOn, query: 'from:(jobs-alerts@indeed.com)', senders: ['jobs-alerts@indeed.com'], domains: [] });
const render = (p: ImportPanelProps) => GmailImportApprovalPanel({ props: p }).toString();

test('flag off: the copy says automatic import is off, and the approve and preview controls are disabled', () => {
  const html = render(props({ status: 'none', approved: false, preview: null }, false));
  assert.match(html, /off in this version/);
  assert.match(html, /aria-disabled="true"/);
  assert.doesNotMatch(html, /automatic import is (on|running|active)|imports jobs automatically/i);
});

test('flag off with a valid preview: the approve button is disabled, not hidden, and explains why', () => {
  const html = render(props(validView(1), false));
  assert.match(html, /Approve this preview for automatic import/);
  assert.match(html, /<button[^>]*disabled[^>]*>Approve this preview/);
});

test('a valid preview with zero candidates says so, and still offers the approve form', () => {
  const html = render(props(validView(0)));
  assert.match(html, /No strong matches in this window/);
  assert.match(html, /action="\/settings\/gmail\/import\/approve"/);
  assert.match(html, /name="previewId" value="42"/);
  assert.match(html, new RegExp(`name="fingerprint" value="${FINGERPRINT}"`));
});

test('one candidate is one row with the title, employer, location, source and canonical link', () => {
  const html = render(props(validView(1)));
  assert.equal((html.match(/<tbody>[\s\S]*?<\/tbody>/g) ?? []).length >= 2, true);
  assert.match(html, /Synthetic role 1/);
  assert.match(html, /Synthetic Works 1 Ltd/);
  assert.match(html, /viewjob\?jk=synthe2ecand1/);
  assert.match(html, /<code dir="ltr"/, 'the canonical link is shown left to right');
});

test('many candidates are all listed; text from the mail is shown with dir=auto, the link with dir=ltr', () => {
  const html = render(props(validView(5)));
  for (let i = 1; i <= 5; i += 1) assert.match(html, new RegExp(`Synthetic role ${i}`));
  assert.equal((html.match(/dir="auto"/g) ?? []).length >= 15, true, 'title, employer and location of each row');
});

test('the approval warning says that later runs may create NEW jobs, and that approval ends when a setting changes', () => {
  const html = render(props(validView(1)));
  assert.match(html, /may create NEW jobs automatically/);
  assert.match(html, /cancelled as soon as the query, allowlist, limits, relevance policy or parser changes/);
});

test('an expired preview says so and offers a new preview, with no approve form', () => {
  const html = render(props({ status: 'expired', approved: false, preview: validView(1).preview }));
  assert.match(html, /has expired/);
  assert.doesNotMatch(html, /name="fingerprint"/);
  assert.match(html, /action="\/settings\/gmail\/import\/preview"/);
});

test('a used, changed or parser-updated preview gives its own message and no approve form', () => {
  assert.match(render(props({ status: 'used', approved: false, preview: null })), /already used/);
  assert.match(render(props({ status: 'settings-changed', approved: false, preview: null })), /changed after this preview/);
  assert.match(render(props({ status: 'parser-updated', approved: false, preview: null })), /parser was updated/);
});

test('an active approval says so and offers to cancel it; the cancel form posts to the revoke route', () => {
  const html = render(props({ status: 'used', approved: true, preview: null }));
  assert.match(html, /Approval is active for the current settings/);
  assert.match(html, /action="\/settings\/gmail\/import\/revoke"/);
  assert.match(html, /Cancel approval/);
});

test('every form is a POST, and every control is a real button for the keyboard and screen readers', () => {
  const html = render(props(validView(2)));
  for (const form of html.match(/<form[^>]*>/g) ?? []) assert.match(form, /method="post"/);
  assert.match(html, /<section aria-labelledby="gmail-import-title"/);
  assert.match(html, /<caption class="sr-only">/);
  assert.match(html, /<th scope="col"/);
});

test('no panel state claims that automation is running while the flag is off', () => {
  for (const view of [validView(1), { status: 'none', approved: false, preview: null } as ImportPanelView, { status: 'used', approved: true, preview: null } as ImportPanelView]) {
    const html = render(props(view, false));
    assert.doesNotMatch(html, /automatic import is (on|running|active)/i);
  }
});

test('preview-only postings are listed by title, source and reason, never by link or sender', () => {
  const html = render(props(validView(1, { previewOnly: [{ title: 'Synthetic Preview Role', source: 'linkedin', reason: 'SOURCE_PREVIEW_ONLY' }] })));
  const at = html.indexOf('Synthetic Preview Role');
  assert.ok(at > 0, 'the title is listed');
  const tableStart = html.lastIndexOf('<table', at);
  const tableEnd = html.indexOf('</table>', at);
  const table = html.slice(tableStart, tableEnd);
  assert.doesNotMatch(table, /https?:\/\//, 'no link in the preview-only table');
  assert.doesNotMatch(table, /@/, 'no sender address in the preview-only table');
});

/* The consent and sender form. Synthetic addresses only. */

const settingsProps = (over: Partial<ImportPanelProps> = {}): ImportPanelProps => ({
  ...props({ status: 'none', approved: false, preview: null }),
  consented: false,
  timezone: 'Europe/Berlin',
  badLines: [],
  supports: {},
  ...over,
});

test('the consent checkbox is unticked until consent is saved', () => {
  const unticked = render(settingsProps());
  assert.match(unticked, /<input[^>]*name="consent"[^>]*>/);
  assert.doesNotMatch(unticked.match(/<input[^>]*name="consent"[^>]*>/)![0], /checked/);
  const ticked = render(settingsProps({ consented: true }));
  assert.match(ticked.match(/<input[^>]*name="consent"[^>]*>/)![0], /checked/);
});

test('the saved senders are shown in the field, each with what it can do', () => {
  const html = render(settingsProps({
    senders: ['jobs-alerts@indeed.com', 'alerts@linkedin.com', 'news@other-board.test'],
    supports: { 'jobs-alerts@indeed.com': 'auto', 'alerts@linkedin.com': 'preview', 'news@other-board.test': 'unsupported' },
  }));
  assert.match(html, /<textarea[^>]*name="senders"[^>]*>[\s\S]*jobs-alerts@indeed\.com[\s\S]*<\/textarea>/);
  assert.match(html, /Auto-import supported/);
  assert.match(html, /Preview only/);
  assert.match(html, /Unsupported/);
});

test('a refused list shows the line numbers next to the field, never the values', () => {
  const html = render(settingsProps({ badLines: [2, 4] }));
  assert.match(html, /Check line\(s\) 2, 4/);
  assert.match(html, /aria-invalid="true"/);
});

test('a refused save keeps the text as typed, so the line can be fixed; the saved list is not shown in its place', () => {
  const html = render(settingsProps({ badLines: [2], typed: 'jobs@indeed.com\nnot-an-address <b>x</b>', senders: ['jobs@indeed.com'] }));
  assert.match(html, /jobs@indeed\.com\nnot-an-address /);
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(html, /<textarea[^>]*autofocus/);
});

test('the limits and the time zone that consent records are stated on the form', () => {
  const html = render(settingsProps());
  assert.match(html, /25 messages read/);
  assert.match(html, /10 jobs imported/);
  assert.match(html, /168 hours/);
  assert.match(html, /Europe\/Berlin/);
});

test('the form is disabled while the flag is off, and says why', () => {
  const html = render(settingsProps({ flagOn: false }));
  assert.match(html, /<fieldset[^>]*disabled/);
  assert.match(html, /off in this version/);
});

test('review and skipped postings are listed with their classification and reason, with no link', () => {
  const html = render(props(validView(1, {
    postings: [
      { title: 'Synthetic Review Role', company: 'Synthetic Works', source: 'indeed', verdict: 'review', reason: 'NOT_ENOUGH_EVIDENCE' },
      { title: 'Synthetic Skipped Role', company: 'Other Kitchen', source: 'indeed', verdict: 'skipped', reason: 'BELOW_STRONG' },
    ],
  })));
  const at = html.indexOf('Synthetic Skipped Role');
  assert.ok(at > 0, 'the skipped posting is listed');
  const table = html.slice(html.lastIndexOf('<table', at), html.indexOf('</table>', at));
  assert.match(table, /Synthetic Review Role/);
  assert.doesNotMatch(table, /https?:\/\//, 'no link in the postings table');
  assert.match(table, /not enough evidence to judge/);
  assert.match(table, /below the strong-match band/);
});

test('when the per-run limit stopped the preview, the page says so', () => {
  assert.match(render(props(validView(1, { remaining: true }))), /The limit per run was reached/);
  assert.doesNotMatch(render(props(validView(1, { remaining: false }))), /The limit per run was reached/);
});
