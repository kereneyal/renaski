import assert from 'node:assert/strict';
import test from 'node:test';
import { draftSpeakAppDebrief, groundDebrief, parseSpeakAppDebrief } from './debrief';
import { feedbackLines, followUpLines, groundFeedbackItems, groundFollowUpItems, parseFeedbackItems, parseFollowUpItems, quoteFound, speakerOfQuote } from './structured';
import { claimsReaction } from './grounding';

const groundDebriefFields = (transcript: string, fields: Parameters<typeof groundDebrief>[1], context: Parameters<typeof groundDebrief>[2]) => groundDebrief(transcript, fields, context).fields;


// Invented, minimal fixtures.
const MON = new Date('2026-11-16T12:00:00Z');
const EN_TALK = [
  'Speaker 1: I will get back to you tomorrow or on Wednesday.',
  'Speaker 1: The hiring manager will review your profile first, then we may set a meeting.',
  'Speaker 2: I would like to focus on finance products.',
].join('\n');
const HE_TALK = 'שלום, אני אחזור אליך היום או מחר עם תיאום.\nאני לא חקרתי את החברה מספיק לפני הראיון.\nהצוות עדיין לא הוחלט אם יתקדם לשלב הבא.';

test('every follow-up needs a quote that is in the transcript', () => {
  const items = parseFollowUpItems([
    { action: 'Recruiter replies', owner: 'Recruiter', expectedDate: 'tomorrow or Wednesday', quote: 'get back to you tomorrow or on Wednesday', confidence: 'confirmed' },
    { action: 'Meeting with Head of Finance', quote: 'a thirty minute meeting', confidence: 'confirmed' },
  ])!;
  const out = groundFollowUpItems(items, EN_TALK, { interviewDate: MON });
  assert.equal(out.length, 1);
  assert.equal(out[0]!.expectedDate, 'tomorrow (2026-11-17) or Wednesday (2026-11-18)');
  assert.equal(out[0]!.confidence, 'confirmed');
});

test('a step that depends on a review stays conditional, whatever the model said', () => {
  const items = parseFollowUpItems([{ action: 'Possible meeting', quote: 'The hiring manager will review your profile first', confidence: 'confirmed' }])!;
  assert.equal(groundFollowUpItems(items, EN_TALK, {})[0]!.confidence, 'conditional');
});

test('a date the transcript does not say is dropped from the item, the item stays', () => {
  const items = parseFollowUpItems([{ action: 'Recruiter replies', expectedDate: 'Thursday', quote: 'get back to you tomorrow', confidence: 'confirmed' }])!;
  const out = groundFollowUpItems(items, EN_TALK, { interviewDate: MON });
  assert.equal(out[0]!.expectedDate, undefined);
});

test('an advancement claim without confirmation is dropped', () => {
  const items = parseFollowUpItems([{ action: 'Candidate proceeding to next round', quote: 'The hiring manager will review your profile', confidence: 'confirmed' }])!;
  assert.deepEqual(groundFollowUpItems(items, EN_TALK, {}), []);
});

test('feedback keeps a speaker only when the quoted line carries that label', () => {
  const items = parseFeedbackItems([
    { text: 'Prefers finance products', speaker: 'Speaker 2', speakerRole: 'candidate', quote: 'focus on finance products' },
    { text: 'Recruiter suggested finance', speaker: 'Speaker 1', speakerRole: 'interviewer', quote: 'focus on finance products' },
    { text: 'Positive reaction to background', speaker: 'Speaker 1', speakerRole: 'interviewer', quote: 'we loved your background' },
  ])!;
  const out = groundFeedbackItems(items, EN_TALK);
  assert.equal(out.length, 2, 'the unquoted reaction is dropped');
  assert.equal(out[0]!.speaker, 'Speaker 2');
  assert.equal(out[1]!.speaker, 'Speaker 2', 'the label comes from the quoted line, whatever the model claimed');
  assert.equal(out[1]!.speakerRole, 'unknown', 'which label is the interviewer is not guessed');
  assert.equal(speakerOfQuote(EN_TALK, 'get back to you'), 'Speaker 1');
});

test('Hebrew without speaker labels: attribution is explicitly unknown, quotes stay verbatim', () => {
  const items = parseFeedbackItems([{ text: 'המועמד לא חקר את החברה', speaker: 'Speaker 1', speakerRole: 'interviewer', quote: 'אני לא חקרתי את החברה מספיק' }])!;
  const out = groundFeedbackItems(items, HE_TALK);
  assert.equal(out[0]!.speakerRole, 'unknown');
  assert.equal(feedbackLines(out, 'he'), '- [דובר לא מזוהה] "אני לא חקרתי את החברה מספיק"', 'who said it is unproven, so only the quote stays');
});

test('Hebrew follow-ups resolve "מחר" and render the status in Hebrew', () => {
  const items = parseFollowUpItems([{ action: 'תיאום שיחה', expectedDate: 'היום או מחר', quote: 'אני אחזור אליך היום או מחר', confidence: 'confirmed' }])!;
  const lines = followUpLines(groundFollowUpItems(items, HE_TALK, { interviewDate: MON }), 'he');
  assert.match(lines, /מחר \(2026-11-17\)/);
  assert.match(lines, /\[מאושר\]/);
});

test('an insight that reports a reaction needs a quote; a quoteless one is dropped by the draft', async () => {
  assert.equal(claimsReaction('The recruiter said the profile was strong'), true);
  assert.equal(claimsReaction('Candidate should prepare treasury examples'), false);
  const reply = JSON.stringify({
    overview: '', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [],
    intelligence: { topInsights: [{ text: 'The recruiter said the profile was strong', label: 'inference' }, { text: 'Prepare treasury examples', label: 'recommendation' }] },
  });
  const r = await draftSpeakAppDebrief(EN_TALK, { complete: async () => ({ text: reply, providerId: 'claude_code', model: 'm', viaFallback: false, ledgerIds: [] }), unparsed: async () => {} });
  assert.ok(r.ok);
  assert.deepEqual(r.debrief.intelligence?.topInsights?.map((i) => i.text), ['Prepare treasury examples']);
});

test('old drafts without items keep the text path; items replace the text only when given', () => {
  const legacy = parseSpeakAppDebrief('{"overview":"x","questionsAsked":"","feedback":"","followUps":"- Hiring manager will review your profile first","factSuggestions":[]}');
  assert.ok(legacy.ok);
  assert.equal(legacy.data.followUpItems, undefined);
  const g = groundDebriefFields(EN_TALK, legacy.data, {});
  assert.match(g.followUps, /Hiring manager will review your profile first \[conditional\] "The hiring manager will review your profile first, then we may set a meeting\."/);
  const withItems = parseSpeakAppDebrief(JSON.stringify({ overview: '', questionsAsked: '', feedback: '', followUps: '- invented', followUpItems: [{ action: 'Reply', quote: 'get back to you tomorrow', confidence: 'confirmed' }], factSuggestions: [] }));
  assert.ok(withItems.ok);
  const g2 = groundDebriefFields(EN_TALK, withItems.data, {});
  assert.doesNotMatch(g2.followUps, /invented/);
  assert.match(g2.followUps, /\[confirmed\] "get back to you tomorrow"/);
  assert.equal(quoteFound(EN_TALK, 'nope nope'), undefined);
});
