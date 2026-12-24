import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { columnEntry, type EntryInput } from './board-dates';

const work = ['screen', 'interviewing', 'assignment', 'references', 'offer'];
const since = new Date('2026-12-23T00:00:00Z');
const base: EntryInput = {
  column: 'NEW', fetchedAt: new Date('2026-12-24T10:00:00Z'), alertedAt: null, appliedAt: null,
  statusEvents: [], stageEvents: [], historySince: since, work,
};
const day = (d: string) => new Date(`${d}T00:00:00Z`);

describe('board card: when it entered its column', () => {
  it('a job stored since the record began and never changed: its storing', () => {
    assert.deepEqual(columnEntry(base), base.fetchedAt);
  });

  it('the last recorded change into the status wins, and a return dates from the return', () => {
    const statusEvents = [
      { toStatus: 'SAVED' as const, changedAt: new Date('2026-12-25T09:00:00Z') },
      { toStatus: 'DISMISSED' as const, changedAt: new Date('2026-12-26T09:00:00Z') },
      { toStatus: 'SAVED' as const, changedAt: new Date('2026-12-28T09:00:00Z') },
    ];
    assert.deepEqual(columnEntry({ ...base, column: 'SAVED', statusEvents }), new Date('2026-12-28T09:00:00Z'));
  });

  it('a job stored before the record began says nothing, unless a fact dates it', () => {
    const old = { ...base, fetchedAt: new Date('2026-11-01T00:00:00Z') };
    assert.equal(columnEntry({ ...old, column: 'SAVED' }), null);
    assert.equal(columnEntry({ ...old, column: 'NEW' }), null);
    assert.deepEqual(columnEntry({ ...old, column: 'ALERTED', alertedAt: day('2026-11-03') }), day('2026-11-03'));
  });

  it('a job whose status changed later than its storing is not dated by its storing', () => {
    const statusEvents = [{ toStatus: 'DISMISSED' as const, changedAt: new Date('2026-12-25T09:00:00Z') }];
    assert.equal(columnEntry({ ...base, column: 'NEW', statusEvents }), null);
  });

  it('Applied dates from the apply day; an internal step does not move it', () => {
    const stageEvents = [
      { fromStage: null, toStage: 'applied', occurredOn: day('2026-12-02'), recordedAt: day('2026-12-02'), source: 'ui' },
      { fromStage: 'applied', toStage: 'screen', occurredOn: day('2026-12-10'), recordedAt: day('2026-12-10'), source: 'ui' },
    ];
    assert.deepEqual(columnEntry({ ...base, column: 'APPLIED', appliedAt: day('2026-12-02'), stageEvents }), day('2026-12-02'));
    assert.deepEqual(columnEntry({ ...base, column: 'APPLIED', appliedAt: day('2026-11-20') }), day('2026-11-20'));
  });

  it('a summary column dates from the move into it, never from a backfilled row', () => {
    const stageEvents = [
      { fromStage: 'interviewing', toStage: 'references', occurredOn: day('2026-12-15'), recordedAt: day('2026-12-15'), source: 'ui' },
      { fromStage: 'applied', toStage: 'ghosted', occurredOn: day('2026-12-01'), recordedAt: day('2026-12-01'), source: 'backfill' },
    ];
    assert.deepEqual(columnEntry({ ...base, column: 'FINAL', appliedAt: day('2026-12-01'), stageEvents }), day('2026-12-15'));
    assert.equal(columnEntry({ ...base, column: 'NO_RESPONSE', appliedAt: day('2026-12-01'), stageEvents }), null);
  });
});
