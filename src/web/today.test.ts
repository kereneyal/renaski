import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, attention, parseTaskEdit, parseTaskForm, timelineDays, type CardItem, type TaskItem } from './today';

const task = (id: number, dueOn: string): TaskItem => ({ id, title: `t${id}`, dueOn, jobId: null, jobTitle: null });
const card = (id: number, stage: string, stale = false): CardItem => ({
  id,
  title: `j${id}`,
  company: 'Acme',
  stage,
  line: { text: 'x', stale, since: new Date('2026-10-01T00:00:00Z') },
});

test('tasks sort into overdue, today and the week ahead; later ones wait', () => {
  const a = attention([task(1, '2026-10-30'), task(2, '2026-10-21'), task(3, '2026-10-22'), task(4, '2026-10-29'), task(5, '2026-11-15')], [], '2026-10-22');
  assert.deepEqual(a.overdue.map((t) => t.id), [2]);
  assert.deepEqual(a.dueToday.map((t) => t.id), [3]);
  assert.deepEqual(a.upcoming.map((t) => t.id), [4], 'within seven days, nothing past it');
});

test('a card on Ready to apply is listed, and a stalled one, each once', () => {
  const a = attention([], [card(1, 'ready', true), card(2, 'interviewing', true), card(3, 'interviewing'), card(4, 'applied', true)], '2026-10-22');
  assert.deepEqual(a.ready.map((c) => c.id), [1]);
  assert.deepEqual(a.stalled.map((c) => c.id), [2, 4]);
});

test('a quiet day says nothing', () => {
  const a = attention([task(1, '2026-10-25')], [card(1, 'offer')], '2026-10-22');
  assert.equal(a.overdue.length + a.dueToday.length + a.ready.length + a.stalled.length, 0);
});

test('days add across a month end', () => {
  assert.equal(addDays('2026-10-29', 7), '2026-11-05');
});

test('a task form needs a title and a real calendar day', () => {
  assert.deepEqual(parseTaskForm({ title: '  Write to Dana  ', dueOn: '2026-10-23', jobId: '12' }), { title: 'Write to Dana', dueOn: '2026-10-23', jobId: 12, priority: 'normal' });
  assert.deepEqual(parseTaskForm({ title: 'Call', dueOn: '2026-10-23', jobId: '' }), { title: 'Call', dueOn: '2026-10-23', priority: 'normal' });
  assert.deepEqual(parseTaskForm({ title: 'Call', dueOn: '2026-10-23', contactId: '4', priority: 'high' }), { title: 'Call', dueOn: '2026-10-23', contactId: 4, priority: 'high' });
  assert.equal(parseTaskForm({ title: 'Call', dueOn: '2026-10-23', priority: 'urgent' }), null);
  assert.equal(parseTaskForm({ title: '', dueOn: '2026-10-23' }), null);
  assert.equal(parseTaskForm({ title: 'Call', dueOn: '2026-02-30' }), null);
  assert.equal(parseTaskForm({ title: 'Call', dueOn: 'tomorrow' }), null);
  assert.equal(parseTaskForm({ title: 'x'.repeat(201), dueOn: '2026-10-23' }), null);
});

test('a follow-up moves to a real day and a known priority', () => {
  assert.deepEqual(parseTaskEdit({ dueOn: '2026-10-30', priority: 'low' }), { dueOn: '2026-10-30', priority: 'low' });
  assert.deepEqual(parseTaskEdit({ dueOn: '2026-10-30' }), { dueOn: '2026-10-30', priority: 'normal' });
  assert.equal(parseTaskEdit({ dueOn: '2026-13-01', priority: 'low' }), null);
});

test('the timeline groups moves by day, newest first', () => {
  const ev = (jobId: number, day: string, at: string) => ({
    jobId,
    jobTitle: `j${jobId}`,
    company: 'Acme',
    fromStage: null,
    toStage: 'applied',
    occurredOn: new Date(`${day}T00:00:00Z`),
    recordedAt: new Date(at),
  });
  const days = timelineDays([ev(1, '2026-10-20', '2026-10-20T09:00:00Z'), ev(2, '2026-10-22', '2026-10-22T08:00:00Z'), ev(3, '2026-10-22', '2026-10-22T10:00:00Z')]);
  assert.deepEqual(days.map((d) => d.day), ['2026-10-22', '2026-10-20']);
  assert.deepEqual(days[0]!.events.map((e) => e.jobId), [3, 2]);
});
