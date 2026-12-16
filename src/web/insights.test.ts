import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import {
  actionQueue,
  breakdown,
  BREAKDOWN_LIMIT,
  DEFAULT_MATCH_FLOOR,
  funnel,
  insightWindowStart,
  matchFloor,
  QUEUE_LIMIT,
  rate,
  reachOf,
  readInsightWindow,
  REVIEW_LIMIT,
  stageCounts,
  statusCounts,
  type InsightJob,
  type QueueCard,
} from './insights';
import type { TaskItem } from './today';

const NOW = new Date('2026-10-23T10:00:00Z');
const TODAY = '2026-10-23';
const WORK = ['screen', 'interviewing', 'assignment', 'references', 'offer'];
const FLOOR = 70;

function job(over: Partial<InsightJob> & { id: number }): InsightJob {
  return {
    title: `Role ${over.id}`,
    company: 'Acme',
    companyKey: 'acme',
    source: 'GREENHOUSE',
    status: 'NEW',
    pipelineStage: null,
    fitScore: null,
    fetchedAt: NOW,
    appliedAt: null,
    stagesReached: [],
    hasOffer: false,
    liveness: null,
    ...over,
  };
}

function task(over: Partial<TaskItem> & { id: number; dueOn: string }): TaskItem {
  return { title: `Task ${over.id}`, jobId: null, jobTitle: null, ...over };
}

function card(over: Partial<QueueCard> & { id: number; stage: string }): QueueCard {
  return { title: `Card ${over.id}`, company: 'Acme', line: null, ...over };
}

describe('readInsightWindow', () => {
  it('reads the offered windows and falls back to 30 days', () => {
    assert.equal(readInsightWindow('90'), 90);
    assert.equal(readInsightWindow('365'), 365);
    assert.equal(readInsightWindow('7'), 30);
    assert.equal(readInsightWindow('abc'), 30);
    assert.equal(readInsightWindow(undefined), 30);
  });

  it('measures back from now', () => {
    assert.equal(insightWindowStart(NOW, 30).toISOString(), '2026-09-23T10:00:00.000Z');
  });
});

describe('matchFloor', () => {
  it('is the lowest running floor, the default with none', () => {
    assert.equal(matchFloor([80, 65, 90]), 65);
    assert.equal(matchFloor([]), DEFAULT_MATCH_FLOOR);
  });
});

describe('rate', () => {
  it('is withheld under three rows and rounded otherwise', () => {
    assert.equal(rate(1, 2), null);
    assert.equal(rate(1, 3), 33);
    assert.equal(rate(0, 0), null);
  });
});

describe('reachOf', () => {
  it('reads an unscored posting as only found', () => {
    assert.deepEqual(reachOf(job({ id: 1 }), FLOOR, WORK), { scored: false, matched: false, applied: false, conversation: false, offer: false });
  });

  it('separates a score under the floor from a match', () => {
    assert.equal(reachOf(job({ id: 1, fitScore: 69 }), FLOOR, WORK).matched, false);
    assert.equal(reachOf(job({ id: 1, fitScore: 70 }), FLOOR, WORK).matched, true);
  });

  it('counts an application as a match even under the floor, and as scored even unscored', () => {
    const r = reachOf(job({ id: 1, status: 'APPLIED', fitScore: null }), FLOOR, WORK);
    assert.equal(r.scored, true);
    assert.equal(r.matched, true);
    assert.equal(r.applied, true);
  });

  it('keeps a conversation a job reached before it was rejected', () => {
    const r = reachOf(job({ id: 1, status: 'APPLIED', pipelineStage: 'rejected', stagesReached: ['applied', 'screen', 'rejected'] }), FLOOR, WORK);
    assert.equal(r.conversation, true);
    assert.equal(r.offer, false);
  });

  it('does not take a step before applying for a conversation', () => {
    const r = reachOf(job({ id: 1, pipelineStage: 'ready', stagesReached: ['reviewing', 'ready'], fitScore: 80 }), FLOOR, WORK);
    assert.equal(r.applied, false);
    assert.equal(r.conversation, false);
  });

  it('reads a recorded offer, or the Offer column, as an offer and everything before it', () => {
    assert.deepEqual(reachOf(job({ id: 1, hasOffer: true }), FLOOR, WORK), { scored: true, matched: true, applied: true, conversation: true, offer: true });
    assert.equal(reachOf(job({ id: 2, stagesReached: ['offer'] }), FLOOR, WORK).offer, true);
  });

  it('counts a renamed work column as a conversation', () => {
    assert.equal(reachOf(job({ id: 1, stagesReached: ['tech-call'] }), FLOOR, ['tech-call']).conversation, true);
  });
});

