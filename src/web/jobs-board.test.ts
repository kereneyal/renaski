import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { APPLIED_COLUMNS, appliedColumnOf, boardColumns, boardHref, boardMoves, boardWhere, canMove, parseBoardFilters, stageForColumn, summaryStages } from './jobs-board';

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
    assert.deepEqual(boardColumns(parseBoardFilters({}), ['offer']), ['NEW', 'ALERTED', 'SAVED', 'APPLIED', 'OFFER']);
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
    assert.deepEqual(boardWhere('OFFER', parseBoardFilters({}), null, 0, work).AND.at(-1), { pipelineStage: { in: ['offer'] } });
  });
});

describe('jobs board: filters', () => {
  it('reads what is in shape and drops the rest', () => {
    assert.deepEqual(parseBoardFilters({ q: '  node ', fit: '70', dismissed: '1', tracked: 'yes' }), { q: 'node', minFit: 70, dismissed: true, tracked: false, ended: false });
    assert.equal(parseBoardFilters({ fit: '0' }).minFit, null);
    assert.equal(parseBoardFilters({ fit: '101' }).minFit, null);
    assert.equal(parseBoardFilters({ fit: '-5' }).minFit, null);
    assert.equal(parseBoardFilters({ q: 'x'.repeat(300) }).q.length, 100);
  });

  it('shows Dismissed only when asked', () => {
    assert.deepEqual(boardColumns(parseBoardFilters({})), ['NEW', 'ALERTED', 'SAVED', 'APPLIED', 'FINAL', 'OFFER']);
    assert.equal(boardColumns(parseBoardFilters({ dismissed: '1' })).at(-1), 'DISMISSED');
    assert.deepEqual(boardColumns(parseBoardFilters({ ended: '1' })).slice(-3), ['NO_RESPONSE', 'REJECTED', 'WITHDRAWN']);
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
    assert.deepEqual(where.AND[2], { scores: { some: { profileId: 5, fitScore: { gte: 70 } } } });
  });

  it('requires scored jobs when NEW has no active profile', () => {
    const where = boardWhere('NEW', parseBoardFilters({}), null);
    assert.equal(where.status, 'NEW');
    assert.deepEqual(where.AND[1], { NOT: { company: { atsType: 'IMPORT', atsToken: 'comp-sync' } } });
    assert.deepEqual(where.AND[2], { fitScore: { not: null } });
  });
});
