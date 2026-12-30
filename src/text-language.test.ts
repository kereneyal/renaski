import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hebrewReading, notEnglishNotice, textLanguage } from './text-language';

// TASKS S20: postings in the languages the sources bring (country-search-plan §7.2).
const EN = 'We are looking for a Senior Backend Engineer to join our team. You will build and own services in Node.js and TypeScript, work with PostgreSQL, and review the code of your peers. We offer a remote role in the EU and a budget for your learning.';
const DE = 'Wir suchen eine erfahrene Backend-Entwicklerin oder einen Backend-Entwickler (m/w/d) für unser Team in Berlin. Du entwickelst mit uns die Plattform in TypeScript und Node.js, arbeitest mit PostgreSQL und bist für die Qualität der Services verantwortlich. Bei uns erwartet dich ein modernes Büro und die Möglichkeit, remote zu arbeiten.';
const PL = 'Poszukujemy doświadczonego programisty backend do naszego zespołu w Warszawie. Będziesz odpowiedzialny za rozwój platformy w Node.js oraz TypeScript, pracę z bazą PostgreSQL i przegląd kodu. Oferujemy pracę zdalną, prywatną opiekę medyczną oraz budżet na szkolenia dla każdego członka zespołu.';
const UK = 'Шукаємо досвідченого бекенд-розробника до нашої команди. Ви будете відповідати за розробку платформи на Node.js та TypeScript, працювати з PostgreSQL і робити код-рев’ю. Ми пропонуємо віддалену роботу, гнучкий графік та бюджет на навчання для кожного, хто приєднається до команди.';
const RU = 'Ищем опытного бэкенд-разработчика в нашу команду. Вы будете отвечать за разработку платформы на Node.js и TypeScript, работать с PostgreSQL и делать код-ревью. Мы предлагаем удалённую работу, гибкий график и бюджет на обучение для каждого, кто присоединится к команде. Это отличная возможность.';
const FR = 'Nous recherchons un développeur backend expérimenté pour rejoindre notre équipe à Paris. Vous serez responsable du développement de la plateforme avec Node.js et TypeScript, de la base de données PostgreSQL et de la revue du code. Nous proposons le télétravail et un budget pour la formation de chacun.';

test('the language of a posting, from its function words', () => {
  assert.equal(textLanguage(EN)?.code, 'en');
  assert.equal(textLanguage(DE)?.code, 'de');
  assert.equal(textLanguage(PL)?.code, 'pl');
  assert.equal(textLanguage(FR)?.code, 'fr');
});

test('Ukrainian and Russian are told apart by the alphabet', () => {
  assert.equal(textLanguage(UK)?.name, 'Ukrainian');
  assert.equal(textLanguage(RU)?.name, 'Russian');
});

test('too little prose to tell says nothing', () => {
  assert.equal(textLanguage('Node.js, TypeScript, PostgreSQL, AWS, Docker'), null);
  assert.equal(textLanguage(''), null);
});

test('the notice names the language, and an English posting has none', () => {
  assert.equal(notEnglishNotice(EN), null);
  assert.match(notEnglishNotice(DE) ?? '', /^This posting is in German\. .* a letter comes out in English\.$/);
});

// An Israeli posting: Hebrew prose with English tool names in it.
const HE = 'אנחנו מחפשים אחות מוסמכת למחלקה הפנימית בבית החולים. דרישות: רישיון משרד הבריאות בתוקף, ניסיון של שנתיים לפחות, עבודה במשמרות. יתרון: ידיעת Excel ו־SAP. המשרה מיועדת לנשים ולגברים כאחד.';

test('Hebrew is read off its alphabet, English tool names and all', () => {
  assert.deepEqual(textLanguage(HE), { code: 'he', name: 'Hebrew' });
  assert.match(notEnglishNotice(HE) ?? '', /Hebrew/);
});

test('a Hebrew word or two in an English posting leaves it English', () => {
  assert.equal(textLanguage(`${EN} תל אביב`)?.code, 'en');
  assert.equal(textLanguage('תל אביב, ישראל'), null);
});

// The cases the notice has to get right for Israeli postings (2026-12-30).
const HE_SHORT = 'דרושה אחות מוסמכת למחלקה פנימית';
const HE_MIXED = 'Full Stack Developer – דרוש/ה מפתח/ת עם ניסיון ב־React, Node.js, TypeScript, AWS, Docker, Kubernetes, PostgreSQL, Redis, GraphQL ו־CI/CD. חובה: 3 שנים ניסיון בפיתוח מערכות גדולות.';
const EN_HEBREW_PLACE = `${EN} Location: תל אביב יפו. Contact: דנה כהן.`;

test('a short Hebrew posting is Hebrew', () => {
  assert.equal(hebrewReading(HE_SHORT), 'hebrew');
  assert.equal(textLanguage(HE_SHORT)?.code, 'he');
  assert.match(notEnglishNotice(HE_SHORT) ?? '', /^This posting is in Hebrew\./);
});

test('a mixed posting with a Hebrew body gets the careful notice, not a finding', () => {
  assert.equal(hebrewReading(HE_MIXED), 'mixed');
  assert.notEqual(textLanguage(HE_MIXED)?.code, 'he');
  assert.match(notEnglishNotice(HE_MIXED) ?? '', /^Parts of this posting appear to be in Hebrew\./);
});

test('a Hebrew place or name in an English posting changes nothing', () => {
  assert.equal(hebrewReading(EN_HEBREW_PLACE), null);
  assert.equal(textLanguage(EN_HEBREW_PLACE)?.code, 'en');
  assert.equal(notEnglishNotice(EN_HEBREW_PLACE), null);
});

test('too little Hebrew to tell says nothing', () => {
  for (const text of ['דרושה אחות', 'אחות מוסמכת, תל אביב', 'Senior Engineer, תל אביב', 'React, Node.js']) {
    assert.equal(hebrewReading(text), null, text);
    assert.equal(notEnglishNotice(text), null, text);
  }
});
