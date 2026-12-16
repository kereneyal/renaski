import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildShortlist, nextLocalStep, unmetMustHaves, type ShortlistInput } from './jobs-shortlist';
import type { MatchKeyword } from '../resume/prompts';

const base: ShortlistInput = {
  id: 1,
  title: 'Senior Backend Engineer',
  company: 'Acme',
  fitScore: 80,
  focusFloor: 70,
  locationMatch: true,
  techMatch: [],
  redFlags: [],
  priorityFlagged: false,
  hasComparison: false,
  mustHaveGaps: [],
};

const kw = (over: Partial<MatchKeyword>): MatchKeyword => ({
  term: 'Kafka',
  priority: 2,
  requirement: 'must',
  primary: false,
  status: 'cannot_claim',
  aliases: [],
  where: null,
  note: null,
  elsewhere: null,
  ...over,
});
const row = (over: Partial<ShortlistInput>): ShortlistInput => ({ ...base, ...over });

describe('jobs shortlist (practical /jobs focus list)', () => {
  it('leaves out postings under their search floor', () => {
    const out = buildShortlist([row({ id: 1, fitScore: 65, focusFloor: 70 }), row({ id: 2, fitScore: 70, focusFloor: 70 })], 10);
    assert.deepEqual(out.map((e) => e.id), [2]);
  });

  it('ranks place-fit first, then fit, then id', () => {
    const out = buildShortlist([
      row({ id: 1, fitScore: 90, locationMatch: false }),
      row({ id: 2, fitScore: 72, locationMatch: true }),
      row({ id: 3, fitScore: 88, locationMatch: true }),
    ], 10);
    assert.deepEqual(out.map((e) => e.id), [3, 2, 1]);
  });

  it('caps at the limit and never below zero', () => {
    const rows = [row({ id: 1 }), row({ id: 2 }), row({ id: 3 })];
    assert.equal(buildShortlist(rows, 2).length, 2);
    assert.equal(buildShortlist(rows, 0).length, 0);
    assert.equal(buildShortlist(rows, -5).length, 0);
  });

  it('always gives a fit reason, and names the matched stack', () => {
    const [entry] = buildShortlist([row({ fitScore: 92, techMatch: ['react', 'node.js'] })], 1);
    assert.ok(entry);
    assert.ok(entry.reasons[0]!.includes('92'), 'fit reason carries the score');
    assert.ok(entry.reasons.some((r) => /react/i.test(r) && /node/i.test(r)), 'stack reason names the tech');
  });

  it('says "+N more" only when the stack is longer than three', () => {
    const [few] = buildShortlist([row({ techMatch: ['a', 'b', 'c'] })], 1);
    const [many] = buildShortlist([row({ techMatch: ['a', 'b', 'c', 'd', 'e'] })], 1);
    assert.ok(!/\+\d+/.test(few!.reasons.join(' ')), 'no overflow note at three');
    assert.ok(/\+2\b/.test(many!.reasons.join(' ')), 'overflow note counts the rest');
  });

  it('caps reasons at three', () => {
    const [entry] = buildShortlist([row({ fitScore: 95, techMatch: ['a'], locationMatch: true, priorityFlagged: true })], 1);
    assert.ok(entry!.reasons.length <= 3);
  });

  it('surfaces a location blocker when the place does not fit, and no false blocker otherwise', () => {
    const [bad] = buildShortlist([row({ locationMatch: false })], 1);
    assert.equal(bad!.blockers.length, 1);
    const [good] = buildShortlist([row({ locationMatch: true })], 1);
    assert.deepEqual(good!.blockers, []);
  });

  it('surfaces a broken-apply-link blocker from the flag, not from a shortened one', () => {
    const [broken] = buildShortlist([row({ redFlags: ['apply-url-missing'] })], 1);
    assert.equal(broken!.blockers.length, 1);
    const [shortened] = buildShortlist([row({ redFlags: ['apply-url-shortened'] })], 1);
    assert.deepEqual(shortened!.blockers, []);
  });

  it('offers Compare with no comparison and Tailor once one exists — always a local page, never apply/send', () => {
    const [toCompare] = buildShortlist([row({ id: 7, hasComparison: false })], 1);
    assert.equal(toCompare!.action.href, '/jobs/7?tab=match');
    const [toTailor] = buildShortlist([row({ id: 7, hasComparison: true })], 1);
    assert.equal(toTailor!.action.href, '/jobs/7/target');
    for (const e of [toCompare!, toTailor!]) {
      assert.match(e.action.href, /^\/jobs\//, 'action stays on this machine');
      assert.doesNotMatch(e.action.href, /apply|send|submit|http/i);
    }
  });

  it('carries the caller\'s unmet must-haves as `missing`, capped at three', () => {
    const [entry] = buildShortlist([row({ mustHaveGaps: ['Kafka', 'Rust', 'Go', 'Scala'] })], 1);
    assert.deepEqual(entry!.missing, ['Kafka', 'Rust', 'Go']);
    const [none] = buildShortlist([row({ mustHaveGaps: [] })], 1);
    assert.deepEqual(none!.missing, []);
  });
});

describe('unmetMustHaves (unconfirmed must-have terms from a comparison)', () => {
  const title = 'Senior Backend Engineer';

  it('takes only must-level terms the resume could not stand (ask_user / cannot_claim)', () => {
    const out = unmetMustHaves(
      [
        kw({ term: 'Kafka', status: 'cannot_claim' }),
        kw({ term: 'Rust', status: 'ask_user' }),
        kw({ term: 'Node.js', status: 'present' }),
        kw({ term: 'GraphQL', status: 'add' }),
      ],
      title,
    );
    assert.deepEqual(out, ['Kafka', 'Rust']);
  });

  it('ignores a term below must level, even when unconfirmed', () => {
    const out = unmetMustHaves(
      [
        kw({ term: 'Kafka', requirement: 'preferred', status: 'cannot_claim' }),
        kw({ term: 'Rust', requirement: 'nice', status: 'ask_user' }),
        kw({ term: 'Terraform', requirement: 'context', status: 'cannot_claim' }),
      ],
      title,
    );
    assert.deepEqual(out, []);
  });

  it('honours an override: a term lifted to must is taken, one dropped below must is not', () => {
    const out = unmetMustHaves(
      [
        kw({ term: 'Kafka', requirement: 'preferred', status: 'cannot_claim', override: { requirement: 'must' } }),
        kw({ term: 'Rust', requirement: 'must', status: 'ask_user', override: { requirement: 'nice' } }),
      ],
      title,
    );
    assert.deepEqual(out, ['Kafka']);
  });

  it('never names the posting\'s own title', () => {
    const out = unmetMustHaves(
      [
        kw({ term: 'Senior Backend Engineer', priority: 2, status: 'cannot_claim' }),
        kw({ term: 'Backend Engineer', priority: 2, status: 'cannot_claim' }),
        kw({ term: 'Kafka', status: 'cannot_claim' }),
      ],
      title,
    );
    assert.deepEqual(out, ['Kafka']);
  });

  it('dedupes by spelling and caps the list', () => {
    const out = unmetMustHaves(
      [
        kw({ term: 'Kafka', status: 'cannot_claim' }),
        kw({ term: ' kafka ', status: 'ask_user' }),
        kw({ term: 'Rust', status: 'cannot_claim' }),
        kw({ term: 'Go', status: 'cannot_claim' }),
        kw({ term: 'Scala', status: 'cannot_claim' }),
      ],
      title,
    );
    assert.deepEqual(out, ['Kafka', 'Rust', 'Go']);
    assert.equal(unmetMustHaves([kw({ term: 'Kafka' }), kw({ term: 'Rust' })], title, 1).length, 1);
  });

  it('is empty with no keywords', () => {
    assert.deepEqual(unmetMustHaves([], title), []);
  });
});

describe('nextLocalStep (the shared one-step decision)', () => {
  it('points to Compare with no comparison and Tailor once one exists', () => {
    assert.equal(nextLocalStep(7, false).href, '/jobs/7?tab=match');
    assert.equal(nextLocalStep(7, true).href, '/jobs/7/target');
  });

  it('is always a page on this machine, never apply/send', () => {
    for (const step of [nextLocalStep(3, false), nextLocalStep(3, true)]) {
      assert.match(step.href, /^\/jobs\//);
      assert.doesNotMatch(step.href, /apply|send|submit|http/i);
    }
  });
});
