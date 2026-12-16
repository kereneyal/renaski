import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { WelcomePage, type WelcomeProps } from './welcome';
import { WELCOME_STEPS } from '../welcome-steps';
import { readyRows } from '../welcome-ready';
import { defaultSchedule } from '../../user-schedule';

// The page is rendered directly here, not through the app (gotcha 2).
(globalThis as unknown as { React: typeof React }).React = React;

function props(over: Partial<WelcomeProps>): WelcomeProps {
  return {
    steps: WELCOME_STEPS.map((key) => ({ key, done: false })),
    current: 'ai',
    setupCompleted: false,
    fetchingEnabled: false,
    telegramEnabled: false,
    ai: { engines: [], local: { servers: [], inUse: null } },
    search: { jobCount: 0, last: null, runningRunId: null, aggregators: 6 },
    place: {
      countries: [],
      workplace: ['REMOTE'],
      residence: null,
      relocation: 'no',
      minSalaryAmount: 0,
      minSalaryCurrency: 'USD',
      minSalaryPeriod: 'year',
      dealBreakers: [],
    },
    profile: { id: 1, name: 'Main', stackRequired: [], roleTypes: [], seniority: [], resumes: [], draft: null, scanCost: '' },
    career: { sourceId: null, confirmed: 0, offered: [] },
    routine: { schedule: defaultSchedule('Asia/Jerusalem'), zones: ['Asia/Jerusalem', 'Europe/Berlin'] },
    sources: { suggestions: [], packs: [] },
    matches: { scoredCount: 0, matchCount: 0, minFitScore: 70, top: [], waiting: 0, runningRunId: null, scoreCost: '' },
    ready: { rows: [], next: null },
    ...over,
  };
}

const render = async (p: WelcomeProps): Promise<string> => (await WelcomePage(p))?.toString() ?? '';

test('an open step shows the progress line, its number, and the way back and on', async () => {
  const html = await render(
    props({ current: 'profile', steps: WELCOME_STEPS.map((key) => ({ key, done: key === 'ai' })) }),
  );
  assert.match(html, /1 of 8 steps done · about \d+ min left/);
  assert.match(html, /Step 2 — Tell us about you/);
  assert.match(html, /href="\/welcome\?step=ai"[^>]*>← Previous step/);
  assert.match(html, /href="\/welcome\?step=place"[^>]*>Skip this step for now →/);
});

test('the first step has no way back', async () => {
  const html = await render(props({ current: 'ai' }));
  assert.doesNotMatch(html, /Previous step/);
});

test('with every step done the page is the ready screen, not the step list', async () => {
  const rows = readyRows({
    engine: 'Claude Code',
    profile: { name: 'Product', roles: ['product manager'], stack: [], ready: true },
    places: ['Israel'],
    workplace: ['On-site'],
    resumes: 1,
    achievements: 3,
    sourcesOn: 12,
    scored: 77,
    matches: 9,
    watchOn: false,
  });
  const html = await render(
    props({
      current: null,
      steps: WELCOME_STEPS.map((key) => ({ key, done: true })),
      ready: { rows, next: [{ title: 'Open your best match', body: 'Go', href: '/jobs/3' }] },
    }),
  );
  assert.match(html, /Ready to work/);
  assert.doesNotMatch(html, /steps done/, 'no progress line once setup is done');
  assert.doesNotMatch(html, /aria-label="Setup steps"/);
  for (const r of rows) assert.ok(html.includes(`href="${r.href.replace('&', '&amp;')}"`), r.key);
  assert.match(html, /action="\/welcome\/finish"/, 'the watch is still one press away');
  assert.match(html, /Your first three steps/);
  assert.match(html, /href="\/career"/);
});

test('the place step asks where you live, where you look and your terms, in one form', async () => {
  const html = await render(
    props({
      current: 'place',
      place: {
        countries: ['🇮🇱 Israel'],
        workplace: ['ONSITE', 'HYBRID'],
        residence: 'IL',
        relocation: 'no',
        minSalaryAmount: 30000,
        minSalaryCurrency: 'ILS',
        minSalaryPeriod: 'month',
        dealBreakers: ['security clearance'],
      },
    }),
  );
  assert.match(html, /Step 3 — Where and on what terms/);
  assert.match(html, /action="\/welcome\/place"/);
  assert.match(html, /<select[^>]*name="residence"[^>]*required/);
  assert.match(html, /<option value="IL" selected/);
  assert.match(html, /name="relocation" value="no" checked/);
  assert.match(html, /name="minSalaryAmount"[^>]*value="30000"/);
  assert.match(html, /<option value="ILS" selected/);
  assert.match(html, /<option value="month" selected/);
  assert.match(html, /security clearance/);
  assert.match(html, /action="\/welcome\/step\/skip"/, 'where you look may be skipped for good: the search then looks anywhere');
});

test('the test search no longer asks where: the step before it did', async () => {
  const html = await render(props({ current: 'search' }));
  assert.doesNotMatch(html, /name="countries"/);
  assert.match(html, /action="\/welcome\/search"/);
});

test('the career step offers an import before there is a source, and the achievements after', async () => {
  const empty = await render(props({ current: 'career' }));
  assert.match(empty, /Step 4 — Your proven achievements/);
  assert.match(empty, /action="\/welcome\/career\/import"/);
  assert.match(empty, /action="\/welcome\/career\/paste"/);
  assert.match(empty, /action="\/welcome\/step\/skip"/, 'skipped for good, not just moved past');

  const listed = await render(
    props({
      current: 'career',
      career: {
        sourceId: 7,
        confirmed: 1,
        offered: [{ id: 41, version: 2, kind: 'achievement', evidenceLevel: 'verified', text: 'Cut churn 18% in a year' }],
      },
    }),
  );
  assert.match(listed, /1 of 3<\/span> achievements confirmed/);
  assert.match(listed, /Cut churn 18% in a year/);
  assert.match(listed, /action="\/welcome\/career\/items\/41\/confirm"/);
  assert.match(listed, /action="\/welcome\/career\/items\/41\/reject"/);
  assert.match(listed, /name="version" value="2"/);
  assert.match(listed, /href="\/career\?source=7"/);
});

test('a step that cannot be skipped for good only moves on', async () => {
  const html = await render(props({ current: 'profile' }));
  assert.doesNotMatch(html, /\/welcome\/step\/skip/);
});

test('the routine asks the zone, when to search and how matches arrive, and keeps the days it does not ask', async () => {
  const schedule = { ...defaultSchedule('Asia/Jerusalem'), fetch: { every: '4h' as const, from: 8, to: 20, days: [1, 2, 3, 4, 7] } };
  const html = await render(props({ current: 'routine', routine: { schedule, zones: ['Asia/Jerusalem'] } }));
  assert.match(html, /Step 8 — Your routine/);
  assert.match(html, /action="\/welcome\/routine"/);
  assert.match(html, /name="timezone"[^>]*value="Asia\/Jerusalem"/);
  assert.match(html, /<option value="4h" selected/);
  assert.match(html, /name="alertMode" value="instant" checked/);
  assert.doesNotMatch(html, /type="radio"[^>]*name="alertMode" value="window"/, 'the alert window is a Settings choice, with its hours');
  const kept = [...html.matchAll(/name="fetchDays" value="(\d)"/g)].map((m) => m[1]);
  assert.deepEqual(kept, ['1', '2', '3', '4', '7']);
  assert.match(html, /action="\/welcome\/step\/skip"/);
});
