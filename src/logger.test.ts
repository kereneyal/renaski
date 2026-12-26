import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import pino from 'pino';
import { logger, logOutput } from './logger';

describe('logOutput: how log lines are written', () => {
  it('production writes JSON', () => {
    assert.equal(logOutput('production', false), 'json');
    assert.equal(logOutput('production', true), 'json');
  });

  it('a person at a terminal gets readable lines through the worker transport', () => {
    assert.equal(logOutput('development', false), 'pretty-worker');
  });

  it('under the test runner the readable lines are written inline, never through a worker', () => {
    assert.equal(logOutput('development', true), 'pretty-inline');
    assert.equal(logOutput('test', true), 'pretty-inline');
  });
});

/* The hang of CI run #1354: a test file that logged just before its last test ended never exited. */
describe('a test process that logs still exits', () => {
  it('the logger in a test file starts no worker thread', () => {
    const stream = (logger as unknown as Record<symbol, object>)[pino.symbols.streamSym] as object;
    // pino's worker transport is a ThreadStream, the one stream that holds a `worker`.
    assert.ok(!('worker' in stream), 'the logger writes through a worker thread');
  });

  it('eight processes that log a warning and end all exit by themselves', async () => {
    const CHILDREN = 8;
    const DEADLINE_MS = 30_000;
    const script = `require(${JSON.stringify(join(__dirname, 'logger.ts'))}).logger.warn({ reason: 'quota' }, 'a line written just before the end');`;
    const children = Array.from({ length: CHILDREN }, () =>
      spawn(process.execPath, ['--import', 'tsx', '-e', script], {
        env: { ...process.env, NODE_TEST_CONTEXT: 'child' },
        stdio: ['ignore', 'ignore', 'ignore'],
      }),
    );
    const exits = children.map((child) => new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code))));
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<'deadline'>((resolve) => { timer = setTimeout(() => resolve('deadline'), DEADLINE_MS); });
    try {
      const outcome = await Promise.race([Promise.all(exits), deadline]);
      assert.notEqual(outcome, 'deadline', `a process that logged did not exit within ${DEADLINE_MS / 1000} s`);
      assert.deepEqual(outcome, Array(CHILDREN).fill(0));
    } finally {
      clearTimeout(timer);
      // Only on failure: the children this test started, by their own handles.
      for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  });
});
