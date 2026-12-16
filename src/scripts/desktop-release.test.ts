import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

/*
 * The release command has no executable live path in B2a (ADR 1064, P3-M1b2a): every
 * flag that asks for Developer ID signing, notarization, an upload or a distribution
 * is refused with exit 3 before anything else happens, whatever else is on the line.
 */

const script = path.resolve(__dirname, 'desktop-release.ts');
const run = (args: string[]): { status: number | null; stderr: string; stdout: string } => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', script, ...args], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '' } });
  return { status: r.status, stderr: r.stderr, stdout: r.stdout };
};

test('release command: every request for the real thing is refused with exit 3, and nothing runs', () => {
  for (const flag of ['--release', '--live', '--execute', '--sign', '--sign-live', '--developer-id', '--notarize', '--submit', '--staple', '--upload', '--publish', '--distribute', '--authorize-notarization']) {
    const r = run([flag]);
    assert.equal(r.status, 3, flag);
    assert.match(r.stderr, /Refused: .*asks for live Developer ID signing, notarization, an upload or a distribution/, flag);
    assert.equal(r.stdout, '', flag);
  }
});

test('release command: a live request mixed with a rehearsal flag is still refused', () => {
  for (const args of [['--dry-run', '--notarize'], ['--engineering', '--developer-id', '--source', '.', '--arch', 'arm64', '--out', '/nonexistent'], ['--release', '--dry-run']]) {
    const r = run(args);
    assert.equal(r.status, 3, args.join(' '));
    assert.equal(r.stdout, '');
  }
});

test('release command: its refusal and its usage never print an identity, a profile or a path', () => {
  const r = run(['--release']);
  assert.ok(!/Developer ID Application:|keychain-profile|\/Users\//.test(r.stderr));
});

test('release command: a live request written as --flag=value is refused the same way', () => {
  for (const arg of ['--notarize=yes', '--upload=https://example.invalid', '--release=true', '--developer-id=ABCDE12345']) {
    const r = run([arg]);
    assert.equal(r.status, 3, arg);
    assert.equal(r.stdout, '', arg);
  }
});

test('release command: --gates reports every gate as a release would judge it, holds none without release evidence, and exits 1', () => {
  const r = run(['--gates']);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /0 of 22 gates hold\. HOLD: this is not releasable\./);
  assert.deepEqual(r.stdout.split('\n').filter((l) => /^\s+HOLDS\b/.test(l)).map((l) => l.trim().split(/\s+/)[3]), []);
  assert.match(r.stdout, /electronVersion=45\.6\.1/);
  assert.match(r.stdout, /chromiumVersion=156\.0\.8078\.129/);
  assert.match(r.stdout, /openssl-review/);
  assert.match(r.stdout, /bundleId=io\.github\.kereneyal\.renaski/);
  assert.match(r.stdout, /iconSha256=a7904ba01f10da26ce67320301251428168f9068b814e1622083d9f67774c881/, 'the approved icon\'s digest is the subject icon-rights is bound to');
  assert.ok(!/^\s+- icon:/m.test(r.stdout), 'the icon is no longer a readiness problem');
  assert.ok(!/^\s+- identity:/m.test(r.stdout), 'the permanent identity is no longer a readiness problem');
});
