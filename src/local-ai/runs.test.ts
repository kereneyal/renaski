import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelRun, clearRun, currentRun, runActive, settled, startRun, type RunIo } from './runs';

interface Calls {
  enabled: string[];
  logs: Array<Record<string, unknown>>;
}

function io(over: Partial<RunIo> = {}): { io: RunIo; calls: Calls } {
  const calls: Calls = { enabled: [], logs: [] };
  return {
    calls,
    io: {
      pull: async (_model, _signal, onEvent) => {
        onEvent({ status: 'pulling manifest' });
        onEvent({ status: 'pulling a', digest: 'a', total: 100, completed: 100 });
        onEvent({ status: 'success' });
      },
      verify: async () => ({ ok: true }),
      enable: async (model) => {
        calls.enabled.push(model);
      },
      log: (fields) => calls.logs.push(fields),
      ...over,
    },
  };
}

async function finish(): Promise<void> {
  await settled();
  clearRun();
}

test('a run downloads, checks the model answers, then puts it to work', async () => {
  const { io: deps, calls } = io();
  assert.equal(startRun('qwen3:4b', deps), true);
  await settled();
  const run = currentRun();
  assert.equal(run?.phase, 'ready');
  assert.equal(run?.percent, 100);
  assert.deepEqual(calls.enabled, ['qwen3:4b']);
  assert.deepEqual(calls.logs, [{ model: 'qwen3:4b', phase: 'ready' }]);
  await finish();
  assert.equal(currentRun(), null);
});

test('one run at a time: a second start while one runs is refused', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { io: deps } = io({ pull: () => gate });
  assert.equal(startRun('qwen3:4b', deps), true);
  assert.equal(runActive(), true);
  assert.equal(startRun('qwen3:8b', deps), false);
  clearRun();
  assert.notEqual(currentRun(), null, 'a run in flight is not forgotten');
  release();
  await finish();
});

test('cancel closes the download: cancelled, nothing switched on', async () => {
  const { io: deps, calls } = io({
    pull: (_m, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('This operation was aborted')));
      }),
  });
  startRun('qwen3:4b', deps);
  assert.equal(cancelRun(), true);
  await settled();
  assert.equal(currentRun()?.phase, 'cancelled');
  assert.deepEqual(calls.enabled, []);
  assert.equal(cancelRun(), false, 'nothing left to cancel');
  await finish();
});

test('a failed download keeps the kind only; the message never reaches the log', async () => {
  const { io: deps, calls } = io({
    pull: async () => {
      throw new Error('write C:\\Users\\secret-name\\.ollama: no space left on device');
    },
  });
  startRun('qwen3:4b', deps);
  await settled();
  assert.equal(currentRun()?.phase, 'failed');
  assert.equal(currentRun()?.failure, 'disk');
  assert.deepEqual(calls.enabled, []);
  assert.deepEqual(calls.logs, [{ model: 'qwen3:4b', phase: 'failed', failure: 'disk' }]);
  assert.doesNotMatch(JSON.stringify(calls.logs), /secret-name/);
  await finish();
});

test('a model that does not load is not switched on', async () => {
  const { io: deps, calls } = io({ verify: async () => ({ ok: false, message: 'model requires more system memory' }) });
  startRun('qwen3:8b', deps);
  await settled();
  assert.equal(currentRun()?.failure, 'notLoaded');
  assert.deepEqual(calls.enabled, []);
  await finish();
});

test('a lost connection while downloading reads as the network', async () => {
  const { io: deps } = io({
    pull: async () => {
      throw new Error('fetch failed');
    },
  });
  startRun('qwen3:4b', deps);
  await settled();
  assert.equal(currentRun()?.failure, 'network');
  await finish();
});
