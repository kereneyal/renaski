import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildDailyReview, needsDecision, REVIEW_LIMIT, reviewWindow, type ReviewCandidate, type ReviewRun } from './daily-review';

const d = (iso: string) => new Date(iso);

function run(id: number, status: string, finishedAt: string | null, jobsFetched = 100): ReviewRun {
  return { id, status, finishedAt: finishedAt ? d(finishedAt) : null, jobsFetched };
}

let nextId = 1;
type CandOver = Partial<Omit<ReviewCandidate, 'listing'>> & { at?: string; listing?: Partial<ReviewCandidate['listing']> };
function cand(over: CandOver = {}): ReviewCandidate {
  const { at, listing, ...rest } = over;
  return {
    id: nextId++,
    state: 'NEW',
    fitScore: 70,
    fitBand: 'good',
    firstMatchedAt: d(at ?? '2026-12-23T08:30:00Z'),
    listing: { lifecycle: 'active', candidateDupOfId: null, savedJob: null, ...listing },
    ...rest,
  };
}

describe('reviewWindow', () => {
  it('is null before any scan finished', () => {
    assert.equal(reviewWindow([]), null);
    assert.equal(reviewWindow([run(1, 'RUNNING', null), run(2, 'FAILED', '2026-12-22T08:00:00Z')]), null);
  });

  it('runs from the previous finished scan to the latest one, skipping failed and running ones', () => {
    const w = reviewWindow([
      run(4, 'RUNNING', null),
      run(3, 'FAILED', '2026-12-23T10:00:00Z'),
      run(2, 'PARTIAL', '2026-12-23T09:00:00Z', 240),
      run(1, 'OK', '2026-12-22T09:00:00Z'),
    ]);
    assert.ok(w);
    assert.equal(w.run.id, 2);
    assert.equal(w.run.jobsFetched, 240);
    assert.deepEqual(w.from, d('2026-12-22T09:00:00Z'));
    assert.deepEqual(w.to, d('2026-12-23T09:00:00Z'));
  });

  it('has no start when only one scan finished', () => {
    const w = reviewWindow([run(1, 'OK', '2026-12-23T09:00:00Z')]);
    assert.equal(w?.from, null);
  });
});

describe('buildDailyReview', () => {
  const window = reviewWindow([run(2, 'OK', '2026-12-23T09:00:00Z', 312), run(1, 'OK', '2026-12-22T09:00:00Z')])!;

  it('counts only results first matched in the window', () => {
    const results = [
      cand({ at: '2026-12-22T08:00:00Z' }), // before the window
      cand({ at: '2026-12-22T09:00:00Z' }), // on the previous scan's end: not new
      cand({ at: '2026-12-23T08:00:00Z', fitBand: 'strong', fitScore: 91 }),
      cand({ at: '2026-12-23T09:00:00Z', fitBand: 'partial', fitScore: 55 }), // on the end: in
      cand({ at: '2026-12-23T09:30:00Z' }), // after the scan: next time
    ];
    const review = buildDailyReview(window, results);
    assert.equal(review.scanned, 312);
    assert.equal(review.found, 2);
    assert.equal(review.strong, 1);
    assert.equal(review.possible, 1);
    assert.equal(review.other, 0);
    assert.deepEqual(review.finishedAt, d('2026-12-23T09:00:00Z'));
  });

  it('splits the found results into strong, possible and the rest', () => {
    const results = [
      cand({ fitBand: 'strong' }),
      cand({ fitBand: 'strong' }),
      cand({ fitBand: 'good' }),
      cand({ fitBand: 'partial' }),
      cand({ fitBand: 'weak' }),
      cand({ fitBand: 'insufficient_evidence' }),
      cand({ fitBand: null, fitScore: null }),
    ];
    const review = buildDailyReview(window, results);
    assert.deepEqual([review.found, review.strong, review.possible, review.other], [7, 2, 2, 3]);
  });

  it('lists best fit first, unscored last, ties by newest match', () => {
    const a = cand({ fitScore: 60, at: '2026-12-23T07:00:00Z' });
    const b = cand({ fitScore: 88 });
    const c = cand({ fitScore: null, fitBand: null });
    const e = cand({ fitScore: 60, at: '2026-12-23T08:00:00Z' });
    const review = buildDailyReview(window, [a, b, c, e]);
    assert.deepEqual(review.cards.map((x) => x.id), [b.id, e.id, a.id, c.id]);
  });

  it('leaves out decided, duplicate, stale and applied results but still counts them as found', () => {
    const keep = cand();
    const results = [
      keep,
      cand({ state: 'SEEN' }),
      cand({ state: 'SAVED' }),
      cand({ state: 'DISMISSED' }),
      cand({ listing: { candidateDupOfId: 9 } }),
      cand({ listing: { lifecycle: 'stale' } }),
      cand({ listing: { savedJob: { status: 'APPLIED' } } }),
    ];
    const review = buildDailyReview(window, results);
    assert.deepEqual(review.cards.map((x) => x.id), [keep.id]);
    assert.equal(review.waiting, 1);
    assert.equal(review.found, 7);
  });

  it('a NEW result whose job is only saved still waits', () => {
    assert.equal(needsDecision(cand({ listing: { savedJob: { status: 'SAVED' } } })), true);
  });

  it('shows at most the limit and counts the rest as waiting', () => {
    const results = Array.from({ length: REVIEW_LIMIT + 4 }, (_, i) => cand({ fitScore: i }));
    const review = buildDailyReview(window, results);
    assert.equal(review.cards.length, REVIEW_LIMIT);
    assert.equal(review.waiting, REVIEW_LIMIT + 4);
    assert.equal(review.cards[0]!.fitScore, REVIEW_LIMIT + 3);
  });

  it('is empty, not broken, when nothing was found', () => {
    const review = buildDailyReview(window, []);
    assert.deepEqual([review.cards.length, review.found, review.waiting], [0, 0, 0]);
  });
});
