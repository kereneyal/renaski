import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { APPLIED_COLUMNS, appliedColumnOf, boardLanes, boardHref, boardMoves, boardWhere, canMove, endedOutcome, laneOf, parseBoardFilters, stageForColumn, summaryStages } from './jobs-board';

describe('jobs board: moves', () => {
  it('offers only the moves from where a card stands', () => {
    assert.deepEqual(boardMoves('NEW'), ['SAVED', 'DISMISSED']);
    assert.deepEqual(boardMoves('DISMISSED'), ['SAVED']);
    assert.equal(canMove('SAVED', 'DISMISSED'), true);
    assert.equal(canMove('SAVED', 'NEW'), false);
  });

  it('never records an application from the board: a job not applied to never reaches an applied column', () => {
    for (const from of ['NEW', 'ALERTED', 'SAVED', 'DISMISSED'] as const) {
      for (const to of APPLIED_COLUMNS) assert.equal(canMove(from, to), false, `${from} → ${to}`);
    }
  });

  it('moves an applied job among the summary columns, and back from an end', () => {
    assert.deepEqual(boardMoves('APPLIED'), ['FINAL', 'OFFER', 'NO_RESPONSE', 'REJECTED', 'WITHDRAWN']);
    assert.equal(canMove('NO_RESPONSE', 'APPLIED'), true);
    for (const to of ['SAVED', 'DISMISSED', 'NEW'] as const) assert.equal(canMove('APPLIED', to), false, to);
  });
});

describe('jobs board: summary statuses after Applied', () => {
  const work = ['screen', 'interviewing', 'assignment', 'references', 'offer'];

  it('shows the internal steps as Applied, the step before the offer as Final stage', () => {
    for (const stage of [null, 'applied', 'reviewing', 'screen', 'interviewing', 'assignment']) assert.equal(appliedColumnOf(stage, work), 'APPLIED', String(stage));
    assert.equal(appliedColumnOf('references', work), 'FINAL');
    assert.equal(appliedColumnOf('offer', work), 'OFFER');
    assert.equal(appliedColumnOf('ghosted', work), 'NO_RESPONSE');
    assert.equal(appliedColumnOf('rejected', work), 'REJECTED');
    assert.equal(appliedColumnOf('withdrawn', work), 'WITHDRAWN');
  });

  it('follows the person’s own stages: no offer step makes the last one final, and a missing step drops its column', () => {
    assert.deepEqual(summaryStages(['screen', 'panel']), { final: 'panel', offer: [] });
    assert.deepEqual(summaryStages(['offer']), { final: null, offer: ['offer'] });
    assert.deepEqual(boardLanes(parseBoardFilters({}), ['offer']), ['NEW', 'ALERTED', 'SAVED', 'APPLIED', 'OFFER', 'ENDED']);
    assert.equal(stageForColumn('FINAL', ['offer']), null);
    assert.equal(canMove('APPLIED', 'FINAL', ['offer']), false);
  });

  it('writes the stage the applications board names for each column', () => {
    assert.equal(stageForColumn('APPLIED', work), 'applied');
    assert.equal(stageForColumn('FINAL', work), 'references');
    assert.equal(stageForColumn('NO_RESPONSE', work), 'ghosted');
  });

  it('reads Applied as every applied job the other columns do not hold', () => {
    const where = boardWhere('APPLIED', parseBoardFilters({}), null, 0, work);
    assert.equal(where.status, 'APPLIED');
    assert.deepEqual(where.AND.at(-1), { OR: [{ pipelineStage: null }, { pipelineStage: { notIn: ['references', 'offer', 'ghosted', 'rejected', 'withdrawn'] } }] });
    assert.deepEqual(boardWhere('OFFER', parseBoardFilters({}), null, 0, work).AND.slice(-2), [
      { pipelineStage: { in: ['offer'] } },
      { NOT: { offer: { is: { status: { in: ['accepted', 'declined', 'expired'] } } } } },
    ]);
  });
});

