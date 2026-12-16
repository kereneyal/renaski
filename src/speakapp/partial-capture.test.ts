import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describePartial, DEBRIEF_FIELDS } from './partial-capture';
import { checkDiagnostic, isInside, partialCapture, wipePrivateFile, writePrivateFile } from './private-capture';
import { draftSpeakAppDebrief } from './debrief';
import { runChain, type ChainContext, type ChainDeps } from '../ai-failover';
import { createCooldownTracker } from '../ai-cooldown';
import { resolveAiEngine, type AiEngineEnv } from '../ai-engine';
import { getAiProviderById, type AiAttempt, type AiRequest } from '../ai-provider';
import type { AiRuntime } from '../ai-runtime';
import { logger, diagnosticLogger } from '../logger';

// The one-time cut-off diagnostic: mocks and invented text only. SENTINEL stands for a private sentence.

const SENTINEL = 'zq-private-sentence-7431';
const PARTIAL = `{"overview": "- ${SENTINEL} said \\"hello\\"\\n- two", "questionsAsked": "- q", "terms": "- t", "followUpItems": [{"action":"a","quote":"x, y"},{"action":"b","quote":"z"}], "feedbackItems": [{"text":"x"}, {"text":"${SENTINEL}`;

const tmp = (): string => mkdtempSync(join(tmpdir(), 'diag-'));

// ── The numbers about a partial reply ────────────────────────────────────────
test('describePartial reports fields, counts and offsets, and never the text', () => {
  const r = describePartial(PARTIAL, 500, 1000);
  assert.deepEqual(r.fields.map((f) => [f.field, f.complete]), [['overview', true], ['questionsAsked', true], ['terms', true], ['followUpItems', true], ['feedbackItems', false]]);
  assert.equal(r.fields.find((f) => f.field === 'followUpItems')!.items, 2);
  assert.equal(r.fields.find((f) => f.field === 'feedbackItems')!.items, 1, 'one finished, one being written');
  assert.equal(r.openField, 'feedbackItems');
  assert.equal(r.insideString, true);
  assert.equal(r.completedFields, 4);
  assert.deepEqual(r.missingFields, ['factSuggestions', 'intelligence']);
  assert.equal(r.charsPerToken, Math.round((PARTIAL.length / 500) * 100) / 100);
  assert.equal(r.budget, 1000);
  assert.ok(!JSON.stringify(r).includes(SENTINEL), 'no text in the report');
});

test('describePartial reads a quote, a comma or a bracket inside a string as text, and an unknown key as "other"', () => {
  const r = describePartial('{"overview": "a, ], } \\" b", "secretKeyName": [1,2], "terms": ""}', 10, 100);
  assert.deepEqual(r.fields.map((f) => f.field), ['overview', 'other', 'terms']);
  assert.ok(r.fields.every((f) => f.complete));
  assert.ok(!JSON.stringify(r).includes('secretKeyName'));
});

test('describePartial never throws on broken input, and an empty reply says nothing started', () => {
  for (const text of ['', '{', '[[[', '"abc', '{"a":', 'not json at all {"overview"', '{"overview": "x"}{"terms": "y"}']) {
    assert.doesNotThrow(() => describePartial(text, 0, 10), text);
  }
  const empty = describePartial('', 0, 10);
  assert.equal(empty.completedFields, 0);
  assert.equal(empty.missingFields.length, DEBRIEF_FIELDS.length);
});

test('a complete reply reports every field complete', () => {
  const full = JSON.stringify({ overview: 'o', questionsAsked: 'q', terms: 't', followUpItems: [], feedbackItems: [], factSuggestions: [], intelligence: { topInsights: [] } });
  const r = describePartial(full, 40, 100);
  assert.equal(r.completedFields, 7);
  assert.equal(r.openField, null);
  assert.deepEqual(r.missingFields, []);
});

// ── The private files ────────────────────────────────────────────────────────
test('the capture is written owner-only, the numbers beside it, and nothing else appears', () => {
  const dir = join(tmp(), 'out');
  const cap = partialCapture(dir, 'round2-x', 5000);
  cap.onPartialReply(PARTIAL, 5000);
  const r = cap.result();
  assert.equal(r.captured, true);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(r.textFile!).mode & 0o777, 0o600);
  assert.equal(statSync(r.metaFile!).mode & 0o777, 0o600);
  assert.equal(readFileSync(r.textFile!, 'utf8'), PARTIAL);
  assert.ok(!readFileSync(r.metaFile!, 'utf8').includes(SENTINEL), 'the numbers file holds no text');
  assert.deepEqual(readdirSync(dir).sort(), ['round2-x.partial.meta.json', 'round2-x.partial.txt']);
  rmSync(dir, { recursive: true });
});

