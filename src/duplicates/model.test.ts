import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toDbBigInt } from '../fingerprint';
import { calibrate, candidatePairs, confidenceOf, groupPairs, linkKey, planLink, signalsOf, unlinkOnReject, type DupJob } from './model';

const H = 0x0123456789abcdefn;
/** The fingerprint with `n` low bits flipped. */
const near = (n: number) => toDbBigInt(H ^ ((1n << BigInt(n)) - 1n));
let clock = 0;
const job = (id: number, over: Partial<DupJob> = {}): DupJob => ({
  id,
  title: 'Senior QA Engineer',
  companyId: id,
  source: `Source ${id}`,
  employerKey: 'acme',
  url: `https://jobs.example/${id}`,
  workplace: 'REMOTE',
  countries: ['IL'],
  simhash: toDbBigInt(H),
  crossListedOfJobId: null,
  status: 'NEW',
  fetchedAt: new Date(Date.UTC(2026, 9, 1) + clock++ * 60_000),
  ...over,
});

test('an address is compared without its query, fragment, trailing slash or www', () => {
  assert.equal(linkKey('https://www.Jobs.example/a/1/?utm_source=x#apply'), 'jobs.example/a/1');
  assert.equal(linkKey('javascript:alert(1)'), null);
  assert.equal(linkKey('not a url'), null);
});

test('confidence: the same address, a near text, or the same employer, title and place with no text', () => {
  assert.equal(confidenceOf(signalsOf(job(1), job(2, { url: 'https://jobs.example/1?ref=feed', title: 'Painter' }))), 'high');
  assert.equal(confidenceOf(signalsOf(job(1), job(2, { simhash: near(2) }))), 'high');
  assert.equal(confidenceOf(signalsOf(job(1), job(2, { simhash: near(6), title: 'Sr. QA Engineer - Remote' }))), 'medium');
  assert.equal(confidenceOf(signalsOf(job(1, { simhash: null }), job(2, { simhash: null }))), 'low');
});

test('the guards: another role, another employer, another place, or a far text is never offered', () => {
  assert.equal(confidenceOf(signalsOf(job(1), job(2, { title: 'Senior Backend Engineer' }))), null);
  assert.equal(confidenceOf(signalsOf(job(1), job(2, { employerKey: 'globex' }))), null);
  assert.equal(confidenceOf(signalsOf(job(1), job(2, { countries: ['US'] }))), null);
  assert.equal(confidenceOf(signalsOf(job(1), job(2, { simhash: near(12) }))), null);
  // No text to compare and only "agree", not the same title: too thin.
  assert.equal(confidenceOf(signalsOf(job(1, { simhash: null }), job(2, { simhash: null, title: 'QA Engineer, Payments' }))), null);
});

test('pairs are grouped, the first found leads, a "not the same" is never offered again', () => {
  const jobs = [job(1), job(2, { simhash: near(2) }), job(3, { simhash: near(5) }), job(4, { title: 'Office Manager', employerKey: 'other', simhash: toDbBigInt(~H) })];
  const pairs = candidatePairs(jobs, new Set());
  assert.deepEqual(pairs.map((p) => `${p.a}:${p.b}`).sort(), ['1:2', '1:3', '2:3']);
  const [group] = groupPairs(jobs, pairs);
  assert.equal(group?.original, 1);
  assert.deepEqual(group?.members, [1, 2, 3]);
  assert.equal(group?.confidence, 'high');
  assert.equal(group?.linked, false);
  assert.deepEqual(candidatePairs(jobs, new Set(['1:2'])).map((p) => `${p.a}:${p.b}`).sort(), ['1:3', '2:3']);
});

test('a group whose copies all point at the first is already linked', () => {
  const jobs = [job(1), job(2, { simhash: near(1), crossListedOfJobId: 1 })];
  assert.equal(groupPairs(jobs, candidatePairs(jobs, new Set()))[0]?.linked, true);
});

test('"same posting" marks the later row a copy of the first, or of what the first is a copy of', () => {
  const none = () => false;
  const a = job(10);
  const b = job(11, { simhash: near(1) });
  assert.deepEqual(planLink(b, a, { a: null, b: null }, none), { ok: true, copy: 11, original: 10, already: false });
  const c = job(12, { crossListedOfJobId: 5 });
  const d = job(13, { simhash: near(1) });
  assert.deepEqual(planLink(c, d, { a: 5, b: null }, none), { ok: true, copy: 13, original: 5, already: false });
});

test('"same posting" is refused on a stale page, a pair no longer offered, a chain or a copy of another', () => {
  const none = () => false;
  const a = job(20);
  const b = job(21, { simhash: near(1) });
  assert.deepEqual(planLink(a, b, { a: 9, b: null }, none), { ok: false, reason: 'changed' });
  assert.deepEqual(planLink(a, job(22, { title: 'Designer' }), { a: null, b: null }, none), { ok: false, reason: 'not-offered' });
  assert.deepEqual(planLink(a, b, { a: null, b: null }, (id) => id === 21), { ok: false, reason: 'has-copies' });
  const e = job(23, { simhash: near(1), crossListedOfJobId: 7 });
  assert.deepEqual(planLink(a, e, { a: null, b: 7 }, none), { ok: false, reason: 'copy-elsewhere' });
  const f = job(24, { simhash: near(1), crossListedOfJobId: 20 });
  assert.deepEqual(planLink(a, f, { a: null, b: 20 }, none), { ok: true, copy: 24, original: 20, already: true });
});

test('"not the same" takes off only a link between the two', () => {
  assert.deepEqual(unlinkOnReject(job(1), job(2, { crossListedOfJobId: 1 })), { copy: 2, previous: 1 });
  assert.equal(unlinkOnReject(job(1), job(2, { crossListedOfJobId: 3 })), null);
});

test('calibration gives a share only from enough decisions', () => {
  const same = { verdict: 'same', confidence: 'high', distance: 1 } as const;
  const diff = { verdict: 'different', confidence: 'high', distance: 6 } as const;
  assert.deepEqual(calibrate([same, same, same, same, diff, { verdict: 'different', confidence: null, distance: null }]), [
    { label: 'high', same: 4, different: 1, share: 80 },
    { label: 'unrated', same: 0, different: 1, share: null },
  ]);
});
