import assert from 'node:assert/strict';
import test from 'node:test';
import { draftSpeakAppDebrief, buildSpeakAppDebriefPrompt, groundDebrief, matchExistingAchievement, normalizeBriefNames, type InterviewIntelligenceBrief } from './debrief';
import {

  hasSpeakerLabels,
  isPersonalLifeInference,
  normalizeCompanyName,
  resolveRelativeDates,
  skeleton,
  ungroundedFigures,
  unconfirmedAdvancement,
  weekdaysIn,
} from './grounding';

const groundDebriefFields = (transcript: string, fields: Parameters<typeof groundDebrief>[1], context: Parameters<typeof groundDebrief>[2]) => groundDebrief(transcript, fields, context).fields;

// Sanitized, minimal fixtures: invented sentences, not a real transcript.
const MON = new Date('2026-11-16T12:00:00Z');

test('Brightwave stays Brightwave, a misheard Brightway is corrected, and Hebrew text is left alone', () => {
  const transcript = 'Speaker 1: so we at Brightway are growing.';
  const ctx = { companyName: 'Brightwave Pro' };
  assert.equal(normalizeCompanyName('The team at Brightway is hiring a VP.', transcript, ctx), 'The team at Brightwave is hiring a VP.');
  assert.equal(normalizeCompanyName('Brightwave Pro is hiring.', transcript, ctx), 'Brightwave Pro is hiring.');
  assert.equal(normalizeCompanyName('המשרה ב-Brightway פתוחה', transcript, ctx), 'המשרה ב-Brightway פתוחה', 'a prefix glued in Hebrew is not a word on its own');
  assert.equal(normalizeCompanyName('Brightway first.', transcript, ctx), 'Brightway first.', 'a sentence start is not touched');
});

test('Contoso stays Contoso, and a misheard Contosa becomes Contoso', () => {
  const transcript = 'Speaker 2: the Contosa recruiter called me.';
  const ctx = { companyName: 'Contoso' };
  assert.equal(normalizeCompanyName('Dana (Contosa recruiter) called.', transcript, ctx), 'Dana (Contoso recruiter) called.');
  assert.equal(normalizeCompanyName('Notes from Contoso.', transcript, ctx), 'Notes from Contoso.');
  assert.ok(skeleton('Contosa') === skeleton('Contoso'));
});

test('a recogniser\'s spelling of one employer is never turned into another employer, and their achievements are never matched', () => {
  const ctx = { companyName: 'Contoso', employers: ['Brightpay', 'The7ers'] };
  assert.equal(normalizeCompanyName('Worked with The7ers and, before it, Brightpay.', 'x', ctx), 'Worked with The7ers and, before it, Brightpay.');
  const existing = [{ text: 'Scaled onboarding for traders', employer: 'Brightpay' }, { text: 'Rebuilt reporting for desks', employer: 'The7ers' }];
  const m = matchExistingAchievement('Scaled onboarding at The7ers for traders', existing, 'at the7ers I scaled onboarding');
  assert.equal(m.isEnrichment, false);
  assert.equal(m.isDuplicate, false);
});

test('a date or duration the transcript never states is ungrounded', () => {
  const transcript = 'I was at Acme for about two and a half years, then moved on.';
  assert.deepEqual(ungroundedFigures('Acme: 16-17 months', transcript), ['16', '17']);
  assert.deepEqual(ungroundedFigures('Brightpay (Nov 2021–Apr 2023)', transcript), ['2021', '2023']);
  assert.deepEqual(ungroundedFigures('a 30 minute meeting with Finance', transcript), ['30']);
  assert.deepEqual(ungroundedFigures('about two years at Acme', transcript), []);
});

test('"tomorrow or Wednesday" resolves to Nov 17 and Nov 18, 2026', () => {
  const line = '- The recruiter will get back to you tomorrow or Wednesday.';
  const out = resolveRelativeDates(line, MON);
  assert.match(out, /tomorrow \(2026-11-17\)/);
  assert.match(out, /Wednesday \(2026-11-18\)/);
  assert.equal(resolveRelativeDates('מחר או ביום רביעי', MON), 'מחר (2026-11-17) או ביום רביעי (2026-11-18)');
  assert.equal(resolveRelativeDates(line, null), line);
  assert.deepEqual([...weekdaysIn('Wednesday or Thursday')], [3, 4]);
});

test('a "next round" claim needs the interviewer to have said it', () => {
  const pending = 'Speaker 1: the hiring manager will review and I will let you know.';
  assert.equal(unconfirmedAdvancement('Candidate is proceeding to next round', pending), true);
  assert.equal(unconfirmedAdvancement('Proposed interview, pending review', pending), false);
  assert.equal(unconfirmedAdvancement('Candidate is proceeding to next round', "We'd like to move you forward."), false);
});

test('hobbies and sport never become a hiring risk', () => {
  assert.equal(isPersonalLifeInference('Burnout risk', 'I run marathons on weekends'), true);
  assert.equal(isPersonalLifeInference('Domain gap in treasury', 'I have not worked with ledgers'), false);
  assert.equal(isPersonalLifeInference('סיכון שחיקה', undefined), true);
});

test('speaker labels are detected', () => {
  assert.equal(hasSpeakerLabels('Speaker 1: hi\nSpeaker 2: hello'), true);
  assert.equal(hasSpeakerLabels('hi there how are you'), false);
});