test('wiping a capture zeroes it and removes it; a missing file is reported', () => {
  const dir = tmp();
  const file = writePrivateFile(dir, 'c.txt', PARTIAL);
  assert.equal(wipePrivateFile(file), true);
  assert.equal(existsSync(file), false);
  assert.equal(wipePrivateFile(file), false);
  rmSync(dir, { recursive: true });
});

test('the guard needs the exact consent and a folder outside the repository', () => {
  const repo = '/work/repo';
  assert.equal(checkDiagnostic({ confirm: undefined, outDir: '/home/me/qa', repoRoot: repo }).ok, false);
  assert.equal(checkDiagnostic({ confirm: 'yes', outDir: '/home/me/qa', repoRoot: repo }).ok, false);
  assert.equal(checkDiagnostic({ confirm: 'one-paid-call', outDir: '/work/repo/out', repoRoot: repo }).ok, false);
  assert.equal(checkDiagnostic({ confirm: 'one-paid-call', outDir: '/work/repo', repoRoot: repo }).ok, false);
  assert.equal(checkDiagnostic({ confirm: 'one-paid-call', outDir: '/work/repo-other/out', repoRoot: repo }).ok, true, 'a sibling that shares a prefix is outside');
  assert.equal(isInside('/a/b', '/a/b/c'), true);
  assert.equal(isInside('/a/b', '/a/bc'), false);
});

// ── The provider: the partial text is handed over, and nothing else changes ──
const PROVIDER_REQ: AiRequest = { system: 'S', user: 'U', maxTokens: 50, label: 'interview-debrief', model: 'm', apiKey: 'k', timeoutMs: 60_000, singleAttempt: true };

function anthropicWith(reply: { stop_reason: string; text: string }) {
  let calls = 0;
  const provider = getAiProviderById('anthropic_api') as unknown as { cached: unknown; complete(r: AiRequest): Promise<AiAttempt> };
  provider.cached = {
    key: 'k',
    client: {
      messages: {
        create: async () => {
          calls++;
          return { model: 'm', stop_reason: reply.stop_reason, content: [{ type: 'text', text: reply.text }], usage: { input_tokens: 10, output_tokens: 50 } } as unknown as Anthropic.Message;
        },
      },
    },
  };
  return { provider, calls: () => calls };
}

function silenceAndCollectLogs(): { restore: () => void; lines: string[] } {
  const lines: string[] = [];
  const saved = { info: logger.info, warn: logger.warn, error: logger.error, debug: logger.debug };
  const dsaved = { info: diagnosticLogger.info, warn: diagnosticLogger.warn, error: diagnosticLogger.error };
  for (const l of [logger, diagnosticLogger] as const) {
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      (l as unknown as Record<string, unknown>)[level] = (...args: unknown[]) => { lines.push(JSON.stringify(args, (_k, v) => (v instanceof Error ? v.message : v))); };
    }
  }
  return { lines, restore: () => { Object.assign(logger, saved); Object.assign(diagnosticLogger, dsaved); } };
}

test('Anthropic: a reply cut off at max_tokens hands its partial text to the hook once, stays a cut_off failure and sends one request', async () => {
  const logs = silenceAndCollectLogs();
  try {
    const { provider, calls } = anthropicWith({ stop_reason: 'max_tokens', text: PARTIAL });
    const seen: [string, number][] = [];
    const attempt = await provider.complete({ ...PROVIDER_REQ, onPartialReply: (p, n) => seen.push([p, n]) });
    assert.equal(attempt.outcome, 'cut_off');
    assert.equal(attempt.text, null, 'still no answer: the partial text is never an answer');
    assert.deepEqual(seen, [[PARTIAL, 50]]);
    assert.equal(calls(), 1);
    assert.ok(!logs.lines.join('\n').includes(SENTINEL), 'no private text in any log line');
  } finally { logs.restore(); }
});

test('Anthropic: a hook that throws changes nothing, and without a hook nothing is handed over', async () => {
  const logs = silenceAndCollectLogs();
  try {
    const a = anthropicWith({ stop_reason: 'max_tokens', text: PARTIAL });
    const attempt = await a.provider.complete({ ...PROVIDER_REQ, onPartialReply: () => { throw new Error('disk full'); } });
    assert.equal(attempt.outcome, 'cut_off');
    assert.equal(a.calls(), 1);
    let called = false;
    const b = anthropicWith({ stop_reason: 'max_tokens', text: PARTIAL });
    const plain = await b.provider.complete(PROVIDER_REQ);
    assert.equal(plain.outcome, 'cut_off');
    assert.equal(called, false);
  } finally { logs.restore(); }
});

