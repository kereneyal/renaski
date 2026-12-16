import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubTotals, NO_COUNTS, orderRows, parseShow, shownRows, sourceRow, stateOf, nextStep, ticksBySource, type HubSource } from './model';

const NOW = new Date('2026-10-24T12:00:00Z');
const H = 60 * 60 * 1000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * H);
const src = (id: number, over: Partial<HubSource> = {}): HubSource => ({
  id,
  name: `Source ${id}`,
  atsType: 'GREENHOUSE',
  active: true,
  createdAt: ago(24 * 60),
  lastFetchStatus: 'ok',
  consecutiveFailures: 0,
  lastOkAt: ago(1),
  lastFetchedAt: ago(1),
  familyPaused: false,
  ...over,
});

test('answers are filed by id, an older row by a name only one source carries', () => {
  const sources = [src(1, { name: 'Acme' }), src(2, { name: 'Twin' }), src(3, { name: 'Twin', atsType: 'LEVER' }), src(4, { name: 'Same' }), src(5, { name: 'Same' })];
  const runs = [
    { id: 10, startedAt: ago(2), stats: { bySource: [{ name: 'Renamed', id: 1, status: 'ok', count: 4, ms: 300 }, { name: 'Gone', id: 99, status: 'ok', count: 1, ms: 1 }] } },
    { id: 9, startedAt: ago(3), stats: { bySource: [{ name: 'Acme', status: 'server', count: 0, ms: 50 }, { name: 'Twin', kind: 'LEVER', status: 'ok', count: 2, ms: 9 }, { name: 'Same', status: 'ok', count: 1, ms: 1 }, { name: 'Twin', status: 'ok', count: 1, ms: 1 }, 'junk'] } },
    { id: 8, startedAt: ago(4), stats: null },
  ];
  const ticks = ticksBySource(runs, sources);
  assert.deepEqual(ticks.get(1)?.map((t) => [t.runId, t.status, t.count]), [[10, 'ok', 4], [9, 'server', 0]]);
  assert.deepEqual(ticks.get(3)?.map((t) => t.runId), [9]);
  assert.equal(ticks.get(2), undefined, 'a name two sources carry, with no kind, is not guessed');
  assert.equal(ticks.get(4), undefined);
  assert.equal(ticks.get(5), undefined);
});

test('states, most urgent first, and the one step each points at', () => {
  assert.equal(stateOf(src(1), NOW), 'healthy');
  assert.equal(stateOf(src(1, { atsType: 'IMPORT', active: false }), NOW), 'imported');
  assert.equal(stateOf(src(1, { active: false }), NOW), 'disabled');
  assert.equal(stateOf(src(1, { familyPaused: true }), NOW), 'paused');
  assert.equal(stateOf(src(1, { lastFetchStatus: null }), NOW), 'never');
  assert.equal(stateOf(src(1, { lastFetchStatus: 'server', consecutiveFailures: 1 }), NOW), 'erroring');
  assert.equal(stateOf(src(1, { lastFetchStatus: 'slug_gone', consecutiveFailures: 3 }), NOW), 'failing');
  assert.equal(stateOf(src(1, { lastFetchStatus: 'empty', lastOkAt: ago(24 * 20) }), NOW), 'silent');
  assert.equal(stateOf(src(1, { atsType: 'FOLDER', lastFetchStatus: 'empty', lastOkAt: null }), NOW), 'healthy', 'a folder never ages into silent');

  assert.equal(nextStep(src(1, { lastFetchStatus: 'server', consecutiveFailures: 1 }), 'erroring'), 'later');
  assert.equal(nextStep(src(1, { lastFetchStatus: 'server', consecutiveFailures: 3 }), 'failing'), 'reprobe');
  assert.equal(nextStep(src(1, { lastFetchStatus: 'slug_gone', consecutiveFailures: 1 }), 'erroring'), 'reprobe');
  assert.equal(nextStep(src(1, { atsType: 'ADZUNA', lastFetchStatus: 'auth', consecutiveFailures: 3 }), 'failing'), 'keys');
  assert.equal(nextStep(src(1, { atsType: 'FOLDER', lastFetchStatus: 'bad_payload' }), 'erroring'), 'folder-mapping');
  assert.equal(nextStep(src(1, { atsType: 'FOLDER', lastFetchStatus: 'slug_gone' }), 'failing'), 'folder-files');
  assert.equal(nextStep(src(1), 'disabled'), 'enable');
  assert.equal(nextStep(src(1), 'paused'), 'family');
  assert.equal(nextStep(src(1), 'never'), 'wait');
  assert.equal(nextStep(src(1), 'silent'), 'reprobe');
  assert.equal(nextStep(src(1), 'healthy'), 'none');
});

test('a row counts the last week of answers; a failed answer reads nothing', () => {
  const ticks = [
    { runId: 4, at: ago(1), status: 'ok', count: 10, ms: 100 },
    { runId: 3, at: ago(2), status: 'network', count: 0, ms: 9000 },
    { runId: 2, at: ago(3), status: 'not_modified', count: 0, ms: 300 },
    { runId: 1, at: ago(24 * 9), status: 'server', count: 0, ms: 50 },
  ];
  const row = sourceRow(src(1), ticks, { ...NO_COUNTS, stored30: 5 }, NOW);
  assert.equal(row.ticks, 3);
  assert.equal(row.failures, 1);
  assert.equal(row.read, 10);
  assert.equal(row.medianMs, 200);
  assert.equal(row.lastFailure?.runId, 3);
  assert.equal(sourceRow(src(2), [], NO_COUNTS, NOW).medianMs, null);
});

test('order, the attention filter and the totals', () => {
  const rows = [
    sourceRow(src(1, { name: 'B' }), [], { ...NO_COUNTS, kept30: 1, stored30: 3 }, NOW),
    sourceRow(src(2, { name: 'A' }), [], { ...NO_COUNTS, kept30: 5, stored30: 9 }, NOW),
    sourceRow(src(3, { lastFetchStatus: 'slug_gone', consecutiveFailures: 4 }), [{ runId: 1, at: ago(1), status: 'slug_gone', count: 0, ms: 1 }], NO_COUNTS, NOW),
    sourceRow(src(4, { active: false }), [], NO_COUNTS, NOW),
  ];
  assert.deepEqual(orderRows(rows).map((r) => r.source.id), [3, 4, 2, 1]);
  assert.deepEqual(shownRows(rows, 'attention').map((r) => r.source.id), [3]);
  assert.equal(parseShow('attention'), 'attention');
  assert.equal(parseShow('weird'), 'all');
  const totals = hubTotals(rows, [{ startedAt: ago(1), status: 'OK' }, { startedAt: ago(2), status: 'FAILED' }, { startedAt: ago(24 * 10), status: 'OK' }], NOW);
  assert.equal(totals.sources, 4);
  assert.equal(totals.attention, 1);
  assert.equal(totals.byState.healthy, 2);
  assert.equal(totals.byState.disabled, 1);
  assert.equal(totals.stored30, 12);
  assert.equal(totals.kept30, 6);
  assert.equal(totals.walks, 2);
  assert.equal(totals.walksFailed, 1);
  assert.deepEqual(totals.lastWalkAt, ago(1));
  assert.equal(hubTotals([], [], NOW).lastWalkAt, null);
});
