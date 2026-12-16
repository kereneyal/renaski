import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefForPack, buildHiringBriefPrompt, evidenceRef, groundHiringBrief, parseHiringBrief, readHiringBrief, type HiringBriefInput } from './hiring-brief';

const INPUT: HiringBriefInput = {
  jobTitle: 'Head of Platform',
  companyName: 'Acme',
  language: 'he',
  posting: 'We are scaling from 2M to 10M users this year. You will own reliability and lead a team of 8 engineers.\nMust have: Kubernetes in production.',
  evidence: [
    { source: 'career', id: 12, text: 'Cut p95 latency from 1.2s to 300ms for 2M users', level: 'verified' },
    { source: 'claim', id: 3, text: 'Led a platform team of 6 engineers', level: 'verified' },
  ],
};

const REPLY = JSON.stringify({
  hiringNeed: [
    { text: 'Scale the platform fivefold', label: 'explicit', quote: 'scaling from 2M to 10M users' },
    { text: 'Reliability is hurting growth', label: 'explicit', quote: 'their outages are hurting revenue' },
    { text: 'A new leader is needed after a departure', label: 'Strong Inference' },
  ],
  committee: [{ role: 'Engineering', focus: [{ text: 'Depth in Kubernetes', label: 'explicit', quote: 'Kubernetes in   production' }] }, { role: '', focus: [{ text: 'x', label: 'hypothesis' }] }],
  hiddenExpectations: [
    { text: 'Comfort with on-call', label: 'made-up' },
    { text: 'Owning reliability implies heavy on-call', label: 'explicit', quote: 'You will own reliability' },
    { text: 'בעלות על אמינות מרמזת על כוננות', label: 'explicit', quote: 'You will own reliability' },
  ],
  scorecard: { priorities: [{ text: 'Reliability', label: 'strong_inference' }], dealBreakers: [], successCriteria: [] },
  positioning: {
    strengths: [
      { requirement: 'Scale', text: 'Cut p95 latency to 300ms for 2M users', evidence: ['E12'] },
      { requirement: 'Leadership', text: 'Led a team of 8 engineers', evidence: ['C3'] },
      { requirement: 'Cloud', text: 'Ran AWS at scale', evidence: ['E99'] },
      { requirement: 'Leadership', text: 'Led a platform team', evidence: [] },
    ],
    gaps: [{ requirement: 'Team of 8', text: 'Your evidence shows a team of 6' }],
  },
  questions: { likely: ['How did you handle an outage?'], toAsk: ['What does success look like in six months?'] },
});

test('an explicit point stands only on a quote the posting carries; anything else reads as an inference', () => {
  const parsed = parseHiringBrief('```json\n' + REPLY + '\n```');
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const b = groundHiringBrief(parsed.data, INPUT);
  assert.deepEqual(b.hiringNeed.map((p) => [p.label, p.quote]), [
    ['explicit', 'scaling from 2M to 10M users'],
    ['strong_inference', null],
    ['strong_inference', null],
  ]);
  assert.equal(b.committee.length, 1, 'a function with no name is dropped');
  assert.equal(b.committee[0]!.focus[0]!.label, 'explicit', 'whitespace and case do not hide a real quote');
  assert.equal(b.hiddenExpectations[0]!.label, 'hypothesis', 'an unknown label is the weakest one');
  assert.deepEqual(b.hiddenExpectations.slice(1).map((p) => p.label), ['strong_inference', 'strong_inference'], 'a reading beyond the quote is an inference, in English and Hebrew');
});

test('a strength stands only on verified evidence the call was shown, and states no number it does not', () => {
  const parsed = parseHiringBrief(REPLY);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const b = groundHiringBrief(parsed.data, INPUT);
  assert.deepEqual(
    b.positioning.strengths.map((s) => [s.requirement, s.evidence]),
    [['Scale', [{ source: 'career', id: 12 }]]],
    'a team of 8 its evidence does not state, an id never shown and no evidence at all are each dropped',
  );
  assert.equal(b.positioning.gaps.length, 1);
});

test('evidence refs read loosely and only name what was given', () => {
  assert.deepEqual(evidenceRef('[e12]', INPUT.evidence), { source: 'career', id: 12 });
  assert.deepEqual(evidenceRef('C 3', INPUT.evidence), { source: 'claim', id: 3 });
  assert.equal(evidenceRef('E3', INPUT.evidence), null);
  assert.equal(evidenceRef('S12', INPUT.evidence), null);
});

test('a stored brief reads back, and anything malformed reads as empty', () => {
  const parsed = parseHiringBrief(REPLY);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const b = groundHiringBrief(parsed.data, INPUT);
  assert.deepEqual(readHiringBrief(JSON.parse(JSON.stringify(b))), b);
  assert.deepEqual(readHiringBrief({ nope: true }).hiringNeed, []);
  assert.deepEqual(readHiringBrief(null).positioning.strengths, []);
});

test('the pack is told the need and the scorecard with their labels', () => {
  const parsed = parseHiringBrief(REPLY);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const lines = briefForPack(groundHiringBrief(parsed.data, INPUT));
  assert.ok(lines.includes('need (explicit): Scale the platform fivefold'));
  assert.ok(lines.includes('priority (strong_inference): Reliability'));
});

test('the prompt asks for the language, the labels and the evidence by id', () => {
  const { system, user } = buildHiringBriefPrompt(INPUT);
  assert.match(system, /OUTPUT LANGUAGE: Hebrew/);
  assert.match(system, /"explicit".*"strong_inference".*"hypothesis"/s);
  assert.match(user, /\[E12\] Cut p95/);
  assert.match(user, /\[C3\] Led a platform team/);
});

test('a Hebrew reply with a straight-quote abbreviation and a raw line break still reads', () => {
  const raw = '```json\n{"hiringNeed": [{"text": "דרוש מנכ"ל מוצר שיוביל את הצ"ק\nבאופן עצמאי", "label": "hypothesis"}], "questions": {"likely": ["מה עשית בצה"ל?"], "toAsk": []}}\n```';
  const parsed = parseHiringBrief(raw);
  assert.ok(parsed.ok, JSON.stringify(parsed));
  if (!parsed.ok) return;
  assert.equal(parsed.data.hiringNeed[0]!.text, 'דרוש מנכ"ל מוצר שיוביל את הצ"ק\nבאופן עצמאי');
  assert.deepEqual(parsed.data.questions.likely, ['מה עשית בצה"ל?']);
});

test('a brief asked for in Hebrew and written in English is refused, so it is asked again', () => {
  const english = parseHiringBrief(REPLY, 'he');
  assert.deepEqual(english, { ok: false, error: 'hiring brief not in Hebrew' });
  assert.ok(parseHiringBrief(REPLY, 'en').ok);
  const hebrew = JSON.stringify({ hiringNeed: [{ text: 'החברה מרחיבה את הפלטפורמה לעשרה מיליון משתמשים', label: 'hypothesis' }], questions: { likely: ['איך טיפלת בתקלת ייצור גדולה?'], toAsk: [] } });
  assert.ok(parseHiringBrief(hebrew, 'he').ok);
});
