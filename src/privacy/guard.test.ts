import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { describeResult, parseTerms, scanFiles, scanText } from './guard';
import { loadPrivateTerms } from './terms-source';

// Invented terms only: nothing here is a real name.
const TERMS = ['Zorblax', 'quuxworth inc'];

test('terms are read one per line or comma, comments and short entries dropped, duplicates merged', () => {
  assert.deepEqual(parseTerms('Zorblax, quuxworth inc\n# a note\nab\n\nZorblax'), ['Zorblax', 'quuxworth inc']);
  assert.deepEqual(parseTerms(''), []);
});

test('a term is found as a whole word in any case, with its line, and a longer word is not a match', () => {
  const text = 'first line\nsaw ZORBLAX at the door\nzorblaxes and Quuxworth Inc.';
  assert.deepEqual(scanText(text, TERMS), [{ termNumber: 1, line: 2 }, { termNumber: 2, line: 3 }]);
  assert.deepEqual(scanText('Zorblaxes only', TERMS), []);
  assert.deepEqual(scanText('Zorblax-Prime', TERMS), [{ termNumber: 1, line: 1 }], 'a hyphen ends the word');
});

test('without terms the scan says it was not performed, and that is never a clean result', () => {
  const result = scanFiles([{ file: 'a.test.ts', text: 'anything' }], []);
  assert.equal(result.status, 'not-performed');
  assert.match(describeResult(result), /NOT performed/);
  assert.doesNotMatch(describeResult(result), /found nothing/);
});

test('a clean and a dirty scan are described by file, line and the term\'s number, never by the term', () => {
  assert.equal(scanFiles([{ file: 'a.ts', text: 'fine' }], TERMS).status, 'clean');
  const dirty = scanFiles([{ file: 'src/x.test.ts', text: 'one\nZorblax here' }], TERMS);
  assert.equal(dirty.status, 'found');
  const said = describeResult(dirty);
  assert.match(said, /src\/x\.test\.ts:2 \(term #1\)/);
  assert.doesNotMatch(said, /Zorblax|quuxworth/i);
  assert.doesNotMatch(JSON.stringify(dirty), /Zorblax|quuxworth/i, 'the result does not carry the term either');
});

test('terms come from the variable, then a file, and are absent otherwise', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  writeFileSync(join(dir, '.privacy-terms'), 'Fromfile\n');
  const termsFile = join(dir, 'terms.txt');
  writeFileSync(termsFile, 'Viafile\n');
  assert.deepEqual(loadPrivateTerms({ PRIVACY_GUARD_TERMS: 'Inline, Other' }, dir), { terms: ['Inline', 'Other'], source: 'variable' });
  assert.deepEqual(loadPrivateTerms({ PRIVACY_GUARD_TERMS_FILE: termsFile }, dir), { terms: ['Viafile'], source: 'file' });
  assert.deepEqual(loadPrivateTerms({}, dir), { terms: ['Fromfile'], source: 'file' });
  assert.deepEqual(loadPrivateTerms({}, join(dir, 'nowhere')), { terms: [], source: 'none' });
});
