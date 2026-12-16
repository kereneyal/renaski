import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIntelligencePrompt, buildSpeakAppDebriefPrompt, draftSpeakAppDebrief, draftSpeakAppIntelligence, groundDebrief, parseIntelligenceReply, parseSpeakAppDebrief, type SpeakAppDebrief } from './debrief';
import { clearSpeakAppSession, setSpeakAppCoreFailure, setSpeakAppDebrief, setSpeakAppIntelligence, setSpeakAppReview, speakAppCoreFailure, speakAppDebrief, speakAppIntelligence } from './session';
import type { AiCallRequest, AiRuntime } from '../ai-runtime';
import { logger, diagnosticLogger } from '../logger';

// These tests make requests fail on purpose; the failures' log lines once broke the runner's stream ("Unable to deserialize cloned data").
logger.level = 'silent';
diagnosticLogger.level = 'silent';

// The core debrief and the interview intelligence are two requests, the second only on the person's press (ADR 1062).
// Mocks and invented text only; SENTINEL stands for a private sentence.

const SENTINEL = 'zq-private-sentence-9027';
const EN = `Speaker 1: Thanks for coming. ${SENTINEL}\nSpeaker 1: I will share your notes with the hiring manager.\nSpeaker 1: If they want to progress, the next step is an interview with our group lead.\nSpeaker 1: I will try my best to get back to you tomorrow or on Wednesday.\nSpeaker 2: Thank you.`;
const HE = 'מראיין: שלום מועמד: היי תודה. '.repeat(40);
const CTX = { interviewDate: new Date('2026-11-16T12:00:00Z'), interviewers: 'Pat' };

const CORE_REPLY = JSON.stringify({
  overview: '- Recruiter screen',
  questionsAsked: '',
  terms: '',
  followUpItems: [
    { action: 'Recruiter to get back', owner: 'recruiter', expectedDate: 'tomorrow or on Wednesday', quote: 'I will try my best to get back to you tomorrow or on Wednesday', confidence: 'conditional' },
    { action: 'Interview with the group lead if the hiring manager wants to progress', quote: 'the next step is an interview with our group lead', confidence: 'conditional' },
  ],
  feedbackItems: [],
  factSuggestions: [],
});
const INTEL_REPLY = JSON.stringify({
  intelligence: {
    topInsights: [{ text: 'The recruiter will pass the notes on', label: 'fact', quote: 'I will share your notes with the hiring manager' }],
    nextRoundPrep: { recommendations: [], likelyQuestions: ['What did you build?'], recommendedStories: [], specificImprovements: [] },
  },
});

/** A runtime that answers from a script and remembers every request it was asked. */
function runtime(replies: (string | null)[]): { ai: Pick<AiRuntime, 'complete' | 'unparsed'>; asked: AiCallRequest[] } {
  const asked: AiCallRequest[] = [];
  return {
    asked,
    ai: {
      complete: async (req) => {
        asked.push(req);
        const text = replies.shift();
        return text == null ? null : { text, providerId: 'anthropic_api', model: 'm', viaFallback: false, ledgerIds: [] };
      },
      unparsed: async () => undefined,
    },
  };
}

function collectLogs(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const saved = { l: { info: logger.info, warn: logger.warn, error: logger.error, debug: logger.debug }, d: { info: diagnosticLogger.info, warn: diagnosticLogger.warn, error: diagnosticLogger.error } };
  for (const l of [logger, diagnosticLogger] as const) {
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      (l as unknown as Record<string, unknown>)[level] = (...args: unknown[]) => { lines.push(JSON.stringify(args, (_k, v) => (v instanceof Error ? v.message : v))); };
    }
  }
  return { lines, restore: () => { Object.assign(logger, saved.l); Object.assign(diagnosticLogger, saved.d); } };
}

const src = (file: string): string => readFileSync(join(process.cwd(), 'src', file), 'utf8');

// ── 1–5: the stages are independent ──────────────────────────────────────────
test('the core succeeds without any intelligence, in one request', async () => {
  const r = runtime([CORE_REPLY]);
  const res = await draftSpeakAppDebrief(EN, r.ai, undefined, CTX);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.debrief.intelligence, undefined);
  assert.equal(res.debrief.followUpItems?.length, 2);
  assert.deepEqual(r.asked.map((q) => q.label), ['interview-debrief'], 'nothing else was asked after the core');
});

test('the intelligence succeeds on its own, with its own label and budget', async () => {
  const r = runtime([INTEL_REPLY]);
  const res = await draftSpeakAppIntelligence(EN, r.ai, undefined, CTX);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.intelligence?.topInsights?.length, 1);
  assert.equal(res.intelligence?.nextRoundPrep.likelyQuestions.length, 1);
  assert.deepEqual(r.asked.map((q) => [q.label, q.maxTokens, q.thinking]), [['interview-intelligence', 4_000, 'off']]);
});

