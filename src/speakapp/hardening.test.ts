import assert from 'node:assert/strict';
import test from 'node:test';
import { Writable } from 'node:stream';
import pino from 'pino';
import { debriefBudget, draftSpeakAppDebrief, groundDebrief, type SpeakAppDebriefFields } from './debrief';
import { currentEmployerOf } from './employers';
import { commitmentsIn, localCalendarDay, normalizeCurrentEmployer, unsupportedConcern, ungroundedFiguresInContext } from './grounding';
import { deriveFollowUpItems, groundFeedbackItems, interviewerLabel, recallFollowUpItems } from './structured';
import { diagnosticLevel } from '../logger';

// Sanitized, minimal fixtures with the shape of the two live failures.
const MON = new Date('2026-11-16T12:00:00Z');
const EN = [
  'Speaker 1: Hello, my name is Dana, I am the recruiter looking after a few product positions.',
  'Speaker 2: Hello, thanks for having me.',
  'Speaker 1: So the next step is a 30 minutes interview with our group POM, Group Product Operation Manager.',
  'Speaker 1: After that, 30 minutes interview with the hiring manager, focused on collaboration and team fit.',
  'Speaker 1: And then, as a final step, you will meet with the head of finance, who will be your main stakeholder.',
  'Speaker 2: I was in four, five, six hours of workshops and we divide by 12 for the monthly view.',
  'Speaker 1: I was potentially slightly concerned that maybe the conversation might be a blocker, but I am glad that we are aligned.',
  'Speaker 1: And I will try my best to get back to you tomorrow or on Wednesday, okay?',
].join('\n');
const HE = [
  'אני רוצה לדעת מה אתה מחפש. יש גם פגישה של 30 דקות עם ה-CMO.',
  'המשרה הזאת דחופה, ואנחנו מחפשים מישהו לשנה הקרובה, אולי שישה או שנים עשר חודשים של הקמה.',
  'יכול להיות שעוד היום או מחר אני אתקשר כדי לתאם איתך.',
  'יש קצת הד והרבה פעמים קשה לי להבין מה אתה אומר.',
].join('\n');
const base = (o: Partial<SpeakAppDebriefFields>): SpeakAppDebriefFields => ({ overview: '', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [], ...o });

// ── A. a duration is the duration of something ───────────────────────────
test('"Finance Head interview — 30 min" is rejected, the two interviews that were 30 minutes are accepted', () => {
  assert.deepEqual(ungroundedFiguresInContext('- Schedule finance head interview (final round, 30 min, validate fit)', EN), ['30']);
  assert.deepEqual(ungroundedFiguresInContext('- Group Product Operation Manager call (30 min intro)', EN), []);
  assert.deepEqual(ungroundedFiguresInContext('- Hiring manager interview (30 min)', EN), []);
});

test('a range needs both ends stated together: "6–12 months" is rejected although six and 12 are elsewhere', () => {
  assert.deepEqual(ungroundedFiguresInContext("- current role is not related to finance, creating a 6–12 month potential gap", EN).sort(), ['6']);
});

test('Hebrew: a duration said about one thing does not back another, and a stated range is not invented', () => {
  assert.deepEqual(ungroundedFiguresInContext('- פגישה עם ה-CMO נמשכת 30 דקות', HE), []);
  assert.deepEqual(ungroundedFiguresInContext('- ראיון עם ראש הכספים נמשך 30 דקות', HE), ['30']);
  assert.deepEqual(ungroundedFiguresInContext('- הקמה של 6–12 חודשים', HE), ['6', '12']);
});

// ── B. a claim cannot vouch for itself ───────────────────────────────────
test('the concern is read from the claim outside its quote, so its own quote cannot back it', () => {
  const quote = 'I was potentially slightly concerned that maybe the conversation might be a blocker, but I am glad that we are aligned.';
  const claim = `Recruiter expressed initial concern about compensation mismatch but confirmed alignment was reached on salary range "${quote}"`;
  assert.equal(unsupportedConcern(claim, quote), true);
  assert.equal(unsupportedConcern('Recruiter was concerned that the conversation might be a blocker', quote), false);
});

test('Hebrew concerns are checked the same way', () => {
  assert.equal(unsupportedConcern('המראיינת חששה מפער ניסיון בניהול', 'קשה לי להבין מה אתה אומר'), true);
});

// ── C. speakers and employers ────────────────────────────────────────────
test('labels come from the quoted line; the interviewer is known only from the transcript itself', () => {
  assert.equal(interviewerLabel(EN, { interviewers: 'Dana' }), 'Speaker 1');
  const items = [
    { text: 'Recruiter said the next step is the group POM call', speakerRole: 'unknown' as const, quote: 'the next step is a 30 minutes interview with our group POM' },
    { text: 'Interviewer said she is glad about the thread', speakerRole: 'unknown' as const, quote: 'Hello, thanks for having me' },
  ];
  const out = groundFeedbackItems(items, EN, {});
  assert.equal(out.length, 1, 'narrative that attributes the candidate\'s words to the interviewer is dropped');
  assert.equal(out[0]!.speaker, 'Speaker 1');
  assert.equal(out[0]!.speakerRole, 'interviewer');
});

