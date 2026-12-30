import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  STALE_FULL_EVERY_MS,
  planStaleReminder,
  quietSourcesKey,
  quietSourcesReport,
  readStaleState,
  staleStateAfter,
  staleStateStats,
  type StaleState,
} from './repeat-policy';

const DAY = 24 * 60 * 60 * 1000;
/** The three Comeet pilot boards the live digest listed on 2026-12-28 and 29. */
const three = (streak: number, status = 'unknown') =>
  ['365scores', 'Alice', 'Artlist'].map((name) => ({ name, atsType: 'CAREER_PAGE', status, streak }));

describe('the digest\'s failing sources', () => {
  // 18:00, 08:00, 18:00: the same three, only the streak grew (×37, ×51, ×61).
  it('are folded on every later digest while the same sources fail the same way', () => {
    const first = quietSourcesKey(three(37));
    assert.equal(quietSourcesReport(first, null), 'full');
    assert.equal(quietSourcesReport(quietSourcesKey(three(51)), first), 'unchanged');
    assert.equal(quietSourcesReport(quietSourcesKey(three(61)), quietSourcesKey(three(51))), 'unchanged');
  });

  it('are named in full again when one more source fails', () => {
    const before = quietSourcesKey(three(40));
    const after = quietSourcesKey([...three(41), { name: 'Acme', atsType: 'GREENHOUSE', status: 'slug_gone', streak: 3 }]);
    assert.equal(quietSourcesReport(after, before), 'full');
  });

  it('are named in full again when a source fails in a new way', () => {
    const before = quietSourcesKey(three(40));
    const after = quietSourcesKey([...three(41).slice(0, 2), { name: 'Artlist', atsType: 'CAREER_PAGE', status: 'network', streak: 41 }]);
    assert.equal(quietSourcesReport(after, before), 'full');
  });

  it('do not depend on the order the database returned them in', () => {
    assert.equal(quietSourcesKey(three(3)), quietSourcesKey([...three(3)].reverse()));
  });

  it('say nothing when none fail, and start over in full after a clean digest', () => {
    assert.equal(quietSourcesKey([]), '');
    assert.equal(quietSourcesReport(quietSourcesKey(three(3)), ''), 'full');
  });
});

describe('the no-answer reminder', () => {
  const monday = new Date('2026-12-28T06:00:00Z');
  const tuesday = new Date(monday.getTime() + DAY);
  const ids = [301, 302, 303, 304, 305, 306];

  /** One day's run as the job runs it: plan, send, and the state the run row keeps. */
  function day(current: number[], previous: StaleState | null, now: Date, delivered = true) {
    const plan = planStaleReminder(current, previous, now);
    const sent = plan.send !== 'none' && delivered;
    // The state goes through the run's stats, as it does across a restart.
    const state = readStaleState(staleStateStats(staleStateAfter(current, previous, plan, sent, now)));
    return { plan, state };
  }

  it('lists everything the first time', () => {
    assert.deepEqual(day(ids, null, monday).plan, { send: 'full' });
  });

  it('sends nothing the next morning when the list is the same', () => {
    const mon = day(ids, null, monday);
    assert.deepEqual(day(ids, mon.state, tuesday).plan, { send: 'none' });
  });

  // 2026-12-29: one application joined the list of 2026-12-28.
  it('names only the application that joined, the next morning', () => {
    const mon = day(ids, null, monday);
    assert.deepEqual(day([...ids, 339], mon.state, tuesday).plan, { send: 'new', newIds: [339] });
  });

  it('does not name the same new one twice, and lists everything again after a week', () => {
    let state = day(ids, null, monday).state;
    state = day([...ids, 339], state, tuesday).state;
    assert.deepEqual(day([...ids, 339], state, new Date(tuesday.getTime() + DAY)).plan, { send: 'none' });
    assert.deepEqual(day([...ids, 339], state, new Date(monday.getTime() + STALE_FULL_EVERY_MS)).plan, { send: 'full' });
  });

  it('says nothing when an application got its answer and left the list', () => {
    const mon = day(ids, null, monday);
    assert.deepEqual(day(ids.slice(1), mon.state, tuesday).plan, { send: 'none' });
  });

  // Alerts off, no chat, or every chat refused: the state is not moved, so the
  // next run still has the news to send.
  it('keeps the news when a reminder could not be sent', () => {
    const mon = day(ids, null, monday);
    const failed = day([...ids, 339], mon.state, tuesday, false);
    assert.deepEqual(failed.state, mon.state);
    assert.deepEqual(day([...ids, 339], failed.state, new Date(tuesday.getTime() + DAY)).plan, { send: 'new', newIds: [339] });
  });

  it('reads a run row with no state, or a broken one, as no state', () => {
    assert.equal(readStaleState(null), null);
    assert.equal(readStaleState({ found: 3 }), null);
    assert.deepEqual(readStaleState({ reported: '1,x,3', fullAt: 'not a date' }), { reported: [1, 3], fullAt: null });
    assert.deepEqual(planStaleReminder(ids, { reported: ids, fullAt: null }, monday), { send: 'full' });
  });
});
