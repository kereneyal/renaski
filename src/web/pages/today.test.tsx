/** @jsxImportSource hono/jsx */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'hono/jsx';
import { TodayPage } from './today';
import type { Recommendation } from '../today-plan';
import type { WeeklySummary } from '../weekly';

(globalThis as unknown as { React: typeof React }).React = React;

const quiet = { overdue: [], dueToday: [], ready: [], stalled: [], upcoming: [] };
const clear: Recommendation = { kind: 'clear', href: '/jobs', subject: null, detail: null, count: 0 };
const week: WeeklySummary = {
  rangeStart: '2026-10-22', today: '2026-10-28', actions: [], empty: true,
  stats: [{ key: 'matches', count: 4, href: null }, { key: 'tasksDone', count: 2, href: null }],
};
const base = {
  attention: quiet, today: '2026-10-28', trackingOn: false, recommendation: clear, approvals: 0, rounds: [],
  waiting: { packs: [], ready: [], matches: [] }, packsTotal: 0, weekly: week, fetchingEnabled: true, greeting: "Good morning", flash: null,
};

const silent = { pending: 0, refreshedAt: null, failed: false };

test('Today shows the stored SpeakApp count, with the review a link and a new read a button', async () => {
  const html = await TodayPage({ ...base, speakApp: { pending: 2, refreshedAt: new Date('2026-10-28T06:00:00Z'), failed: false } }).toString();
  assert.match(html, /href="\/interviews\/speakapp"/);
  assert.match(html, /<form method="post" action="\/interviews\/speakapp\/recordings"/);
  assert.match(html, /2 interviews are waiting/);
});

test('with nothing to do, SpeakApp is not on Today, and connection management never is', async () => {
  const html = await TodayPage({ ...base, speakApp: silent }).toString();
  assert.doesNotMatch(html, /SpeakApp/);
  assert.doesNotMatch(html, /href="\/settings\/speakapp"/);
  assert.match(html, /Nothing needs you today/);
});

test('a failed Refresh is said on Today, with no connection control', async () => {
  const html = await TodayPage({ ...base, speakApp: { ...silent, failed: true } }).toString();
  assert.match(html, /The last SpeakApp check failed/);
  assert.match(html, /href="\/interviews\/speakapp"/);
  assert.doesNotMatch(html, /href="\/settings\/speakapp"/);
});

test('approvals reach Today only as a count with a link', async () => {
  const html = await TodayPage({ ...base, approvals: 2, speakApp: silent }).toString();
  assert.match(html, /<a href="\/approvals"[^>]*>2 approvals are waiting/);
});

test('Today has exactly one recommended step, and a calm one when nothing waits', async () => {
  const html = await TodayPage({ ...base, recommendation: { kind: 'approval', href: '/approvals', subject: null, detail: null, count: 2 }, approvals: 2, speakApp: silent }).toString();
  assert.equal(html.match(/id="today-next"/g)?.length, 1);
  assert.match(html, /Review what is waiting for your approval/);
  assert.doesNotMatch(html, /Nothing needs you today/);
});

test('every section the brief names is on the page, and momentum carries stored counts', async () => {
  const html = await TodayPage({ ...base, speakApp: silent }).toString();
  for (const title of ['Priorities', 'Waiting opportunities', 'Upcoming interviews', 'Momentum']) assert.ok(html.includes(title), title);
  assert.match(html, /New matches/);
});

test('a subject is data: marked so no translator touches a job title', async () => {
  const html = await TodayPage({ ...base, recommendation: { kind: 'ready', href: '/jobs/1', subject: 'Staff Engineer', detail: null, count: 1 }, speakApp: silent }).toString();
  assert.match(html, /translate="no">Staff Engineer</);
});

test('a waiting round says whether it is prepared', async () => {
  const round = { id: 3, name: 'Manager', jobTitle: 'Lead', company: 'Acme', scheduledAt: new Date('2026-10-29T10:00:00Z'), prepared: false };
  const html = await TodayPage({ ...base, rounds: [round], speakApp: silent }).toString();
  assert.match(html, /href="\/interviews\/3"/);
  assert.match(html, /No preparation yet/);
});
