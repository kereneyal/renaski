import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStoryPackPrompt, carryEdits, draftStoryPack, groundPack, inPackLanguage, packBudget, packFailureOf, parseStoryPack, storyIdOf, type PackCandidate, type PackFailure, type PackInput } from './pack';
import type { AiCallRequest, AiCallResult, AiRuntime } from '../ai-runtime';
import type { StoryEvidence } from './model';

const EVIDENCE: StoryEvidence[] = [{ source: 'career', id: 1, text: 'Cut checkout latency by 40% for 2M monthly users', level: 'verified' }];
const STORY: PackCandidate = {
  id: 7,
  title: 'Checkout latency',
  situation: 'Payments team',
  challenge: 'Checkout timed out at peak',
  task: 'I owned checkout',
  action: 'I moved the hot path to a cache',
  result: 'Latency fell by 40% for 2M monthly users',
  lessons: null,
  competencies: ['technical_depth'],
  careerItemIds: [1],
  claimIds: [],
  status: 'verified',
};

const input = (over: Partial<PackInput> = {}): PackInput => ({
  jobTitle: 'Senior Backend Engineer',
  companyName: 'Acme',
  roundKind: 'technical',
  audience: 'cto_vp_rnd',
  interviewerName: null,
  interviewerRole: null,
  language: 'en',
  delivery: 'spoken',
  posting: 'We need someone to scale checkout.',
  research: [],
  roundNotes: null,
  candidates: [STORY],
  evidence: EVIDENCE,
  ...over,
});

const reply = (stories: unknown[]) =>
  parseStoryPack(
    JSON.stringify({
      brief: { winningPoint: 'Fixes performance under pressure', competencies: ['technical_depth', 'not-a-competency'], interviewerPriorities: ['Likely weighs architecture'], strengths: [{ text: 'Performance', storyId: 7 }, { text: 'Invented', storyId: 99 }], gaps: [], likelyQuestions: ['Tell me about a hard bug'] },
      introduction: 'I am a backend engineer. I cut checkout latency by 40% for 2M monthly users.',
      stories,
      questionMap: [{ question: 'A hard bug?', storyId: 7 }, { question: 'Leadership?', storyId: 99 }],
      talkingPoints: ['Caching'],
      objections: [{ objection: 'Only one team?', response: 'Yes, and it scaled.' }],
      questionsToAsk: ['How do you measure latency?'],
      cheatSheet: ['Lead with the outcome'],
    }),
  );

test('the pack keeps only stories the model was given, and holds every variant to its evidence (scenarios 6, 9)', () => {
  const parsed = reply([
    { storyId: 99, framework: 'star', why: 'x', emphasis: 'x', short: 'An invented story.', standard: '', deep: '' },
    { storyId: 7, framework: 'hero', why: 'Architecture', emphasis: 'The trade-off', short: 'Checkout timed out at peak. I moved the hot path to a cache, and latency fell by 40%.', standard: 'Checkout timed out at peak. I cut latency by 75%.', deep: '' },
  ]);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const { brief, pack } = groundPack(parsed.data, input(), ['checkout']);
  assert.deepEqual(pack.stories.map((s) => s.storyId), [7]);
  assert.equal(pack.stories[0]!.framework, 'hero');
  assert.equal(pack.stories[0]!.variants.short.quality.blocked, false);
  assert.equal(pack.stories[0]!.variants.standard.quality.blocked, true, '75% is not in the story or its evidence');
  assert.deepEqual(brief.competencies, ['technical_depth']);
  assert.deepEqual(brief.strengths.map((s) => s.storyId), [7, null]);
  assert.deepEqual(pack.questionMap.map((q) => q.storyId), [7, null]);
  assert.equal(pack.introduction.quality.blocked, false);
});

