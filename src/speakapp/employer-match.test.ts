import assert from 'node:assert/strict';
import test from 'node:test';
import { matchExistingAchievement } from './debrief';

// Invented achievements. The employers are real-world names only because they are ordinary words; they stand for any name that is.
const TASK = 'Built rules that reduce fraud attempts in the payment flow and cut chargebacks by a third';
const matched = (r: ReturnType<typeof matchExistingAchievement>): boolean => Boolean(r.isDuplicate || r.isEnrichment);

/** The fact is about TASK, written with `phrase`; the same task is on record at Acme Payments, and `other` is declared elsewhere. */
function scenario(phrase: string, other: string): boolean {
  const facts = [{ text: TASK, employer: 'Acme Payments' }, { text: 'Other work entirely', employer: other }];
  return matched(matchExistingAchievement(phrase, facts, undefined, {}));
}

const AMBIGUOUS = ['Block', 'Meta', 'Apple', 'Square', 'Visa'];

test('an ordinary word that is also an employer\'s name does not turn the fact into one about that employer', () => {
  for (const name of AMBIGUOUS) {
    const lower = name.toLowerCase();
    assert.equal(scenario(`we ${lower} fraud attempts in the payment flow and cut chargebacks by a third`, name), true, `${name}: a lower-case ordinary word`);
    assert.equal(scenario(`${name} rules reduce fraud attempts in the payment flow and cut chargebacks by a third`, name), true, `${name}: capital at the start of a sentence`);
    assert.equal(scenario(`built ${name} rules that reduce fraud attempts in the payment flow and cut chargebacks by a third`, name), true, `${name}: capital mid-sentence, no cue`);
    assert.equal(scenario(`worked with ${name} on rules that reduce fraud attempts in the payment flow and cut chargebacks by a third`, name), true, `${name}: a partner, not an employer`);
    assert.equal(scenario(`integrated ${name} Pay and reduced fraud attempts in the payment flow, cutting chargebacks by a third`, name), true, `${name}: a product`);
  }
});

test('a clear employment cue still ties the fact to that employer, and then another employer\'s achievement is not matched', () => {
  const cues = (n: string) => [`built rules at ${n} that reduce fraud attempts in the payment flow and cut chargebacks by a third`, `@${n}: rules that reduce fraud attempts in the payment flow and cut chargebacks by a third`, `joined ${n} and built rules that reduce fraud attempts in the payment flow and cut chargebacks by a third`, `left ${n} after building rules that reduce fraud attempts in the payment flow and cut chargebacks by a third`, `employed by ${n}, I built rules that reduce fraud attempts in the payment flow and cut chargebacks by a third`, `ב-${n} בניתי rules that reduce fraud attempts in the payment flow and cut chargebacks by a third`, `אצל ${n} בניתי rules that reduce fraud attempts in the payment flow and cut chargebacks by a third`];
  for (const name of AMBIGUOUS) for (const phrase of cues(name)) assert.equal(scenario(phrase, name), false, `${name}: ${phrase.slice(0, 40)}`);
});

test('the same achievement at the same employer still matches, and a name in the wrong case is not an employer', () => {
  const facts = [{ text: TASK, employer: 'Block' }, { text: 'Other work entirely', employer: 'Acme Payments' }];
  assert.equal(matched(matchExistingAchievement(`built rules at Block that reduce fraud attempts in the payment flow and cut chargebacks by a third`, facts, undefined, {})), true);
  assert.equal(scenario('built rules at block that reduce fraud attempts in the payment flow and cut chargebacks by a third', 'Block'), true, 'a lower-case "block" is not the employer');
});

test('a name of two words is enough on its own, a name under three characters never counts', () => {
  assert.equal(scenario('Acme Payments rules reduce fraud attempts in the payment flow and cut chargebacks by a third', 'Northwind Retail'), true, 'the employer it is on record at: still matched');
  const facts = [{ text: TASK, employer: 'Acme Payments' }, { text: 'Other', employer: 'Northwind Retail' }];
  assert.equal(matched(matchExistingAchievement('Northwind Retail rules reduce fraud attempts in the payment flow and cut chargebacks by a third', facts, undefined, {})), false, 'a two-word employer is recognised bare');
  assert.equal(scenario('at Go we reduced fraud attempts in the payment flow and cut chargebacks by a third', 'Go'), true, 'two characters never count');
});

test('the alias table still recognises a spelling the declared name cannot (a transliteration)', () => {
  const aliases = { northwind: ['northwind', 'נורת׳וינד'] };
  const facts = [{ text: TASK, employer: 'Acme Payments' }, { text: 'Other', employer: 'Northwind Retail' }];
  const r = matchExistingAchievement('נורת׳וינד rules reduce fraud attempts in the payment flow and cut chargebacks by a third', facts, undefined, aliases);
  assert.equal(matched(r), false, 'the alias names Northwind, so Acme Payments\' fact is not matched');
});
