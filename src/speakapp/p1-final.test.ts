import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSpeakAppDebriefPrompt, debriefShape, draftSpeakAppDebrief, groundDebrief, type SpeakAppDebriefFields } from './debrief';
import { claimsReaction, markUnlabelledSpeaker, reconcileIsoDates, relativeDatesIn, ungroundedFiguresInContext, unsupportedConcern } from './grounding';
import { deriveFeedbackItems, deriveFollowUpItems } from './structured';

const groundDebriefFields = (transcript: string, fields: Parameters<typeof groundDebrief>[1], context: Parameters<typeof groundDebrief>[2]) => groundDebrief(transcript, fields, context).fields;


// Sanitized, minimal fixtures that keep the shape of the two real failures.
const MON = new Date('2026-11-16T12:00:00Z');
const EN = [
  'Speaker 1: So the next step is a 30 minutes interview with our group POM, Group Product Operation Manager.',
  'Speaker 1: After that, 30 minutes interview with the hiring manager, focused on collaboration and team fit.',
  'Speaker 1: And then, as a final step, you will meet with the head of finance, who will be your main stakeholder.',
  'Speaker 1: I was potentially slightly concerned that maybe the conversation might be a blocker, but I am glad we are aligned.',
  'Speaker 1: I will share your application with the hiring manager. If he wants to progress, I will let you know.',
  'Speaker 1: And I will try my best to get back to you tomorrow or on Wednesday, okay?',
].join('\n');
const HE = [
  'היום אני מרוויח שם 51 פלוס בונוס שנתי.',
  'אנחנו יושבים בתל אביב ויש ציפייה לנסוע לקפריסין בערך שלוש פעמים בשנה.',
  'אני אעביר לו את הסיכום ואז הוא מחליט אם הוא רוצה לזמן אותך לשיחה פרונטלית.',
  'יכול להיות שעוד היום או מחר אני אתקשר כדי לתאם איתך.',
  'יש קצת הד והרבה פעמים קשה לי להבין מה אתה אומר.',
].join('\n');

const base = (o: Partial<SpeakAppDebriefFields>): SpeakAppDebriefFields => ({ overview: '', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [], ...o });

// ── 1. dates are resolved by code ────────────────────────────────────────
test('the prompt no longer asks the model to write calendar dates', () => {
  const p = buildSpeakAppDebriefPrompt('x', { interviewDate: MON });
  assert.doesNotMatch(p.user, /write the calendar date/);
  assert.match(p.user, /never calculate or write calendar dates/);
});

test('Monday Nov 16: "tomorrow or Wednesday" is Nov 17 or 18, and a model-written Nov 19 is removed', () => {
  assert.deepEqual([...relativeDatesIn(EN, MON)].sort(), ['2026-11-17', '2026-11-18']);
  const ctx = { interviewDate: MON };
  assert.equal(reconcileIsoDates('- Interviewer committed to follow-up by 2026-11-17 or 2026-11-19', EN, ctx), '- Interviewer committed to follow-up by 2026-11-17');
  const out = groundDebriefFields(EN, base({ overview: '- Follow-up by 2026-11-17 or 2026-11-19', followUps: '- Recruiter will get back tomorrow or on Wednesday = 2026-11-17 or 2026-11-19' }), ctx);
  assert.doesNotMatch(`${out.overview}\n${out.followUps}`, /2026-11-19/);
  assert.match(out.followUps, /2026-11-17/);
  assert.match(out.followUps, /2026-11-18/);
});

test('Hebrew: "היום או מחר" resolves to Nov 16 or 17 and a stray date is dropped', () => {
  assert.deepEqual([...relativeDatesIn(HE, MON)].sort(), ['2026-11-16', '2026-11-17']);
  assert.equal(reconcileIsoDates('נקבע ל-2026-11-20', HE, { interviewDate: MON }).includes('2026-11-20'), false);
});

// ── 2. a figure belongs to what it was said about ────────────────────────
test('"Head of Finance — 30 minutes" is rejected when 30 minutes was said about two other interviews', () => {
  assert.deepEqual(ungroundedFiguresInContext('- Head of Finance stakeholder interview (30 min)', EN), ['30']);
  assert.deepEqual(ungroundedFiguresInContext('- Group Product Operation Manager intro call (30 min)', EN), []);
  assert.deepEqual(ungroundedFiguresInContext('- Hiring manager interview (30 min)', EN), []);
});

test('Hebrew: a figure said about one thing is not accepted for another', () => {
  assert.deepEqual(ungroundedFiguresInContext('- משכורת ב-Acme היא 51', HE, 'all'), ['51']);
  assert.deepEqual(ungroundedFiguresInContext('- שכר נוכחי 51 פלוס בונוס שנתי', HE, 'all'), []);
});

// ── 3. meaning: reactions, concerns, speakers ────────────────────────────
test('a specific concern is not read out of a vague quote', () => {
  const quote = 'slightly concerned that maybe the conversation might be a blocker';
  assert.equal(unsupportedConcern('Interviewer expressed initial concern about role-level fit (manager vs Staff PM)', quote), true);
  assert.equal(unsupportedConcern('Interviewer was concerned that the conversation might be a blocker', quote), false);
  assert.equal(unsupportedConcern('Candidate should prepare treasury examples', quote), false);
});

