import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeRecoveredRunSummary } from './store';
import { loadDiscoverLatestRun } from '../web/routes/discover';

describe('computeRecoveredRunSummary — deterministic stale run classification', () => {
  it('Scenario 1: stale run with no completed sources -> FAILED', () => {
    const res = computeRecoveredRunSummary({ sourcesQueried: 5 }, []);
    assert.equal(res.status, 'FAILED');
    assert.equal(res.sourcesSucceeded, 0);
    assert.equal(res.sourcesFailed, 5);
    assert.equal(res.interrupted, 5);
    assert.equal(res.jobsFetched, 0);
    assert.equal(res.jobsMatched, 0);
    assert.ok(res.errorSummary?.includes('interrupted'));
  });

  it('Scenario 2: some succeeded and missing (interrupted) sources -> PARTIAL', () => {
    const res = computeRecoveredRunSummary({ sourcesQueried: 5 }, [
      { status: 'ok', jobsFetched: 20, jobsMatched: 3, errorKind: null, errorDetail: null },
      { status: 'empty', jobsFetched: 0, jobsMatched: 0, errorKind: null, errorDetail: null },
    ]);
    assert.equal(res.status, 'PARTIAL');
    assert.equal(res.sourcesSucceeded, 2);
    assert.equal(res.sourcesFailed, 3);
    assert.equal(res.interrupted, 3);
    assert.equal(res.jobsFetched, 20);
    assert.equal(res.jobsMatched, 3);
    assert.equal(res.sourcesSucceeded + res.sourcesFailed, 5);
  });

  it('Scenario 3: some succeeded plus explicit failure -> PARTIAL', () => {
    const res = computeRecoveredRunSummary({ sourcesQueried: 3 }, [
      { status: 'ok', jobsFetched: 12, jobsMatched: 2, errorKind: null, errorDetail: null },
      { status: 'network', jobsFetched: 0, jobsMatched: 0, errorKind: 'network', errorDetail: 'ETIMEDOUT' },
    ]);
    assert.equal(res.status, 'PARTIAL');
    assert.equal(res.sourcesSucceeded, 1);
    assert.equal(res.sourcesFailed, 2);
    assert.equal(res.interrupted, 1);
    assert.ok(res.errorSummary?.includes('ETIMEDOUT'));
  });

  it('Scenario 4: all queried sources completed successfully before final update -> OK', () => {
    const res = computeRecoveredRunSummary({ sourcesQueried: 2 }, [
      { status: 'ok', jobsFetched: 10, jobsMatched: 1, errorKind: null, errorDetail: null },
      { status: 'not_modified', jobsFetched: 0, jobsMatched: 0, errorKind: null, errorDetail: null },
    ]);
    assert.equal(res.status, 'OK');
    assert.equal(res.sourcesSucceeded, 2);
    assert.equal(res.sourcesFailed, 0);
    assert.equal(res.interrupted, 0);
    assert.equal(res.errorSummary, null);
  });

  it('Scenario 5: all completed sources failed -> FAILED', () => {
    const res = computeRecoveredRunSummary({ sourcesQueried: 2 }, [
      { status: 'server', jobsFetched: 0, jobsMatched: 0, errorKind: 'server', errorDetail: 'HTTP 500' },
      { status: 'slug_gone', jobsFetched: 0, jobsMatched: 0, errorKind: 'slug_gone', errorDetail: 'HTTP 404' },
    ]);
    assert.equal(res.status, 'FAILED');
    assert.equal(res.sourcesSucceeded, 0);
    assert.equal(res.sourcesFailed, 2);
    assert.equal(res.interrupted, 0);
  });

  it('Scenario 17: sourcesQueried = 0 preserves zero-runnable-target OK semantics', () => {
    const res = computeRecoveredRunSummary({ sourcesQueried: 0 }, []);
    assert.equal(res.status, 'OK');
    assert.equal(res.sourcesSucceeded, 0);
    assert.equal(res.sourcesFailed, 0);
    assert.equal(res.errorSummary, null);
  });
});

describe('loadDiscoverLatestRun — GET /discover read-time recovery', () => {
  it('Scenario 12: recovers stale RUNNING run and reloads updated terminal run', async () => {
    let calls = 0;
    const staleRun = { id: 10, status: 'RUNNING' } as any;
    const recoveredRun = { id: 10, status: 'PARTIAL', errorSummary: 'Run interrupted before completion' } as any;

    const result = await loadDiscoverLatestRun(1, {
      getLatest: async () => (calls++ === 0 ? staleRun : recoveredRun),
      recoverStale: async () => ({
        lockBusy: false,
        recoveredCount: 1,
        runs: [
          {
            runId: 10,
            previousStatus: 'RUNNING',
            recoveredStatus: 'PARTIAL',
            sourcesQueried: 3,
            sourcesSucceeded: 1,
            sourcesFailed: 2,
            interrupted: 2,
          },
        ],
      }),
    });
    assert.equal(result?.status, 'PARTIAL');
    assert.equal(calls, 2);
  });

  it('Scenario 13: during live run (lockBusy=true) performs no mutation and returns RUNNING unchanged', async () => {
    let calls = 0;
    const liveRun = { id: 11, status: 'RUNNING' } as any;
    const result = await loadDiscoverLatestRun(1, {
      getLatest: async () => {
        calls++;
        return liveRun;
      },
      recoverStale: async () => ({ lockBusy: true, recoveredCount: 0, runs: [] }),
    });
    assert.equal(result?.status, 'RUNNING');
    assert.equal(calls, 1);
  });
});
