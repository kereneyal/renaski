import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_QUESTION_CHARS, parseQuestion, periodDays } from './intent';

describe('parseQuestion', () => {
  it('reads the recruiter call in Hebrew as a status question', () => {
    const q = parseQuestion('התקשרה אליי מגייסת ממאנדיי. תזכיר לי על איזו משרה מדובר ומה הסטטוס שלי?');
    assert.equal(q.intent, 'status');
    assert.ok(q.words.includes('ממאנדיי'));
  });

  it('reads the recruiter call in English as a status question', () => {
    assert.equal(parseQuestion('A recruiter from Monday called me, which job was it and what is my status?').intent, 'status');
  });

  it('tells a timeline question from a status one', () => {
    assert.equal(parseQuestion('מתי הגשתי מועמדות למשרה הזאת, ומה קרה מאז?').intent, 'timeline');
    assert.equal(parseQuestion('When did I apply, and what happened since?').intent, 'timeline');
  });

  it('reads a preparation question', () => {
    assert.equal(parseQuestion('מה הדרישות העיקריות במשרה, ואילו הערות או שאלות הכנתי לקראתה?').intent, 'prep');
    assert.equal(parseQuestion('What were her requirements?').intent, 'prep');
  });

  it('reads waiting and its threshold in days', () => {
    const he = parseQuestion('על אילו מועמדויות אני מחכה לתשובה יותר משבועיים?');
    assert.equal(he.intent, 'waiting');
    assert.equal(he.waitDays, 14);
    assert.equal(parseQuestion('Which applications am I waiting on for more than 10 days?').waitDays, 10);
    assert.equal(parseQuestion('אני ממתין לתשובה יותר מ 3 שבועות').waitDays, 21);
    assert.equal(parseQuestion('Which ones have I been waiting on?').waitDays, null);
  });

  it('reads a period and a sector word, and never takes "last week" for a waiting threshold', () => {
    const q = parseQuestion('מה הייתה המשרה בבנק שדיברתי עליה בשבוע שעבר?');
    assert.equal(q.period, 'lastWeek');
    assert.equal(q.waitDays, null);
    assert.deepEqual(q.sectorWords, ['bank']);
    assert.equal(parseQuestion('the bank job I talked about last week').period, 'lastWeek');
  });

  it('marks a question that points back at the job in the conversation', () => {
    assert.equal(parseQuestion('ומה היו הדרישות שלה?').refersBack, true);
    assert.equal(parseQuestion('and what were its requirements?').refersBack, true);
    assert.equal(parseQuestion('Which applications am I waiting on?').refersBack, false);
  });

  it('reads a pick among options', () => {
    assert.equal(parseQuestion('2').pick, 2);
    assert.equal(parseQuestion('the second one').pick, 2);
    assert.equal(parseQuestion('הראשונה').pick, 1);
    assert.equal(parseQuestion('2 weeks').pick, null);
  });

  it('reads only the first MAX_QUESTION_CHARS characters', () => {
    const q = parseQuestion(`${'x '.repeat(MAX_QUESTION_CHARS)} status`);
    assert.equal(q.intent, null);
  });

  it('does not understand a question outside what it can answer', () => {
    assert.equal(parseQuestion('What is the weather tomorrow?').intent, null);
  });
});

describe('periodDays', () => {
  // 2026-12-29 is a Tuesday.
  it('takes last week as the calendar week before this one, Sunday-first in Hebrew', () => {
    assert.deepEqual(periodDays('lastWeek', '2026-12-29', true), { from: '2026-12-20', to: '2026-12-26' });
    assert.deepEqual(periodDays('lastWeek', '2026-12-29', false), { from: '2026-12-21', to: '2026-12-27' });
  });

  it('reads the other periods', () => {
    assert.deepEqual(periodDays('yesterday', '2026-12-29', false), { from: '2026-12-28', to: '2026-12-28' });
    assert.deepEqual(periodDays('thisWeek', '2026-12-29', false), { from: '2026-12-28', to: '2026-12-29' });
    assert.deepEqual(periodDays('lastMonth', '2026-12-29', false), { from: '2026-11-01', to: '2026-11-30' });
  });
});

