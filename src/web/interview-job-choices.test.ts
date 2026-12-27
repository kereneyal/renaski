import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { groupChoices, type ChoiceRow } from './interview-job-choices';

const row = (id: number, title: string, company: string, lane: ChoiceRow['lane']): ChoiceRow => ({ id, title, company, lane });

describe('groupChoices', () => {
  it('lists the lanes applied first, then saved, alerted, new, ended last', () => {
    const groups = groupChoices([
      row(1, 'A', 'X', 'NEW'),
      row(2, 'B', 'X', 'ENDED'),
      row(3, 'C', 'X', 'APPLIED'),
      row(4, 'D', 'X', 'SAVED'),
      row(5, 'E', 'X', 'ALERTED'),
      row(6, 'F', 'X', 'FINAL'),
    ]);
    assert.deepEqual(groups.map((g) => g.lane), ['APPLIED', 'FINAL', 'SAVED', 'ALERTED', 'NEW', 'ENDED']);
  });

  it('offers one company and title once, as the board draws one card (multi-location postings)', () => {
    const groups = groupChoices([
      row(10, 'DevOps Team Lead (BigBrain)', 'monday.com', 'NEW'),
      row(11, 'DevOps Team Lead (BigBrain) ', 'Monday.com', 'NEW'),
      row(12, 'DevOps Tech Lead (BigBrain)', 'monday.com', 'NEW'),
    ]);
    assert.deepEqual(groups.flatMap((g) => g.jobs.map((j) => j.id)), [10, 12]);
  });

  it('keeps the applied copy and drops its new twin', () => {
    const groups = groupChoices([row(20, 'PM', 'Acme', 'NEW'), row(21, 'PM', 'Acme', 'APPLIED')]);
    assert.deepEqual(groups, [{ lane: 'APPLIED', jobs: [{ id: 21, title: 'PM', company: 'Acme' }] }]);
  });

  it('puts a job the page was opened for first when no lane carries it, and never twice', () => {
    const rows = [row(30, 'PM', 'Acme', 'SAVED')];
    assert.deepEqual(groupChoices(rows, { id: 99, title: 'Old', company: 'Gone' })[0], { lane: null, jobs: [{ id: 99, title: 'Old', company: 'Gone' }] });
    assert.equal(groupChoices(rows, { id: 30, title: 'PM', company: 'Acme' }).length, 1);
  });

  it('offers an included job even when it shares a card with another one', () => {
    const ids = groupChoices([row(40, 'PM', 'Acme', 'NEW'), row(41, 'PM', 'Acme', 'NEW')], { id: 41, title: 'PM', company: 'Acme' }).flatMap((g) => g.jobs.map((j) => j.id));
    assert.deepEqual(ids, [40, 41]);
  });

  it('offers nothing for an empty board', () => {
    assert.deepEqual(groupChoices([]), []);
  });
});