test('a regeneration keeps a story the person edited (scenario 10)', () => {
  const parsed = reply([{ storyId: 7, framework: 'star', why: 'a', emphasis: 'b', short: 'Fresh.', standard: '', deep: '' }]);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const first = groundPack(parsed.data, input(), []).pack;
  const edited = { ...first, stories: first.stories.map((s) => ({ ...s, edited: true, variants: { ...s.variants, short: { ...s.variants.short, text: 'My own words.' } } })) };
  const next = groundPack(parsed.data, input(), []).pack;
  assert.equal(carryEdits(edited, next, new Set([7])).stories[0]!.variants.short.text, 'My own words.');
  assert.equal(carryEdits(edited, next, new Set()).stories[0]!.variants.short.text, 'Fresh.', 'a story gone from the bank is not carried');
});

test('the prompt names the function as a hypothesis and the language asked for (scenario 8, 14)', () => {
  const { system, user } = buildStoryPackPrompt(input({ audience: 'other', language: 'he' }));
  assert.match(system, /hypothesis about their FUNCTION/);
  assert.match(system, /in Hebrew/);
  assert.match(user, /role not known/);
  assert.match(user, /\[S7\] Checkout latency/);
  assert.match(user, /\[E1\] Cut checkout latency/);
});

test('different functions get different guidance in the prompt (scenario 7)', () => {
  const hr = buildStoryPackPrompt(input({ audience: 'hr' })).system;
  const cto = buildStoryPackPrompt(input({ audience: 'cto_vp_rnd' })).system;
  assert.notEqual(hr, cto);
  assert.match(hr, /recruiter/);
  assert.match(cto, /architecture/);
});

test('a reply that writes ids as the prompt does ("S7") or leaves a field odd still parses', () => {
  assert.equal(storyIdOf('S7'), 7);
  assert.equal(storyIdOf('[S7]'), 7);
  assert.equal(storyIdOf('7'), 7);
  assert.equal(storyIdOf(7), 7);
  assert.equal(storyIdOf('none'), null);
  const parsed = parseStoryPack('```json\n' + JSON.stringify({ brief: { winningPoint: 'x', competencies: ['delivery'], strengths: [{ text: 'a', storyId: 'S7' }], gaps: 'not a list' }, stories: [{ storyId: 'S7', framework: 'star', short: 'I did it.', standard: null }], questionMap: [{ question: 'q', storyId: 'S7' }], talkingPoints: [1, 'kept'] }) + '\n```');
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const { pack, brief } = groundPack(parsed.data, input(), []);
  assert.deepEqual(pack.stories.map((s) => s.storyId), [7]);
  assert.deepEqual(brief.strengths.map((s) => s.storyId), [7]);
  assert.deepEqual(brief.gaps, []);
  assert.deepEqual(pack.talkingPoints, ['kept']);
});

/* Hebrew story packs (malformed JSON on both attempts, the reply fenced and in English). */

const HE_SHORT = 'בתור מנכ"ל הצוות, הבקשות נתקעו בשיא. העברתי את ה-hot path ל-cache, וה-latency ירד ב-40%.';
const HE_STANDARD = 'הייתי אחראי על ה-checkout בצוות התשלומים.\nבשיא העומס הבקשות נתקעו, אז העברתי את ה-hot path ל-cache. ה-latency ירד ב-40% עבור 2M משתמשים בחודש.';
const HE_DEEP = HE_STANDARD + '\nלמדתי למדוד לפני שמשנים, ולהגיש דו"ח קצר לצוות אחרי כל שינוי.';

/** A Hebrew reply as a model writes it: fenced, pretty-printed, gershayim as straight quotes, raw line breaks. */
function hebrewReply(over: { short?: string; intro?: string } = {}): string {
  const story = `{"storyId": "S7", "framework": "star", "why": "מראה עומק טכני", "emphasis": "התוצאה", "short": "${over.short ?? HE_SHORT}", "standard": "${HE_STANDARD}", "deep": "${HE_DEEP}"}`;
  return [
    '```json',
    '{',
    '  "brief": {"winningPoint": "מועמד שמשפר ביצועים תחת לחץ", "competencies": ["technical_depth"], "interviewerPriorities": [], "strengths": [], "gaps": [], "likelyQuestions": ["ספר על באג קשה"]},',
    `  "introduction": "${over.intro ?? 'אני מהנדס backend. קיצרתי את ה-latency של ה-checkout ב-40% עבור 2M משתמשים בחודש.'}",`,
    `  "stories": [${story}],`,
    '  "questionMap": [], "talkingPoints": [], "objections": [], "questionsToAsk": [], "cheatSheet": []',
    '}',
    '```',
  ].join('\n');
}

