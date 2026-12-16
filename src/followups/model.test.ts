import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  filterFollowUps,
  followUpsHref,
  groupFollowUps,
  parseFollowUpFilters,
  plannerBack,
  priorityOf,
  suggestFollowUps,
  weekStartOf,
  weekView,
  type FollowUp,
} from './model';

const f = (id: number, dueOn: string, over: Partial<FollowUp> = {}): FollowUp => ({ id, title: `Task ${id}`, dueOn, priority: 'normal', done: false, job: null, contact: null, ...over });
const TODAY = '2026-10-24'; // a Saturday

test('filters read back from the query, unknown values fall to the default, defaults stay out of the address', () => {
  const filters = parseFollowUpFilters({ status: 'done', priority: 'high', link: 'contact', q: '  dana ', view: 'week', week: '-1' });
  assert.deepEqual(filters, { status: 'done', priority: 'high', link: 'contact', q: 'dana', view: 'week', week: -1 });
  assert.deepEqual(parseFollowUpFilters({ status: 'x', priority: 'urgent', week: '2.5', view: 'grid' }), parseFollowUpFilters({}));
  assert.equal(followUpsHref(parseFollowUpFilters({})), '/follow-ups');
  assert.equal(followUpsHref(filters, { week: 0 }), '/follow-ups?status=done&priority=high&link=contact&q=dana&view=week');
  assert.equal(priorityOf('high'), 'high');
  assert.equal(priorityOf('weird'), 'normal');
});

test('a form may only send the person back to the planner', () => {
  assert.equal(plannerBack('/follow-ups?view=week&week=1'), '/follow-ups?view=week&week=1');
  assert.equal(plannerBack('/follow-ups'), '/follow-ups');
  assert.equal(plannerBack('https://evil.example/follow-ups'), null);
  assert.equal(plannerBack('/follow-ups/../settings'), null);
  assert.equal(plannerBack(undefined), null);
});

test('filtering by status, priority, link and words', () => {
  const items = [
    f(1, TODAY, { priority: 'high', job: { id: 9, title: 'QA Lead' } }),
    f(2, TODAY, { contact: { id: 3, name: 'Dana Levi', doNotContact: false } }),
    f(3, TODAY, { done: true }),
    f(4, TODAY),
  ];
  const all = parseFollowUpFilters({});
  assert.deepEqual(filterFollowUps(items, all).map((i) => i.id), [1, 2, 4]);
  assert.deepEqual(filterFollowUps(items, { ...all, status: 'done' }).map((i) => i.id), [3]);
  assert.deepEqual(filterFollowUps(items, { ...all, priority: 'high' }).map((i) => i.id), [1]);
  assert.deepEqual(filterFollowUps(items, { ...all, link: 'none' }).map((i) => i.id), [4]);
  assert.deepEqual(filterFollowUps(items, { ...all, link: 'job' }).map((i) => i.id), [1]);
  assert.deepEqual(filterFollowUps(items, { ...all, q: 'dana' }).map((i) => i.id), [2]);
  assert.deepEqual(filterFollowUps(items, { ...all, q: 'qa lead' }).map((i) => i.id), [1]);
});

test('the list groups by when, and on one day the higher priority first', () => {
  const g = groupFollowUps([f(1, '2026-10-20'), f(2, TODAY, { priority: 'low' }), f(3, TODAY, { priority: 'high' }), f(4, '2026-10-30'), f(5, '2026-11-20'), f(6, '2026-10-01', { done: true })], TODAY);
  assert.deepEqual(
    [g.overdue, g.today, g.thisWeek, g.later, g.done].map((x) => x.map((i) => i.id)),
    [[1], [3, 2], [4], [5], [6]],
  );
});

test('the week starts on Monday, and an overdue open follow-up sits on today', () => {
  assert.equal(weekStartOf(TODAY), '2026-10-19');
  assert.equal(weekStartOf('2026-10-19'), '2026-10-19');
  assert.equal(weekStartOf('2026-10-25'), '2026-10-19');
  const week = weekView([f(1, '2026-10-10'), f(2, '2026-10-25'), f(3, '2026-10-10', { done: true }), f(4, '2026-10-27')], TODAY, 0);
  assert.deepEqual(week.map((d) => d.day), ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25']);
  assert.deepEqual(week.find((d) => d.day === TODAY)?.items.map((i) => i.id), [1]);
  assert.deepEqual(week.find((d) => d.day === '2026-10-25')?.items.map((i) => i.id), [2]);
  assert.deepEqual(weekView([f(4, '2026-10-27')], TODAY, 1)[1]?.items.map((i) => i.id), [4]);
});

test('suggestions: a quiet application and an unanswered message, never one already covered or marked do-not-contact', () => {
  const s = suggestFollowUps(
    {
      jobs: [
        { id: 1, title: 'QA Lead', company: 'Acme', lastActivity: '2026-10-10' },
        { id: 2, title: 'SDET', company: 'Beta', lastActivity: '2026-10-22' },
        { id: 3, title: 'Covered', company: 'Gamma', lastActivity: '2026-10-01' },
      ],
      contacts: [
        { id: 7, name: 'Dana', doNotContact: false, last: { at: '2026-10-12', direction: 'outbound', jobId: 1 } },
        { id: 8, name: 'Noa', doNotContact: false, last: { at: '2026-10-12', direction: 'inbound', jobId: null } },
        { id: 9, name: 'Ron', doNotContact: true, last: { at: '2026-10-01', direction: 'outbound', jobId: null } },
        { id: 10, name: 'Gil', doNotContact: false, last: null },
        { id: 11, name: 'Tal', doNotContact: false, last: { at: '2026-10-01', direction: 'outbound', jobId: null } },
      ],
      open: [f(50, TODAY, { job: { id: 3, title: 'Covered' } }), f(51, TODAY, { contact: { id: 11, name: 'Tal', doNotContact: false } })],
    },
    TODAY,
  );
  assert.deepEqual(s, [
    { kind: 'contact', contactId: 7, name: 'Dana', sentOn: '2026-10-12', jobId: 1 },
    { kind: 'job', jobId: 1, title: 'QA Lead', company: 'Acme', quietSince: '2026-10-10' },
  ]);
});
