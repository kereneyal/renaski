import { test } from 'node:test';
import assert from 'node:assert/strict';
import { letterNamesCompany } from './company-name';

test('a greeting with the exact Hebrew name passes', () => {
  const letter = 'Hi מערך הדיגיטל הלאומי team,\n\nI am writing about the role.';
  assert.equal(letterNamesCompany(letter, 'מערך הדיגיטל הלאומי'), true);
});

test('a greeting that names another company is refused', () => {
  const letter = 'Hi בנק הפועלים team,\n\nI am writing about the role.';
  assert.equal(letterNamesCompany(letter, 'מערך הדיגיטל הלאומי'), false);
});

test('a translated or transliterated name is refused', () => {
  const letter = 'Hi National Digital Array team,\n\nBody.';
  assert.equal(letterNamesCompany(letter, 'מערך הדיגיטל הלאומי'), false);
});

test('the name is compared through the same plain-punctuation pass as the letter', () => {
  // An en dash in the posting's name reaches the letter as " - ".
  const letter = 'Hi A&B - מחקר ופיתוח team,\n\nBody.';
  assert.equal(letterNamesCompany(letter, 'A&B – מחקר ופיתוח'), true);
});

test('Arabic, Japanese and French names pass when greeted verbatim', () => {
  assert.equal(letterNamesCompany('Hi وزارة الاقتصاد team,\n\nBody.', 'وزارة الاقتصاد'), true);
  assert.equal(letterNamesCompany('Hi 株式会社みらい team,\n\nBody.', '株式会社みらい'), true);
  assert.equal(letterNamesCompany('Hi Société Générale team,\n\nBody.', 'Société Générale'), true);
});

test('Acme ישראל is not satisfied by a greeting that says only Acme', () => {
  assert.equal(letterNamesCompany('Hi Acme team,\n\nBody.', 'Acme ישראל'), false);
});

test('a named addressee, an unnamed company and the page placeholder are never refused on the company', () => {
  assert.equal(letterNamesCompany('Hi Dana,\n\nBody.', 'מערך הדיגיטל הלאומי', 'Dana'), true);
  assert.equal(letterNamesCompany('Hi there,\n\nBody.', 'not named in the posting'), true);
  assert.equal(letterNamesCompany('Hi there,\n\nBody.', 'Unknown company'), true);
});

test('the check reads the greeting, not a mention later in the body', () => {
  const letter = 'Hi Other Co team,\n\nI admire מערך הדיגיטל הלאומי a lot.';
  assert.equal(letterNamesCompany(letter, 'מערך הדיגיטל הלאומי'), false);
});
