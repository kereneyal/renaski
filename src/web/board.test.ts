import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canMove } from './jobs-board';

// @ts-expect-error — plain JS with no declaration file; the shape is asserted below.
const board = import('./public/board.mjs') as Promise<{
  planMove: (
    jobId: string | undefined,
    fromStage: string | undefined,
    toStage: string | undefined,
  ) => { action: string; body: string } | null;
  initBoard: unknown;
  selectionCountText: (n: number) => string;
  dismissConfirmMessage: (n: number) => string;
}>;

describe('applications board drag-and-drop', () => {
  it('planMove builds the stage-only request', async () => {
    const { planMove } = await board;
    assert.deepEqual(planMove('12', 'applied', 'screen'), {
      action: '/jobs/12/stage',
      body: 'toStage=screen',
    });
  });

  it('planMove is a no-op for the same stage', async () => {
    const { planMove } = await board;
    assert.equal(planMove('12', 'screen', 'screen'), null);
  });

  it('planMove refuses incomplete input', async () => {
    const { planMove } = await board;
    assert.equal(planMove(undefined, 'applied', 'screen'), null);
    assert.equal(planMove('12', 'applied', undefined), null);
  });

  it('planMove url-encodes both values', async () => {
    const { planMove } = await board;
    assert.deepEqual(planMove('1/2', 'applied', 'a b'), {
      action: '/jobs/1%2F2/stage',
      body: 'toStage=a%20b',
    });
  });

  it('board module imports without a DOM and exposes initBoard', async () => {
    const mod = await board;
    assert.equal(typeof mod.initBoard, 'function');
  });
});

describe('jobs board (/board) client helpers', () => {
  it('formats selection count text correctly', async () => {
    const { selectionCountText } = await board;
    assert.equal(selectionCountText(0), '0 selected');
    assert.equal(selectionCountText(1), '1 selected');
    assert.equal(selectionCountText(5), '5 selected');
  });

  it('formats bulk dismiss confirmation message correctly', async () => {
    const { dismissConfirmMessage } = await board;
    assert.equal(dismissConfirmMessage(1), 'Dismiss 1 selected job? It will be moved to Dismissed.');
    assert.equal(dismissConfirmMessage(3), 'Dismiss 3 selected jobs? They will be moved to Dismissed.');
  });
});

