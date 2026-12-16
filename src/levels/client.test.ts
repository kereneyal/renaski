import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpError } from '../http';
import { fetchPercentiles, type LevelsIo } from './client';
import { LevelsError } from './model';

const query = { jobFamilySlug: 'software-engineer', locationSlugs: ['israel'], salaryType: 'total_compensation' as const, timeRange: '0-12' as const };

const io = (over: Partial<LevelsIo> & { calls?: string[] }): LevelsIo => ({
  key: async () => 'test-key-0000',
  fetch: async (url) => { over.calls?.push(url); return new Response(JSON.stringify([{ level: 'L4', order: 4, sampleSize: 9, p50: 200 }]), { status: 200 }); },
  ...over,
});

const reason = async (p: Promise<unknown>): Promise<string> => {
  try { await p; return 'none'; } catch (e) { return e instanceof LevelsError ? e.reason : 'other'; }
};

test('a pull reads the rows from the pinned host', async () => {
  const calls: string[] = [];
  const rows = await fetchPercentiles(query, io({ calls, fetch: async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'POST');
    return new Response(JSON.stringify([{ level: 'L4', order: 4, sampleSize: 9, p50: 200 }]), { status: 200 });
  } }));
  assert.deepEqual(calls, ['https://api.levels.fyi/v1/api/benchmark/software-engineer']);
  assert.equal(rows[0]?.p50, 200);
});

test('no key means no request', async () => {
  let asked = false;
  assert.equal(await reason(fetchPercentiles(query, io({ key: async () => null, fetch: async () => { asked = true; return new Response('[]'); } }))), 'no-key');
  assert.equal(asked, false);
});

test('a failure is a reason, never the body', async () => {
  assert.equal(await reason(fetchPercentiles(query, io({ fetch: async () => { throw new HttpError('HTTP 401', 401, 'u', 'secret body'); } }))), 'unauthorized');
  assert.equal(await reason(fetchPercentiles(query, io({ fetch: async () => new Response('', { status: 429 }) }))), 'rate-limited');
  assert.equal(await reason(fetchPercentiles(query, io({ fetch: async () => { throw new Error('ECONNRESET'); } }))), 'unreachable');
  assert.equal(await reason(fetchPercentiles(query, io({ fetch: async () => new Response('not json') }))), 'bad-reply');
  assert.equal(await reason(fetchPercentiles(query, io({ fetch: async () => new Response(JSON.stringify({ rows: [] })) }))), 'bad-reply');
});