test('an unlabelled transcript keeps the quote and drops the story about who said it, in Hebrew', () => {
  const out = groundDebrief(HE, base({ feedback: '- המראיינת דיווחה: ״יש קצת הד והרבה פעמים קשה לי להבין מה אתה אומר״' }), {});
  assert.doesNotMatch(out.fields.feedback, /המראיינת/);
  assert.match(out.fields.feedback, /\[דובר לא מזוהה\] "יש קצת הד/);
  assert.equal(out.report.speakerLabels, false);
});

test('"currently at Brightpay" becomes the Career Master employer, the transcript word stays beside it, quotes are untouched', () => {
  const ctx = { currentEmployer: 'The7ers', employers: ['Brightpay', 'The7ers', 'Acme'] };
  assert.equal(normalizeCurrentEmployer('Candidate is currently at Brightpay and was at Acme', ctx), 'Candidate is currently at The7ers [transcript: Brightpay] and was at Acme');
  assert.equal(normalizeCurrentEmployer('Said "currently at Brightpay" in the call', ctx), 'Said "currently at Brightpay" in the call');
  assert.equal(normalizeCurrentEmployer('Previously at Brightpay', ctx), 'Previously at Brightpay');
  assert.equal(normalizeCurrentEmployer('כרגע ב-Brightpay', ctx), 'כרגע The7ers [transcript: Brightpay]');
  assert.equal(currentEmployerOf([{ employer: 'Acme', startDate: '2023-12', endDate: '2026-05' }, { employer: 'The7ers', startDate: '2026-06', endDate: 'present' }]), 'The7ers');
});

// ── D. follow-up recall ──────────────────────────────────────────────────
test('"tomorrow or Wednesday" is captured from the transcript even when the model forgot it', () => {
  assert.deepEqual(commitmentsIn(EN).map((c) => c.words), [['tomorrow', 'Wednesday']]);
  const [item] = recallFollowUpItems(EN, { interviewDate: MON, interviewers: 'Dana' }, [], 'en');
  assert.ok(item);
  assert.equal(item.owner, 'Speaker 1 (interviewer)');
  assert.equal(item.expectedDate, 'tomorrow (2026-11-17) or Wednesday (2026-11-18)');
  assert.equal(item.confidence, 'conditional', '"will try my best" is not a firm promise');
  assert.match(item.quote, /get back to you tomorrow or on Wednesday/);
});

test('recall adds nothing when the transcript has no promise, or the item is already there, and works in Hebrew', () => {
  assert.deepEqual(recallFollowUpItems('Speaker 1: Thanks.\nSpeaker 2: Bye.', { interviewDate: MON }, [], 'en'), []);
  const first = recallFollowUpItems(EN, { interviewDate: MON }, [], 'en');
  assert.deepEqual(recallFollowUpItems(EN, { interviewDate: MON }, first, 'en'), []);
  const [he] = recallFollowUpItems(HE, { interviewDate: MON }, [], 'he');
  assert.match(he!.expectedDate ?? '', /היום \(2026-11-16\) או מחר \(2026-11-17\)/);
  assert.equal(he!.confidence, 'conditional');
});

test('the interview day is the local calendar day, not the UTC one', () => {
  assert.equal(localCalendarDay(new Date('2026-11-15T22:30:00Z'), 'Asia/Jerusalem').toISOString().slice(0, 10), '2026-11-16');
  assert.equal(localCalendarDay(new Date('2026-11-16T12:00:00Z'), 'UTC').toISOString().slice(0, 10), '2026-11-16');
});

// ── E. routing and the clock ─────────────────────────────────────────────
test('a Hebrew transcript gets more time and the stronger slot; English is unchanged; both are configurable', () => {
  const tuning = { timeoutMs: 100_000, nonLatinFactor: 3, nonLatinRole: 'cover' as const };
  assert.deepEqual(debriefBudget('hello there', tuning), { maxTokens: 5_000, timeoutMs: 100_000, role: 'resume' });
  assert.deepEqual(debriefBudget('מראיין: שלום מועמד: היי '.repeat(30), tuning), { maxTokens: 10_000, timeoutMs: 300_000, role: 'cover' });
  assert.equal(debriefBudget('מראיין: שלום '.repeat(30), { ...tuning, nonLatinRole: 'resume' }).role, 'resume');
});

// ── F. diagnostics: counts and outcomes only ─────────────────────────────
test('the validation report holds counts and flags, never text', () => {
  const { report } = groundDebrief(EN, base({ overview: '- PRIVATE-NEEDLE worked 99 months at Acme' }), { interviewDate: MON });
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE-NEEDLE|Acme/);
  assert.equal(report.droppedLines.overview, 1);
  assert.equal(report.recalled, 4, 'the promise and three stages come from the transcript');
  assert.equal(report.followUpFallback, false);
  assert.deepEqual(report.arraysReturned, { followUpItems: null, feedbackItems: null });
});

