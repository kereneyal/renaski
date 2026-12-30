import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJsonReply, replyShape } from './json-reply';
import { extractJson } from './text-utils';

test('a valid reply is read strictly, exactly as JSON.parse reads it', () => {
  const r = readJsonReply('{"a":"x \\"q\\" y","b":[1,2]}');
  assert.deepEqual(r, { ok: true, value: { a: 'x "q" y', b: [1, 2] }, repaired: false });
});

test('a markdown fence and words around the object are never read', () => {
  const r = readJsonReply('Here is the pack:\n```json\n{"a": "{ not a brace }"}\n```\nHope it helps {really}.');
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.value, { a: '{ not a brace }' });
});

test('a Hebrew abbreviation written with a straight quote no longer breaks the reply', () => {
  const text = '```json\n{"introduction": "שימשתי כמנכ"ל של חברה בע"מ והגשתי דו"ח רבעוני.", "list": ["צה"ל", "ok"]}\n```';
  assert.equal(extractJson(text), null, 'the old reader called this malformed');
  const r = readJsonReply(text);
  assert.ok(r.ok, JSON.stringify(r));
  if (!r.ok) return;
  assert.equal(r.repaired, true);
  assert.deepEqual(r.value, { introduction: 'שימשתי כמנכ"ל של חברה בע"מ והגשתי דו"ח רבעוני.', list: ['צה"ל', 'ok'] });
});

test('right-to-left text with marks, mixed English terms and raw line breaks reads whole', () => {
  const deep = '‏העברתי את ה-API ל-Kubernetes.\nבפסקה השנייה:\tהתוצאה.';
  const text = `{"deep": "${deep}", "n": 1,}`;
  const r = readJsonReply(text);
  assert.ok(r.ok, JSON.stringify(r));
  if (r.ok) assert.deepEqual(r.value, { deep, n: 1 });
});

test('a reply cut off inside a string or an object is told apart from a malformed one', () => {
  assert.deepEqual(readJsonReply('```json\n{"stories": [{"short": "התחלתי ב'), { ok: false, error: 'reply cut off inside the JSON', cutOff: true });
  assert.deepEqual(readJsonReply('{"a": {"b": 1}'), { ok: false, error: 'reply cut off inside the JSON', cutOff: true });
  // A brace inside a string is text: the old brace count read this as balanced.
  assert.deepEqual(readJsonReply('{"a": "}", "b": "x'), { ok: false, error: 'reply cut off inside the JSON', cutOff: true });
});

test('what no repair can read is malformed, and no object at all says so', () => {
  assert.deepEqual(readJsonReply('{"a": 1 "b": 2}'), { ok: false, error: 'malformed JSON in reply' });
  assert.deepEqual(readJsonReply('I cannot help with that.'), { ok: false, error: 'no JSON object in reply' });
});

// Invented Hebrew-like sentences: the shapes of the failures, not anyone's text.
const QUOTED_PHRASE = '{"story": {"short": "הוא אמר "כן", ואז המשיך לעבוד", "why": "כי "זה" מה שביקשו"}}';

test('a quoted phrase followed by a comma inside Hebrew prose is repaired, not read as the end of the string', () => {
  assert.throws(() => JSON.parse(QUOTED_PHRASE), 'strict JSON refuses it');
  const r = readJsonReply(QUOTED_PHRASE);
  assert.ok(r.ok && r.repaired);
  assert.deepEqual(r.value, { story: { short: 'הוא אמר "כן", ואז המשיך לעבוד', why: 'כי "זה" מה שביקשו' } });
});

test('a fenced reply with the same defect is read, and a real next member after a comma still ends the string', () => {
  const fenced = '```json\n' + QUOTED_PHRASE + '\n```';
  assert.ok(readJsonReply(fenced).ok);
  assert.deepEqual(readJsonReply('{"a": "x", "b": "y"}'), { ok: true, value: { a: 'x', b: 'y' }, repaired: false });
  const r = readJsonReply('{"a": "he said "yes", "b": "z"}');
  assert.ok(r.ok, 'a comma then a key is a real end of the string');
});

test('an escape JSON does not have loses its backslash and keeps the word', () => {
  const r = readJsonReply('{"a": "it\\\'s done"}');
  assert.ok(r.ok && r.repaired);
  assert.deepEqual(r.value, { a: "it's done" });
});

test('a prose brace before the object does not hide it', () => {
  const r = readJsonReply('Use {placeholders} like this:\n{"a": 1}');
  assert.ok(r.ok);
  assert.deepEqual(r.value, { a: 1 });
});

test('a truncated reply is cut off, a missing comma is malformed', () => {
  assert.deepEqual(readJsonReply('```json\n{"a": "הוא אמר "כן'), { ok: false, error: 'reply cut off inside the JSON', cutOff: true });
  assert.deepEqual(readJsonReply('{"a": 1 "b": 2}'), { ok: false, error: 'malformed JSON in reply' });
});

test('replyShape describes a reply without a character of it', () => {
  const text = '```json\n{"PRIVATE-NEEDLE": 1 "b": 2}\n```';
  const shape = replyShape(text);
  assert.equal(shape.opens, 'fence');
  assert.equal(shape.closed, true);
  assert.equal(shape.replyChars, text.length);
  assert.equal(typeof shape.errorAt, 'number');
  assert.equal(shape.errorChar, 'quote');
  assert.equal(shape.repairs, false);
  assert.doesNotMatch(JSON.stringify(shape), /PRIVATE|json|"a"/);
  assert.deepEqual(replyShape('{"a": "x'), { replyChars: 8, opens: 'object', closed: false, ending: 'other', cutOff: true, repairs: false });
  assert.equal(replyShape('Sorry, no.').opens, 'prose');
  assert.equal(replyShape(QUOTED_PHRASE).repairs, true);
});

