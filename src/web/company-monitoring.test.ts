import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BULK_ACTIONS,
  BULK_MAX,
  HISTORY_TICKS,
  NEVER_CHECKED_GRACE_MS,
  activeFilterCount,
  companyKeyOf,
  companyLinks,
  planBulk,
  readBulkIds,
  reliabilityOf,
  RELIABILITY_MIN_READS,
  SINCE_MAX_DAYS,
  shortHistory,
  sinceVisit,
  sinceWindow,
  trendOf,
  type BulkCandidate,
  kindOf,
  monitorHref,
  monitorRow,
  needsAttention,
  overviewNumbers,
  parseSourcesQuery,
  parseView,
  parseWatchedQuery,
  recentActivity,
  sourceRows,
  sourcesHref,
  watchedHref,
  watchedRows,
  type MonitorSource,
} from './company-monitoring';

const NOW = new Date('2026-11-06T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

function src(over: Partial<MonitorSource> = {}): MonitorSource {
  return {
    id: 1,
    name: 'Acme',
    atsType: 'GREENHOUSE',
    atsToken: 'acme',
    active: true,
    watched: false,
    careerUrl: null,
    familyPaused: false,
    createdAt: ago(60 * DAY),
    lastFetchedAt: ago(DAY / 24),
    lastOkAt: ago(DAY / 24),
    lastFetchStatus: 'ok',
    consecutiveFailures: 0,
    checkEvery: 'hour',
    alertPolicy: 'matches',
    nextCheckAt: null,
    changePending: false,
    pendingContentChangedAt: null,
    lastContentAlertAt: null,
    pastedAt: null,
    newJobs: 0,
    newSinceVisit: 0,
    jobsWeekBefore: 0,
    jobsTotal: 10,
    ...over,
  };
}

const row = (over: Partial<MonitorSource> = {}) => monitorRow(src(over), NOW);

describe('a row says three things apart: whether it is read, how it answered, what it brought', () => {
  it('a healthy board that is read and brought nothing', () => {
    const r = row();
    assert.equal(r.monitoring, 'on');
    assert.equal(r.health, 'healthy');
    assert.equal(r.activity, 'none');
    assert.equal(r.attention, null);
    assert.equal(r.action, 'none');
  });

  it('three failures in a row is broken, needs a look, and suggests the re-probe the source hub names', () => {
    const r = row({ lastFetchStatus: 'server', consecutiveFailures: 3 });
    assert.equal(r.health, 'broken');
    assert.equal(r.attention, 'failing');
    assert.equal(r.action, 'reprobe');
  });

  it('one failure from a busy vendor is degraded but passes by itself', () => {
    const r = row({ lastFetchStatus: 'rate_limit', consecutiveFailures: 1 });
    assert.equal(r.health, 'degraded');
    assert.equal(r.attention, null);
  });

  it('one dead address is degraded and asks for a look at once', () => {
    const r = row({ lastFetchStatus: 'slug_gone', consecutiveFailures: 1 });
    assert.equal(r.health, 'degraded');
    assert.equal(r.attention, 'erroring');
  });

  it('a board that answers and brought no posting in two weeks is degraded and re-probed', () => {
    const r = row({ lastFetchStatus: 'empty', lastOkAt: ago(20 * DAY) });
    assert.equal(r.health, 'degraded');
    assert.equal(r.attention, 'silent');
    assert.equal(r.action, 'reprobe');
  });

  it('a source switched off keeps saying how it last answered, and suggests turning it on', () => {
    const r = row({ active: false, lastFetchStatus: 'server', consecutiveFailures: 5 });
    assert.equal(r.monitoring, 'paused');
    assert.equal(r.health, 'broken');
    assert.equal(r.attention, null, 'a source switched off is silent by instruction');
    assert.equal(r.action, 'enable');
  });

  it('a source switched off is never called silent: quiet by instruction is no fault', () => {
    assert.equal(row({ active: false, lastFetchStatus: 'empty', lastOkAt: ago(30 * DAY) }).health, 'healthy');
    assert.equal(row({ familyPaused: true, lastFetchStatus: 'ok', lastOkAt: ago(30 * DAY) }).health, 'healthy');
  });

  it('while fetching is paused, a source nobody has read yet is no problem', () => {
    const s = src({ lastFetchStatus: null, lastFetchedAt: null, createdAt: ago(NEVER_CHECKED_GRACE_MS * 2) });
    assert.equal(monitorRow(s, NOW, { fetchingPaused: true }).attention, null);
    assert.equal(monitorRow(s, NOW).attention, 'never');
  });

  it('a family switched off in Settings is paused and points there', () => {
    const r = row({ familyPaused: true });
    assert.equal(r.monitoring, 'paused');
    assert.equal(r.action, 'family');
  });

  it('never checked: waits through the grace period, then needs a look', () => {
    const fresh = row({ lastFetchStatus: null, lastFetchedAt: null, createdAt: ago(NEVER_CHECKED_GRACE_MS / 2) });
    assert.equal(fresh.health, 'notChecked');
    assert.equal(fresh.attention, null);
    const stuck = row({ lastFetchStatus: null, lastFetchedAt: null, createdAt: ago(NEVER_CHECKED_GRACE_MS * 2) });
    assert.equal(stuck.attention, 'never');
    assert.equal(stuck.action, 'review');
  });

  it('a page drawn in the browser is manual, never checked, and asks to be pasted when stale', () => {
    const page = row({ atsType: 'BROWSER_PAGE', watched: true, active: false, lastFetchStatus: null, pastedAt: null });
    assert.equal(page.monitoring, 'manual');
    assert.equal(page.health, 'notChecked');
    assert.equal(page.attention, 'paste');
    assert.equal(page.action, 'paste');
    assert.equal(row({ atsType: 'BROWSER_PAGE', watched: true, pastedAt: ago(DAY) }).attention, null);
    assert.equal(row({ atsType: 'BROWSER_PAGE', watched: true, pastedAt: ago(8 * DAY) }).attention, 'paste');
  });

  it('a failing folder sends the person to its files, a misfit one to its mapping', () => {
    assert.equal(row({ atsType: 'FOLDER', lastFetchStatus: 'slug_gone', consecutiveFailures: 3 }).action, 'files');
    assert.equal(row({ atsType: 'FOLDER', lastFetchStatus: 'bad_payload', consecutiveFailures: 3 }).action, 'mapping');
  });

  it('a keyed source refused for its key points at the key', () => {
    assert.equal(row({ atsType: 'ADZUNA', lastFetchStatus: 'auth', consecutiveFailures: 3 }).action, 'keys');
  });

  it('new postings are activity, and the action is to look at them', () => {
    const r = row({ newJobs: 4 });
    assert.equal(r.activity, 'newJobs');
    assert.equal(r.action, 'viewJobs');
  });

  it('a change watch whose page moved is activity of its own', () => {
    assert.equal(row({ atsType: 'CAREER_PAGE', changePending: true }).activity, 'pageChanged');
    assert.equal(row({ atsType: 'CAREER_PAGE', lastContentAlertAt: ago(2 * DAY) }).activity, 'pageChanged');
    assert.equal(row({ atsType: 'CAREER_PAGE', lastContentAlertAt: ago(9 * DAY) }).activity, 'none');
  });

  it('reads the kind a person would name', () => {
    assert.equal(kindOf('LEVER'), 'board');
    assert.equal(kindOf('REMOTEOK'), 'aggregator');
    assert.equal(kindOf('FEED'), 'feed');
    assert.equal(kindOf('CAREER_PAGE'), 'feed');
    assert.equal(kindOf('FOLDER'), 'folder');
  });
});

describe('the Overview', () => {
  const rows = [
    row({ id: 1, name: 'Balance', atsType: 'BROWSER_PAGE', watched: true, lastFetchStatus: null }),
    row({ id: 2, name: 'Acme', watched: true, newJobs: 4 }),
    row({ id: 3, name: 'Broken Co', lastFetchStatus: 'server', consecutiveFailures: 3 }),
    row({ id: 4, name: 'Feed', atsType: 'REMOTEOK', newJobs: 12 }),
    row({ id: 5, name: 'Off', active: false }),
  ];

  it('counts what is new, who is active, what needs a look and how many read sources are healthy', () => {
    assert.deepEqual(overviewNumbers(rows), { newJobs: 16, watchedWithActivity: 1, attention: 2, healthy: 2, monitored: 3 });
  });

  it('lists what needs attention, failures before pastes', () => {
    assert.deepEqual(needsAttention(rows).map((r) => r.name), ['Broken Co', 'Balance']);
  });

  it('lists recent activity, most new postings first', () => {
    assert.deepEqual(recentActivity(rows).map((r) => r.name), ['Feed', 'Acme']);
  });
});

describe('the lists', () => {
  const rows = [
    row({ id: 1, name: 'Zeta', watched: true }),
    row({ id: 2, name: 'alpha', watched: true, newJobs: 2 }),
    row({ id: 3, name: 'Mid', watched: true, lastFetchStatus: 'server', consecutiveFailures: 4 }),
    row({ id: 4, name: 'Board', watched: false, atsToken: 'boardtoken' }),
    row({ id: 5, name: 'Paste', atsType: 'BROWSER_PAGE', watched: true, pastedAt: ago(DAY) }),
    row({ id: 6, name: 'Off', watched: true, active: false }),
  ];
  const get = (q: Record<string, string>) => (k: string) => q[k];

  it('Watched holds the companies chosen by hand, a pasted page included, problems first by default', () => {
    assert.deepEqual(watchedRows(rows, parseWatchedQuery(get({}))).map((r) => r.id), [3, 2, 6, 5, 1]);
  });

  it('filters and sorts Watched', () => {
    assert.deepEqual(watchedRows(rows, parseWatchedQuery(get({ filter: 'new' }))).map((r) => r.id), [2]);
    assert.deepEqual(watchedRows(rows, parseWatchedQuery(get({ filter: 'manual' }))).map((r) => r.id), [5]);
    assert.deepEqual(watchedRows(rows, parseWatchedQuery(get({ filter: 'paused' }))).map((r) => r.id), [6]);
    assert.deepEqual(watchedRows(rows, parseWatchedQuery(get({ sort: 'name' }))).map((r) => r.name), ['alpha', 'Mid', 'Off', 'Paste', 'Zeta']);
    assert.deepEqual(watchedRows(rows, parseWatchedQuery(get({ q: 'ZE' }))).map((r) => r.id), [1]);
  });

  it('Sources leaves the pasted page out and searches the board token too', () => {
    const all = sourceRows(rows, parseSourcesQuery(get({})));
    assert.ok(!all.some((r) => r.id === 5));
    assert.deepEqual(sourceRows(rows, parseSourcesQuery(get({ q: 'boardtok' }))).map((r) => r.id), [4]);
    assert.deepEqual(sourceRows(rows, parseSourcesQuery(get({ health: 'broken' }))).map((r) => r.id), [3]);
    assert.deepEqual(sourceRows(rows, parseSourcesQuery(get({ state: 'paused' }))).map((r) => r.id), [6]);
  });

  it('an unknown value is no filter, and a long search is cut', () => {
    const q = parseSourcesQuery(get({ health: 'bogus', sort: 'nope', q: 'x'.repeat(500) }));
    assert.equal(q.health, null);
    assert.equal(q.sort, 'issues');
    assert.equal(q.q.length, 100);
    assert.equal(parseView('nope'), 'overview');
    assert.equal(parseView('sources'), 'sources');
  });

  it('counts the filters in force', () => {
    assert.equal(activeFilterCount(parseWatchedQuery(get({}))), 0);
    assert.equal(activeFilterCount(parseSourcesQuery(get({ health: 'broken', kind: 'board', q: 'a' }))), 3);
  });
});

describe('addresses', () => {
  it('keeps the defaults out of the URL and the view in it', () => {
    assert.equal(monitorHref('overview'), '/companies');
    assert.equal(monitorHref('muted'), '/companies?view=muted');
    assert.equal(monitorHref('sources', { sort: 'issues', health: 'broken' }, 'row-3'), '/companies?view=sources&health=broken#row-3');
  });

  it('a patch changes one part of a query and keeps the rest', () => {
    const q = parseWatchedQuery((k) => ({ q: 'acme', filter: 'new' })[k]);
    assert.equal(watchedHref(q, { sort: 'name' }), '/companies?view=watched&q=acme&filter=new&sort=name');
    assert.equal(watchedHref(q, { filter: null }), '/companies?view=watched&q=acme');
    const s = parseSourcesQuery(() => undefined);
    assert.equal(sourcesHref(s, { kind: 'folder' }), '/companies?view=sources&kind=folder');
  });
});

describe('many rows at once (stage 2)', () => {
  const cand = (over: Partial<BulkCandidate> = {}): BulkCandidate => ({
    id: 1,
    atsType: 'GREENHOUSE',
    active: true,
    watched: true,
    familyPaused: false,
    checkEvery: 'hour',
    alertPolicy: 'matches',
    ...over,
  });

  it('turns on only what is off and can be read; a pasted page or a family that is off is refused', () => {
    const plan = planBulk(
      [cand({ id: 1, active: false }), cand({ id: 2 }), cand({ id: 3, active: false, atsType: 'BROWSER_PAGE' }), cand({ id: 4, active: false, familyPaused: true })],
      'on',
    );
    assert.deepEqual(plan, { change: [1], unchanged: 1, refused: 2 });
  });

  it('turns off what is on, and leaves a page the person pastes alone', () => {
    const plan = planBulk([cand({ id: 1 }), cand({ id: 2, active: false }), cand({ id: 3, atsType: 'BROWSER_PAGE', active: false })], 'off');
    assert.deepEqual(plan, { change: [1], unchanged: 1, refused: 1 });
  });

  it('an interval or a policy is for watched rows only, and a change watch takes no alert policy', () => {
    assert.deepEqual(planBulk([cand({ id: 1 }), cand({ id: 2, checkEvery: 'day' }), cand({ id: 3, watched: false })], 'interval', 'day'), {
      change: [1],
      unchanged: 1,
      refused: 1,
    });
    assert.deepEqual(planBulk([cand({ id: 1 }), cand({ id: 2, atsType: 'CAREER_PAGE' })], 'policy', 'all'), { change: [1], unchanged: 0, refused: 1 });
  });

  it('unwatch drops the star of every watched row, a pasted page included', () => {
    assert.deepEqual(planBulk([cand({ id: 1, atsType: 'BROWSER_PAGE' }), cand({ id: 2, watched: false })], 'unwatch'), { change: [1], unchanged: 1, refused: 0 });
  });

  it('there is no bulk delete', () => {
    assert.ok(!(BULK_ACTIONS as readonly string[]).some((a) => /delete|remove/i.test(a)));
  });

  it('reads the ticked ids: whole positive numbers, each once, bounded', () => {
    assert.deepEqual(readBulkIds(['3', '3', '0', '-1', 'x', '1.5', '7', '9999999999']), [3, 7]);
    assert.equal(readBulkIds(Array.from({ length: BULK_MAX + 50 }, (_, i) => String(i + 1))).length, BULK_MAX);
  });
});

describe('the details drawer (stage 2)', () => {
  const tick = (i: number, status: string) => ({ runId: i, at: ago(i * DAY / 24), status, count: 3, ms: 100 });

  it('keeps the latest answers and counts the failures over the whole window', () => {
    const ticks = Array.from({ length: HISTORY_TICKS + 5 }, (_, i) => tick(i, i % 4 === 0 ? 'http_5xx' : 'ok'));
    const h = shortHistory(ticks, (s) => s !== 'ok');
    assert.equal(h.ticks.length, HISTORY_TICKS);
    assert.equal(h.read, HISTORY_TICKS + 5);
    assert.equal(h.failed, 4);
    assert.equal(h.ticks[0]?.runId, 0);
  });

  it('names a company only where the source is the employer', () => {
    assert.equal(companyKeyOf({ name: 'Acme, Inc.', atsType: 'GREENHOUSE' }), companyKeyOf({ name: 'ACME', atsType: 'LEVER' }));
    assert.notEqual(companyKeyOf({ name: 'Acme', atsType: 'CAREER_PAGE' }), null);
    assert.equal(companyKeyOf({ name: 'Remotive', atsType: 'REMOTIVE' }), null);
    assert.equal(companyKeyOf({ name: 'My inbox', atsType: 'FOLDER' }), null);
    assert.equal(companyKeyOf({ name: 'Some feed', atsType: 'FEED' }), null);
  });

  it('links to the target that holds the company, else to a new one with the name filled in', () => {
    const key = companyKeyOf({ name: 'Acme', atsType: 'GREENHOUSE' })!;
    const held = companyLinks({ name: 'Acme', atsType: 'GREENHOUSE' }, new Map([[key, 12]]), new Map([[key, { current: 2, expired: 1 }]]))!;
    assert.equal(held.targetHref, '/targets/12');
    assert.equal(held.researchHref, `/research?company=${encodeURIComponent(key)}`);
    const fresh = companyLinks({ name: 'Acme & Co', atsType: 'GREENHOUSE' }, new Map(), new Map())!;
    assert.equal(fresh.targetId, null);
    assert.equal(fresh.targetHref, '/targets/new?company=Acme%20%26%20Co');
    assert.equal(fresh.researchHref, '/research/new?company=Acme%20%26%20Co');
    assert.equal(companyLinks({ name: 'Remotive', atsType: 'REMOTIVE' }, new Map(), new Map()), null);
  });
});

describe('since your last visit (stage 3)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = new Date('2026-11-06T12:00:00Z');
  const ago = (days: number) => new Date(now.getTime() - days * DAY);

  it('counts the last week until the person marks a visit', () => {
    const w = sinceWindow(null, now);
    assert.equal(w.mode, 'first');
    assert.equal(w.lastVisit, null);
    assert.equal(w.from.getTime(), ago(7).getTime());
  });

  it('counts from the visit, and never further back than thirty days', () => {
    const recent = sinceWindow(ago(3), now);
    assert.deepEqual([recent.mode, recent.from.getTime()], ['visit', ago(3).getTime()]);
    const old = sinceWindow(ago(90), now);
    assert.equal(old.mode, 'clamped');
    assert.equal(old.from.getTime(), ago(SINCE_MAX_DAYS).getTime());
    assert.equal(old.lastVisit?.getTime(), ago(90).getTime());
  });

  it('reads a stamp ahead of the clock as now: nothing is new yet', () => {
    const ahead = sinceWindow(new Date(now.getTime() + DAY), now);
    assert.equal(ahead.mode, 'visit');
    assert.equal(ahead.from.getTime(), now.getTime());
  });

  it('sums new jobs and names what changed, was added or broke since', () => {
    const w = sinceWindow(ago(2), now);
    const rows = [
      row({ id: 1, name: 'Beta', newSinceVisit: 2 }),
      row({ id: 2, name: 'Alpha', newSinceVisit: 5 }),
      row({ id: 3, name: 'Page', atsType: 'CAREER_PAGE', watched: true, lastContentAlertAt: ago(1) }),
      row({ id: 4, name: 'OldPage', atsType: 'CAREER_PAGE', watched: true, lastContentAlertAt: ago(5) }),
      row({ id: 8, name: 'PendingNow', atsType: 'CAREER_PAGE', watched: true, changePending: true, pendingContentChangedAt: ago(1) }),
      row({ id: 9, name: 'PendingBefore', atsType: 'CAREER_PAGE', watched: true, changePending: true, pendingContentChangedAt: ago(5) }),
      // Legacy pending rows have no trustworthy observation time.
      row({ id: 10, name: 'LegacyPending', atsType: 'CAREER_PAGE', watched: true, changePending: true }),
      // Delivery clears both pending fields; an alert from before the visit is old.
      row({ id: 11, name: 'ClearedBefore', atsType: 'CAREER_PAGE', watched: true, lastContentAlertAt: ago(5) }),
      row({ id: 5, name: 'Fresh', createdAt: ago(1) }),
      // Answered well yesterday, failing now: trouble that is new.
      row({ id: 6, name: 'Broke', lastFetchStatus: 'http_5xx', consecutiveFailures: 4, lastOkAt: ago(1), lastFetchedAt: now }),
      // Failing since long before the visit: not new.
      row({ id: 7, name: 'LongBroken', lastFetchStatus: 'http_5xx', consecutiveFailures: 40, lastOkAt: ago(20), lastFetchedAt: now }),
    ].map((s) => monitorRow(s, now));
    const v = sinceVisit(rows, w);
    assert.equal(v.newJobs, 7);
    assert.deepEqual(v.withJobs.map((r) => r.id), [2, 1]);
    assert.deepEqual(v.pageChanges.map((r) => r.id), [3, 8]);
    assert.deepEqual(v.added.map((r) => r.id), [5]);
    assert.ok(v.newProblems.some((r) => r.id === 6));
    assert.ok(!v.newProblems.some((r) => r.id === 7));
  });
});

describe('trend and reliability (stage 3)', () => {
  it('gives a direction, not a percentage of a handful', () => {
    assert.equal(trendOf({ newJobs: 0, jobsWeekBefore: 0 }), 'none');
    assert.equal(trendOf({ newJobs: 3, jobsWeekBefore: 1 }), 'up');
    assert.equal(trendOf({ newJobs: 1, jobsWeekBefore: 3 }), 'down');
    assert.equal(trendOf({ newJobs: 2, jobsWeekBefore: 2 }), 'same');
  });

  it('says nothing on too few answers, else the share without a failure', () => {
    assert.equal(reliabilityOf({ read: RELIABILITY_MIN_READS - 1, failed: 0 }), null);
    assert.equal(reliabilityOf({ read: 48, failed: 2 }), 96);
    assert.equal(reliabilityOf({ read: 10, failed: 10 }), 0);
  });
});
