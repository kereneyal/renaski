import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blankSearch,
  criteriaCount,
  criteriaFromJobsQuery,
  criteriaWhere,
  draftFromForm,
  isNew,
  keywordTerms,
  lastPlannedAt,
  lookDue,
  newSearchHref,
  nextPlannedAt,
  readCriteria,
  readPlan,
  searchFromForm,
  seenSince,
} from './model';

const NOW = new Date('2026-10-21T10:30:00Z'); // a Wednesday
const ZONE = 'UTC';

test('keyword terms: commas split, case-blind repeats dropped, eight at most', () => {
  assert.deepEqual(keywordTerms(' React ,node.js,, react , Go  lang '), ['React', 'node.js', 'Go lang']);
  assert.equal(keywordTerms('a,b,c,d,e,f,g,h,i,j').length, 8);
  assert.deepEqual(keywordTerms(''), []);
});

test('the form is read whole: the first field it cannot read is named', () => {
  const ok = searchFromForm({ name: '  Remote   Node ', keywords: 'node, typescript', country: 'pl,EUROPE,XX', workplace: ['remote', 'bogus'], minFit: '70', company: ' Acme ', posted: '7d', mode: 'weekly', hour: '9', weekday: '5' });
  assert.ok(ok.ok);
  assert.deepEqual(ok.input, {
    name: 'Remote Node',
    criteria: { keywords: ['node', 'typescript'], places: ['PL', 'EUROPE'], workplaces: ['REMOTE'], minFit: 70, company: 'Acme', posted: '7d' },
    plan: { mode: 'weekly', hour: 9, weekday: 5 },
  });
  assert.deepEqual(searchFromForm({ name: ' ' }), { ok: false, field: 'name' });
  assert.deepEqual(searchFromForm({ name: 'x'.repeat(81) }), { ok: false, field: 'name' });
  assert.deepEqual(searchFromForm({ name: 'A', minFit: '101' }), { ok: false, field: 'minFit' });
  assert.deepEqual(searchFromForm({ name: 'A', minFit: '7.5' }), { ok: false, field: 'minFit' });
  assert.deepEqual(searchFromForm({ name: 'A', mode: 'hourly' }), { ok: false, field: 'mode' });
  assert.deepEqual(searchFromForm({ name: 'A', hour: '24' }), { ok: false, field: 'hour' });
  assert.deepEqual(searchFromForm({ name: 'A', weekday: '0' }), { ok: false, field: 'weekday' });
  // Empty fields are the defaults: no filter, no plan, 08:00 on Monday.
  const bare = searchFromForm({ name: 'All' });
  assert.ok(bare.ok);
  assert.deepEqual(bare.input, { ...blankSearch({ keywords: [], places: [], workplaces: [], minFit: null, company: '', posted: '' }), name: 'All' });
  assert.equal(criteriaCount(bare.input.criteria), 0);
});

test('a refused form is drawn again with what was typed', () => {
  const draft = draftFromForm({ name: 'Draft', keywords: 'go', minFit: '300', mode: 'nope', hour: 'x' });
  assert.equal(draft.name, 'Draft');
  assert.deepEqual(draft.criteria.keywords, ['go']);
  assert.equal(draft.criteria.minFit, null);
  assert.deepEqual(draft.plan, { mode: 'off', hour: 8, weekday: 1 });
});

test('stored values are read through the same rules; a broken one is everything', () => {
  assert.deepEqual(readCriteria({ keywords: ['a', 'A'], places: ['pl', 'nowhere'], workplaces: ['hybrid'], minFit: 50, posted: 'forever' }), {
    keywords: ['a'],
    places: ['PL'],
    workplaces: ['HYBRID'],
    minFit: 50,
    company: '',
    posted: '',
  });
  assert.equal(criteriaCount(readCriteria('garbage')), 0);
  assert.deepEqual(readPlan({ mode: 'monthly' }), { mode: 'off', hour: 8, weekday: 1 });
});