describe('funnel', () => {
  it('counts each step as the postings that got at least that far, with the share of the step before', () => {
    const jobs = [
      job({ id: 1 }),
      job({ id: 2, fitScore: 40 }),
      job({ id: 3, fitScore: 75 }),
      job({ id: 4, fitScore: 90 }),
      job({ id: 5, fitScore: 85, status: 'APPLIED' }),
      job({ id: 6, fitScore: 80, status: 'APPLIED', stagesReached: ['applied', 'interviewing'] }),
    ];
    const rows = funnel(jobs, 4, FLOOR, WORK);
    assert.deepEqual(
      rows.map((r) => [r.step, r.count, r.fromPrevious]),
      [
        ['found', 10, null],
        ['scored', 5, 50],
        ['matched', 4, 80],
        ['applied', 2, 50],
        // Under three applications nothing is said about the rate.
        ['conversation', 1, null],
        ['offer', 0, null],
      ],
    );
  });

  it('never grows from one step to the next', () => {
    const jobs = [job({ id: 1, hasOffer: true }), job({ id: 2, status: 'APPLIED' }), job({ id: 3, fitScore: 99 })];
    const counts = funnel(jobs, 0, FLOOR, WORK).map((r) => r.count);
    for (let i = 1; i < counts.length; i++) assert.ok(counts[i]! <= counts[i - 1]!, `${counts}`);
  });
});

describe('breakdown', () => {
  const bySource = (j: InsightJob) => ({ key: j.source, label: j.source });

  it('tallies each group and orders the ones that led somewhere first', () => {
    const jobs = [
      job({ id: 1, source: 'REMOTEOK', fitScore: 50 }),
      job({ id: 2, source: 'REMOTEOK', fitScore: 60 }),
      job({ id: 3, source: 'REMOTEOK', fitScore: 90 }),
      job({ id: 4, source: 'GREENHOUSE', fitScore: 80, status: 'APPLIED', stagesReached: ['screen'] }),
    ];
    const b = breakdown(jobs, bySource, FLOOR, WORK);
    assert.deepEqual(
      b.rows.map((r) => r.key),
      ['GREENHOUSE', 'REMOTEOK'],
    );
    const remote = b.rows[1]!;
    assert.equal(remote.found, 3);
    assert.equal(remote.matched, 1);
    assert.equal(remote.avgFit, 67);
    assert.equal(remote.matchRate, 33);
    assert.equal(remote.responseRate, null);
    assert.equal(b.rows[0]!.conversation, 1);
  });

  it('adds forgotten postings to found and nothing else', () => {
    const b = breakdown([job({ id: 1, source: 'REMOTEOK', fitScore: 80 })], bySource, FLOOR, WORK, [
      { key: 'REMOTEOK', label: 'REMOTEOK' },
      { key: 'DOU', label: 'DOU' },
    ]);
    const remote = b.rows.find((r) => r.key === 'REMOTEOK')!;
    const dou = b.rows.find((r) => r.key === 'DOU')!;
    assert.equal(remote.found, 2);
    assert.equal(remote.matched, 1);
    assert.equal(dou.found, 1);
    assert.equal(dou.avgFit, null);
  });

  it('lists at most the limit and counts the rest', () => {
    const jobs = Array.from({ length: BREAKDOWN_LIMIT + 4 }, (_, i) => job({ id: i + 1, companyKey: `c${i}`, company: `C${i}` }));
    const b = breakdown(jobs, (j) => ({ key: j.companyKey, label: j.company }), FLOOR, WORK);
    assert.equal(b.rows.length, BREAKDOWN_LIMIT);
    assert.equal(b.more, 4);
  });
});