describe('jobs board: filters', () => {
  it('reads what is in shape and drops the rest', () => {
    assert.deepEqual(parseBoardFilters({ q: '  node ', fit: '70', dismissed: '1', tracked: 'yes' }), { q: 'node', minFit: 70, dismissed: true, tracked: false, ended: true });
    assert.equal(parseBoardFilters({ fit: '0' }).minFit, null);
    assert.equal(parseBoardFilters({ fit: '101' }).minFit, null);
    assert.equal(parseBoardFilters({ fit: '-5' }).minFit, null);
    assert.equal(parseBoardFilters({ q: 'x'.repeat(300) }).q.length, 100);
  });

  it('shows Dismissed only when asked, and Ended unless hidden', () => {
    assert.deepEqual(boardLanes(parseBoardFilters({})), ['NEW', 'ALERTED', 'SAVED', 'APPLIED', 'FINAL', 'OFFER', 'ENDED']);
    assert.equal(boardLanes(parseBoardFilters({ dismissed: '1' })).at(-1), 'DISMISSED');
    assert.deepEqual(boardLanes(parseBoardFilters({ hideEnded: '1' })), ['NEW', 'ALERTED', 'SAVED', 'APPLIED', 'FINAL', 'OFFER']);
    // Dismissed postings are not ended processes: the two lanes never fold together.
    assert.deepEqual(boardLanes(parseBoardFilters({ dismissed: '1' })).slice(-2), ['ENDED', 'DISMISSED']);
  });

  it('carries the hidden Ended lane in its link, and reads it back', () => {
    const hidden = parseBoardFilters({ hideEnded: '1' });
    assert.equal(hidden.ended, false);
    assert.equal(boardHref(hidden), '/board?hideEnded=1');
    assert.equal(boardHref({ ...hidden, ended: true }), '/board');
  });

  it('writes a link that reads back as the same filters, and the plain board for the defaults', () => {
    assert.equal(boardHref(parseBoardFilters({})), '/board');
    const filters = parseBoardFilters({ q: 'Node & React', fit: '60', tracked: '1' });
    const href = boardHref(filters);
    const params = new URL(href, 'http://localhost').searchParams;
    assert.deepEqual(parseBoardFilters({ q: params.get('q') ?? undefined, fit: params.get('fit') ?? undefined, tracked: params.get('tracked') ?? undefined }), filters);
  });

  it('builds one column’s where from the filters', () => {
    assert.deepEqual(boardWhere('SAVED', parseBoardFilters({})), { status: 'SAVED', AND: [{ OR: [{ crossListedOfJobId: null }, { crossListedOf: { status: 'DISMISSED' } }] }] });
    const where = boardWhere('NEW', parseBoardFilters({ q: 'acme', fit: '80', tracked: '1' }));
    assert.equal(where.status, 'NEW');
    assert.deepEqual(where.fitScore, { gte: 80 });
    assert.deepEqual(where.pipelineStage, { not: null });
    assert.equal(where.OR?.length, 3);
  });

  it('excludes comp-sync benchmark rows from NEW column and filters by profile fit', () => {
    const where = boardWhere('NEW', parseBoardFilters({}), 5, 70);
    assert.equal(where.status, 'NEW');
    assert.deepEqual(where.AND[1], { NOT: { company: { atsType: 'IMPORT', atsToken: 'comp-sync' } } });
    assert.deepEqual(where.AND[2], { OR: [{ scores: { some: { profileId: 5, fitScore: { gte: 70 } } } }, { fitScore: null }] });
  });

  it('shows unscored jobs in NEW (Windows acceptance JOB-001)', () => {
    // With a search: its matches and every posting no AI has scored yet.
    const withSearch = boardWhere('NEW', parseBoardFilters({}), 5, 0);
    assert.deepEqual(withSearch.AND[2], { OR: [{ scores: { some: { profileId: 5, fitScore: { gte: 1 } } } }, { fitScore: null }] });
    // With no search: every new posting, scored or not.
    const noSearch = boardWhere('NEW', parseBoardFilters({}), null);
    assert.equal(noSearch.status, 'NEW');
    assert.deepEqual(noSearch.AND[1], { NOT: { company: { atsType: 'IMPORT', atsToken: 'comp-sync' } } });
    assert.equal(noSearch.AND.length, 2);
    assert.equal(noSearch.fitScore, undefined);
    // A fit filter the person sets keeps only scored postings at or above it.
    const filtered = boardWhere('NEW', parseBoardFilters({ fit: '60' }), 5, 70);
    assert.deepEqual(filtered.fitScore, { gte: 60 });
    assert.equal(filtered.AND.length, 2);
  });
});