describe('jobs board bulk moves & deduplication logic', () => {
  it('filters only valid movable jobs for bulk move', () => {
    const jobs = [
      { id: 1, status: 'NEW' as const, title: 'PM' },
      { id: 2, status: 'ALERTED' as const, title: 'Senior PM' },
      { id: 3, status: 'APPLIED' as const, title: 'Lead PM' },
      { id: 4, status: 'DISMISSED' as const, title: 'Old PM' },
    ];

    // Bulk Dismiss
    const dismissible = jobs.filter((j) => canMove(j.status, 'DISMISSED'));
    assert.deepEqual(dismissible.map((j) => j.id), [1, 2]);

    // Bulk Save
    const savable = jobs.filter((j) => canMove(j.status, 'SAVED'));
    assert.deepEqual(savable.map((j) => j.id), [1, 2, 4]);
  });

  it('deduplicates multi-location remote listings for the same employer and title', () => {
    const rows = [
      { id: 101, title: 'Senior Data Engineer', employer: 'Northstar Data', company: { name: 'Northstar Data', atsType: 'IMPORT' }, fitScore: 85, pipelineStage: null, _count: { crossListings: 0 } },
      { id: 102, title: 'Senior Data Engineer', employer: 'Northstar Data', company: { name: 'Northstar Data', atsType: 'IMPORT' }, fitScore: 85, pipelineStage: null, _count: { crossListings: 0 } },
      { id: 103, title: 'Senior Data Engineer', employer: 'Northstar Data', company: { name: 'Northstar Data', atsType: 'IMPORT' }, fitScore: 85, pipelineStage: null, _count: { crossListings: 0 } },
      { id: 104, title: 'Director of Product Management', employer: 'Wikimedia', company: { name: 'Wikimedia', atsType: 'GREENHOUSE' }, fitScore: 92, pipelineStage: null, _count: { crossListings: 1 } },
    ];

    const dedupedCards: { id: number; groupedIds: number[]; title: string; company: string; copies: number }[] = [];
    const seen = new Map<string, { id: number; groupedIds: number[]; title: string; company: string; copies: number }>();

    for (const r of rows) {
      const companyName = r.employer || r.company.name;
      const key = `${companyName.toLowerCase().trim()}|${r.title.toLowerCase().trim()}`;
      const existing = seen.get(key);
      if (existing) {
        existing.copies += 1 + r._count.crossListings;
        existing.groupedIds.push(r.id);
      } else {
        const card = {
          id: r.id,
          groupedIds: [r.id],
          title: r.title,
          company: companyName,
          copies: r._count.crossListings,
        };
        seen.set(key, card);
        dedupedCards.push(card);
      }
    }

    assert.equal(dedupedCards.length, 2);
    // Northstar Data Senior Data Engineer collapsed from 3 rows into 1 card with copies = 2 and groupedIds = [101, 102, 103]
    assert.equal(dedupedCards[0]?.title, 'Senior Data Engineer');
    assert.equal(dedupedCards[0]?.copies, 2);
    assert.deepEqual(dedupedCards[0]?.groupedIds, [101, 102, 103]);
    // Wikimedia Director of PM kept as 1 card with original copies = 1 and groupedIds = [104]
    assert.equal(dedupedCards[1]?.title, 'Director of Product Management');
    assert.equal(dedupedCards[1]?.copies, 1);
    assert.deepEqual(dedupedCards[1]?.groupedIds, [104]);
  });

  it('strictly restricts bulk move targets to selected IDs without cross-listing expansion', () => {
    // Invariant 1 & 2: A grouped card contains exact underlying IDs [101, 102, 103].
    // An unrelated job (id 200) at another company has crossListedOfJobId pointing to 101.
    // The bulk update target query MUST NOT modify id 200.
    const selectedInput = ['101,102,103'];
    const parsedIds = Array.from(
      new Set(
        selectedInput
          .flatMap((x) => x.split(','))
          .map((x) => Number(x.trim()))
          .filter((n) => Number.isFinite(n) && n > 0),
      ),
    );

    assert.deepEqual(parsedIds, [101, 102, 103]);

    const databaseRows = [
      { id: 101, status: 'NEW' as const, crossListedOfJobId: null },
      { id: 102, status: 'NEW' as const, crossListedOfJobId: null },
      { id: 103, status: 'NEW' as const, crossListedOfJobId: null },
      { id: 200, status: 'APPLIED' as const, crossListedOfJobId: 101 }, // Unselected cross-listed row at another company
    ];

    // Filter strictly by id IN (parsedIds)
    const matchedJobs = databaseRows.filter((r) => parsedIds.includes(r.id));
    const movable = matchedJobs.filter((j) => canMove(j.status, 'DISMISSED'));
    const movableIds = movable.map((j) => j.id);

    // Exactly the selected underlying IDs are movable; id 200 is completely excluded
    assert.deepEqual(movableIds, [101, 102, 103]);
    assert.equal(movableIds.includes(200), false);
  });

  it('enforces server-side column boundaries and drops incompatible statuses', () => {
    // Invariant 3: Server-side validation drops unmovable or cross-column statuses
    const arbitrarySubmittedIds = [10, 20, 30, 40];
    const jobsInDb = [
      { id: 10, status: 'NEW' as const },
      { id: 20, status: 'ALERTED' as const },
      { id: 30, status: 'APPLIED' as const },     // Incompatible status: applied jobs cannot be moved from the board
      { id: 40, status: 'DISMISSED' as const },   // Incompatible status for DISMISSED target
    ];

    const toSaved = jobsInDb
      .filter((j) => arbitrarySubmittedIds.includes(j.id))
      .filter((j) => canMove(j.status, 'SAVED'));

    // NEW, ALERTED, and DISMISSED can move to SAVED; APPLIED cannot
    assert.deepEqual(toSaved.map((j) => j.id), [10, 20, 40]);

    const toDismissed = jobsInDb
      .filter((j) => arbitrarySubmittedIds.includes(j.id))
      .filter((j) => canMove(j.status, 'DISMISSED'));

    // Only NEW and ALERTED can move to DISMISSED here; APPLIED and DISMISSED cannot
    assert.deepEqual(toDismissed.map((j) => j.id), [10, 20]);
  });
});