test('a child logger can be more talkative than its parent, which is how the diagnostics show under the launcher\'s warn level', () => {
  const lines: string[] = [];
  const sink = new Writable({ write(chunk, _e, cb) { lines.push(String(chunk)); cb(); } });
  const parent = pino({ level: 'warn' }, sink);
  parent.info('hidden');
  parent.child({ channel: 'diagnostic' }, { level: 'info' }).info({ followUpItems: 2 }, 'shown');
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /shown/);
});

// ── recall and precision of follow-ups ───────────────────────────────────

const COMPANY_STEPS = [
  'Speaker 1: So the next step is a 30 minutes interview with our group POM, Group Product Operation Manager. It\'s kind of an intro call, but I guess it will dive deeper into your experience.',
  'Speaker 1: And then, as a final step, you will meet with the head of finance, who will be your main stakeholder.',
  'Speaker 1: I will share your application with the hiring manager. If he wants to progress, I will let you know.',
  'Speaker 1: And I will try my best to get back to you tomorrow or on Wednesday, okay?',
].join('\n');

test('recall: the Group POM step survives as a rendered line with a clipped quote, and so does "tomorrow or Wednesday"', () => {
  const rendered = [
    '- If approved by hiring manager: Schedule Group Product Operation Manager call (30 min intro, functional fit validation) [uncertain] "the next step is a 30 minutes interview with our group POM, Group Product Operation Manager. It\'s kind of an intro call, but I guess it will…"',
    '- Dana to contact candidate with next steps by 2026-11-17 or 2026-11-19 (owner: Dana, expectedDate: "tomorrow or on Wednesday", confidence: conditional)',
  ].join('\n');
  const items = deriveFollowUpItems(rendered, COMPANY_STEPS, { interviewDate: MON });
  assert.equal(items.length, 2);
  assert.match(items[0]!.action, /Group Product Operation Manager call \(30 min/);
  assert.match(items[0]!.quote, /^the next step is a 30 minutes interview with our group POM/);
  assert.equal(items[0]!.confidence, 'conditional');
  assert.match(items[1]!.expectedDate ?? '', /tomorrow \(2026-11-17\)/);
});

test('recall through the whole draft: model items, the promise from the transcript and no unsupported step', async () => {
  const reply = JSON.stringify({
    overview: '', questionsAsked: '', feedback: '', terms: '', factSuggestions: [], followUps: '',
    followUpItems: [
      { action: 'Group Product Operation Manager intro call (30 min)', quote: 'the next step is a 30 minutes interview with our group POM', confidence: 'conditional' },
      { action: 'Head of Finance interview (30 min)', quote: 'you will meet with the head of finance', confidence: 'conditional' },
      { action: 'Send the case study to the board', quote: 'the board will receive the case study on Friday', confidence: 'confirmed' },
    ],
  });
  const r = await draftSpeakAppDebrief(COMPANY_STEPS, { complete: async () => ({ text: reply, providerId: 'claude_code', model: 'm', viaFallback: false, ledgerIds: [] }), unparsed: async () => {} }, undefined, { interviewDate: MON });
  assert.ok(r.ok);
  const text = r.debrief.followUps;
  assert.match(text, /Group Product Operation Manager intro call \(30 min\)/, 'supported step kept');
  assert.doesNotMatch(text, /Head of Finance interview \(30 min\)/, 'a duration nobody said is rejected');
  assert.doesNotMatch(text, /case study to the board/, 'a quote that is not in the transcript is rejected');
  assert.match(text, /Follow-up promised[^\n]*2026-11-17[^\n]*2026-11-18/, 'the promise is recalled from the transcript');
});

test('precision: a long invented action with a made-up or tiny quote is rejected', () => {
  const lines = [
    '- Schedule a board presentation next week [confirmed] "the board will meet next week to decide everything"',
    '- Schedule a board presentation next week "meet"',
  ].join('\n');
  assert.deepEqual(deriveFollowUpItems(lines, COMPANY_STEPS, { interviewDate: MON }), []);
});

test('diagnostics keep info unless the person asked for silence or errors only', () => {
  assert.equal(diagnosticLevel('warn'), 'info');
  assert.equal(diagnosticLevel('debug'), 'info');
  assert.equal(diagnosticLevel('silent'), 'silent');
  assert.equal(diagnosticLevel('error'), 'error');
  assert.equal(diagnosticLevel('warn', true), 'silent', 'a test run stays quiet');
});