describe('parseQuestion, the wider reading', () => {
  it('reads the new needs in Hebrew and English', () => {
    assert.equal(parseQuestion('When is my next interview?').intent, 'upcoming');
    assert.equal(parseQuestion('יש לי ראיונות בקרוב?').intent, 'upcoming');
    assert.equal(parseQuestion('What do I need to follow up on?').intent, 'tasks');
    assert.equal(parseQuestion('אילו משימות פתוחות יש לי?').intent, 'tasks');
    assert.equal(parseQuestion('Which jobs did I save but haven’t applied to yet?').intent, 'saved');
    assert.equal(parseQuestion('אילו משרות שמרתי ועדיין לא הגשתי?').intent, 'saved');
    assert.equal(parseQuestion('Which jobs did I apply to at Wix?').intent, 'list');
    assert.equal(parseQuestion('לאילו משרות הגשתי בוויקס?').intent, 'list');
    assert.equal(parseQuestion('List the jobs I applied to at Wix').intent, 'list');
    assert.equal(parseQuestion('Show me the roles at Tnuva').intent, 'list');
    // Saved jobs stay their own need.
    assert.equal(parseQuestion('Show me my saved jobs').intent, 'saved');
  });

  it('marks a request to act, in both languages, and not a question about one', () => {
    assert.equal(parseQuestion('Send an email to Dana').writeRequest, true);
    assert.equal(parseQuestion('Can you email Rina that I am free?').writeRequest, true);
    assert.equal(parseQuestion('Apply to the Globex job for me').writeRequest, true);
    assert.equal(parseQuestion('תשלח לה הודעה').writeRequest, true);
    assert.equal(parseQuestion('תעדכן את הסטטוס בתנובה').writeRequest, true);
    assert.equal(parseQuestion('Which jobs did I apply to at Wix?').writeRequest, false);
    assert.equal(parseQuestion('Any update on Tnuva?').writeRequest, false);
    assert.equal(parseQuestion('התקשרה אליי מגייסת, תזכיר לי מה הסטטוס').writeRequest, false);
    assert.equal(parseQuestion('מתי שלחתי קורות חיים?').writeRequest, false);
  });

  it('marks a request for advice or a prediction', () => {
    assert.equal(parseQuestion('Will I get the monday job?').advice, true);
    assert.equal(parseQuestion('כמה שכר כדאי לי לבקש?').advice, true);
    assert.equal(parseQuestion('What is my status at monday?').advice, false);
  });

  it('names a language it does not read, and never Hebrew or English', () => {
    assert.equal(parseQuestion('Який статус моєї заявки?').foreign, 'uk');
    assert.equal(parseQuestion('Какой статус моей заявки?').foreign, 'ru');
    assert.equal(parseQuestion('¿Cuál es el estado de mi solicitud?').foreign, 'es');
    assert.equal(parseQuestion('Quel est le statut de ma candidature chez Wix ?').foreign, 'fr');
    assert.equal(parseQuestion('ما هي حالة طلبي؟').foreign, 'ar');
    assert.equal(parseQuestion('What is my status at Wix?').foreign, null);
    assert.equal(parseQuestion('מה הסטטוס שלי בוויקס?').foreign, null);
    assert.equal(parseQuestion('monday called me').foreign, null);
  });

  it('reads an arrangement and a question about pay', () => {
    assert.equal(parseQuestion('saved jobs that are hybrid').workplace, 'HYBRID');
    assert.equal(parseQuestion('משרות שמורות בעבודה מהבית').workplace, 'REMOTE');
    assert.equal(parseQuestion('Which saved jobs list a salary?').salary, 'listed');
    assert.equal(parseQuestion('saved jobs paying over 20k').salary, 'threshold');
  });
});
