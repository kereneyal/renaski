import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { buildDigest, DIGEST_MATCH_LIMIT, readWindow, windowStart, type DigestPosting } from './digest';

const TODAY = '2026-10-23';
const NOW = new Date('2026-10-23T10:00:00Z');

function posting(over: Partial<DigestPosting> & { id: number }): DigestPosting {
  return {
    title: `Role ${over.id}`,
    company: 'Acme',
    companyId: 1,
    location: 'Remote',
    fitScore: 70,
    fetchedAt: NOW,
    ...over,
  };
}

describe('readWindow', () => {
  it('reads a week only from "7", a day otherwise', () => {
    assert.equal(readWindow('7'), 7);
    assert.equal(readWindow('1'), 1);
    assert.equal(readWindow('30'), 1);
    assert.equal(readWindow(undefined), 1);
  });

  it('measures the window back from now', () => {
    assert.equal(windowStart(NOW, 1).toISOString(), '2026-10-22T10:00:00.000Z');
    assert.equal(windowStart(NOW, 7).toISOString(), '2026-10-16T10:00:00.000Z');
  });
});

describe('buildDigest', () => {
  it('is empty when nothing arrived, nothing is due and nothing is watched', () => {
    const d = buildDigest({ today: TODAY, postings: [], tasks: [], watched: [] });
    assert.equal(d.isEmpty, true);
    assert.equal(d.matchCount, 0);
  });

  it('lists scored postings best fit first, and counts the unscored apart', () => {
    const d = buildDigest({
      today: TODAY,
      postings: [posting({ id: 1, fitScore: 60 }), posting({ id: 2, fitScore: 88 }), posting({ id: 3, fitScore: null })],
      tasks: [],
      watched: [],
    });
    assert.deepEqual(
      d.matches.map((m) => m.id),
      [2, 1],
    );
    assert.equal(d.matchCount, 2);
    assert.equal(d.unscored, 1);
    assert.equal(d.isEmpty, false);
  });

  it('caps the list and still counts every match', () => {
    const many = Array.from({ length: DIGEST_MATCH_LIMIT + 3 }, (_, i) => posting({ id: i + 1, fitScore: i }));
    const d = buildDigest({ today: TODAY, postings: many, tasks: [], watched: [] });
    assert.equal(d.matches.length, DIGEST_MATCH_LIMIT);
    assert.equal(d.matchCount, DIGEST_MATCH_LIMIT + 3);
  });

  it('sorts follow-ups into overdue, today and coming up, and skips later ones', () => {
    const d = buildDigest({
      today: TODAY,
      postings: [],
      tasks: [
        { id: 1, title: 'late', dueOn: '2026-10-20', jobId: null, jobTitle: null },
        { id: 2, title: 'now', dueOn: TODAY, jobId: null, jobTitle: null },
        { id: 3, title: 'soon', dueOn: '2026-10-25', jobId: null, jobTitle: null },
        { id: 4, title: 'far', dueOn: '2026-12-01', jobId: null, jobTitle: null },
      ],
      watched: [],
    });
    assert.deepEqual(d.overdue.map((t) => t.id), [1]);
    assert.deepEqual(d.dueToday.map((t) => t.id), [2]);
    assert.deepEqual(d.upcoming.map((t) => t.id), [3]);
    assert.equal(d.isEmpty, false);
  });

  it('names only the watched companies that posted, most postings first', () => {
    const d = buildDigest({
      today: TODAY,
      postings: [posting({ id: 1, companyId: 5 }), posting({ id: 2, companyId: 6 }), posting({ id: 3, companyId: 6 })],
      tasks: [],
      watched: [
        { id: 5, name: 'Zeta' },
        { id: 6, name: 'Beta' },
        { id: 7, name: 'Quiet' },
      ],
    });
    assert.deepEqual(d.companies, [
      { id: 6, name: 'Beta', newCount: 2 },
      { id: 5, name: 'Zeta', newCount: 1 },
    ]);
  });
});
