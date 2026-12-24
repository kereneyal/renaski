import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { modelAnswers, pullModel } from './pull';
import type { PullEvent } from './setup';

/*
 * pull.ts against a stand-in for Ollama on a loopback port: the stream read
 * across chunk boundaries, an error line, a stream cut short, and Cancel.
 */

async function server(handler: http.RequestListener): Promise<{ root: string; close: () => Promise<void> }> {
  const s = http.createServer(handler);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  return {
    root: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((r) => {
        s.closeAllConnections();
        s.close(() => r());
      }),
  };
}

test('pullModel reads the stream line by line, even when a line arrives in pieces', async () => {
  let body = '';
  const s = await server((req, res) => {
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('{"status":"pulling manifest"}\n{"status":"pulling a","digest":"a","to');
      res.write('tal":10,"completed":5}\n');
      res.end('{"status":"success"}');
    });
  });
  const events: PullEvent[] = [];
  await pullModel(s.root, 'qwen3:4b', new AbortController().signal, (e) => events.push(e));
  await s.close();
  assert.deepEqual(JSON.parse(body), { model: 'qwen3:4b', stream: true });
  assert.deepEqual(events.map((e) => e.status), ['pulling manifest', 'pulling a', 'success']);
  assert.equal(events[1]?.completed, 5);
});

test('pullModel throws Ollama’s own error line, and on a stream that ends before success', async () => {
  const failing = await server((_req, res) => {
    res.writeHead(200);
    res.end('{"status":"pulling manifest"}\n{"error":"no space left on device"}\n');
  });
  await assert.rejects(pullModel(failing.root, 'qwen3:4b', new AbortController().signal, () => {}), /no space left/);
  await failing.close();

  const short = await server((_req, res) => {
    res.writeHead(200);
    res.end('{"status":"pulling manifest"}\n');
  });
  await assert.rejects(pullModel(short.root, 'qwen3:4b', new AbortController().signal, () => {}), /ended before success/);
  await short.close();
});

test('Cancel closes the connection mid-download', async () => {
  const s = await server((_req, res) => {
    res.writeHead(200);
    res.write('{"status":"pulling a","digest":"a","total":10,"completed":1}\n');
    // …and never another byte.
  });
  const ctrl = new AbortController();
  const pulling = pullModel(s.root, 'qwen3:4b', ctrl.signal, () => ctrl.abort());
  await assert.rejects(pulling);
  assert.equal(ctrl.signal.aborted, true);
  await s.close();
});

test('modelAnswers sends a fixed text only and reads a reply as loaded', async () => {
  let sent = '';
  const ok = await server((req, res) => {
    req.on('data', (c) => (sent += c));
    req.on('end', () => res.end('{"message":{"role":"assistant","content":"OK"},"done":true}'));
  });
  assert.deepEqual(await modelAnswers(ok.root, 'qwen3:4b', new AbortController().signal), { ok: true });
  await ok.close();
  const body = JSON.parse(sent);
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].content, 'Reply with the word OK.');

  const refused = await server((_req, res) => {
    res.writeHead(500);
    res.end('{"error":"model requires more system memory"}');
  });
  assert.deepEqual(await modelAnswers(refused.root, 'qwen3:4b', new AbortController().signal), { ok: false, message: 'model requires more system memory' });
  await refused.close();
});
