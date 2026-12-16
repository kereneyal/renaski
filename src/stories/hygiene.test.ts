import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStoryPackPrompt, HEBREW_STYLE_RULES, type PackInput, type StoryPackContent } from './pack';
import { assessAnswer, INTRO_WORDS } from './quality';
import { t } from '../i18n/t';
import { Mixed } from '../web/pages/mixed-text';
import { readFileSync } from 'node:fs';
import { CHEAT_MAX, CHEAT_MIN, HEBREW_STOCK_PHRASES, latinShare, packHygiene } from './hygiene';
import { wordRange } from './quality';
import { bidiRuns, textDir } from '../web/bidi';

// Invented sentences, never a real answer: they only have the shape of one.
const QUALITY = { overall: 70, dims: { relevance: 70, evidence: 70, impact: 70, structure: 70, clarity: 70 }, issues: [], blocked: false } as never;
const variant = (text: string, blocked = false) => ({ text, quality: { ...(QUALITY as object), blocked } as never });
const w = (n: number, word = 'מילה') => Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ');
const empty = variant('');
const SHORT = 'בניתי את הפרויקט מהרעיון ועד התוצאה.';

const story = (id: number, lengths: Partial<Record<'short' | 'standard' | 'deep', string>>, blocked = false) =>
  ({ storyId: id, framework: 'star', why: '', emphasis: '', variants: { short: variant(lengths.short ?? SHORT), standard: variant(lengths.standard ?? '', blocked), deep: variant(lengths.deep ?? '') }, edited: false }) as never;

const pack = (o: Partial<StoryPackContent>): StoryPackContent => ({ introduction: empty, stories: [], questionMap: [], talkingPoints: [], objections: [], questionsToAsk: [], cheatSheet: [], ...o });
const codes = (p: StoryPackContent, lang: 'he' | 'en' = 'he', allowed: string[] = []) => packHygiene(p, lang, allowed).map((f) => `${f.code}@${f.where}`);

const GOOD = ['בניתי מערכת התראות, והיא קיצרה את זמן הטיפול בפנייה.', 'הבאתי נתונים מהצוות והחלטתי לשנות סדר עדיפויות.', 'זה בדיוק מה שהתפקיד הזה מבקש ממני.'].join(' ');
const OTHER = ['בדקתי מעבר לשירות חדש לאורך רבעון שלם.', 'הלקוחות הגדולים קיבלו מענה מהיר יותר בזכות הצוות.', 'לכן אני יודע לעבוד תחת לחץ בצוות מגוון.'].join(' ');

test('an answer too long to say aloud is flagged by its length; one in range is not', () => {
  const [, hi] = wordRange('standard');
  assert.deepEqual(codes(pack({ stories: [story(1, { standard: GOOD })] })), []);
  const long = story(2, { standard: w(Math.round(hi * 1.25) + 5) });
  assert.deepEqual(codes(pack({ stories: [long] })), ['too_long@S2 · standard']);
  assert.ok(hi <= 100, 'the default spoken answer is 60-100 words');
});

test('an empty standard or short answer is flagged, an empty deep one is not', () => {
  assert.deepEqual(codes(pack({ stories: [story(3, { short: GOOD })] })), ['empty@S3 · standard']);
  assert.deepEqual(codes(pack({ stories: [story(3, { standard: OTHER, short: '' })] })), ['empty@S3 · short']);
  assert.deepEqual(codes(pack({ stories: [story(3, { short: GOOD, standard: OTHER })] })), []);
});

test('the same thing said in two answers or two pushbacks is flagged; one story told at three lengths is not', () => {
  const twice = pack({ stories: [story(1, { standard: GOOD }), story(2, { standard: GOOD })] });
  assert.ok(codes(twice).includes('repeated@S1 · standard / S2 · standard'));
  const sameStory = pack({ stories: [story(1, { short: GOOD, standard: GOOD, deep: GOOD })] });
  assert.deepEqual(codes(sameStory), []);
  const pushbacks = pack({ objections: [{ objection: 'א', response: GOOD }, { objection: 'ב', response: GOOD }] });
  assert.ok(codes(pushbacks).includes('repeated@pushback 1 / pushback 2'));
});