test('an intelligence that failed leaves the core draft exactly as it was', async () => {
  clearSpeakAppSession();
  const core = await draftSpeakAppDebrief(EN, runtime([CORE_REPLY]).ai, undefined, CTX);
  assert.equal(core.ok, true);
  if (!core.ok) return;
  setSpeakAppDebrief({ ...core.debrief, roundId: 7 });
  const before = speakAppDebrief();
  for (const reply of [null, 'not json at all', '{"intelligence": {"topInsights": [{"text": "cut']) {
    const res = await draftSpeakAppIntelligence(EN, runtime([reply, reply]).ai, undefined, CTX);
    assert.equal(res.ok, false);
    if (!res.ok) setSpeakAppIntelligence({ roundId: 7, status: 'failed', reason: res.reason });
  }
  assert.equal(speakAppDebrief(), before, 'the same draft object, untouched');
  assert.equal(speakAppIntelligence()?.status, 'failed');
  assert.equal(speakAppCoreFailure(), null);
  clearSpeakAppSession();
});

test('a failed core never starts the intelligence', async () => {
  const r = runtime([null]);
  const res = await draftSpeakAppDebrief(EN, r.ai, undefined, CTX);
  assert.equal(res.ok, false);
  assert.deepEqual(r.asked.map((q) => q.label), ['interview-debrief']);
  const cut = runtime(['{"overview": "- a long reply cut off in the mid']);
  assert.equal((await draftSpeakAppDebrief(EN, cut.ai, undefined, CTX)).ok, false);
  assert.deepEqual(cut.asked.map((q) => q.label), ['interview-debrief']);
});

test('the intelligence is only ever asked for by its own route, and the core never calls it', () => {
  const route = src('web/routes/speakapp.tsx');
  assert.equal(route.split('draftSpeakAppIntelligence(').length - 1, 1, 'one call site');
  const handlerStart = route.indexOf("reviewRoute.post('/debrief/intelligence'");
  assert.ok(handlerStart > 0 && route.indexOf('draftSpeakAppIntelligence(') > handlerStart, 'inside the explicit POST handler');
  const core = route.slice(route.indexOf("reviewRoute.post('/debrief',"), handlerStart);
  assert.doesNotMatch(core, /draftSpeakAppIntelligence|\/debrief\/intelligence/);
  const debrief = src('speakapp/debrief.ts');
  const coreFn = debrief.slice(debrief.indexOf('export async function draftSpeakAppDebrief('), debrief.indexOf('/** The reply budget of the intelligence stage'));
  assert.doesNotMatch(coreFn, /draftSpeakAppIntelligence|buildIntelligencePrompt/);
  assert.match(route, /requires? the summary draft|draft\.roundId !== parsed\.data\.roundId/, 'needs the draft it belongs to');
});

// ── 7: single attempt on both stages ─────────────────────────────────────────
test('both stages respect single-attempt mode: no engine, no request; one request, no second parse', async () => {
  for (const stage of ['core', 'intelligence'] as const) {
    const draft = stage === 'core' ? draftSpeakAppDebrief : draftSpeakAppIntelligence;
    const none = runtime(['x']);
    assert.equal((await draft(EN, none.ai, undefined, { singleAttempt: true })).ok, false);
    assert.equal(none.asked.length, 0, `${stage}: no engine named`);
    const one = runtime(['not json', 'not json either']);
    assert.equal((await draft(EN, one.ai, undefined, { singleAttempt: true, engine: 'anthropic_api' })).ok, false);
    assert.equal(one.asked.length, 1, `${stage}: one request`);
    assert.equal(one.asked[0]!.singleAttempt, true);
    assert.equal(one.asked[0]!.engine, 'anthropic_api');
  }
});

// ── 8–10: history, duplicates, grounding ─────────────────────────────────────
test('a reply from before the split still reads: summary strings, items and an intelligence block', () => {
  const legacy = JSON.stringify({
    overview: '- o', questionsAsked: '', feedback: '- Pat: good', followUps: '- The recruiter will get back tomorrow or on Wednesday', terms: '',
    factSuggestions: [],
    intelligence: { topInsights: [{ text: 'Notes shared', label: 'fact', quote: 'I will share your notes with the hiring manager' }] },
  });
  const parsed = parseSpeakAppDebrief(legacy);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.data.intelligence?.topInsights?.length, 1);
  const { fields } = groundDebrief(EN, parsed.data, CTX);
  assert.match(fields.followUps, /Wednesday|get back/);
  const stored: SpeakAppDebrief = { ...fields, model: 'm' };
  assert.equal(stored.intelligence?.topInsights?.length, 1);
});

