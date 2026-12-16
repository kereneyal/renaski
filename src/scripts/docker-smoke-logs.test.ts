import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The restart and fatal-start checks of scripts/docker-smoke.sh. They read the container log into a variable first,
// because `docker logs | grep -q` under `set -o pipefail` fails after a match: grep exits early, docker logs gets
// SIGPIPE, and the pipeline reports failure although the text is there. These tests run the script's own lines.
const SCRIPT = path.resolve(__dirname, '..', '..', 'scripts', 'docker-smoke.sh');
const script = fs.readFileSync(SCRIPT, 'utf8');

/** The two lines of the script that check the restart, from its first `RESTART_LOGS=` to the grep after it. */
function restartCheck(): string {
  const lines = script.split('\n');
  const i = lines.findIndex((l) => l.startsWith('RESTART_LOGS='));
  assert.ok(i >= 0 && lines[i + 1]?.startsWith('grep -q'), 'the restart check is the captured form');
  return `${lines[i]}\n${lines[i + 1]}`;
}

/** Runs the check against a fake `docker logs` that prints `log` and exits with `status`, under the script's shell options. */
function run(check: string, log: string, status = 0): { code: number; out: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docker-smoke-logs-'));
  try {
    fs.writeFileSync(path.join(dir, 'log.txt'), log);
    fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh\ncat "${dir}/log.txt"\nexit ${status}\n`, { mode: 0o755 });
    const snippet = [
      'set -euo pipefail',
      'fail() { echo "FAIL: $1"; exit 1; }',
      'APP=app',
      check,
      'echo PASSED',
    ].join('\n');
    const r = spawnSync('bash', ['-c', snippet], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
    return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const EXPECTED = 'init: schema up to date (migration runner)';
const big = (match: boolean): string => `${'x'.repeat(200)}\n`.repeat(40_000) + (match ? `{"msg":"${EXPECTED}"}\n` : '') + 'end\n';

test('a match present in a large log passes, every time (no SIGPIPE false negative)', () => {
  const check = restartCheck();
  for (let i = 0; i < 5; i++) {
    const r = run(check, big(true));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /PASSED/);
  }
});

test('a match missing from the log fails the check', () => {
  const r = run(restartCheck(), big(false));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /FAIL: restart did not report the schema up to date/);
});

test('a docker logs failure fails the check, even when the text would match', () => {
  const r = run(restartCheck(), EXPECTED, 1);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /FAIL: docker logs failed after the restart/);
});

test('the script has no docker logs piped into grep -q (the SIGPIPE pattern)', () => {
  assert.equal(/docker logs[^\n]*\|\s*grep\s+-q/.test(script), false);
});
