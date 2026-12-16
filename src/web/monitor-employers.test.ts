import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { monitorRow, parseView, type MonitorSource } from './company-monitoring';
import { employerKey } from '../employer';
import {
  EMPLOYER_LIST_MAX,
  GAP_MIN_POSTINGS,
  WORTH_ADDING_ROWS,
  employerJobsHref,
  employerRows,
  employerTargetHref,
  employersHref,
  filterEmployers,
  isOwed,
  ownSourceHref,
  parseEmployersQuery,
  worthAdding,
  type EmployerInputs,
  type EmployerPostings,
} from './monitor-employers';

const NOW = new Date('2026-11-06T12:00:00Z');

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
    createdAt: new Date('2026-09-01T00:00:00Z'),
    lastFetchedAt: NOW,
    lastOkAt: NOW,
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
    jobsTotal: 0,
    ...over,
  };
}

const row = (over: Partial<MonitorSource> = {}) => monitorRow(src(over), NOW);
const ADZUNA = row({ id: 50, name: 'Adzuna GB', atsType: 'ADZUNA', atsToken: 'gb' });
const REMOTIVE = row({ id: 51, name: 'Remotive', atsType: 'REMOTIVE', atsToken: 'all' });
const post = (key: string, companyId: number, postings: number, employer: string | null = null): EmployerPostings => ({ key, companyId, postings, employer });

function inputs(over: Partial<EmployerInputs> = {}): EmployerInputs {
  return { postings: [], rows: [ADZUNA, REMOTIVE], otherNames: new Map(), targets: [], muted: new Set(), ...over };
}

const byKey = (rows: ReturnType<typeof employerRows>, key: string) => rows.find((r) => r.key === key);

