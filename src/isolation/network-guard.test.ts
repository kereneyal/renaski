import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { promisify } from 'node:util';
import { fetchTargetHost, fetchTargetPort, isLoopbackHost, reservedLoopbackPort, socketTargetPort, NetworkIsolationError, networkGuardInstalled, programRefused, socketTargetHost } from './network-guard';

// The bootstrap (src/test-isolation-enforce.ts) installed the guard for this
// process: these tests are the negative proof that nothing a test does leaves
// the machine (ADR 1077). No request below gets past the guard.

const outside = (err: unknown) => err instanceof NetworkIsolationError || (err instanceof Error && /network isolation/.test(String(err.message) + String((err as { cause?: Error }).cause?.message)));

describe('the network guard is on for every test', () => {
  it('is installed by the test bootstrap', () => {
    assert.equal(networkGuardInstalled(), true);
  });

  it('refuses fetch to Gmail, Telegram, Discord, an AI vendor and a telemetry host', async () => {
    for (const url of ['https://gmail.googleapis.com/gmail/v1/users/me/messages', 'https://api.telegram.org/bot1/sendMessage', 'https://discord.com/api/webhooks/1/x', 'https://api.anthropic.com/v1/messages', 'https://telemetry.example.com/v1']) {
      const before = process.exitCode;
      await assert.rejects(fetch(url, { method: 'POST', body: '{}' }), outside, url);
      process.exitCode = before;
    }
  });

  it('refuses a raw socket and http.request to an outside address', () => {
    const before = process.exitCode;
    assert.throws(() => net.connect({ host: '93.184.216.34', port: 443 }), outside);
    assert.throws(() => http.request({ host: 'example.com', port: 80 }).end(), outside);
    process.exitCode = before;
  });

  it('refuses a local AI server and a live dashboard on loopback: no real AI call, no write to an install', async () => {
    for (const url of ['http://127.0.0.1:11434/api/chat', 'http://localhost:1234/v1/chat/completions', 'http://127.0.0.1:4748/settings/schedule', 'http://localhost:4747/health']) {
      const before = process.exitCode;
      await assert.rejects(fetch(url, { method: 'POST', body: '{}' }), outside, url);
      process.exitCode = before;
    }
    const before = process.exitCode;
    assert.throws(() => net.connect({ host: '127.0.0.1', port: 11434 }), outside);
    assert.throws(() => http.request({ host: 'localhost', port: 4748, path: '/' }).end(), outside);
    process.exitCode = before;
  });

  it('answers an AI CLI or a mail program as not installed: nothing runs', async () => {
    for (const p of ['claude', '/usr/local/bin/codex', 'gemini', 'agy', 'sendmail', 'security']) {
      const r = childProcess.spawnSync(p, ['--version']);
      assert.equal((r.error as NodeJS.ErrnoException | undefined)?.code, 'ENOENT', p);
    }
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => childProcess.execFile('claude', ['--version'], (e) => resolve(e as NodeJS.ErrnoException | null)));
    assert.equal(err?.code, 'ENOENT');
    // promisify(execFile) goes through execFile's own promisified form, which is guarded too.
    await assert.rejects(promisify(childProcess.execFile)('codex', ['--version']), (e: NodeJS.ErrnoException) => e.code === 'ENOENT');
    const exec = await new Promise<Error | null>((resolve) => childProcess.exec('claude --version', (e) => resolve(e)));
    assert.ok(exec, 'exec of a refused program fails');
  });

  it('still runs an ordinary program', () => {
    assert.equal(childProcess.spawnSync(process.execPath, ['-e', 'process.stdout.write("ok")'], { encoding: 'utf8' }).stdout, 'ok');
  });

  it('lets loopback through: a server on this machine still answers', async () => {
    const server = http.createServer((_req, res) => res.end('ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    try {
      assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok');
    } finally {
      server.close();
    }
  });
});

describe('what counts as this machine', () => {
  it('loopback names and addresses', () => {
    for (const h of ['localhost', '127.0.0.1', '127.8.0.1', '::1', '[::1]', 'app.localhost', undefined, '']) assert.equal(isLoopbackHost(h), true, String(h));
    for (const h of ['example.com', '10.0.0.1', '192.168.1.2', 'localhost.example.com', '0.0.0.0.example']) assert.equal(isLoopbackHost(h), false, h);
  });
  it('reads the host off every fetch argument shape', () => {
    assert.equal(fetchTargetHost('https://a.example/x'), 'a.example');
    assert.equal(fetchTargetHost(new URL('http://127.0.0.1:1/')), '127.0.0.1');
    assert.equal(fetchTargetHost({ url: 'https://b.example/' }), 'b.example');
    assert.equal(fetchTargetHost('not a url'), null);
  });
  it('reads the host off every Socket#connect shape', () => {
    assert.deepEqual(socketTargetHost([{ host: 'x.example', port: 1 }]), { local: false, host: 'x.example' });
    assert.deepEqual(socketTargetHost([[{ host: 'y.example', port: 1 }, null]]), { local: false, host: 'y.example' });
    assert.deepEqual(socketTargetHost([443, 'z.example']), { local: false, host: 'z.example' });
    assert.deepEqual(socketTargetHost(['/tmp/.s.PGSQL.5432']), { local: true });
    assert.deepEqual(socketTargetHost([{ path: '/tmp/sock' }]), { local: true });
  });
  it('reads the port, and knows which loopback ports are kept', () => {
    assert.equal(fetchTargetPort('http://127.0.0.1:11434/x'), 11434);
    assert.equal(fetchTargetPort('https://example.com/'), 443);
    assert.equal(socketTargetPort([{ host: '127.0.0.1', port: 4748 }]), 4748);
    assert.equal(socketTargetPort([[{ port: '1234' }]]), 1234);
    assert.equal(socketTargetPort([5432, '127.0.0.1']), 5432);
    assert.notEqual(reservedLoopbackPort(11434), null);
    assert.equal(reservedLoopbackPort(54321), null);
  });

  it('names the programs by their base name, on every platform', () => {
    assert.equal(programRefused('C:\\npm\\claude.cmd'), true);
    assert.equal(programRefused('/opt/bin/Codex'), true);
    assert.equal(programRefused('claude --version'), true);
    assert.equal(programRefused('/Users/x/Application Support/bin/gemini'), true);
    assert.equal(programRefused('git'), false);
    assert.equal(programRefused(process.execPath), false);
  });
});
