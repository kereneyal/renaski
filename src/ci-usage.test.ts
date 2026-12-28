import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobMinutes, ledgerMarkdown, runnerOs, tallyRuns, type UsageRun } from './ci-usage';

const job = (labels: string[], start: string | null, end: string | null) => ({ name: 'j', labels, startedAt: start, completedAt: end });

test('a job is billed in whole minutes, rounded up; one that never ran costs nothing', () => {
  assert.equal(jobMinutes(job(['ubuntu-latest'], '2026-12-27T10:00:00Z', '2026-12-27T10:00:01Z')), 1);
  assert.equal(jobMinutes(job(['ubuntu-latest'], '2026-12-27T10:00:00Z', '2026-12-27T10:15:30Z')), 16);
  assert.equal(jobMinutes(job(['ubuntu-latest'], '2026-12-27T10:00:00Z', '2026-12-27T10:00:00Z')), 0);
  assert.equal(jobMinutes(job(['ubuntu-latest'], null, '2026-12-27T10:00:00Z')), 0);
  // A skipped job can report an end before its start.
  assert.equal(jobMinutes(job(['ubuntu-latest'], '2026-12-27T10:00:05Z', '2026-12-27T10:00:00Z')), 0);
});

test('the runner OS comes from the labels', () => {
  assert.equal(runnerOs(['windows-latest']), 'windows');
  assert.equal(runnerOs(['macos-latest']), 'macos');
  assert.equal(runnerOs(['ubuntu-24.04']), 'linux');
  assert.equal(runnerOs([]), 'linux');
});

test('gross is each runner minute at its own rate; credits and net are never estimated', () => {
  const runs: UsageRun[] = [
    {
      id: 1,
      workflow: 'CI',
      event: 'pull_request',
      branch: 'b',
      conclusion: 'success',
      createdAt: '2026-12-27T10:00:00Z',
      jobs: [job(['ubuntu-latest'], '2026-12-27T10:00:00Z', '2026-12-27T10:10:00Z'), job(['macos-latest'], '2026-12-27T10:00:00Z', '2026-12-27T10:01:00Z')],
    },
    {
      id: 2,
      workflow: 'Windows',
      event: 'push',
      branch: 'main',
      conclusion: 'failure',
      createdAt: '2026-12-27T11:00:00Z',
      jobs: [job(['windows-latest'], '2026-12-27T11:00:00Z', '2026-12-27T11:03:00Z')],
    },
  ];
  const r = tallyRuns(runs);
  assert.equal(r.total.runs, 2);
  assert.equal(r.total.minutes, 14);
  assert.ok(Math.abs(r.total.usd - (10 * 0.006 + 0.062 + 3 * 0.01)) < 1e-9);
  assert.ok(Math.abs(r.byOs.windows.usd - 0.03) < 1e-9);
  assert.equal(r.byWorkflow.get('CI')!.minutes, 11);
  assert.equal(r.byConclusion.get('failure')!.runs, 1);
  const md = ledgerMarkdown('o/r', '2026-12-27', '2026-12-28', r);
  assert.match(md, /Measured: 2 runs, 14 runner minutes \(Linux 10, Windows 3, macOS 1\)\./);
  assert.match(md, /Gross at the runner rates \(estimate\): \$0\.15\. Credits and net come from the billing report/);
  assert.doesNotMatch(md, /quota/i);
});