test('the cheat sheet is a memory aid: five to eight short, distinct points that are not copied from an answer', () => {
  const ok = ['Northwind — מעבר לענן', 'צוות קטן, תהליך אחד', 'החלטות משותפות', 'חיבור ללקוחות', 'ציפיות מול ההנהלה'];
  assert.equal(ok.length >= CHEAT_MIN && ok.length <= CHEAT_MAX, true);
  assert.deepEqual(codes(pack({ stories: [story(1, { standard: GOOD })], cheatSheet: ok })), []);
  assert.deepEqual(codes(pack({ cheatSheet: ok.slice(0, 3) })), ['cheat_count@cheat sheet']);
  assert.ok(codes(pack({ cheatSheet: [...ok, 'ו', 'ז', 'ח', 'ט'] })).includes('cheat_count@cheat sheet'));
  assert.ok(codes(pack({ cheatSheet: [...ok.slice(0, 4), w(20)] })).includes('cheat_long@cheat 5'));
  const copied = pack({ stories: [story(1, { standard: GOOD })], cheatSheet: [...ok.slice(0, 4), 'בניתי מערכת התראות, והיא קיצרה את זמן הטיפול בפנייה'] });
  assert.ok(codes(copied).includes('cheat_copy@cheat 5'));
  assert.ok(codes(pack({ cheatSheet: [...ok.slice(0, 4), ok[0]!] })).some((c) => c.startsWith('repeated@')));
});

test('an answer that states what the evidence does not is flagged as unsupported', () => {
  assert.deepEqual(codes(pack({ stories: [story(4, { standard: GOOD }, true)] })), ['unsupported@S4 · standard']);
});

test('a Hebrew answer that is mostly English words is flagged; a Hebrew sentence with product names is not', () => {
  const english = 'We built the alerting system and cut the handling time for every customer request in the queue.';
  assert.ok(latinShare(english) > 0.9);
  assert.ok(codes(pack({ stories: [story(1, { standard: english })] })).includes('english_heavy@S1 · standard'));
  const mixed = 'תרמתי למעבר של Northwind Pro ל-Kubernetes, והצוות קיבל תוצאות כבר ברבעון הראשון של השנה.';
  assert.deepEqual(codes(pack({ stories: [story(1, { standard: mixed })] }), 'he', ['Northwind Pro']), []);
  assert.deepEqual(codes(pack({ stories: [story(1, { standard: english })] }), 'en'), [], 'English packs are not checked for English');
});

test('a phrase that reads as translated is named', () => {
  const calque = 'לקחתי בעלות על התוצאה, ובסוף היום הלקוחות קיבלו את מה שהם ביקשו מהמערכת החדשה שלנו.';
  const found = packHygiene(pack({ stories: [story(1, { standard: calque })] }), 'he').filter((f) => f.code === 'stock_phrase').map((f) => f.detail);
  assert.deepEqual(found, ['לקחתי בעלות', 'בסוף היום']);
  assert.ok(HEBREW_STOCK_PHRASES.length >= 10);
});

// ── the prompt that produces the content ─────────────────────────────────
const INPUT: PackInput = {
  jobTitle: 'Head of Platform', companyName: 'Northwind Pro', roundKind: 'screen', audience: 'hr', interviewerName: null, interviewerRole: null, language: 'he', delivery: 'spoken',
  posting: 'text', research: [], roundNotes: null, candidates: [], evidence: [], hiringBrief: null,
} as never;

test('the Hebrew prompt asks for idiomatic spoken Hebrew, short answers in three parts, and a cheat sheet that is a memory aid', () => {
  const he = buildStoryPackPrompt(INPUT).system;
  for (const rule of HEBREW_STYLE_RULES) assert.ok(he.includes(rule));
  assert.match(he, /Never translate an English phrase word for word/);
  assert.match(he, /answers the question straight away/);
  assert.match(he, /ties that experience to THIS role/);
  assert.match(he, /at most 12 words, ONE message each/);
  assert.match(he, /at most 60 words/);
  const [slo, shi] = wordRange('short');
  const [lo, hi] = wordRange('standard');
  assert.ok(he.includes(`"standard" ${lo}–${hi} words`) && he.includes(`"short" ${slo}–${shi} words`), 'the prompt and the quality check share one table');
  const en = buildStoryPackPrompt({ ...INPUT, language: 'en' }).system;
  assert.ok(!en.includes('Israeli product executive'), 'the Hebrew style rules are for Hebrew only');
});