describe('jobs board: the Ended lane', () => {
  it('takes every ending the product stores, and nothing a posting says about itself', () => {
    const work = ['screen', 'interviewing', 'assignment', 'references', 'offer'];
    // Every closing stage of the applications board (stage-config.ts TERMINAL_STAGES) and every decided offer.
    for (const stage of ['rejected', 'withdrawn', 'ghosted']) assert.notEqual(endedOutcome(stage, null, work), null, stage);
    for (const offer of ['accepted', 'declined', 'expired']) assert.notEqual(endedOutcome('offer', offer, work), null, offer);
    // A running process stays running, whatever an offer row elsewhere says.
    for (const stage of [null, 'applied', ...work.slice(0, 4)]) assert.equal(endedOutcome(stage, 'accepted', work), null, String(stage));
    // A closed or delisted posting (Job.liveness) is not an application outcome: the lane never reads it.
    const ended = JSON.stringify(boardWhere('ENDED', parseBoardFilters({}), null, 0, work));
    assert.ok(!ended.includes('liveness'));
    assert.ok(!JSON.stringify(boardWhere('APPLIED', parseBoardFilters({}), null, 0, work)).includes('liveness'));
  });

  const work = ['screen', 'interviewing', 'assignment', 'references', 'offer'];

  it('names every closing stage by its own outcome', () => {
    assert.equal(endedOutcome('rejected', null, work), 'REJECTED');
    assert.equal(endedOutcome('ghosted', null, work), 'NO_RESPONSE');
    assert.equal(endedOutcome('withdrawn', null, work), 'WITHDRAWN');
  });

  it('ends an offer the person decided or that lapsed, and keeps an open one at Offer', () => {
    assert.equal(endedOutcome('offer', 'accepted', work), 'OFFER_ACCEPTED');
    assert.equal(endedOutcome('offer', 'declined', work), 'OFFER_DECLINED');
    assert.equal(endedOutcome('offer', 'expired', work), 'OFFER_EXPIRED');
    assert.equal(endedOutcome('offer', 'open', work), null);
    assert.equal(endedOutcome('offer', null, work), null);
  });

  it('leaves a running process where it is: Final stage, Applied and the internal steps', () => {
    for (const stage of [null, 'applied', 'screen', 'interviewing', 'references']) assert.equal(endedOutcome(stage, null, work), null, String(stage));
    // An offer row that says declined does not end a card that is not at Offer.
    assert.equal(endedOutcome('references', 'declined', work), null);
  });

  it('draws an ended card in Ended and every other card in its own column', () => {
    assert.equal(laneOf('REJECTED', 'REJECTED'), 'ENDED');
    assert.equal(laneOf('OFFER', 'OFFER_DECLINED'), 'ENDED');
    assert.equal(laneOf('OFFER', null), 'OFFER');
    assert.equal(laneOf('FINAL', null), 'FINAL');
  });

  it('keeps an ended card movable from the column it stands in', () => {
    assert.equal(canMove('REJECTED', 'APPLIED', work), true);
    assert.equal(canMove('OFFER', 'FINAL', work), true);
  });

  it('reads Ended as the closing stages and the decided offers, only for applied jobs', () => {
    const where = boardWhere('ENDED', parseBoardFilters({}), null, 0, work);
    assert.equal(where.status, 'APPLIED');
    assert.deepEqual(where.AND.at(-1), {
      OR: [
        { pipelineStage: { in: ['ghosted', 'rejected', 'withdrawn'] } },
        { AND: [{ pipelineStage: { in: ['offer'] } }, { offer: { is: { status: { in: ['accepted', 'declined', 'expired'] } } } }] },
      ],
    });
  });

  it('keeps the search and the fit filter on the Ended lane', () => {
    const where = boardWhere('ENDED', parseBoardFilters({ q: 'acme', fit: '60' }), null, 0, work);
    assert.deepEqual(where.fitScore, { gte: 60 });
    assert.equal(where.OR?.length, 3);
  });

  it('counts every job once across Final stage, Offer and Ended: no stage falls in two lanes', () => {
    const lanes = ['APPLIED', 'FINAL', 'OFFER', 'ENDED'] as const;
    const cases: [string | null, string | null][] = [[null, null], ['screen', null], ['references', null], ['offer', 'open'], ['offer', 'declined'], ['offer', 'accepted'], ['rejected', null], ['ghosted', null], ['withdrawn', null]];
    for (const [stage, offer] of cases) {
      const outcome = endedOutcome(stage, offer, work);
      const lane = laneOf(appliedColumnOf(stage, work), outcome);
      assert.equal(lanes.filter((l) => l === lane).length, 1, `${stage}/${offer}`);
    }
  });
});
