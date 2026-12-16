import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askForJson, safeParseError } from './ai-json';
import { logger } from './logger';
import type { AiCallRequest, AiCallResult } from './ai-runtime';
import { extractJson, jsonFailure, type ParseResult } from './text-utils';

const REQ: AiCallRequest = { system: 's', user: 'u', maxTokens: 100, label: 'resume-scan', role: 'resume' };

/** A runtime that answers from a script; null means "no engine answered". Call n wrote ledger row n; `marked` keeps the rows turned `unparsed`. */
function runtime(replies: (string | null)[]) {
  const calls: AiCallRequest[] = [];
  const marked: number[][] = [];
  return {
    calls,
    marked,
    complete: async (req: AiCallRequest): Promise<AiCallResult | null> => {
      calls.push(req);
      const text = replies[calls.length - 1] ?? null;
      return text === null ? null : { text, providerId: 'anthropic_api', model: 'm', viaFallback: calls.length > 1, ledgerIds: [calls.length] };
    },
    unparsed: async (result: AiCallResult): Promise<void> => {
      marked.push(result.ledgerIds);
    },
  };
}

const parse = (text: string): ParseResult<{ n: number }> => {
  const json = extractJson(text) as { n?: unknown } | null;
  if (json === null) return jsonFailure(text);
  return typeof json.n === 'number' ? { ok: true, data: { n: json.n } } : { ok: false, error: 'no n' };
};

test('askForJson returns the parsed reply with the engine marker', async () => {
  const ai = runtime(['{"n":1}']);
  const answer = await askForJson(ai, REQ, parse);
  assert.deepEqual(answer?.data, { n: 1 });
  assert.equal(answer?.model, 'm');
  assert.equal(answer?.attempt, 0);
  assert.equal(answer?.chars, 7);
  assert.equal(ai.calls.length, 1);
  assert.deepEqual(ai.marked, [], 'a reply that parsed stays `ok` on the ledger');
});

test('askForJson retries once when the reply did not fit the schema, and names a fallback engine', async () => {
  const ai = runtime(['{"x":1}', '{"n":2}']);
  const answer = await askForJson(ai, REQ, parse);
  assert.deepEqual(answer?.data, { n: 2 });
  assert.equal(answer?.attempt, 1);
  assert.equal(answer?.model, 'm · fallback');
  assert.equal(ai.calls.length, 2);
  assert.deepEqual(ai.marked, [[1]], 'the first reply is `unparsed` on the ledger, the second `ok` (#463)');
});

test('askForJson gives up after the second bad reply', async () => {
  const ai = runtime(['{"x":1}', 'not even json']);
  assert.equal(await askForJson(ai, REQ, parse), null);
  assert.equal(ai.calls.length, 2);
  assert.deepEqual(ai.marked, [[1], [2]]);
});

test('askForJson does not retry a reply cut off inside the JSON', async () => {
  const ai = runtime(['{"n": {"deep": 1', '{"n":3}']);
  assert.equal(await askForJson(ai, REQ, parse), null);
  assert.equal(ai.calls.length, 1);
  assert.deepEqual(ai.marked, [[1]], 'a reply cut off inside the JSON did not parse either');
});

test('askForJson returns null when no engine answered', async () => {
  const ai = runtime([null]);
  assert.equal(await askForJson(ai, REQ, parse), null);
  assert.equal(ai.calls.length, 1);
  assert.deepEqual(ai.marked, [], 'no reply, nothing to judge: the chain recorded how each attempt failed');
});

test('askForJson never logs any of a reply, only its shape', async () => {
  const seen: Record<string, unknown>[] = [];
  const original = logger.warn.bind(logger);
  (logger as unknown as { warn: (obj: Record<string, unknown>) => void }).warn = (obj) => { seen.push(obj); };
  try {
    await askForJson(runtime(['PRIVATE-NEEDLE not json', 'PRIVATE-NEEDLE again']), REQ, parse, {});
    await askForJson(runtime(['```json\n{"a": "PRIVATE-NEEDLE" "b": 1}\n```', '```json\n{"a": "PRIVATE-NEEDLE" "b": 1}\n```']), REQ, parse, {});
  } finally {
    (logger as unknown as { warn: typeof original }).warn = original;
  }
  assert.equal(seen.length, 4);
  for (const row of seen) {
    assert.equal('raw' in row, false);
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE-NEEDLE/);
    assert.equal(typeof row.replyChars, 'number');
    assert.ok(['fence', 'object', 'prose'].includes(String(row.opens)));
  }
});

test('paid calls are bounded: an unreadable or invalid reply is asked once more and never again; a cut-off one not at all', async () => {
  const bad = runtime(['{"a": 1 "b": 2}', '{"a": 1 "b": 2}', '{"n": 9}']);
  assert.equal(await askForJson(bad, REQ, parse), null);
  assert.equal(bad.calls.length, 2, 'two attempts, then it stops');
  assert.deepEqual(bad.marked, [[1], [2]], 'both are marked unparsed on the ledger');
  const schema = runtime(['{"x": 1}', '{"x": 2}', '{"n": 9}']);
  assert.equal(await askForJson(schema, REQ, (text) => (extractJson(text) ? { ok: false, error: 'invalid story pack' } : jsonFailure(text))), null);
  assert.equal(schema.calls.length, 2);
  const cut = runtime(['{"n": "unfinished', '{"n": 1}']);
  assert.equal(await askForJson(cut, REQ, (text) => jsonFailure(text)), null);
  assert.equal(cut.calls.length, 1);
});

test('a parse error in a log is a fixed sentence, field names, or a length: never a piece of the reply', () => {
  assert.equal(safeParseError('invalid story pack'), 'invalid story pack');
  assert.equal(safeParseError('story pack not in Hebrew'), 'story pack not in Hebrew');
  assert.equal(safeParseError('malformed JSON in reply'), 'malformed JSON in reply');
  assert.equal(safeParseError('{"summary":["Invalid input: expected string, received PRIVATE-NEEDLE"],"items.0.text":["x"]}'), 'invalid fields: summary, items.0.text');
  const leak = 'Unexpected token PRIVATE-NEEDLE הוא אמר "כן" in JSON at position 4411';
  assert.equal(safeParseError(leak), `parser error (${leak.length} characters)`);
  assert.doesNotMatch(safeParseError(leak), /PRIVATE|כן/);
  assert.ok(safeParseError('x'.repeat(5000)).length <= 300);
});

test('askForJson logs a parser error through the same filter', async () => {
  const seen: Record<string, unknown>[] = [];
  const original = logger.warn.bind(logger);
  (logger as unknown as { warn: (obj: Record<string, unknown>) => void }).warn = (obj) => { seen.push(obj); };
  try {
    await askForJson(runtime(['{"n": 1}', '{"n": 1}']), REQ, () => ({ ok: false, error: 'Unexpected PRIVATE-NEEDLE "כן" at 9' }), {});
  } finally {
    (logger as unknown as { warn: typeof original }).warn = original;
  }
  assert.equal(seen.length, 2);
  for (const row of seen) {
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE-NEEDLE|כן/);
    assert.match(String(row.error), /^parser error \(\d+ characters\)$/);
  }
});