// ── direction ────────────────────────────────────────────────────────────
test('Hebrew is laid out right to left whatever its first word is, and a Latin name inside it is isolated', () => {
  assert.equal(textDir('he'), 'rtl');
  assert.equal(textDir('en'), 'auto');
  const runs = bidiRuns('Northwind Pro בחרה ב-Kubernetes וב-API, ואז הלכה.', 'he');
  assert.deepEqual(runs.filter((r) => r.latin).map((r) => r.text), ['Northwind Pro', 'Kubernetes', 'API']);
  assert.equal(runs.map((r) => r.text).join(''), 'Northwind Pro בחרה ב-Kubernetes וב-API, ואז הלכה.', 'nothing is added or lost');
  assert.deepEqual(bidiRuns('Plain English text', 'en'), [{ text: 'Plain English text', latin: false }]);
});

// ── numbers and leadership in the reminders and the pushback answers ─────
const SUPPORT = 'בניתי מערכת התראות וקיצרתי את זמן הטיפול ל-12 דקות. עבדתי בצוות של חמישה אנשים. Kubernetes ו-Terraform היו הכלים.';

test('a number no story gives is flagged in the cheat sheet, the pushback answers and the talking points; a number a story gives is not', () => {
  const p = pack({
    cheatSheet: ['זמן טיפול: 12 דקות', 'שיפור של 40%', 'א', 'ב', 'ג'],
    objections: [{ objection: 'איך?', response: 'קיצרתי את הזמן ב-90 יום.' }, { objection: 'ולמה?', response: 'עבדתי בצוות של חמישה אנשים.' }],
    talkingPoints: ['הורדנו 300 תקלות'],
  });
  const found = packHygiene(p, 'he', [], SUPPORT).filter((f) => f.code === 'unsupported').map((f) => `${f.where}:${f.detail}`);
  assert.deepEqual(found.sort(), ['cheat 2:40%', 'point 1:300', 'pushback 1:90'].sort());
  assert.deepEqual(packHygiene(p, 'he').filter((f) => f.code === 'unsupported'), [], 'without the stories there is nothing to check against');
});

test('a word of leadership or ownership is flagged unless the stories say the candidate led or owned something', () => {
  const claims = pack({ stories: [story(1, { standard: 'הובלתי את הצוות והייתי אחראי על כל התוצאה במערכת.' })], cheatSheet: ['led the migration', 'ב', 'ג', 'ד', 'ה'] });
  const flagged = packHygiene(claims, 'he', [], 'השתתפתי בפרויקט עם צוות של אחרים, ותרמתי לבדיקות.').filter((f) => f.code === 'leadership').map((f) => f.where);
  assert.deepEqual(flagged.sort(), ['S1 · standard', 'cheat 1'].sort());
  assert.deepEqual(packHygiene(claims, 'he', [], 'הוביל את הצוות וניהל את הפרויקט.').filter((f) => f.code === 'leadership'), []);
});

test('the prompt allows a verb of leadership only where the evidence says so, and its Hebrew examples claim nothing', () => {
  const he = buildStoryPackPrompt(INPUT).system;
  assert.match(he, /only when the story or its evidence says the candidate led or owned it/);
  assert.match(he, /never write it as leadership or ownership/);
  const example = HEBREW_STYLE_RULES.join(' ');
  assert.doesNotMatch(example, /הובלתי|ניהלתי|הבאתי תוצאות/, 'a style example is not a claim the model can copy');
});

// ── false positives on legitimate English ────────────────────────────────
test('a cheat sheet of keywords in Latin letters is not "English-heavy"', () => {
  const keywords = ['Kubernetes · CI/CD · SLA · Terraform · Datadog', 'PagerDuty · Grafana · Prometheus · OpenTelemetry', 'API · SDK · REST · GraphQL · gRPC', 'Postgres · Redis · Kafka · RabbitMQ', 'AWS · GCP · Azure · Cloudflare · Vercel'];
  assert.deepEqual(codes(pack({ cheatSheet: keywords })), []);
});