describe('an employer is derived from what is stored, never from a new table', () => {
  it('sums one employer across the aggregators that carried it, and names them, most first', () => {
    const rows = employerRows(inputs({ postings: [post('globex', 50, 2, 'Globex Ltd'), post('globex', 51, 3, 'Globex')] }));
    const g = byKey(rows, 'globex')!;
    assert.equal(g.postings, 5);
    assert.deepEqual(
      g.via.map((v) => [v.name, v.postings]),
      [
        ['Remotive', 3],
        ['Adzuna GB', 2],
      ],
    );
    assert.equal(g.own.length, 0);
    assert.equal(g.coverage, 'gap');
  });

  it('a board that IS the employer is its own source, and covers it', () => {
    const board = row({ id: 7, name: 'Globex', atsType: 'LEVER', atsToken: 'globex' });
    const rows = employerRows(inputs({ rows: [ADZUNA, board], postings: [post('globex', 7, 4), post('globex', 50, 1, 'Globex')] }));
    const g = byKey(rows, 'globex')!;
    assert.deepEqual(
      g.own.map((s) => s.id),
      [7],
    );
    assert.equal(g.coverage, 'covered');
    assert.equal(g.name, 'Globex');
  });

  it('a switched-off own source is "paused", a family switched off too', () => {
    const off = row({ id: 7, name: 'Globex', atsType: 'LEVER', atsToken: 'globex', active: false });
    assert.equal(byKey(employerRows(inputs({ rows: [off] })), 'globex')!.coverage, 'paused');
    const family = row({ id: 8, name: 'Initech', atsType: 'LEVER', atsToken: 'initech', familyPaused: true });
    assert.equal(byKey(employerRows(inputs({ rows: [family] })), 'initech')!.coverage, 'paused');
  });

  it('an aggregator, a feed, a folder or a pasted page is never an employer of its own', () => {
    const feed = row({ id: 9, name: 'Some feed', atsType: 'FEED', atsToken: 'https://x/feed' });
    const rows = employerRows(inputs({ rows: [ADZUNA, REMOTIVE, feed] }));
    assert.deepEqual(rows, []);
  });

  it('a few postings through aggregators are quiet; GAP_MIN_POSTINGS make a gap', () => {
    const few = employerRows(inputs({ postings: [post('small', 50, GAP_MIN_POSTINGS - 1, 'Small')] }));
    assert.equal(byKey(few, 'small')!.coverage, 'quiet');
    const many = employerRows(inputs({ postings: [post('big', 50, GAP_MIN_POSTINGS, 'Big')] }));
    assert.equal(byKey(many, 'big')!.coverage, 'gap');
  });

  it('a pursued target with no source is a gap even with no posting; a paused target is not', () => {
    const rows = employerRows(
      inputs({
        targets: [
          { id: 1, employerKey: 'wanted', name: 'Wanted Inc', pursued: true },
          { id: 2, employerKey: 'later', name: 'Later Co', pursued: false },
        ],
      }),
    );
    assert.equal(byKey(rows, 'wanted')!.coverage, 'gap');
    assert.equal(byKey(rows, 'wanted')!.name, 'Wanted Inc');
    assert.equal(byKey(rows, 'later')!.coverage, 'quiet');
  });

  it('a paused or not-interested target owes nothing, however often it posts', () => {
    const rows = employerRows(inputs({ postings: [post('later', 50, 20, 'Later Co')], targets: [{ id: 2, employerKey: 'later', name: 'Later Co', pursued: false }] }));
    assert.equal(byKey(rows, 'later')!.coverage, 'quiet');
  });

  it('a feed that names no employer is not one, under its own name', () => {
    const feed = row({ id: 9, name: 'Remote Rust jobs', atsType: 'FEED', atsToken: 'https://x/feed' });
    const rows = employerRows(inputs({ rows: [feed], postings: [post(employerKey('Remote Rust jobs')!, 9, 9), post('ferrous', 9, 3, 'Ferrous')] }));
    assert.deepEqual(rows.map((r) => r.key), ['ferrous']);
  });

  it('a page pasted by hand is its own source, watched', () => {
    const page = row({ id: 10, name: 'Hooli', atsType: 'BROWSER_PAGE', atsToken: 'https://hooli.example/careers', active: false, watched: true });
    const h = byKey(employerRows(inputs({ rows: [page] })), employerKey('Hooli')!)!;
    assert.equal(h.own[0]!.monitoring, 'manual');
    assert.equal(h.coverage, 'covered');
  });

  it('a muted employer is muted whatever else holds, and owes nothing', () => {
    const rows = employerRows(inputs({ postings: [post('noisy', 50, 40, 'Noisy')], targets: [{ id: 3, employerKey: 'noisy', name: 'Noisy', pursued: true }], muted: new Set(['noisy']) }));
    const n = byKey(rows, 'noisy')!;
    assert.equal(n.coverage, 'muted');
    assert.equal(isOwed(n), false);
  });

  it('a pasted or imported row counts its postings but is not listed as a source; its name is a fallback', () => {
    const rows = employerRows(inputs({ postings: [post('pasted', 99, 1)], otherNames: new Map([[99, 'Pasted Co']]) }));
    const p = byKey(rows, 'pasted')!;
    assert.equal(p.postings, 1);
    assert.deepEqual(p.via, []);
    assert.equal(p.name, 'Pasted Co');
  });

  it('skips groups with no key or no postings', () => {
    assert.deepEqual(employerRows(inputs({ postings: [post('', 50, 3), post('zero', 50, 0)] })), []);
  });

  it('orders pursued targets first, then what is owed, then the busiest', () => {
    const board = row({ id: 7, name: 'Covered', atsType: 'LEVER', atsToken: 'covered' });
    const rows = employerRows(
      inputs({
        rows: [ADZUNA, board],
        postings: [post('covered', 7, 50), post('busy', 50, 9, 'Busy'), post('busier', 50, 12, 'Busier'), post('few', 50, 1, 'Few')],
        targets: [{ id: 1, employerKey: 'aim', name: 'Aim', pursued: true }],
      }),
    );
    assert.deepEqual(
      rows.map((r) => r.key),
      ['aim', 'busier', 'busy', 'covered', 'few'],
    );
  });
});

