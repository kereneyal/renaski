import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LIVE_REFUSED_EXIT, LIVE_SIGNING_ENABLED, liveRequests } from './live-refusal';
import { signApp } from './sign';
import { SigningRefusal } from './commands';

/*
 * ADR 1064, B2a. Every live request is refused with exit 3 before any
 * configuration, keychain, tool or artifact is touched. The script tests run
 * the real commands with fake `codesign`, `security`, `xcrun` and `notarytool`
 * on PATH that only record their calls: nothing reaches Apple, a keychain or a
 * network, and a fake that is called fails the test.
 */

const TSX = require.resolve('tsx');
const ROOT = path.resolve(__dirname, '..', '..');
const IDENTITY = 'Developer ID Application: Synthetic Test (ABCDE12345)';
const LIVE_FLAGS = ['--execute', '--EXECUTE', '--execute=1', '---execute', '--live', '--developer-id', '--notarize', '--notarize=yes',
  '--staple', '--upload', '--publish', '--sign', '--sign-live', '--release', '--submit', '--distribute', '--authorize-notarization', '--notarize_now'];

test('live requests are found in every spelling, and values are never requests', () => {
  for (const f of LIVE_FLAGS) assert.deepEqual(liveRequests(['--app', 'x', f]), [f], f);
  assert.deepEqual(liveRequests(['--app', 'execute', '--arch', 'arm64', '--plan']), []);
  assert.deepEqual(liveRequests(['--app', '/Users/me/release/Renaski.app', '--arch', 'arm64', '--out', 'release-out']), []);
  assert.equal(LIVE_REFUSED_EXIT, 3);
  assert.equal(LIVE_SIGNING_ENABLED, false);
});

/** A synthetic app with one Mach-O file and a fake toolchain that records every call and never touches a file. */
function sandbox(): { root: string; app: string; bin: string; log: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-live-refusal-'));
  const app = path.join(root, 'Renaski.app');
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  fs.copyFileSync('/usr/bin/true', path.join(app, 'Contents', 'MacOS', 'Renaski'));
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Renaski</string></dict></plist>');
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'calls.log');
  fs.mkdirSync(bin);
  for (const tool of ['codesign', 'security', 'xcrun', 'notarytool', 'stapler']) {
    const file = path.join(bin, tool);
    fs.writeFileSync(file, `#!/bin/sh\necho "${tool} $*" >> "${log}"\nexit 0\n`);
    fs.chmodSync(file, 0o755);
  }
  return { root, app, bin, log };
}

function tree(dir: string): string {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${path.relative(dir, p)}:${fs.statSync(p).size}:${fs.readFileSync(p).length}`);
    }
  };
  walk(dir);
  return out.sort().join('\n');
}

function runScript(script: string, args: string[], env: Record<string, string>, bin: string) {
  return spawnSync(process.execPath, ['--import', TSX, path.join(ROOT, 'src', 'scripts', script), ...args], {
    cwd: ROOT,
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: os.tmpdir(), ...env },
    encoding: 'utf8',
  });
}

const FULL_ENV = { RENASKI_SIGN_IDENTITY: IDENTITY, RENASKI_SIGN_TEAM_ID: 'ABCDE12345', RENASKI_NOTARY_PROFILE: 'synthetic-profile' };

test('desktop:sign refuses every live request with exit 3, even with a complete identity, fake tools on PATH and a valid app', () => {
  for (const flag of LIVE_FLAGS) {
    const s = sandbox();
    const before = tree(s.app);
    const run = runScript('desktop-sign.ts', ['--app', s.app, '--arch', 'arm64', flag], FULL_ENV, s.bin);
    assert.equal(run.status, LIVE_REFUSED_EXIT, `${flag}: exit ${run.status}\n${run.stderr}`);
    assert.match(run.stderr, /Refused: /, flag);
    assert.equal(fs.existsSync(s.log), false, `${flag}: a signing tool was started`);
    assert.equal(tree(s.app), before, `${flag}: the artifact changed`);
    assert.equal(`${run.stdout}${run.stderr}`.includes(IDENTITY), false, `${flag}: the identity was printed`);
    assert.equal(`${run.stdout}${run.stderr}`.includes('ABCDE12345'), false, `${flag}: the Team ID was printed`);
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

// The plan needs macOS (the command refuses other platforms with exit 2 before reading anything).
test('desktop:sign with no live request prints the plan and runs no tool', { skip: process.platform !== 'darwin' && 'the plan runs on macOS only' }, () => {
  const s = sandbox();
  const run = runScript('desktop-sign.ts', ['--app', s.app, '--arch', 'arm64', '--plan'], FULL_ENV, s.bin);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Nothing was signed/);
  assert.equal(fs.existsSync(s.log), false, 'the plan started a tool');
  fs.rmSync(s.root, { recursive: true, force: true });
});

test('desktop:notarize refuses a live request with exit 3 and sends nothing', () => {
  for (const flag of ['--execute', '--upload', '--submit', '--staple', '--notarize']) {
    const s = sandbox();
    const run = runScript('desktop-notarize.ts', ['--app', s.app, '--dmg', path.join(s.root, 'x.dmg'), flag], FULL_ENV, s.bin);
    assert.equal(run.status, LIVE_REFUSED_EXIT, `${flag}: ${run.stderr}`);
    assert.equal(fs.existsSync(s.log), false, `${flag}: a tool was started`);
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});

test('desktop:release refuses a live request with exit 3, before anything else', () => {
  const run = spawnSync(process.execPath, ['--import', TSX, path.join(ROOT, 'src', 'scripts', 'desktop-release.ts'), '--gates', '--notarize'], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH!, HOME: os.tmpdir() } });
  assert.equal(run.status, LIVE_REFUSED_EXIT, run.stderr);
  assert.match(run.stderr, /Refused: --notarize/);
});

test('signApp refuses a Developer ID release configuration while live signing is off, and starts no tool', () => {
  const s = sandbox();
  const prev = process.env.PATH;
  process.env.PATH = `${s.bin}:${prev}`;
  try {
    assert.throws(
      () => signApp(s.app, { hardened: true, release: { identity: IDENTITY, teamId: 'ABCDE12345', timestampUrl: 'http://timestamp.apple.com/ts01' } }),
      SigningRefusal,
    );
    assert.equal(fs.existsSync(s.log), false, 'a codesign was started');
  } finally {
    process.env.PATH = prev;
    fs.rmSync(s.root, { recursive: true, force: true });
  }
});
