import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numbersIn, unbackedIn } from './numbers';

const EVIDENCE = 'Cut checkout p95 latency from 1.2s to 300ms for 2M monthly users; led a team of 5 to 12 services over 9 months; conversion up 18%.';

test('a spoken answer that says the evidence\'s numbers its own way is backed', () => {
  assert.deepEqual(unbackedIn('p95 fell from 1.2 seconds to 300 milliseconds for about 2 million users', EVIDENCE), []);
  assert.deepEqual(unbackedIn('I led five engineers to twelve services over nine months', EVIDENCE), []);
  assert.deepEqual(unbackedIn('conversion rose 18 percent', EVIDENCE), []);
});

test('a number the evidence does not state is caught, in digits or in words', () => {
  assert.deepEqual(unbackedIn('a team of seven', EVIDENCE), ['seven']);
  assert.deepEqual(unbackedIn('3 million users and $2M saved', EVIDENCE), ['3 million', '$2M'], 'money is not a count of users');
  assert.deepEqual(unbackedIn('conversion up 25%', EVIDENCE), ['25%']);
  assert.deepEqual(unbackedIn('conversion up 5%', EVIDENCE), ['5%'], 'a percent is not the count 5');
});

test('a year is a date, not a number to back', () => {
  assert.deepEqual(unbackedIn('In 2023 I led the team', EVIDENCE), []);
});

// Equivalent representations: each pair is one number.
const SAME: [string, string][] = [
  ['$3.5M', '$3.5 million'],
  ['$3.5M', 'three and a half million dollars'],
  ['$3.5 million', '3.5 million USD'],
  ['50%', 'fifty percent'],
  ['50%', '50 per cent'],
  ['10 → 1', 'from ten to one'],
  ['1.2s', '1,200 milliseconds'],
  ['2 hours', '120 minutes'],
  ['2 weeks', '14 days'],
  ['1 year', '12 months'],
  ['3x', 'three times'],
  ['3x', '3-fold'],
  ['2x faster', 'doubled'],
  ['500k', 'five hundred thousand'],
  ['€250,000', '250k euros'],
  ['₪500k', '500 אלף ש"ח'],
  ['40%', '40 אחוז'],
  ['25 engineers', 'twenty-five engineers'],
  ['150 services', 'a hundred and fifty services'],
  ['$10k per month', '$10,000 a month'],
  ['4 pp', '4 percentage points'],
  ['1.5M', 'one point five million'],
];

test('equivalent representations normalise to the same value', () => {
  for (const [support, claim] of SAME) {
    if (!claim) continue;
    assert.deepEqual(unbackedIn(claim, support), [], `"${claim}" should be backed by "${support}"`);
    assert.deepEqual(unbackedIn(support, claim), [], `"${support}" should be backed by "${claim}"`);
  }
});

// Different meanings that share digits: never one number.
const DIFFERENT: [string, string][] = [
  ['$2M', '€2M'],
  ['$2M saved', '₪2M saved'],
  ['$3.5M', '$3.5 thousand'],
  ['revenue up 5%', 'revenue up 5 percentage points'],
  ['18%', '18 pp'],
  ['9 months', '9 years'],
  ['30 days', '1 month'],
  ['3 weeks', '3 months'],
  ['3x faster', 'three engineers'],
  ['$10k a month', '$10k a year'],
  ['50%', '50 engineers'],
  ['2M users', '$2M'],
];

test('different currencies, percents vs points, multipliers and time periods are never equivalent', () => {
  for (const [support, claim] of DIFFERENT) {
    assert.notDeepEqual(unbackedIn(claim, support), [], `"${claim}" must not be backed by "${support}"`);
  }
});

test('a claim that says less is backed by a statement that says more, never the reverse', () => {
  assert.deepEqual(unbackedIn('about 2 million', '$2M in savings'), [], 'a bare amount backed by the money');
  assert.deepEqual(unbackedIn('$10k', '$10k a month'), [], 'an amount backed by its rate');
  assert.deepEqual(unbackedIn('$10k a month', '$10k'), ['$10k a month'], 'a period the support never stated');
  assert.deepEqual(unbackedIn('$2M', '2M users'), ['$2M'], 'a currency the support never stated');
});

test('one and two alone are talk; with a scale, a unit or a range they are numbers', () => {
  assert.deepEqual(numbersIn('the two teams met one of the leads'), []);
  assert.deepEqual(unbackedIn('one million users', 'two million users'), ['one million']);
  assert.deepEqual(unbackedIn('from ten to two', '10 → 1'), ['two']);
  assert.deepEqual(unbackedIn('five and six', 'five, six'), [], 'two separate numbers, never eleven');
});

test('names and versions with digits are not numbers', () => {
  assert.deepEqual(numbersIn('p95 on k8s with ES6 and v1.2'), []);
});

test('mentions keep the text the answer wrote, for the person to find', () => {
  assert.deepEqual(numbersIn('saved three and a half million dollars').map((n) => n.text), ['three and a half million dollars']);
  assert.deepEqual(numbersIn('חסכנו 500 אלף ש"ח').map((n) => [n.kind, n.currency, n.value]), [['money', 'ILS', 500_000]]);
});
