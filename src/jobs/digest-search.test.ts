import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digestActivityLines, summarizeSearches } from './digest-search';

const ran = (fetched: number, persisted: number, sources = 34, sourcesFailed = 0) => ({
  status: 'OK',
  stats: { fetched, persisted, sources, sourcesFailed, classified: persisted },
});
const skipped = (reason: string) => ({ status: 'OK', stats: { skipped: 1, reason } });

test('a search that ran and found nothing new says so, with what it read', () => {
  assert.deepEqual(summarizeSearches([ran(555, 0), ran(557, 0)]), {
    kind: 'ran', runs: 2, read: 1112, stored: 0, failedSources: 0, sources: 34,
  });
});

test('new jobs stored between two digests are counted, scored or not', () => {
  // persisted counts every stored row; whether it was scored is the digest's own `unscored` line.
  const r = summarizeSearches([ran(1581, 5), skipped('outside-schedule'), ran(565, 1)]);
  assert.equal(r.kind, 'ran');
  assert.equal(r.kind === 'ran' && r.stored, 6);
});

test('a partial failure is a search that ran, with the failing sources of the last one', () => {
  const r = summarizeSearches([ran(555, 0, 34, 1), ran(555, 0, 34, 3)]);
  assert.deepEqual(r, { kind: 'ran', runs: 2, read: 1110, stored: 0, failedSources: 3, sources: 34 });
});

test('every source failing, or the run failing, is a failed search, never "no matches"', () => {
  assert.deepEqual(summarizeSearches([ran(0, 0, 34, 34), { status: 'FAILED', stats: null }]), { kind: 'failed', runs: 2 });
});

test('a pause is named, and the hours outside the schedule are told apart from it', () => {
  assert.deepEqual(summarizeSearches([skipped('fetching-paused'), skipped('outside-schedule')]), { kind: 'none', reason: 'paused' });
  assert.deepEqual(summarizeSearches([skipped('outside-schedule')]), { kind: 'none', reason: 'schedule' });
  assert.deepEqual(summarizeSearches([]), { kind: 'none', reason: 'other' });
});

test('a run still going, or skipped for overlap, reads nothing and changes nothing', () => {
  assert.deepEqual(summarizeSearches([{ status: 'RUNNING', stats: null }, skipped('overlap')]), { kind: 'none', reason: 'other' });
});

test('a recap with matches already sent says so instead of "no new matches", and repeats none', () => {
  const search = { kind: 'ran', runs: 1, read: 10, stored: 0, failedSources: 0, sources: 3 } as const;
  assert.deepEqual(digestActivityLines({ search, sent: 0 }, 0).lead, null);
  assert.deepEqual(digestActivityLines({ search, sent: 2 }, 0).lead, ['digest.emptySent', { n: 2 }]);
  const listed = digestActivityLines({ search, sent: 2 }, 1);
  assert.equal(listed.lead, null);
  assert.deepEqual(listed.lines.at(-1), ['digest.alsoSent', { n: 2 }]);
});