// ── what the repair may never do ─────────────────────────────────────────
const PRETTY_MALFORMED = '{\n  "stories": [\n    {\n      "id": 1,\n      "short": "טקסט"\n    },\n    {\n      "id": 2\n    }\n  ]\n  "n": 5\n}';

test('C1: a trailing comma after a string, in an object or an array, is still repaired', () => {
  assert.deepEqual(readJsonReply('{"a": "x",}'), { ok: true, value: { a: 'x' }, repaired: true });
  assert.deepEqual(readJsonReply('{"a": ["x", "y",]}'), { ok: true, value: { a: ['x', 'y'] }, repaired: true });
  assert.deepEqual(readJsonReply('{"a": {"b": "x" , }, "c": 1}'), { ok: true, value: { a: { b: 'x' }, c: 1 }, repaired: true });
  assert.deepEqual(readJsonReply('{"a": 1,}'), { ok: true, value: { a: 1 }, repaired: true });
});

test('C2: a malformed object is never answered by an object nested inside it', () => {
  assert.deepEqual(readJsonReply(PRETTY_MALFORMED), { ok: false, error: 'malformed JSON in reply' });
  assert.deepEqual(readJsonReply('```json\n' + PRETTY_MALFORMED + '\n```'), { ok: false, error: 'malformed JSON in reply' });
  assert.deepEqual(readJsonReply('```json {\n"a": 1 "b": 2\n}\n```'), { ok: false, error: 'malformed JSON in reply' });
});

test('C2: a line-start object is tried only when the first brace is inside a sentence', () => {
  assert.deepEqual(readJsonReply('Use {placeholders} like this:\n{"a": 1}'), { ok: true, value: { a: 1 }, repaired: false });
  assert.deepEqual(readJsonReply('The {x} part is optional.\n  {"a": [1, 2]}\nDone.'), { ok: true, value: { a: [1, 2] }, repaired: false });
});

test('C3: a colon after a value string is not read as prose', () => {
  assert.deepEqual(readJsonReply('{"a": "x": "y"}'), { ok: false, error: 'malformed JSON in reply' });
  assert.deepEqual(readJsonReply('{"a": "ratio 3": 1, "b": 2}'), { ok: false, error: 'malformed JSON in reply' });
  assert.deepEqual(readJsonReply('{"a": 1 "b": 2}'), { ok: false, error: 'malformed JSON in reply' });
});

test('valid JSON is read exactly as JSON.parse reads it: numbers, keys and quoted content', () => {
  const docs = [
    '{"n": [1, 2.50, -3e2, 0, 12345678901234567890], "k\\"q": "he said \\"yes\\", then left", "he": "מנכ\\"ל, דו\\"ח"}',
    '{\n  "a": {\n    "b": ["x", {"c": null}],\n    "d": true\n  }\n}',
    '{"s": "a,\\n\\"b\\":\\"c\\""}',
  ];
  for (const doc of docs) {
    const r = readJsonReply(doc);
    assert.ok(r.ok);
    assert.equal(r.repaired, false);
    assert.deepEqual(r.value, JSON.parse(doc));
  }
});

test('a repair keeps every number, key and word: only a backslash is added or dropped', () => {
  const r = readJsonReply('{"count": 12, "z": 0.50, "t": "he said "yes", then 3 left", "u": "it\\\'s"}');
  assert.ok(r.ok && r.repaired);
  assert.deepEqual(r.value, { count: 12, z: 0.5, t: 'he said "yes", then 3 left', u: "it's" });
});

// ── a finished reply is never reported cut off (2026-12-28, the story pack) ──
// Invented text with the shape that failed: a quoted phrase, unescaped, then a colon.
const COLON_AFTER_PHRASE_EN =
  '```json\n{\n  "introduction": "I led the platform work.",\n  "stories": [{"emphasis": "Open with "the north star": one metric", "short": "We shipped."}],\n  "talkingPoints": ["one", "two"]\n}\n```';
const COLON_AFTER_PHRASE_HE =
  '```json\n{\n  "introduction": "הובלתי את עבודת הפלטפורמה.",\n  "stories": [{"emphasis": "פתחתי ב"כוכב הצפון": מדד אחד", "short": "השקנו מול המנכ"ל."}],\n  "talkingPoints": ["אחד", "שתיים"]\n}\n```';

test('a finished, fenced reply whose quotes confused the scan is malformed (asked once more), never cut off', () => {
  for (const text of [COLON_AFTER_PHRASE_EN, COLON_AFTER_PHRASE_HE]) {
    const r = readJsonReply(text);
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.cutOff, undefined, 'a cut-off verdict would stop the retry');
    assert.equal(r.error, 'malformed JSON in reply');
    const shape = replyShape(text);
    assert.equal(shape.ending, 'fence');
    assert.equal(shape.cutOff, false);
  }
});

test('an unfenced reply whose stray quotes come in pairs still closes by JSON quotes: malformed, not cut off', () => {
  const text = '{"stories": [{"emphasis": "Open with "the north star": one metric", "short": "x"}], "n": 1}';
  const r = readJsonReply(text);
  assert.deepEqual(r, { ok: false, error: 'malformed JSON in reply' });
});

test('a reply that really stopped is still cut off, fenced or not, in Hebrew and English', () => {
  for (const text of [
    '```json\n{"stories": [{"short": "We shipped the',
    '```json\n{"stories": [{"short": "השקנו את ה',
    '```json\n{"stories": [{"emphasis": "Open with "the north star": one metric", "short": "x"}], "n": {',
    '{"a": {"b": 1}',
  ]) {
    assert.deepEqual(readJsonReply(text), { ok: false, error: 'reply cut off inside the JSON', cutOff: true }, text.slice(0, 20));
  }
});