/** A runtime that answers from a script, as ai-json.test.ts's does. */
function scripted(replies: string[]) {
  const calls: AiCallRequest[] = [];
  const ai = {
    complete: async (req: AiCallRequest): Promise<AiCallResult | null> => {
      calls.push(req);
      const text = replies[calls.length - 1];
      return text === undefined ? null : { text, providerId: 'claude_code', model: 'm', viaFallback: false, ledgerIds: [calls.length] };
    },
    unparsed: async (): Promise<void> => {},
  };
  return { calls, ai: ai as unknown as AiRuntime };
}

test('a fenced Hebrew reply with gershayim and line breaks parses and keeps all three lengths', () => {
  const parsed = parseStoryPack(hebrewReply(), 'he');
  assert.ok(parsed.ok, JSON.stringify(parsed));
  if (!parsed.ok) return;
  const { pack } = groundPack(parsed.data, input({ language: 'he' }), ['checkout']);
  assert.equal(pack.stories.length, 1);
  const v = pack.stories[0]!.variants;
  assert.equal(v.short.text, HE_SHORT);
  assert.ok(v.standard.text.includes('\n'), 'the line break survives as a line break');
  assert.ok(v.deep.text.includes('דו"ח'), 'the abbreviation keeps its quote');
});

/** The same reply with every Hebrew word turned English: what came back for the bug. */
const englishOf = (text: string) => text.replace(/[\u0590-\u05FF]+/gu, 'word');

test('an English reply to a Hebrew request is refused; technical terms in Latin inside Hebrew are fine', () => {
  assert.deepEqual(parseStoryPack(englishOf(hebrewReply()), 'he'), { ok: false, error: 'story pack not in Hebrew' });
  const parsed = parseStoryPack(hebrewReply(), 'he');
  assert.ok(parsed.ok && inPackLanguage(parsed.data, 'he'));
  assert.ok(parseStoryPack(englishOf(hebrewReply()), 'en').ok, 'English has no script check');
});

test('a truncated Hebrew reply reports a cut-off; a reply that is not a pack object fails the schema', () => {
  assert.deepEqual(parseStoryPack(hebrewReply().slice(0, 400), 'he'), { ok: false, error: 'reply cut off inside the JSON', cutOff: true });
  assert.deepEqual(parseStoryPack('{"brief": {}, "introduction": "x", "stories": [], "questionMap": {"a": 1}}', 'en').ok, true, 'an odd field is emptied, not fatal');
  assert.deepEqual(parseStoryPack('```json\n["not", "an", "object"]\n```', 'en'), { ok: false, error: 'no JSON object in reply' });
});

test('the Hebrew prompt names the language first and last, keeps keys in English, and gets a bigger budget', () => {
  const { system, user } = buildStoryPackPrompt(input({ language: 'he' }));
  assert.match(system.split('\n')[0]!, /^OUTPUT LANGUAGE: Hebrew\./);
  assert.match(system, /JSON keys, the storyId values, the framework values/);
  assert.match(system, /״/);
  assert.match(system, /no markdown code fence/);
  assert.match(user, /its text in Hebrew\.$/);
  assert.match(buildStoryPackPrompt(input()).system, /^OUTPUT LANGUAGE: English\./);
  assert.ok(packBudget('he').maxTokens >= 2 * packBudget('en').maxTokens);
  assert.ok(packBudget('he').timeoutMs > packBudget('en').timeoutMs);
  assert.equal(packBudget('en').maxTokens, 6_000, 'English keeps its budget');
});

test('draftStoryPack retries a malformed or English reply once and asks with the language budget', async () => {
  const { calls, ai } = scripted(['```json\n{"brief": {} "stories": []}\n```', hebrewReply()]);
  const draft = await draftStoryPack(input({ language: 'he' }), ['checkout'], ai);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.maxTokens, packBudget('he').maxTokens);
  assert.equal(calls[0]!.json, true);
  assert.equal(draft?.pack.stories[0]?.variants.short.text, HE_SHORT);

  const english = englishOf(hebrewReply());
  const twice = scripted([english, english]);
  assert.equal(await draftStoryPack(input({ language: 'he' }), [], twice.ai), null, 'two English replies store nothing');
  assert.equal(twice.calls.length, 2);
});

