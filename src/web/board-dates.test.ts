import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calendarDaysSince, cardDate, columnEntry, type EntryInput } from './board-dates';
import { t } from '../i18n/t';
import { textDirection, withLocale } from '../i18n/locale';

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

describe('board card: the date line it shows (item 3, 2026-12-30)', () => {
  const now = new Date('2026-12-30T08:00:00Z');
  const old = { ...base, fetchedAt: new Date('2026-11-01T10:00:00Z') };

  it('an old job with no status history says when it was added, never that it entered New then', () => {
    assert.deepEqual(cardDate({ ...old, column: 'NEW' }, now), { kind: 'added', at: old.fetchedAt });
    assert.deepEqual(cardDate({ ...old, column: 'SAVED' }, now), { kind: 'added', at: old.fetchedAt });
  });

  it('a new job stored since the record began entered New when it was stored', () => {
    assert.deepEqual(cardDate(base, now), { kind: 'entered', at: base.fetchedAt });
  });

  it('a job returned to New dates from the return, not from its storing', () => {
    const statusEvents = [
      { toStatus: 'DISMISSED' as const, changedAt: new Date('2026-12-25T09:00:00Z') },
      { toStatus: 'NEW' as const, changedAt: new Date('2026-12-28T09:00:00Z') },
    ];
    assert.deepEqual(cardDate({ ...old, statusEvents }, now), { kind: 'entered', at: new Date('2026-12-28T09:00:00Z') });
  });

  it('a recorded change that is not into New leaves only the storing day, said as such', () => {
    const statusEvents = [{ toStatus: 'DISMISSED' as const, changedAt: new Date('2026-12-25T09:00:00Z') }];
    assert.deepEqual(cardDate({ ...base, statusEvents }, now), { kind: 'added', at: base.fetchedAt });
  });

  it('a storing day after now is not believed: no date at all', () => {
    assert.equal(cardDate({ ...old, fetchedAt: new Date('2027-02-01T00:00:00Z') }, now), null);
  });

  it('the three lines are worded apart, in English and in Hebrew, right to left', () => {
    assert.equal(t('board.since', { column: 'New', date: 'Dec 24', days: 6 }), 'In New since Dec 24 · 6 days');
    assert.equal(t('board.addedOn', { date: 'Nov 1' }), 'Added to Renaski on Nov 1');
    withLocale('he', () => {
      assert.equal(textDirection(), 'rtl');
      assert.equal(t('board.since', { column: 'חדש', date: '24 בדצמ׳', days: 6 }), 'בעמודת חדש מאז 24 בדצמ׳ · 6 ימים');
      assert.equal(t('board.addedOn', { date: '1 בנוב׳' }), 'נוספה למערכת ב־1 בנוב׳');
      assert.notEqual(t('board.sinceUnknown'), t('board.addedOn', { date: 'x' }));
    });
  });
});

describe('board card: days counted by the calendar', () => {
  it('yesterday is one day even when fewer than 24 hours passed, in the dashboard zone', () => {
    const now = new Date('2026-12-30T08:00:00Z');
    assert.equal(calendarDaysSince(new Date('2026-12-29T09:00:00Z'), now, 'Asia/Jerusalem'), 1);
    assert.equal(calendarDaysSince(new Date('2026-12-30T06:00:00Z'), now, 'Asia/Jerusalem'), 0);
    // 23:30 UTC on the 29th is already the 30th in Jerusalem.
    assert.equal(calendarDaysSince(new Date('2026-12-29T23:30:00Z'), now, 'Asia/Jerusalem'), 0);
    assert.equal(calendarDaysSince(new Date('2026-12-29T23:30:00Z'), now, 'UTC'), 1);
  });
});