describe('statusCounts and stageCounts', () => {
  it('counts statuses in the given order, leaving out empty ones', () => {
    const jobs = [job({ id: 1 }), job({ id: 2 }), job({ id: 3, status: 'APPLIED' }), job({ id: 4, status: 'DISMISSED' })];
    assert.deepEqual(statusCounts(jobs, ['NEW', 'ALERTED', 'APPLIED', 'DISMISSED']), [
      { status: 'NEW', count: 2, share: 50 },
      { status: 'APPLIED', count: 1, share: 25 },
      { status: 'DISMISSED', count: 1, share: 25 },
    ]);
  });

  it('orders stages as the board does, a stray one last', () => {
    const jobs = [job({ id: 1, pipelineStage: 'screen' }), job({ id: 2, pipelineStage: 'old-col' }), job({ id: 3, pipelineStage: 'applied' }), job({ id: 4 })];
    assert.deepEqual(stageCounts(jobs, ['applied', 'screen']), [
      { stage: 'applied', count: 1 },
      { stage: 'screen', count: 1 },
      { stage: 'old-col', count: 1 },
    ]);
  });
});

describe('actionQueue', () => {
  const base = { today: TODAY, now: NOW, floor: FLOOR, tasks: [] as TaskItem[], cards: [] as QueueCard[], candidates: [] as InsightJob[] };

  it('is empty when nothing waits', () => {
    assert.deepEqual(actionQueue(base), { items: [], more: 0 });
  });

  it('ranks late tasks, then today, ready cards, new matches and stalled cards', () => {
    const q = actionQueue({
      ...base,
      tasks: [task({ id: 1, dueOn: '2026-10-25' }), task({ id: 2, dueOn: TODAY }), task({ id: 3, dueOn: '2026-10-20' })],
      cards: [
        card({ id: 10, stage: 'screen', line: { text: '20d in Screen', stale: true, since: new Date('2026-10-03') } }),
        card({ id: 11, stage: 'ready' }),
        card({ id: 12, stage: 'interviewing', line: { text: '2d', stale: false, since: NOW } }),
      ],
      candidates: [job({ id: 20, fitScore: 88 })],
    });
    assert.deepEqual(
      q.items.map((i) => [i.kind, i.taskId ?? i.jobId]),
      [
        ['overdue', 3],
        ['due-today', 2],
        ['ready', 11],
        ['review', 20],
        ['stalled', 10],
      ],
    );
  });

  it('offers only strong, recent, open, untouched matches, best first, and only a few', () => {
    const old = new Date(NOW.getTime() - 20 * 24 * 60 * 60 * 1000);
    const candidates = [
      job({ id: 1, fitScore: 69 }),
      job({ id: 2, fitScore: 95, fetchedAt: old }),
      job({ id: 3, fitScore: 95, liveness: 'expired' }),
      job({ id: 4, fitScore: 95, status: 'SAVED' }),
      job({ id: 5, fitScore: 95, pipelineStage: 'reviewing' }),
      ...Array.from({ length: REVIEW_LIMIT + 2 }, (_, i) => job({ id: 100 + i, fitScore: 71 + i, status: i % 2 ? 'ALERTED' : 'NEW' })),
    ];
    const q = actionQueue({ ...base, candidates });
    assert.equal(q.items.length, REVIEW_LIMIT);
    assert.deepEqual(
      q.items.map((i) => i.jobId),
      [106, 105, 104, 103, 102],
    );
  });

  it('lists a job once, under its first reason', () => {
    const q = actionQueue({
      ...base,
      tasks: [task({ id: 1, dueOn: TODAY, jobId: 7 })],
      cards: [card({ id: 7, stage: 'ready' }), card({ id: 8, stage: 'ready' })],
      candidates: [job({ id: 8, fitScore: 90 })],
    });
    assert.deepEqual(
      q.items.map((i) => [i.kind, i.jobId]),
      [
        ['due-today', 7],
        ['ready', 8],
      ],
    );
  });

  it('puts the longest-quiet card first among stalled ones', () => {
    const q = actionQueue({
      ...base,
      cards: [
        card({ id: 1, stage: 'screen', line: { text: 'a', stale: true, since: new Date('2026-10-10') } }),
        card({ id: 2, stage: 'screen', line: { text: 'b', stale: true, since: new Date('2026-09-01') } }),
      ],
    });
    assert.deepEqual(
      q.items.map((i) => i.jobId),
      [2, 1],
    );
  });

  it('caps the list and counts what is left', () => {
    const tasks = Array.from({ length: QUEUE_LIMIT + 3 }, (_, i) => task({ id: i + 1, dueOn: '2026-10-01' }));
    const q = actionQueue({ ...base, tasks });
    assert.equal(q.items.length, QUEUE_LIMIT);
    assert.equal(q.more, 3);
  });
});
