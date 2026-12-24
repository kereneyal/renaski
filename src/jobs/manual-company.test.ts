import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MANUAL_TOKEN_PREFIX, canonicalCompanyName, companyNameMatches, manualCompanyToken } from './manual-company';

const NAMES = [
  'בנק הפועלים',
  'מערך הדיגיטל הלאומי',
  'وزارة الاقتصاد',
  'Société Générale',
  '株式会社みらい',
  'Acme ישראל',
  'Acme',
  'A&B – מחקר ופיתוח',
  'A&B',
];

test('two different non-Latin names never share a token', () => {
  assert.notEqual(manualCompanyToken('בנק הפועלים'), manualCompanyToken('מערך הדיגיטל הלאומי'));
  assert.notEqual(manualCompanyToken('وزارة الاقتصاد'), manualCompanyToken('株式会社みらい'));
});

test('names that the old ASCII slug merged keep separate tokens', () => {
  assert.notEqual(manualCompanyToken('Acme ישראל'), manualCompanyToken('Acme'));
  assert.notEqual(manualCompanyToken('A&B – מחקר ופיתוח'), manualCompanyToken('A&B'));
});

test('a token is deterministic, prefixed, short and carries no visible name', () => {
  for (const name of NAMES) {
    const token = manualCompanyToken(name);
    assert.equal(token, manualCompanyToken(name));
    assert.ok(token.startsWith(MANUAL_TOKEN_PREFIX));
    assert.ok(token.length <= 80, 'fits the atsToken column comfortably');
    assert.match(token, /^manual-[0-9a-f]{32}$/);
  }
});

test('canonically equal spellings (NFC against NFD) give one token and one company', () => {
  const nfc = 'Société Générale';
  const nfd = nfc.normalize('NFD');
  assert.notEqual(nfc, nfd);
  assert.equal(manualCompanyToken(nfc), manualCompanyToken(nfd));
  assert.equal(canonicalCompanyName(nfd), nfc);
});

test('surrounding and repeated whitespace is not a different company', () => {
  assert.equal(manualCompanyToken('  Acme   ישראל '), manualCompanyToken('Acme ישראל'));
});

test('a stored name must be the requested name by identity, not by a legacy token', () => {
  assert.equal(companyNameMatches('בנק הפועלים', 'בנק הפועלים'), true);
  assert.equal(companyNameMatches('בנק הפועלים', 'מערך הדיגיטל הלאומי'), false);
  assert.equal(companyNameMatches('Acme', 'Acme ישראל'), false);
  assert.equal(companyNameMatches('Société Générale'.normalize('NFD'), 'Société Générale'), true);
});

test('canonical name: Unicode whitespace inside collapses to one space, the ends are trimmed', () => {
  assert.equal(canonicalCompanyName('Acme  ישראל'), 'Acme ישראל');
  assert.equal(canonicalCompanyName('\tAcme\t\tישראל\n'), 'Acme ישראל');
  assert.equal(canonicalCompanyName('  Acme   ישראל '), 'Acme ישראל');
});

test('canonical name changes nothing but whitespace and NFC: letters, case, punctuation and language stay', () => {
  for (const name of ['A&B – מחקר ופיתוח', 'Société Générale', 'وزارة الاقتصاد', '株式会社みらい', 'ACME Corp.']) {
    assert.equal(canonicalCompanyName(name), name);
  }
});

test('NFC and NFD of one name give one canonical name', () => {
  assert.equal(canonicalCompanyName('Société Générale'.normalize('NFD')), 'Société Générale');
});