test('unquoted claims about how the interviewer reacted are dropped, quoted ones stay', () => {
  assert.equal(claimsReaction('Interviewer accepted the deflection without probing'), true);
  assert.equal(claimsReaction('Interviewer noticed the narrative was scattered'), true);
  const out = groundDebriefFields(EN, base({ feedback: '- Interviewer accepted the deflection without probing\n- Interviewer said: "I was potentially slightly concerned that maybe the conversation might be a blocker"' }), {});
  assert.doesNotMatch(out.feedback, /deflection/);
  assert.match(out.feedback, /slightly concerned/);
});

test('without speaker labels the line says the speaker is unknown, in both languages', () => {
  assert.match(markUnlabelledSpeaker('- The recruiter said she could not hear'), /speaker not labelled in transcript/);
  assert.match(markUnlabelledSpeaker('- המראיינת דיווחה על קושי לשמוע'), /דובר לא מסומן בתמלול/);
  assert.equal(markUnlabelledSpeaker('- The candidate prepared a deck'), '- The candidate prepared a deck');
  const out = groundDebriefFields(HE, base({ feedback: '- המראיינת דיווחה: ״יש קצת הד והרבה פעמים קשה לי להבין מה אתה אומר״' }), {});
  assert.match(out.feedback, /דובר לא מזוהה|דובר לא מסומן/);
});

// ── 4. structured output is built from evidence, never from inline text ──
test('inline "(owner:…, confidence:…)" text becomes an item only through a transcript sentence', () => {
  const text = [
    '- Recruiter will share the application with the hiring manager and let the candidate know (owner: Dana, expectedDate: null, confidence: confirmed)',
    '- Candidate will present a case study to the board (owner: Dana, expectedDate: null, confidence: confirmed)',
  ].join('\n');
  const items = deriveFollowUpItems(text, EN, { interviewDate: MON });
  assert.equal(items.length, 1, 'the line no sentence supports is dropped');
  assert.doesNotMatch(items[0]!.action, /owner|confidence/);
  assert.match(items[0]!.quote, /share your application with the hiring manager/);
  assert.equal(items[0]!.confidence, 'conditional', 'the speaker hedged, whatever the line claimed');
});

test('a follow-up that quotes the transcript keeps its quote, date words and Hebrew status', () => {
  const [item] = deriveFollowUpItems('- ״אני אעביר לו את הסיכום״ - נשלח סיכום ל-Tal', HE, { interviewDate: MON });
  assert.ok(item);
  assert.match(item.quote, /אעביר לו את הסיכום/);
  const [dated] = deriveFollowUpItems('- יכול להיות שעוד היום או מחר אני אתקשר כדי לתאם', HE, { interviewDate: MON });
  assert.match(dated!.expectedDate ?? '', /מחר \(2026-11-17\)/);
});

test('feedback lines that quote become items with the label of the quoted line; the rest are kept apart', () => {
  const { items, rest } = deriveFeedbackItems('- Interviewer: "I will try my best to get back to you tomorrow or on Wednesday"\n- General positive tone', EN);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.speaker, 'Speaker 1');
  assert.equal(rest, '- General positive tone');
});

test('end to end: a reply with no arrays and inline markup still yields validated, dated, quoted follow-ups', async () => {
  const reply = JSON.stringify({
    overview: '- Call with the recruiter\n- Interviewer committed to follow-up by 2026-11-17 or 2026-11-19\n- Head of Finance stakeholder interview (30 min)',
    questionsAsked: '', feedback: '', terms: '', factSuggestions: [],
    followUps: '- Recruiter to get back to the candidate tomorrow or on Wednesday (owner: Dana, expectedDate: "tomorrow or Wednesday" = 2026-11-17 or 2026-11-19, confidence: conditional)',
  });
  const r = await draftSpeakAppDebrief(EN, { complete: async () => ({ text: reply, providerId: 'claude_code', model: 'm', viaFallback: false, ledgerIds: [] }), unparsed: async () => {} }, undefined, { companyName: 'Contoso', interviewDate: MON });
  assert.ok(r.ok);
  const all = `${r.debrief.overview}\n${r.debrief.followUps}`;
  assert.doesNotMatch(all, /2026-11-19|owner:|confidence:|head of finance[^\n]*30/i);
  assert.match(r.debrief.followUps, /2026-11-17/);
  assert.equal(r.debrief.followUpItems?.length, 4, 'the promise and the three stages the transcript lays out');
  assert.ok(r.debrief.followUpItems!.some((i) => /tomorrow or on Wednesday/.test(i.quote)));
});

test('the reply-shape log carries counts only, never text', () => {
  const shape = debriefShape(base({ overview: 'PRIVATE-NEEDLE', followUpItems: [{ action: 'PRIVATE-NEEDLE', quote: 'PRIVATE-NEEDLE', confidence: 'confirmed' }] }));
  assert.deepEqual(shape, { followUpItems: 1, feedbackItems: null });
  assert.doesNotMatch(JSON.stringify(shape), /PRIVATE-NEEDLE/);
});