test('a cut-off reply is not asked again, and a reply with nothing usable returns no pack to save', async () => {
  const cut = scripted([hebrewReply().slice(0, 300), hebrewReply()]);
  assert.equal(await draftStoryPack(input({ language: 'he' }), [], cut.ai), null);
  assert.equal(cut.calls.length, 1, 'the same budget would cut it off the same way');
  const empty = scripted(['{"answer": "nothing here"}']);
  assert.equal(await draftStoryPack(input(), [], empty.ai), null, 'the route saves no version, so the last one stands');
});

// ── 2026-12-28: a finished pack reported "cut off" and never asked again ──
// Invented text with the failing shape: a phrase quoted with straight quotes, then a colon,
// in the last field of a story (the one the old reader turned into "cut off").
const colonPhrase = (language: 'he' | 'en'): string =>
  language === 'he'
    ? hebrewReply().replace(`${HE_DEEP}"}`, `${HE_DEEP} פתחתי ב"כוכב הצפון": מדד אחד."}`)
    : englishOf(hebrewReply().replace(`${HE_DEEP}"}`, `${HE_DEEP} Open with "the north star": one metric."}`));

function reasons(): { seen: PackFailure[]; hear: (r: PackFailure) => void } {
  const seen: PackFailure[] = [];
  return { seen, hear: (r) => seen.push(r) };
}

test('a finished reply with a quoted phrase and a colon is asked once more, not given up as cut off (Hebrew and English)', async () => {
  for (const language of ['he', 'en'] as const) {
    const good = language === 'he' ? hebrewReply() : englishOf(hebrewReply());
    const first = parseStoryPack(colonPhrase(language), language);
    assert.equal(first.ok, false);
    if (first.ok) return;
    assert.notEqual(first.cutOff, true, `${language}: the reply ends in its brace and fence`);
    const run = scripted([colonPhrase(language), good]);
    const heard = reasons();
    const draft = await draftStoryPack(input({ language }), ['checkout'], run.ai, undefined, heard.hear);
    assert.equal(run.calls.length, 2, `${language}: the second call is made`);
    assert.ok(draft, `${language}: the second reply makes the pack`);
    assert.deepEqual(heard.seen, []);
  }
});

test('a long Hebrew pack inside its budget is read whole', () => {
  const long = HE_DEEP.repeat(60);
  const text = hebrewReply({ intro: long.replace(/\n/g, ' ') });
  assert.ok(text.length > 13_000, 'the size of the reply that failed');
  const r = parseStoryPack(text, 'he');
  assert.ok(r.ok, JSON.stringify(!r.ok && r));
});

test('the page hears why no pack came back, one reason per way it fails', async () => {
  const cases: [string[], PackFailure][] = [
    [[], 'no_answer'],
    [[hebrewReply().slice(0, 300)], 'cut_off'],
    [['```json\n{"brief": {} "stories": []}\n```', '{"a": 1 "b": 2}'], 'malformed'],
    [[englishOf(hebrewReply()), englishOf(hebrewReply())], 'language'],
    [['{"answer": "nothing here"}'], 'empty'],
  ];
  for (const [replies, want] of cases) {
    const heard = reasons();
    assert.equal(await draftStoryPack(input({ language: 'he' }), [], scripted(replies).ai, undefined, heard.hear), null);
    assert.deepEqual(heard.seen, [want], want);
  }
  assert.equal(packFailureOf({ kind: 'unparsed', error: 'invalid story pack', cutOff: false }), 'shape');
  assert.equal(packFailureOf({ kind: 'unparsed', error: 'story pack not in Ukrainian', cutOff: false }), 'language');
});

test('every prompt asks for no straight double quote inside a JSON string', () => {
  for (const language of ['en', 'he', 'es', 'fr', 'uk'] as const) {
    assert.match(buildStoryPackPrompt(input({ language })).user, /never write a straight double quote/);
  }
});