describe('the Employers view', () => {
  const rows = employerRows(
    inputs({
      rows: [ADZUNA, row({ id: 7, name: 'Covered', atsType: 'LEVER', atsToken: 'covered' })],
      postings: [post('covered', 7, 5), post('gap', 50, 5, 'Gap Corp'), post('muted', 50, 5, 'Muted Inc')],
      targets: [{ id: 1, employerKey: 'covered', name: 'Covered', pursued: true }],
      muted: new Set(['muted']),
    }),
  );

  it('reads its query; an unknown filter is none', () => {
    assert.deepEqual(parseEmployersQuery((k) => ({ q: '  gap ', filter: 'gaps' })[k]), { q: 'gap', filter: 'gaps' });
    assert.deepEqual(parseEmployersQuery((k) => ({ filter: 'nope' })[k]), { q: '', filter: null });
    assert.equal(parseView('employers'), 'employers');
  });

  it('filters by what is owed, by target, by covered, by muted, and by name', () => {
    const keys = (filter: Parameters<typeof filterEmployers>[1]['filter'], q = '') => filterEmployers(rows, { q, filter }).rows.map((r) => r.key);
    assert.deepEqual(keys('gaps'), ['gap']);
    assert.deepEqual(keys('targets'), ['covered']);
    assert.deepEqual(keys('covered'), ['covered']);
    assert.deepEqual(keys('muted'), ['muted']);
    assert.deepEqual(keys(null, 'GAP'), ['gap']);
  });

  it('cuts the list at EMPLOYER_LIST_MAX and says how many matched', () => {
    const many = employerRows(inputs({ postings: Array.from({ length: EMPLOYER_LIST_MAX + 5 }, (_, i) => post(`e${i}`, 50, 1, `E ${i}`)) }));
    const list = filterEmployers(many, { q: '', filter: null });
    assert.equal(list.rows.length, EMPLOYER_LIST_MAX);
    assert.equal(list.matched, EMPLOYER_LIST_MAX + 5);
  });

  it('the Overview names at most WORTH_ADDING_ROWS, only those owed', () => {
    const many = employerRows(inputs({ postings: Array.from({ length: 9 }, (_, i) => post(`e${i}`, 50, GAP_MIN_POSTINGS, `E ${i}`)) }));
    assert.equal(worthAdding(many).length, WORTH_ADDING_ROWS);
    assert.deepEqual(
      worthAdding(rows).map((r) => r.key),
      ['gap'],
    );
  });

  it('writes its links', () => {
    assert.equal(employersHref({ q: '', filter: null }), '/companies?view=employers');
    assert.equal(employersHref({ q: 'a b', filter: 'gaps' }), '/companies?view=employers&q=a+b&filter=gaps');
    assert.equal(employerJobsHref({ key: 'globex', muted: false }), '/jobs?employer=globex');
    assert.equal(employerJobsHref({ key: 'globex', muted: true }), '/jobs?employer=globex&muted=1');
    assert.equal(employerTargetHref({ name: 'A & B', target: null }), '/targets/new?company=A%20%26%20B');
    assert.equal(employerTargetHref({ name: 'x', target: { id: 4, pursued: true } }), '/targets/4');
    assert.equal(ownSourceHref({ id: 7, name: 'Globex', monitoring: 'on', familyPaused: false }), '/companies?view=sources&q=Globex#row-7');
    assert.equal(ownSourceHref({ id: 8, name: 'Pasted', monitoring: 'manual', familyPaused: false }), '/companies?view=watched&q=Pasted#row-8');
    assert.equal(ownSourceHref({ id: 9, name: 'Off', monitoring: 'paused', familyPaused: true }), '/settings?tab=sources');
  });
});
