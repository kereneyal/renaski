import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JobStatus } from '../generated/prisma/client';
import { buildReadiness, type ReadinessInput, type ReadinessKey, type ReadinessState } from './readiness';

const open: ReadinessInput = {
  status: JobStatus.NEW,
  hasComparison: false,
  tailorStarted: false,
  resumeFileSaved: false,
  mustHaveGaps: [],
};

/** The state of one item by its key, for terse assertions. */
function stateOf(input: ReadinessInput, key: ReadinessKey): ReadinessState {
  const item = buildReadiness(1, input).items.find((i) => i.key === key);
  assert.ok(item, `item ${key} present`);
  return item.state;
}

describe('buildReadiness — visibility (criterion 6)', () => {
  it('hides the checklist and the CTA once applied', () => {
    const r = buildReadiness(1, { ...open, status: JobStatus.APPLIED, hasComparison: true });
    assert.equal(r.show, false);
    assert.equal(r.items.length, 0);
    assert.equal(r.next, null);
  });

  it('hides the checklist and the CTA once dismissed', () => {
    const r = buildReadiness(1, { ...open, status: JobStatus.DISMISSED, hasComparison: true });
    assert.equal(r.show, false);
    assert.equal(r.next, null);
  });

  it('shows for every open status', () => {
    for (const status of [JobStatus.NEW, JobStatus.ALERTED, JobStatus.SAVED]) {
      assert.equal(buildReadiness(1, { ...open, status }).show, true, `${status} shows`);
    }
  });
});

describe('buildReadiness — computed items mirror stored records (criterion 3)', () => {
  it('a fresh open job has four pending items in a fixed order', () => {
    const r = buildReadiness(1, open);
    assert.deepEqual(
      r.items.map((i) => i.key),
      ['compared', 'tailored', 'saved', 'mustHaves'],
    );
    assert.deepEqual(
      r.items.map((i) => i.state),
      ['pending', 'pending', 'pending', 'pending'],
    );
  });

  it('compared is done only with a comparison', () => {
    assert.equal(stateOf(open, 'compared'), 'pending');
    assert.equal(stateOf({ ...open, hasComparison: true }, 'compared'), 'done');
  });

  it('tailored is done only once a tailored resume was started', () => {
    assert.equal(stateOf(open, 'tailored'), 'pending');
    assert.equal(stateOf({ ...open, tailorStarted: true }, 'tailored'), 'done');
  });

  it('saved is done only once a tailored file is kept', () => {
    assert.equal(stateOf(open, 'saved'), 'pending');
    assert.equal(stateOf({ ...open, resumeFileSaved: true }, 'saved'), 'done');
  });
});

describe('buildReadiness — must-haves', () => {
  it('stays pending (unknown) until a comparison has read the posting', () => {
    assert.equal(stateOf({ ...open, mustHaveGaps: ['Kafka'] }, 'mustHaves'), 'pending');
  });

  it('needs attention when a comparison leaves must-haves unmet, carrying the terms', () => {
    const input = { ...open, hasComparison: true, mustHaveGaps: ['Kafka', 'Go'] };
    const item = buildReadiness(1, input).items.find((i) => i.key === 'mustHaves');
    assert.equal(item?.state, 'attention');
    assert.deepEqual(item?.terms, ['Kafka', 'Go']);
  });

  it('is done when a comparison found no unmet must-have', () => {
    assert.equal(stateOf({ ...open, hasComparison: true }, 'mustHaves'), 'done');
  });

  it('only mustHaves ever carries terms', () => {
    const input = { ...open, hasComparison: true, mustHaveGaps: ['Kafka'] };
    for (const item of buildReadiness(1, input).items) {
      if (item.key !== 'mustHaves') assert.deepEqual(item.terms, [], `${item.key} has no terms`);
    }
  });
});

describe('buildReadiness — the single local next action (criterion 5)', () => {
  it('points to Compare when there is no comparison yet', () => {
    const next = buildReadiness(7, open).next;
    assert.equal(next?.href, '/jobs/7?tab=match');
  });

  it('points to Tailor while a must-have is unmet, even if a file is saved', () => {
    const next = buildReadiness(7, {
      ...open,
      hasComparison: true,
      resumeFileSaved: true,
      mustHaveGaps: ['Kafka'],
    }).next;
    assert.equal(next?.href, '/jobs/7/target');
  });

  it('points to Tailor when compared but no tailored file is saved', () => {
    const next = buildReadiness(7, { ...open, hasComparison: true }).next;
    assert.equal(next?.href, '/jobs/7/target');
  });

  it('points to Review once everything computed is ready', () => {
    const next = buildReadiness(7, {
      ...open,
      hasComparison: true,
      tailorStarted: true,
      resumeFileSaved: true,
    }).next;
    assert.equal(next?.href, '/jobs/7?tab=match');
  });

  it('never produces an off-site or non-/jobs next action', () => {
    for (const input of [
      open,
      { ...open, hasComparison: true },
      { ...open, hasComparison: true, resumeFileSaved: true, tailorStarted: true },
    ]) {
      const next = buildReadiness(7, input).next;
      assert.ok(next, 'an open job always has a local next step');
      assert.ok(next.href.startsWith('/jobs/7'), `local href: ${next.href}`);
    }
  });
});
