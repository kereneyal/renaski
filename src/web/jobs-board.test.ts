import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_COLUMNS, boardColumns, boardHref, boardMoves, boardWhere, canMove, parseBoardFilters } from './jobs-board';

describe('jobs board: moves', () => {
  it('offers only the moves from where a card stands', () => {
    assert.deepEqual(boardMoves('NEW'), ['SAVED', 'DISMISSED']);
    assert.deepEqual(boardMoves('DISMISSED'), ['SAVED']);
    assert.equal(canMove('SAVED', 'DISMISSED'), true);
    assert.equal(canMove('SAVED', 'NEW'), false);
  });

  it('never records an application from the board, and never moves an applied job', () => {
    for (const from of BOARD_COLUMNS) assert.equal(canMove(from, 'APPLIED'), false, from);
    assert.deepEqual(boardMoves('APPLIED'), []);
  });
});

describe('jobs board: filters', () => {
  it('reads what is in shape and drops the rest', () => {
    assert.deepEqual(parseBoardFilters({ q: '  node ', fit: '70', dismissed: '1', tracked: 'yes' }), { q: 'node', minFit: 70, dismissed: true, tracked: false });
    assert.equal(parseBoardFilters({ fit: '0' }).minFit, null);
    assert.equal(parseBoardFilters({ fit: '101' }).minFit, null);
    assert.equal(parseBoardFilters({ fit: '-5' }).minFit, null);
    assert.equal(parseBoardFilters({ q: 'x'.repeat(300) }).q.length, 100);
  });

  it('shows Dismissed only when asked', () => {
    assert.deepEqual(boardColumns(parseBoardFilters({})), ['NEW', 'ALERTED', 'SAVED', 'APPLIED']);
    assert.equal(boardColumns(parseBoardFilters({ dismissed: '1' })).at(-1), 'DISMISSED');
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
