import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRequirements } from './requirements';

test('experience: stated, required, or unknown — never inferred', () => {
  assert.equal(readRequirements('Cashier', 'No experience required.').experience, 'none-required');
  assert.equal(readRequirements('קופאי/ת', 'ללא ניסיון.').experience, 'none-required');
  const req = readRequirements('Driver', '3+ years of driving experience.');
  assert.equal(req.experience, 'required');
  assert.equal(req.minYears, 3);
  assert.equal(readRequirements('Driver', 'Drive a van.').experience, 'unknown');
  // A posting that says both is not resolved in either direction.
  assert.equal(readRequirements('X', 'No experience required. 5 years of experience.').experience, 'unknown');
});

test('degree: required, an advantage, not required, or unknown', () => {
  assert.equal(readRequirements('Teacher', "Bachelor's degree required.").degree, 'required');
  assert.equal(readRequirements('מורה', 'תואר ראשון בחינוך - חובה.').degree, 'required');
  assert.equal(readRequirements('מנהל מוצר', 'תואר ראשון - יתרון.').degree, 'advantage');
  assert.equal(readRequirements('Admin', 'No degree required.').degree, 'not-required');
  assert.equal(readRequirements('Cashier', 'Friendly team.').degree, 'unknown');
});

test('licences: only the ones the posting names', () => {
  assert.deepEqual(readRequirements('נהג משאית', 'רישיון נהיגה C חובה.').licenses, ['driving-license-c']);
  assert.deepEqual(readRequirements('Truck Driver', 'CDL required.').licenses, ['driving-license-c']);
  assert.deepEqual(readRequirements('מלגזן', 'רישיון מלגזה בתוקף.').licenses, ['forklift-license']);
  assert.deepEqual(readRequirements('Courier', 'Valid driving license.').licenses, ['driving-license-b']);
  assert.deepEqual(readRequirements('Cashier', 'Smile.').licenses, []);
});

test('employment type, shifts and languages', () => {
  const r = readRequirements('אח/ות', 'משרה מלאה. עבודה במשמרות כולל משמרות לילה וסופ"ש. שליטה בעברית ובערבית.');
  assert.deepEqual(r.employmentTypes, ['full-time']);
  assert.deepEqual(r.shifts, { night: true, weekend: true });
  assert.deepEqual(r.languages.sort(), ['ar', 'he']);
  const none = readRequirements('Clerk', 'An office job. The office is in English-speaking area');
  assert.equal(none.shifts, null);
  assert.deepEqual(none.languages, []);
  assert.deepEqual(readRequirements('Cashier', 'Part-time.').employmentTypes, ['part-time']);
});
