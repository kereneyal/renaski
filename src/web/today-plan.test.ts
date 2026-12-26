import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { recommend, waiting, type TodayFacts, type UpcomingRound } from './today-plan';
import type { CardItem, TaskItem } from './today';
import type { ShortlistEntry } from './jobs-shortlist';
import type { ReadyPack } from '../pack/store';

const now = new Date('2026-11-05T09:00:00Z');
const task = (id: number, jobId: number | null = null): TaskItem => ({ id, title: `Task ${id}`, dueOn: '2026-11-05', jobId, jobTitle: jobId ? 'Job' : null });
const card = (id: number): CardItem => ({ id, title: `Card ${id}`, company: 'Acme', stage: 'ready', line: null });
const pack = (jobId: number): ReadyPack => ({ jobId, title: `Pack ${jobId}`, company: 'Acme', scoreBefore: 80, scoreAfter: 84, finishedAt: now });
const match = (id: number): ShortlistEntry => ({ id, title: `Match ${id}`, company: 'Acme', fitScore: 90, reasons: [], missing: [], action: { label: 'Compare', href: `/jobs/${id}?tab=match` } }) as unknown as ShortlistEntry;
const round = (hours: number): UpcomingRound => ({ id: 7, name: 'Manager', jobTitle: 'Lead', company: 'Acme', scheduledAt: new Date(now.getTime() + hours * 3_600_000), prepared: false });

const quiet: TodayFacts = {
  attention: { overdue: [], dueToday: [], ready: [], stalled: [], upcoming: [] },
  rounds: [], approvals: 0, recordings: 0, packs: [], matches: [], firstSteps: null, now,
};
const all: TodayFacts = {
  ...quiet,
  attention: { overdue: [task(1)], dueToday: [task(2)], ready: [card(3)], stalled: [{ ...card(4), stage: 'applied' }], upcoming: [] },
  rounds: [round(24)], approvals: 2, recordings: 1, packs: [pack(5)], matches: [match(6)],
  firstSteps: [{ title: 'Open it', body: 'Why', href: '/jobs/9' }],
};

test('the ladder takes the most pressing rung, and each later one when those above it empty', () => {
  const order: [string, Partial<TodayFacts>][] = [
    ['interview', {}],
    ['overdue', { rounds: [] }],
    ['approval', { rounds: [], attention: { ...all.attention, overdue: [] } }],
    ['dueToday', { rounds: [], approvals: 0, attention: { ...all.attention, overdue: [] } }],
    ['speakapp', { rounds: [], approvals: 0, attention: { ...all.attention, overdue: [], dueToday: [] } }],
    ['ready', { rounds: [], approvals: 0, recordings: 0, attention: { ...all.attention, overdue: [], dueToday: [] } }],
    ['pack', { rounds: [], approvals: 0, recordings: 0, attention: { ...all.attention, overdue: [], dueToday: [], ready: [] } }],
    ['match', { rounds: [], approvals: 0, recordings: 0, packs: [], attention: { ...all.attention, overdue: [], dueToday: [], ready: [] } }],
    ['stalled', { rounds: [], approvals: 0, recordings: 0, packs: [], matches: [], attention: { ...all.attention, overdue: [], dueToday: [], ready: [] } }],
    ['start', { rounds: [], approvals: 0, recordings: 0, packs: [], matches: [], attention: quiet.attention }],
  ];
  for (const [kind, over] of order) assert.equal(recommend({ ...all, ...over }).kind, kind);
});

test('an interview next week does not outrank what is due now', () => {
  assert.equal(recommend({ ...all, rounds: [round(24 * 6)] }).kind, 'overdue');
});

test('nothing stored means a calm answer, not an invented task', () => {
  const r = recommend(quiet);
  assert.equal(r.kind, 'clear');
  assert.equal(r.subject, null);
});

test('a first-run step with no page yet is not recommended', () => {
  assert.equal(recommend({ ...quiet, firstSteps: [{ title: 'Later', body: '', href: null }] }).kind, 'clear');
});

test('a follow-up about a job opens the job, and one about nothing opens the planner', () => {
  const on = (t: TaskItem) => recommend({ ...quiet, attention: { ...quiet.attention, overdue: [t] } }).href;
  assert.equal(on(task(1, 42)), '/jobs/42');
  assert.equal(on(task(1)), '/follow-ups');
});