test('Anthropic: a complete reply never reaches the hook', async () => {
  const logs = silenceAndCollectLogs();
  try {
    const { provider } = anthropicWith({ stop_reason: 'end_turn', text: '{"ok":true}' });
    let called = false;
    const attempt = await provider.complete({ ...PROVIDER_REQ, onPartialReply: () => { called = true; } });
    assert.equal(attempt.outcome, 'ok');
    assert.equal(called, false);
  } finally { logs.restore(); }
});

// ── The chain and the debrief ────────────────────────────────────────────────
const ENV: AiEngineEnv = { provider: 'anthropic_api', hasAnthropicKey: true, hasOpenAiKey: false, openAiLocal: false, geminiUsable: false, codexUsable: true, classifierModel: 'c', resumeModel: 'r', coverModel: '', openAiModel: '', localModel: '' };

test('the chain refuses a capture without single-attempt mode, before any request', async () => {
  const asked: string[] = [];
  const deps: ChainDeps = {
    providerFor: (id) => ({ name: id, complete: async () => { asked.push(id); return { text: 'x', outcome: 'ok', spend: null }; } }),
    record: async () => 1,
    cooldowns: createCooldownTracker({ threshold: 3, cooldownMs: 1, refusedMs: 1, now: () => 0 }),
    now: () => 0,
  };
  const ctx: ChainContext = { keyFor: () => 'k', openAiBase: '', localBase: '', localContextTokens: 16_384, billingOf: () => 'billed' };
  const engine = resolveAiEngine({ order: ['anthropic_api', 'codex_cli'], models: {} }, ENV);
  const base = { system: 's', user: 'u', maxTokens: 10, label: 'interview-debrief' as const, role: 'resume' as const, engine: 'anthropic_api' as const, onPartialReply: () => undefined };
  assert.equal(await runChain(engine, base, ctx, deps), null);
  assert.deepEqual(asked, []);
  assert.equal((await runChain(engine, { ...base, singleAttempt: true }, ctx, deps))?.text, 'x');
  assert.deepEqual(asked, ['anthropic_api']);
});

test('debrief: a cut-off keeps one private capture, makes one request, writes no draft and logs no text', async () => {
  const logs = silenceAndCollectLogs();
  const dir = join(tmp(), 'out');
  try {
    const cap = partialCapture(dir, 'r', 5000);
    let calls = 0;
    const ai: Pick<AiRuntime, 'complete' | 'unparsed'> = {
      complete: async (req) => { calls++; req.onPartialReply?.(PARTIAL, 5000); return null; },
      unparsed: async () => undefined,
    };
    const res = await draftSpeakAppDebrief('Speaker 1: hello', ai, undefined, { engine: 'anthropic_api', singleAttempt: true, onPartialReply: cap.onPartialReply });
    assert.equal(res.ok, false);
    assert.equal(calls, 1);
    assert.equal(cap.result().captured, true);
    assert.equal(cap.result().report!.openField, 'feedbackItems');
    assert.deepEqual(readdirSync(dir).sort(), ['r.partial.meta.json', 'r.partial.txt'], 'no draft file');
    assert.ok(!logs.lines.join('\n').includes(SENTINEL));
  } finally { logs.restore(); rmSync(join(dir, '..'), { recursive: true }); }
});

test('debrief: a successful reply needs no capture and leaves no file', async () => {
  const logs = silenceAndCollectLogs();
  const dir = join(tmp(), 'out');
  try {
    const cap = partialCapture(dir, 'r', 5000);
    const ai: Pick<AiRuntime, 'complete' | 'unparsed'> = {
      complete: async () => ({ text: JSON.stringify({ overview: '- o', questionsAsked: '', terms: '', followUpItems: [], feedbackItems: [], factSuggestions: [] }), providerId: 'anthropic_api', model: 'm', viaFallback: false, ledgerIds: [] }),
      unparsed: async () => undefined,
    };
    const res = await draftSpeakAppDebrief('Speaker 1: hello', ai, undefined, { engine: 'anthropic_api', singleAttempt: true, onPartialReply: cap.onPartialReply });
    assert.equal(res.ok, true);
    assert.equal(cap.result().captured, false);
    assert.equal(existsSync(dir), false, 'not even the folder is made');
  } finally { logs.restore(); rmSync(join(dir, '..'), { recursive: true }); }
});
