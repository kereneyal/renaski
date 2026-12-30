/** @jsxImportSource hono/jsx */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'hono/jsx';
import { assertDisposableTestDatabase, disposableRunUrl } from '../isolation/db-test';

(globalThis as unknown as { React: typeof React }).React = React;

/*
 * Guided Quick Start E2E regression suite on a disposable Postgres:
 *   SMOKE_DISPOSABLE_DATABASE=1 WELCOME_TEST_DATABASE_URL=postgresql://…/scratch
 * Uses deterministic fetch fixtures; no AI, no live network, no live DB.
 */

const TEST_URL = disposableRunUrl(process.env.WELCOME_TEST_DATABASE_URL);
const ENABLED = Boolean(TEST_URL) && process.env.SMOKE_DISPOSABLE_DATABASE === '1';
/** Polls of 100 ms each: sixty seconds for one fetch run. */
const RUN_WAIT_POLLS = 600;

type MockMode = 'jobs' | 'many' | 'empty' | 'partial' | 'fail' | 'slow';

describe('Guided Quick Start E2E (disposable DB)', { skip: !ENABLED && 'set SMOKE_DISPOSABLE_DATABASE=1 and WELCOME_TEST_DATABASE_URL' }, () => {
  let mockMode: MockMode = 'jobs';
  let origFetch: typeof globalThis.fetch;
  let prisma: typeof import('../db').prisma;
  let app: typeof import('./app').app;

  const ORIGIN = { Origin: 'http://127.0.0.1', Host: '127.0.0.1' };
  const form = (fields: [string, string][]): RequestInit => ({
    method: 'POST',
    headers: { ...ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });

  before(async () => {
    await assertDisposableTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.TZ = 'UTC';
    // ADR 1077: the page's engine probe must not ask this machine's own AI servers (11434, 1234). Port 9 has no
    // listener, so the probe finds no local engine, as on a machine with none.
    process.env.OLLAMA_URL = 'http://127.0.0.1:9';
    (await import('../server-models.js')).setLocalServerDiscovery(false);

    const dbMod = await import('../db.js');
    prisma = dbMod.prisma;
    const serverRows = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
    assert.match(serverRows[0]?.db ?? '', /(?:^|[_-])(scratch|smoke|test)(?:$|[_-])/i, 'server-side disposable DB proof');
    // A disposable server is not enough: first-run must start without another suite’s jobs.
    assert.equal(await prisma.job.count(), 0, 'fresh database per suite; no inherited job fixtures');
    const { runSeed } = await import('../seed.js');
    const { blankProfileInput, createProfile, setActiveProfile } = await import('../profiles.js');
    app = (await import('./app.js')).app;

    await runSeed();
    const p = await createProfile(blankProfileInput());
    await setActiveProfile(p.id);

    origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('http://127.0.0.1')) return origFetch(input, init);
      if (mockMode === 'slow') await new Promise((r) => setTimeout(r, 800));
      if (mockMode === 'fail') return new Response('Not found', { status: 404 });
      if (mockMode === 'partial' && url.includes('himalayas')) return new Response('Unavailable', { status: 404 });

      if (url.includes('remotive.com')) {
        const jobs =
          mockMode === 'empty'
            ? []
            : mockMode === 'many'
              ? Array.from({ length: 210 }, (_, idx) => ({
                  id: 5000 + idx,
                  url: `https://remotive.com/jobs/${5000 + idx}`,
                  title: `Product Manager ${idx + 1}`,
                  company_name: 'ScaleCo',
                  candidate_required_location: 'Worldwide',
                  publication_date: new Date().toISOString(),
                  description: '<p>Product management role.</p>',
                  job_type: 'full_time',
                }))
              : [
                  {
                    id: mockMode === 'partial' ? 1003 : 1001,
                    url: mockMode === 'partial' ? 'https://remotive.com/jobs/1003' : 'https://remotive.com/jobs/1001',
                    title: mockMode === 'partial' ? 'Product Manager, Platform' : 'Product Manager',
                    company_name: 'Acme Cloud',
                    candidate_required_location: 'Worldwide',
                    publication_date: new Date().toISOString(),
                    description: '<p>Lead product strategy.</p>',
                    job_type: 'full_time',
                  },
                ];
        return new Response(JSON.stringify({ jobs }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (url.includes('himalayas.app')) {
        const jobs =
          mockMode === 'empty' || mockMode === 'many'
            ? []
            : [
                {
                  guid: 'him-2001',
                  title: 'Product Manager, Growth',
                  companyName: 'Northstar Apps',
                  locationRestrictions: ['Israel', 'Worldwide'],
                  pubDate: Math.floor(Date.now() / 1000),
                  description: '<p>Growth PM role.</p>',
                  applicationLink: 'https://himalayas.app/jobs/2001',
                },
              ];
        return new Response(JSON.stringify({ jobs, totalCount: jobs.length }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      return new Response(JSON.stringify({ jobs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  });

  after(async () => {
    if (origFetch) globalThis.fetch = origFetch;
    if (prisma) await prisma.$disconnect();
  });

  // A run walks every chosen source with the polite one-second gap between them
  // (fetchers/source-order.ts), so nine sources take nine seconds before any CI
  // slowness: a ten-second budget failed main on 2026-12-29. Sixty leaves room.
  async function waitForRun(runId: string): Promise<void> {
    for (let i = 0; i < RUN_WAIT_POLLS; i++) {
      const res = await app.request(`/runs/fetch-now/${runId}/state`);
      const st = (await res.json()) as { stage: string };
      if (st.stage === 'done' || st.stage === 'error') return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Run ${runId} timed out`);
  }

  it('walks fresh onboarding without AI, rejects invalid sources, keeps >200 count accurate, and resumes on Screen 4', async () => {
    const root = await app.request('/');
    assert.equal(root.status, 303);
    assert.equal(root.headers.get('location'), '/welcome');

    // Screen 1 -> Screen 2
    const p1 = await app.request('/welcome/profile', form([['preferredName', 'Dana'], ['titleIds', 'product-manager'], ['titleMatching', 'strict']]));
    assert.equal(p1.headers.get('location'), '/welcome?step=place');

    // Screen 2 -> Screen 3
    const p2 = await app.request('/welcome/place', form([['residence', 'IL'], ['countries', 'IL'], ['workplace', 'REMOTE'], ['worldwideRemote', '1']]));
    assert.equal(p2.headers.get('location'), '/welcome?step=sources');

    // Unrelated manual fetch must NOT mark onboarding search complete
    const { recordCronRun } = await import('../jobs/cron-run.js');
    await recordCronRun('fetch-now', async () => ({ stats: { fetched: 10, sources: 1, sourcesFailed: 0 } }));
    const beforeSearch = await (await app.request('/welcome')).text();
    assert.match(beforeSearch, /Step 3 of 4/);

    // Invalid sourceKey rejected
    const bad = await app.request('/welcome/search', form([['sourceKey', 'company:99999']]));
    assert.equal(bad.headers.get('location'), '/welcome?step=sources');

    // Complete failure does NOT mark onboarding search complete
    mockMode = 'fail';
    const s3Html = await (await app.request('/welcome?step=sources')).text();
    const keys = [...s3Html.matchAll(/name="sourceKey" value="([^"]+)"/g)].map((m) => m[1]!);
    const failRes = await app.request('/welcome/search', form(keys.map((k) => ['sourceKey', k])));
    const failId = new URL(`http://127.0.0.1${failRes.headers.get('location')}`).searchParams.get('run')!;
    await waitForRun(failId);
    const afterFail = await (await app.request('/welcome')).text();
    assert.match(afterFail, /Step 3 of 4/);

    // Successful >200 jobs search reports accurate count (>200) and resumes on Screen 4 before completion
    mockMode = 'many';
    const s3Html2 = await (await app.request('/welcome?step=sources')).text();
    const keys2 = [...s3Html2.matchAll(/name="sourceKey" value="([^"]+)"/g)].map((m) => m[1]!);
    const manyRes = await app.request('/welcome/search', form(keys2.map((k) => ['sourceKey', k])));
    const manyUrl = manyRes.headers.get('location')!;
    const manyId = new URL(`http://127.0.0.1${manyUrl}`).searchParams.get('run')!;
    await waitForRun(manyId);

    // Simulating restart: GET /welcome (no ?step= or ?run=) lands on Screen 4 with accurate 210 count
    const resumed = await (await app.request('/welcome')).text();
    assert.match(resumed, /Step 4 of 4/);
    assert.match(resumed, />210</);
    // ADR 1079: no engine, so the funnel says scoring did not run, never a score of 0.
    assert.match(resumed, /data-stage="scored"><div class="[^"]*">[^<]*<\/div><div class="[^"]*">Did not run</);

    // Complete with manual-only preference
    const fin = await app.request('/welcome/finish', form([['cadence', 'manual']]));
    assert.equal(fin.status, 303);
    assert.equal(fin.headers.get('location'), '/jobs');
    const settings = await prisma.appSettings.findFirst();
    assert.equal(settings?.fetchingEnabled, false);
    assert.ok(settings?.setupCompletedAt !== null);
  });
});