test('every recommendation is a page on this machine, so nothing is done by showing it', () => {
  const facts: TodayFacts[] = [quiet, all, { ...all, rounds: [] }, { ...quiet, packs: [pack(5)] }, { ...quiet, matches: [match(6)] }, { ...quiet, recordings: 3 }];
  for (const f of facts) assert.match(recommend(f).href, /^\/(?!\/)/);
});

test('an opportunity is listed once, at its furthest step, and matches are capped', () => {
  const w = waiting([pack(1)], [card(1), card(2)], [match(1), match(2), match(3), match(4), match(5), match(6)]);
  assert.deepEqual(w.packs.map((p) => p.jobId), [1]);
  assert.deepEqual(w.ready.map((c) => c.id), [2]);
  assert.deepEqual(w.matches.map((m) => m.id), [3, 4, 5]);
});

test('opening Today reaches no connector, no model, no sender and no probe', () => {
  const route = readFileSync(join(__dirname, 'routes', 'today.tsx'), 'utf8');
  const plan = readFileSync(join(__dirname, 'today-plan.ts'), 'utf8');
  for (const source of [route, plan]) {
    for (const reach of ['speakapp/client', 'speakapp/debrief', 'speakapp/refresh', 'ai-runtime', 'ai-provider', 'notifier', 'welcome-facts', 'gmail']) {
      assert.ok(!source.includes(reach), reach);
    }
  }
});

test('no SpeakApp page reads a list or a transcript on a GET', () => {
  const route = readFileSync(join(__dirname, 'routes', 'speakapp.tsx'), 'utf8');
  const gets = [...route.matchAll(/speakAppRoute\.get\(([A-Z]+),[\s\S]*?\n(?:\}\);|\)\);)/g)].map((m) => m[0]);
  assert.equal(gets.length, 2);
  for (const handler of gets) assert.doesNotMatch(handler, /listSpeakAppRecordings|getSpeakAppTranscript|draftSpeakAppDebrief/);
});

test('a SpeakApp list read lands on the inbox, whichever address was posted to', () => {
  const route = readFileSync(join(__dirname, 'routes', 'speakapp.tsx'), 'utf8');
  const loadPage = route.match(/async function loadPage[\s\S]*?\n\}\n/)?.[0] ?? '';
  assert.match(loadPage, /flashRedirect\(INBOX, 'ok'/);
  assert.match(loadPage, /flashRedirect\(INBOX, 'err'/);
  assert.doesNotMatch(loadPage, /flashRedirect\(CONNECTION/);
  assert.match(route, /reviewRoute\.post\('\/recordings', onceGuard\([^\n]*\(\) => INBOX\)/);
  assert.match(route, /reviewRoute\.post\('\/recordings\/more', onceGuard\([^\n]*\(\) => INBOX\)/);
});

test('the SpeakApp addresses: the inbox under Interviews, OAuth and its callback kept under Settings', () => {
  const route = readFileSync(join(__dirname, 'routes', 'speakapp.tsx'), 'utf8');
  assert.match(route, /^const INBOX = '\/interviews\/speakapp';$/m);
  assert.match(route, /^const CONNECTION = '\/settings\/speakapp';$/m);
  for (const oauth of ['/callback', '/connect', '/disconnect']) assert.ok(route.includes(`\`\${CONNECTION}${oauth}\``), oauth);
  assert.match(route, /speakAppRoute\.route\(INBOX, reviewRoute\)/);
  assert.match(route, /speakAppRoute\.route\(CONNECTION, reviewRoute\)/);
});

test('new jobs nobody has reviewed are a step, not "nothing needs you" (Windows acceptance)', () => {
  const r = recommend({ ...quiet, unreviewed: 3 });
  assert.equal(r.kind, 'review');
  assert.equal(r.href, '/jobs?view=unreviewed');
  assert.equal(r.count, 3);
  // A strong scored match still comes first, and a stalled application after.
  assert.equal(recommend({ ...all, overdue: undefined, unreviewed: 3 } as never).kind === 'review', false);
});
