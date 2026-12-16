import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessAnswer, QUALITY_WEIGHTS } from './quality';

const SUPPORT = 'Checkout was timing out. I moved the hot path to a cache. Latency fell by 40% for 2M monthly users.';

test('an answer that adds a number its support does not state is blocked, whatever its score (scenario 9)', () => {
  const r = assessAnswer({
    text: 'Checkout kept timing out at peak, which was a real problem. I profiled it and moved the hot path to a cache. As a result latency fell by 60% and we saved $1M.',
    support: SUPPORT,
    focusTerms: ['cache'],
    length: 'short',
  });
  assert.equal(r.blocked, true);
  assert.deepEqual(r.issues.filter((i) => i.severity === 'block').map((i) => i.detail), ['60%', '$1M']);
});

test('a grounded, personal answer with conflict and outcome passes with no block', () => {
  const r = assessAnswer({
    text: 'Our checkout kept timing out at peak, and that was costing us orders. I owned the service, so I profiled it and moved the hot path to a cache. The result: latency fell by 40% for 2M monthly users.',
    support: SUPPORT,
    focusTerms: ['cache', 'latency'],
    length: 'short',
  });
  assert.equal(r.blocked, false);
  assert.deepEqual(r.issues, []);
  assert.ok(r.overall >= 80, `overall ${r.overall}`);
});

test('generic, machine-sounding and "we"-only answers are flagged with fixes', () => {
  const r = assessAnswer({
    text: 'We spearheaded various initiatives and leveraged synergies across teams in a fast-paced environment.',
    support: SUPPORT,
    focusTerms: ['latency'],
    length: 'standard',
  });
  const codes = r.issues.map((i) => i.code);
  for (const c of ['no_personal', 'vague', 'ai_phrasing', 'weak_alignment', 'no_conflict', 'too_short'] as const) assert.ok(codes.includes(c), c);
  assert.equal(r.blocked, false);
});

test('an answer far over its length is flagged too long', () => {
  const text = Array.from({ length: 60 }, () => 'I fixed the cache.').join(' ');
  const r = assessAnswer({ text, support: SUPPORT, focusTerms: [], length: 'short' });
  assert.ok(r.issues.some((i) => i.code === 'too_long'));
});

test('the weights are the spec\'s and add up to 100', () => {
  assert.deepEqual(QUALITY_WEIGHTS, { relevance: 25, evidence: 25, impact: 20, structure: 15, clarity: 15 });
});

// Hebrew regression tests — these fail without the Hebrew cue lists

const HE_SUPPORT = 'מערכת ה-checkout קרסה. העברתי את הנתיב החם ל-cache. זמן התגובה ירד ב-40% עבור 2M משתמשים חודשיים.';

test('Hebrew: outcome cue (ירד) detected — no_outcome must NOT fire', () => {
  const r = assessAnswer({
    text: 'ה-checkout קרס בשיאי העומס, מה שגרם לאובדן הכנסות. אני העברתי את הנתיב החם ל-cache. זמן התגובה ירד ב-40% עבור 2M משתמשים.',
    support: HE_SUPPORT,
    focusTerms: ['cache'],
    length: 'standard',
  });
  assert.ok(!r.issues.some((i) => i.code === 'no_outcome'), 'no_outcome fired on Hebrew answer with ירד cue');
});

test('Hebrew: conflict cue (בעיה) detected — no_conflict must NOT fire', () => {
  const r = assessAnswer({
    text: 'הייתה בעיה חמורה עם זמני תגובה. פיתחתי פתרון שמשתמש ב-cache. התוצאה: שיפור של 40%.',
    support: HE_SUPPORT,
    focusTerms: [],
    length: 'standard',
  });
  assert.ok(!r.issues.some((i) => i.code === 'no_conflict'), 'no_conflict fired despite Hebrew conflict cue בעיה');
});

test('Hebrew: first-person verb suffix תי (פיתחתי) detected — no_personal must NOT fire', () => {
  const r = assessAnswer({
    text: 'היה עיכוב בפרויקט. פיתחתי פתרון חדש שמשתמש ב-cache. ירד זמן התגובה ב-40%.',
    support: HE_SUPPORT,
    focusTerms: [],
    length: 'standard',
  });
  assert.ok(!r.issues.some((i) => i.code === 'no_personal'), 'no_personal fired despite Hebrew first-person verb פיתחתי');
});

test('Hebrew: AI phrasing (מינוף) is flagged', () => {
  const r = assessAnswer({
    text: 'מינוף הטכנולוגיה הוביל לשיפור. הייתה בעיה. אני פתרתי אותה.',
    support: HE_SUPPORT,
    focusTerms: [],
    length: 'standard',
  });
  assert.ok(r.issues.some((i) => i.code === 'ai_phrasing'), 'ai_phrasing not flagged for Hebrew מינוף');
});

test('Hebrew prefixed conflict word (האתגר) is detected via includes — no_conflict must NOT fire', () => {
  // האתגר = "the challenge" — titleHasKeyword would miss this but hebrewCuesIn must catch it
  const r = assessAnswer({
    text: 'האתגר העיקרי היה ביצועים. פיתחתי פתרון שהוריד את הזמן. תוצאה: 40% שיפור.',
    support: HE_SUPPORT,
    focusTerms: [],
    length: 'standard',
  });
  assert.ok(!r.issues.some((i) => i.code === 'no_conflict'), 'no_conflict fired despite prefixed Hebrew cue האתגר');
});

test('English: existing grounded answer still passes (regression)', () => {
  const r = assessAnswer({
    text: 'Our checkout kept timing out at peak, and that was costing us orders. I owned the service, so I profiled it and moved the hot path to a cache. The result: latency fell by 40% for 2M monthly users.',
    support: SUPPORT,
    focusTerms: ['cache', 'latency'],
    length: 'short',
  });
  assert.equal(r.blocked, false);
  assert.deepEqual(r.issues, []);
});
