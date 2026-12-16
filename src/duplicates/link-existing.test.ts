import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { planExistingLinks, urlCleanups } from './link-existing';
import { pairKey, type DupJob } from './model';

const NOW = new Date('2026-11-07T00:00:00Z');
const mailLink = (id: string, n: number) => `https://www.linkedin.com/comm/jobs/view/${id}/?trackingId=t${n}&otpToken=o${n}`;

function job(id: number, url: string, over: Partial<DupJob> = {}): DupJob {
  return {
    id,
    title: 'Director of Product',
    companyId: 1,
    source: 'Email',
    employerKey: 'gotfriends',
    url,
    workplace: 'HYBRID',
    countries: ['IL'],
    simhash: null,
    crossListedOfJobId: null,
    status: 'NEW',
    fetchedAt: new Date(NOW.getTime() + id * 1000),
    ...over,
  } as DupJob;
}

const none = { different: new Set<string>(), workedOn: new Set<number>(), hasCopies: () => false };

describe('planExistingLinks', () => {
  it('marks every later row of one LinkedIn job a copy of the first', () => {
    const plan = planExistingLinks([job(199, mailLink('4483975935', 1)), job(174, mailLink('4483975935', 2)), job(183, mailLink('4483975935', 3)), job(193, mailLink('4483975935', 4))], none);
    assert.deepEqual(plan.links.map((l) => [l.copy.id, l.original.id]), [[183, 174], [193, 174], [199, 174]]);
    assert.deepEqual(plan.skipped, []);
  });

  it('leaves alone a row applied to or on the board, and says so', () => {
    const plan = planExistingLinks([job(1, mailLink('4483975935', 1)), job(2, mailLink('4483975935', 2))], { ...none, workedOn: new Set([2]) });
    assert.deepEqual(plan.links, []);
    assert.deepEqual(plan.skipped.map((s) => [s.job.id, s.reason]), [[2, 'worked-on']]);
  });

  it('respects a pair the person called different', () => {
    const plan = planExistingLinks([job(1, mailLink('4483975935', 1)), job(2, mailLink('4483975935', 2))], { ...none, different: new Set([pairKey(1, 2)]) });
    assert.deepEqual(plan.skipped.map((s) => s.reason), ['marked-different']);
  });

  it('does not chain, and does not relink a row already linked', () => {
    const chain = planExistingLinks([job(1, mailLink('4483975935', 1)), job(2, mailLink('4483975935', 2))], { ...none, hasCopies: (id) => id === 2 });
    assert.deepEqual(chain.skipped.map((s) => s.reason), ['has-copies']);
    const linked = planExistingLinks([job(1, mailLink('4483975935', 1)), job(2, mailLink('4483975935', 2), { crossListedOfJobId: 1 })], none);
    assert.deepEqual([linked.links, linked.skipped], [[], []]);
    const elsewhere = planExistingLinks([job(1, mailLink('4483975935', 1)), job(2, mailLink('4483975935', 2), { crossListedOfJobId: 9 })], none);
    assert.deepEqual(elsewhere.skipped.map((s) => s.reason), ['copy-elsewhere']);
  });

  it('never joins two postings, or rows that name none', () => {
    const plan = planExistingLinks([job(1, mailLink('4483975935', 1)), job(2, mailLink('4486190830', 2)), job(3, 'https://acme.com/careers/1'), job(4, 'https://acme.com/careers/1')], none);
    assert.deepEqual([plan.links, plan.skipped], [[], []]);
  });
});

describe('urlCleanups', () => {
  it('names only the links that carry a mail, and never keeps its tokens', () => {
    const out = urlCleanups([job(1, mailLink('4483975935', 1)), job(2, 'https://www.linkedin.com/jobs/view/4483975935/'), job(3, 'https://jobs.lever.co/acme/1?x=1')]);
    assert.deepEqual(out, [{ id: 1, url: 'https://www.linkedin.com/jobs/view/4483975935/' }]);
  });
});
