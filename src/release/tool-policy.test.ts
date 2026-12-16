import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { localRunner } from './local-runner';
import { ForbiddenCommand, classify, codesignIdentity, guarded, recordedRunner, type CommandRunner } from './tool-policy';

const spy = (): CommandRunner & { calls: string[] } => {
  const calls: string[] = [];
  return { calls, run: (c, a) => (calls.push(`${c} ${a.join(' ')}`), { status: 0, stdout: '', stderr: '' }) };
};

test('policy: Apple tools, live signing, the keychain tool and network programs are classified, local tools are local', () => {
  assert.equal(classify('xcrun', ['notarytool', 'submit', 'x.dmg']), 'apple');
  assert.equal(classify('/usr/bin/xcrun', ['stapler', 'staple', 'x.dmg']), 'apple');
  assert.equal(classify('spctl', ['--assess', 'x']), 'apple');
  assert.equal(classify('codesign', ['--force', '--sign', 'Developer ID Application: X (ABCDE12345)', 'a']), 'live-signing');
  assert.equal(classify('codesign', ['-s', 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', 'a']), 'live-signing');
  assert.equal(classify('codesign', ['--force', '--sign', '-', 'a']), 'local');
  assert.equal(classify('codesign', ['--verify', '--strict', 'a']), 'local');
  assert.equal(classify('security', ['find-identity']), 'keychain');
  for (const n of ['curl', 'scp', 'rsync', 'gh', 'ssh', 'aws', 'open']) assert.equal(classify(n, []), 'network', n);
  assert.equal(classify('git', ['push']), 'network');
  assert.equal(classify('git', ['rev-parse', 'HEAD']), 'local');
  assert.equal(classify('hdiutil', ['attach']), 'local');
  assert.equal(classify('some-new-tool', []), 'unknown');
});

test('policy: a guarded runner refuses every non-local class before the command starts, and its message carries no argument', () => {
  const inner = spy();
  const g = guarded(inner);
  for (const [c, a] of [
    ['xcrun', ['notarytool', 'submit', '/secret/path/x.dmg', '--keychain-profile', 'my-private-profile']],
    ['codesign', ['--force', '--sign', 'Developer ID Application: Real Person (ABCDE12345)', 'a']],
    ['security', ['find-generic-password']],
    ['curl', ['-T', 'x.dmg', 'https://example.invalid']],
    ['mystery', []],
  ] as [string, string[]][]) {
    assert.throws(() => g.run(c, a), (e: unknown) => e instanceof ForbiddenCommand && !/secret|private|Real Person|ABCDE/.test(e.message));
  }
  assert.deepEqual(inner.calls, [], 'nothing reached the runner');
  g.run('codesign', ['--force', '--sign', '-', 'a']);
  assert.equal(inner.calls.length, 1);
});

test('policy: a recorded replay answers Apple\'s tools without running anything, and says so', () => {
  const inner = spy();
  const calls: string[] = [];
  const replay = recordedRunner([{ match: (c, a) => c === 'xcrun' && a[0] === 'notarytool', result: { status: 0, stdout: '{}', stderr: '' } }], (c) => calls.push(c));
  const g = guarded({ run: (c, a) => (classify(c, a) === 'local' ? inner.run(c, a) : replay.run(c, a)) }, { replayOnly: new Set(['apple']) });
  assert.equal(g.run('xcrun', ['notarytool', 'submit']).stdout, '{}');
  assert.equal(replay.label, 'recorded');
  assert.equal(replay.run('xcrun', ['stapler', 'staple']).status, 127);
  assert.deepEqual(inner.calls, []);
  assert.throws(() => g.run('codesign', ['--sign', 'Developer ID Application: X (ABCDE12345)', 'a']), ForbiddenCommand);
});

test('release code: only local-runner.ts starts programs, and it is always inside the policy', () => {
  const dir = __dirname;
  const importers = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && /from 'node:child_process'|require\('node:child_process'\)/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(importers, ['local-runner.ts']);
  assert.match(fs.readFileSync(path.join(dir, 'local-runner.ts'), 'utf8'), /return guarded\(raw\)/);
});

test('local runner: it runs local tools and refuses Apple, live signing, the keychain and the network without starting them', () => {
  const r = localRunner();
  assert.match(r.run(process.execPath, ['--version']).stdout, /^v\d+/);
  assert.throws(() => r.run('xcrun', ['notarytool', 'submit', 'x']), ForbiddenCommand);
  assert.throws(() => r.run('codesign', ['--sign', 'Developer ID Application: X (ABCDE12345)', 'x']), ForbiddenCommand);
  assert.throws(() => r.run('security', ['find-identity']), ForbiddenCommand);
  assert.throws(() => r.run('curl', ['https://example.invalid']), ForbiddenCommand);
});

test('policy: every spelling of a Developer ID signature is live signing, and a keychain on codesign is the keychain', () => {
  assert.equal(classify('codesign', ['--force', '--sign=Developer ID Application: X (ABCDE12345)', 'a']), 'live-signing');
  assert.equal(classify('codesign', ['-fs', 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', 'a']), 'live-signing');
  assert.equal(classify('codesign', ['-vfs', 'X', 'a']), 'live-signing');
  assert.equal(classify('codesign', ['-fs', '-', 'a']), 'local');
  assert.equal(classify('codesign', ['--sign=-', 'a']), 'local');
  assert.equal(classify('codesign', ['--force', '--sign', '-', '--keychain', '/Users/x/login.keychain-db', 'a']), 'keychain');
  assert.equal(classify('codesign', ['-dvv', 'a']), 'local');
  assert.equal(codesignIdentity(['--verify', 'a']), undefined);
  assert.equal(codesignIdentity(['--sign']), '');
  assert.equal(codesignIdentity(['--', '-s', 'X']), undefined);
});

test('policy: a wrapper, a shell, an interpreter or code on the command line is never local', () => {
  for (const [c, a] of [
    ['sh', ['-c', 'xcrun notarytool submit x']],
    ['/usr/bin/env', ['xcrun', 'notarytool']],
    ['sudo', ['spctl', '--master-disable']],
    ['python3', ['-c', 'import urllib']],
    ['arch', ['-x86_64', 'xcrun']],
    ['npx', ['some-uploader']],
    ['node', ['-e', 'fetch("https://example.invalid")']],
    ['node', ['--eval=1']],
    ['node', ['--import', 'x.mjs', 'y.js']],
  ] as [string, string[]][]) assert.equal(classify(c, a), 'unknown', `${c} ${a.join(' ')}`);
  assert.equal(classify('node', ['script.js']), 'local');
});

test('policy: a remote address in any argument, a remote git verb or a non-local hdiutil verb is refused', () => {
  assert.equal(classify('hdiutil', ['attach', 'https://example.invalid/x.dmg']), 'network');
  assert.equal(classify('codesign', ['--sign', '-', '--timestamp=http://timestamp.example.invalid', 'a']), 'network');
  assert.equal(classify('ditto', ['smb://server/share', '/tmp/x']), 'network');
  for (const sub of ['fetch', 'clone', 'ls-remote', 'submodule', 'pull', 'push', 'remote']) assert.equal(classify('git', [sub]), 'network', sub);
  assert.equal(classify('git', ['-c', 'core.sshCommand=x', 'status']), 'unknown');
  assert.equal(classify('git', []), 'network');
  assert.equal(classify('hdiutil', ['internet-enable', 'x.dmg']), 'unknown');
  assert.equal(classify('hdiutil', ['create', '-srcfolder', 'a', 'b.dmg']), 'local');
  assert.equal(classify('codesign', ['--sign', '-', '--timestamp=none', 'a']), 'local');
  for (const n of ['transporter', 'iTMSTransporter', 'nscurl']) assert.equal(classify(n, []), 'network', n);
  assert.equal(classify('syspolicy_check', ['distribution', 'a']), 'apple');
});
