import assert from 'node:assert/strict';
import { test } from 'node:test';
import { debriefLanguage } from './language';

const HE = 'מראיינת: ספר לי על הניסיון שלך. מועמד: עבדתי שש שנים כמהנדס QA עם Playwright ו-TypeScript בחברת פינטק.';
const EN = 'Interviewer: Tell me about your work with the team. Candidate: I have led the move to Playwright and we cut the run to 40 minutes, and it is in use for our releases.';

test('a Hebrew transcript is Hebrew, English tool names inside it notwithstanding', () => {
  assert.equal(debriefLanguage(HE.repeat(3)).code, 'he');
});

test('an English transcript is English', () => {
  assert.equal(debriefLanguage(EN.repeat(3)).code, 'en');
});

test('a mixed transcript takes the language most of it is in', () => {
  assert.equal(debriefLanguage(`${HE.repeat(4)}\n${EN}`).code, 'he');
  assert.equal(debriefLanguage(`${EN.repeat(4)}\n${HE}`).code, 'en');
});

test('another Latin or Cyrillic language is named; too little prose falls back to the script', () => {
  const de = 'Interviewer: Erzählen Sie mir von der Arbeit mit dem Team und die Tests. Kandidat: Wir haben die Tests mit Playwright gebaut und das ist bei uns ein Standard für die Releases und wir sind schnell.';
  assert.equal(debriefLanguage(de.repeat(2)).code, 'de');
  const uk = 'Інтерв’юер: розкажіть про досвід. Кандидат: я працював у команді та відповідав за тести, і це було для мене важливо, ми робили це від початку до кінця, що дуже корисно.';
  assert.equal(debriefLanguage(uk.repeat(2)).code, 'uk');
  assert.equal(debriefLanguage('Playwright, QA, CI').code, 'en');
  assert.equal(debriefLanguage('').code, 'en');
  assert.equal(debriefLanguage('Привіт').code, 'uk');
});