test('a technical term the stories themselves use is allowed in a Hebrew answer; the same sentence without that support is flagged', () => {
  const answer = 'Terraform Kubernetes Datadog PagerDuty Grafana הם הבסיס של כל השירותים החשובים שלנו בענן.';
  const withSupport = packHygiene(pack({ stories: [story(1, { standard: answer })] }), 'he', [], 'Terraform Kubernetes Datadog PagerDuty Grafana');
  assert.deepEqual(withSupport.filter((f) => f.code === 'english_heavy'), []);
  const without = packHygiene(pack({ stories: [story(1, { standard: answer })] }), 'he');
  assert.ok(without.some((f) => f.code === 'english_heavy'));
});

// ── the length policies are separate ─────────────────────────────────────
const words = (n: number) => Array.from({ length: n }, (_, i) => `מילה${i}`).join(' ') + '.';
const tooLong = (text: string, extra: object = {}) => assessAnswer({ text, support: '', focusTerms: [], length: 'standard', ...extra }).issues.some((i) => i.code === 'too_long');

test('practice answers keep their old limit; the pack applies the spoken one; the introduction has its own range', () => {
  assert.equal(tooLong(words(130)), false, 'a typed practice answer of 130 words is not "too long" any more than it was');
  assert.equal(tooLong(words(280)), false);
  assert.equal(tooLong(words(300)), true);
  assert.equal(tooLong(words(130), { range: wordRange('standard') }), true, 'in the pack, 130 words is over 100 × 1.25');
  assert.equal(tooLong(words(120), { range: wordRange('standard') }), false);
  assert.deepEqual(INTRO_WORDS, [100, 160]);
  assert.equal(tooLong(words(170), { range: INTRO_WORDS }), false, 'an introduction of 170 words is in range');
  assert.equal(tooLong(words(210), { range: INTRO_WORDS }), true);
  const he = buildStoryPackPrompt(INPUT).system;
  assert.match(he, /introduction of 100–160 words/);
});

// ── right to left, rendered ──────────────────────────────────────────────
test('a Hebrew sentence that opens with a Latin name renders the name isolated, and the text keeps every character', () => {
  const html = String(Mixed({ text: 'Northwind Pro בחרה ב-Kubernetes.', lang: 'he' }));
  assert.match(html, /<bdi dir="ltr">Northwind Pro<\/bdi>/);
  assert.match(html, /<bdi dir="ltr">Kubernetes<\/bdi>/);
  assert.equal(html.replace(/<[^>]+>/g, ''), 'Northwind Pro בחרה ב-Kubernetes.');
  assert.equal(String(Mixed({ text: 'Plain English text', lang: 'en' })), 'Plain English text');
  const terms = bidiRuns('עבדנו עם Node.js ו-CI/CD ו-C++, וגם Northwind.', 'he').filter((r) => r.latin).map((r) => r.text);
  assert.deepEqual(terms, ['Node.js', 'CI/CD', 'C++', 'Northwind'], 'a full stop or comma after a name stays outside it');
});

test('no content of the pack in the page takes its direction from its first letter', () => {
  const source = readFileSync('src/web/pages/story-pack.tsx', 'utf8');
  const autoDirs = source.split('\n').filter((l) => l.includes('dir="auto"'));
  for (const line of autoDirs) assert.match(line, /translate="no"|<Input /, `a pack text with automatic direction: ${line.trim().slice(0, 80)}`);
  for (const line of source.split('\n').filter((l) => /lang=\{(lang|pack\.language)\}/.test(l))) assert.doesNotMatch(line, /dir="auto"/);
});

// ── the labels ───────────────────────────────────────────────────────────
test('the readout says it is structural: not a check of facts, not a score for the language, in every language', () => {
  const title = t('storyPack.hygiene.title');
  assert.match(title, /structural checks only/);
  assert.match(title, /do not establish that anything is true/);
  assert.match(title, /not a score for the Hebrew/);
  assert.notEqual(t('storyPack.hygiene.leadership'), 'storyPack.hygiene.leadership');
});