test('no duplicate summaries: the core asks for items only, and the intelligence for neither', () => {
  const core = buildSpeakAppDebriefPrompt(EN).system;
  assert.match(core, /Do NOT write followUps or feedback/);
  assert.doesNotMatch(core, /intelligence|topInsights|recruiterSignals|hiringRisks|nextRoundPrep/i);
  const intel = buildIntelligencePrompt(EN).system;
  assert.doesNotMatch(intel, /followUpItems|feedbackItems|factSuggestions|questionsAsked|overview/);
  assert.match(intel, /exactly one field, intelligence/);
});

test('critical follow-ups survive the split, and an omitted commitment is recalled from the transcript', async () => {
  const res = await draftSpeakAppDebrief(EN, runtime([CORE_REPLY]).ai, undefined, CTX);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.match(res.debrief.followUps, /group lead/);
  assert.match(res.debrief.followUps, /Wednesday/);
  const omitted = await draftSpeakAppDebrief(EN, runtime([JSON.stringify({ overview: '- o', questionsAsked: '', terms: '', followUpItems: [], feedbackItems: [], factSuggestions: [] })]).ai, undefined, CTX);
  assert.equal(omitted.ok, true);
  if (omitted.ok) assert.ok((omitted.debrief.followUpItems ?? []).length > 0, 'recalled in code');
});

// ── 11: Hebrew and English ───────────────────────────────────────────────────
test('both stages build for Hebrew and English, and the Hebrew budget is doubled for each', async () => {
  const en = runtime([INTEL_REPLY]);
  await draftSpeakAppIntelligence(EN, en.ai, undefined, CTX);
  const he = runtime([INTEL_REPLY]);
  await draftSpeakAppIntelligence(HE, he.ai, undefined, CTX);
  assert.equal(en.asked[0]!.maxTokens, 4_000);
  assert.equal(he.asked[0]!.maxTokens, 8_000);
  assert.match(buildIntelligencePrompt(HE).system, /in Hebrew/);
  assert.match(buildIntelligencePrompt(EN).system, /in English/);
  assert.match(buildSpeakAppDebriefPrompt(HE).system, /in Hebrew/);
  assert.equal(parseIntelligenceReply('{"intelligence": {}}').ok, true);
  const empty = parseIntelligenceReply('{"intelligence": {"topInsights": [], "recruiterSignals": []}}');
  assert.equal(empty.ok && empty.data, null, 'nothing supported is a ready, empty brief, not a failure');
});

// ── 12–13: privacy and no stored change ──────────────────────────────────────
test('no private text reaches a log line from either stage, on success or on failure', async () => {
  const logs = collectLogs();
  try {
    const leaky = JSON.stringify({ intelligence: { topInsights: [{ text: SENTINEL, label: 'fact', quote: SENTINEL }] } });
    await draftSpeakAppDebrief(EN, runtime([CORE_REPLY]).ai, undefined, CTX);
    await draftSpeakAppDebrief(EN, runtime([`{"overview": "${SENTINEL}`]).ai, undefined, CTX);
    await draftSpeakAppIntelligence(EN, runtime([leaky]).ai, undefined, CTX);
    await draftSpeakAppIntelligence(EN, runtime([`{"intelligence": {"topInsights": [{"text": "${SENTINEL}`]).ai, undefined, CTX);
    assert.ok(!logs.lines.join('\n').includes(SENTINEL));
  } finally { logs.restore(); }
});

test('generation writes nothing: the draft modules do not touch the database, and the session changes only on success', async () => {
  for (const file of ['speakapp/debrief.ts', 'speakapp/session.ts', 'speakapp/output-plan.ts']) {
    assert.doesNotMatch(src(file), /from '\.\.\/db'|prisma\.|PrismaClient/, file);
  }
  clearSpeakAppSession();
  assert.equal((await draftSpeakAppIntelligence(EN, runtime([null]).ai, undefined, CTX)).ok, false);
  assert.equal(speakAppIntelligence(), null, 'a failed call alone stores nothing');
  setSpeakAppCoreFailure({ roundId: 1, reason: 'cut-off' });
  assert.equal(speakAppCoreFailure()?.reason, 'cut-off');
  setSpeakAppReview({ recording: { id: 'r' } as never, transcript: 't', complete: true, readAt: new Date() });
  assert.equal(speakAppCoreFailure(), null, 'a new review starts clean');
  clearSpeakAppSession();
});