test('/jobs filters become a new search, and back', () => {
  const href = newSearchHref({ q: ' rust ', country: ['DE'], workplace: ['remote'], minFit: '60', posted: '30d' });
  assert.equal(href, '/saved-searches/new?q=rust&country=DE&workplace=remote&minFit=60&posted=30d');
  const query = Object.fromEntries(new URL(href, 'http://x').searchParams);
  assert.deepEqual(criteriaFromJobsQuery(query), { keywords: ['rust'], places: ['DE'], workplaces: ['REMOTE'], minFit: 60, company: '', posted: '30d' });
  assert.equal(newSearchHref({ q: '', country: [], workplace: [], minFit: '', posted: '' }), '/saved-searches/new');
  assert.equal(criteriaFromJobsQuery({ minFit: 'abc' }).minFit, null);
});

test('the where-clause: never dismissed, each criterion narrows', () => {
  assert.deepEqual(criteriaWhere(readCriteria({}), NOW), { status: { not: 'DISMISSED' } });
  const w = criteriaWhere({ keywords: ['go', 'kafka'], places: ['PL'], workplaces: ['REMOTE'], minFit: 75, company: 'acme', posted: '7d' }, NOW);
  assert.deepEqual(w.status, { not: 'DISMISSED' });
  assert.deepEqual(w.fitScore, { gte: 75 });
  const and = w.AND as unknown[];
  assert.equal(and.length, 6); // two keywords, company, place, workplace, posted
  assert.deepEqual(and[0], {
    OR: [
      { title: { contains: 'go', mode: 'insensitive' } },
      { description: { contains: 'go', mode: 'insensitive' } },
      { location: { contains: 'go', mode: 'insensitive' } },
    ],
  });
  assert.deepEqual(and[2], { OR: [{ employer: { contains: 'acme', mode: 'insensitive' } }, { company: { name: { contains: 'acme', mode: 'insensitive' } } }] });
  assert.deepEqual(and[4], { workplace: { in: ['REMOTE'] } });
  assert.deepEqual(and[5], { postedAtKnown: true, postedAt: { gte: new Date('2026-10-14T10:30:00Z') } });
});

test('new means found after the last look, or after the search was saved', () => {
  const created = new Date('2026-10-20T00:00:00Z');
  assert.equal(seenSince({ lastViewedAt: null, createdAt: created }), created);
  const seen = new Date('2026-10-21T00:00:00Z');
  assert.equal(seenSince({ lastViewedAt: seen, createdAt: created }), seen);
  assert.equal(isNew(new Date('2026-10-21T00:00:01Z'), seen), true);
  assert.equal(isNew(seen, seen), false);
});

test('the plan: next and last looks, daily and weekly, in the zone', () => {
  const off = { mode: 'off' as const, hour: 8, weekday: 1 };
  assert.equal(nextPlannedAt(off, NOW, ZONE), null);
  assert.equal(lastPlannedAt(off, NOW, ZONE), null);
  const daily = { mode: 'daily' as const, hour: 8, weekday: 1 };
  assert.equal(nextPlannedAt(daily, NOW, ZONE)?.toISOString(), '2026-10-22T08:00:00.000Z');
  assert.equal(lastPlannedAt(daily, NOW, ZONE)?.toISOString(), '2026-10-21T08:00:00.000Z');
  const friday = { mode: 'weekly' as const, hour: 9, weekday: 5 };
  assert.equal(nextPlannedAt(friday, NOW, ZONE)?.toISOString(), '2026-10-23T09:00:00.000Z');
  assert.equal(lastPlannedAt(friday, NOW, ZONE)?.toISOString(), '2026-10-16T09:00:00.000Z');
  // Jerusalem is UTC+3 in October: 08:00 there is 05:00 UTC.
  assert.equal(nextPlannedAt(daily, NOW, 'Asia/Jerusalem')?.toISOString(), '2026-10-22T05:00:00.000Z');
});

test('a look is due only when a planned time passed since the last look and something is new', () => {
  const daily = { mode: 'daily' as const, hour: 8, weekday: 1 };
  const before = new Date('2026-10-20T12:00:00Z');
  const after = new Date('2026-10-21T09:00:00Z');
  assert.equal(lookDue(daily, before, 3, NOW, ZONE), true);
  assert.equal(lookDue(daily, before, 0, NOW, ZONE), false);
  assert.equal(lookDue(daily, after, 3, NOW, ZONE), false);
  assert.equal(lookDue({ ...daily, mode: 'off' }, before, 3, NOW, ZONE), false);
});