const reply = (o: object): string => JSON.stringify(o);
const ai = (text: string) => ({
  calls: [] as { role: string }[],
  complete: async function (this: { calls: { role: string }[] }, req: { role: string }) {
    this.calls.push(req);
    return { text, providerId: 'claude_code' as const, model: 'm', viaFallback: false, ledgerIds: [] };
  },
  unparsed: async () => {},
});

test('the full draft: names, dates, terms, advancement, burnout and Thursday are all held to the transcript', async () => {
  const transcript = [
    'Speaker 1: Tomorrow or on Wednesday I will get back to you. There is no bonus, but equity of about 100k over four years.',
    'Speaker 2: I run marathons. I worked at Brightway? No, at The7ers. At Contosa I was a PM for two years.',
    'Speaker 1: The hiring manager will review first.',
  ].join('\n');
  const model = ai(reply({
    overview: '- Call with the Contosa recruiter\n- Candidate was at Brightpay (Nov 2021–Apr 2023)\n- Candidate is proceeding to next round',
    questionsAsked: '- Why now?',
    feedback: '- Positive.',
    followUps: '- Recruiter returns Wednesday or Thursday\n- Recruiter will get back tomorrow or Wednesday\n- 30 minute meeting with Head of Finance',
    terms: '- No bonus\n- Equity about 100k over four years\n- Base 51k a month',
    factSuggestions: [],
    intelligence: {
      hiringRisks: [{ category: 'motivation', concern: 'Burnout risk', label: 'hypothesis', quote: 'I run marathons' }, { category: 'domain_gap', concern: 'Limited treasury depth', label: 'hypothesis' }],
      nextRoundPrep: { recommendations: [], likelyQuestions: [], recommendedStories: [], specificImprovements: [] },
    },
  }));
  const result = await draftSpeakAppDebrief(transcript, model, undefined, {
    companyName: 'Contoso',
    interviewDate: MON,
    employers: ['Brightpay', 'The7ers', 'Acme Payments'],
    existingFacts: [{ text: 'Built payments at Brightpay', employer: 'Brightpay', startDate: '2021-11', endDate: '2023-04' }],
  });
  assert.ok(result.ok);
  const d = result.debrief;
  assert.match(d.overview, /Contoso recruiter/);
  assert.doesNotMatch(d.overview, /2021|2023|next round/);
  assert.doesNotMatch(d.followUps, /Thursday|30 minute/);
  assert.match(d.followUps, /2026-11-17 \/ 2026-11-18|2026-11-17\) or Wednesday \(2026-11-18/i);
  assert.match(d.terms, /No bonus/);
  assert.match(d.terms, /100k/);
  assert.doesNotMatch(d.terms, /51k/, 'a figure nobody spoke is not kept');
  assert.deepEqual(d.intelligence?.hiringRisks.map((r) => r.concern), ['Limited treasury depth']);
  assert.deepEqual(d.warnings ?? [], []);
});

test('the prompt carries the company, date, interviewers and employers but not Career Master dates', () => {
  const p = buildSpeakAppDebriefPrompt('plain text', {
    companyName: 'Brightwave Pro', interviewDate: MON, interviewers: 'Dana', employers: ['The7ers'],
    existingFacts: [{ text: 'Built it', employer: 'Brightpay', startDate: '2021-11', endDate: '2023-04' }],
  });
  assert.match(p.user, /Brightwave Pro/);
  assert.match(p.user, /2026-11-16/);
  assert.match(p.user, /Dana/);
  assert.match(p.user, /The7ers/);
  assert.doesNotMatch(p.user, /2021-11/);
  assert.match(p.user, /NO speaker labels/);
  assert.match(p.system, /terms:/);
});

test('Hebrew transcripts keep the validated resume slot by default (the stronger one is a setting); English is unchanged', async () => {
  const he = ai(reply({ overview: '- שיחה', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [] }));
  await draftSpeakAppDebrief('מראיין: שלום מועמד: היי '.repeat(30), he);
  assert.equal(he.calls[0]!.role, 'resume');
  const en = ai(reply({ overview: '- call', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [] }));
  await draftSpeakAppDebrief('hello there', en);
  assert.equal(en.calls[0]!.role, 'resume');
  assert.deepEqual((await draftSpeakAppDebrief('hello there', en)).ok && ['ok'], ['ok']);
});

test('groundDebriefFields warns about missing speaker labels and drops an unspoken duration', () => {
  const fields = { overview: '- Two years at Acme\n- 7 months at Beta', questionsAsked: '', feedback: '', followUps: '', terms: '', factSuggestions: [] };
  const out = groundDebriefFields('I was at Acme for two years.', fields, {});
  assert.equal(out.overview, '- Two years at Acme');
  assert.deepEqual(out.warnings, ['no-speaker-labels']);
});

test('normalizeBriefNames corrects the company in texts and leaves quotes verbatim', () => {
  const brief: InterviewIntelligenceBrief = {
    recruiterSignals: [], performance: { strengths: [{ text: 'Knows the Brightway market', label: 'inference', quote: 'we at Brightway' }], weakExplanations: [], unsupportedClaims: [], missedOpportunities: [] },
    hiringRisks: [], nextRoundPrep: { recommendations: [], likelyQuestions: [], recommendedStories: [], specificImprovements: [] },
  };
  const out = normalizeBriefNames(brief, 'so we at Brightway grow', { companyName: 'Brightwave Pro' });
  assert.equal(out?.performance.strengths[0]?.text, 'Knows the Brightwave market');
  assert.equal(out?.performance.strengths[0]?.quote, 'we at Brightway');
});
