import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { questionWords } from './intent';
import { editDistance, hebrewSkeleton, latinSkeleton, matchCompanies, skeletonsMatch, type KnownCompany } from './match';

const COMPANIES: KnownCompany[] = [
  { key: 'monday com', names: ['monday.com'] },
  { key: 'wix', names: ['Wix'] },
  { key: 'bank hapoalim', names: ['Bank Hapoalim'] },
  { key: 'mondelez', names: ['Mondelez'] },
  { key: 'hp', names: ['HP'] },
];

const match = (q: string, aliases = {}) => matchCompanies(questionWords(q), COMPANIES, aliases);

describe('consonant skeletons', () => {
  it('writes a Hebrew word and a Latin name in the same classes', () => {
    assert.equal(hebrewSkeleton('מאנדיי'), 'MND');
    assert.equal(latinSkeleton('monday'), 'MND');
    assert.equal(hebrewSkeleton('וויקס'), 'WKS');
    assert.equal(latinSkeleton('wix'), 'WKS');
  });

  it('keeps a bet apart from a consonant vav, and lets a Latin v meet either', () => {
    // "לבקש" (to ask) once read as Wix.
    assert.equal(skeletonsMatch(hebrewSkeleton('בקש'), latinSkeleton('wix')), false);
    assert.equal(skeletonsMatch(hebrewSkeleton('תנובה'), latinSkeleton('tnuva')), true);
    assert.equal(skeletonsMatch(hebrewSkeleton('וולט'), latinSkeleton('volt')), true);
  });
});

describe('editDistance', () => {
  it('counts a swap of neighbours as one edit', () => {
    assert.equal(editDistance('monady', 'monday'), 1);
    assert.equal(editDistance('tnuvah', 'tnuva'), 1);
    assert.equal(editDistance('globex', 'globex'), 0);
    assert.equal(editDistance('initech', 'globex'), 6);
  });
});

describe('matchCompanies, guesses and parts', () => {
  const MORE: KnownCompany[] = [
    { key: 'bank leumi', names: ['Bank Leumi'] },
    { key: 'sheba medical center', names: ['Sheba Medical Center'] },
    { key: 'tnuva', names: ['Tnuva'] },
    { key: 'wix', names: ['Wix'] },
  ];
  const m = (q: string) => matchCompanies(questionWords(q), MORE);
  it('names a company by one distinctive word of its name', () => {
    assert.deepEqual(m('what is going on with Sheba').map((x) => [x.key, x.how]), [['sheba medical center', 'part']]);
    assert.deepEqual(m('Leumi called').map((x) => [x.key, x.how]), [['bank leumi', 'part']]);
  });
  it('never names a company by a generic word of its name', () => {
    assert.deepEqual(m('the medical job'), []);
  });
  it('reads a misspelt name as a guess, labelled so', () => {
    assert.deepEqual(m('Tnuvah called').map((x) => [x.key, x.how]), [['tnuva', 'typo']]);
  });
  it('does not read an ordinary verb as a name', () => {
    assert.deepEqual(matchCompanies(questionWords('כמה שכר כדאי לי לבקש'), MORE), []);
  });
});

describe('matchCompanies', () => {
  it('finds a company written out in the question', () => {
    const m = match('A recruiter from monday.com called me');
    assert.equal(m.length, 1);
    assert.equal(m[0]!.key, 'monday com');
    assert.equal(m[0]!.how, 'name');
  });

  it('finds a company said without its generic tail ("monday" for monday.com)', () => {
    assert.deepEqual(match('A recruiter from Monday called me').map((x) => [x.key, x.how]), [['monday com', 'name']]);
  });

  it('reads a Hebrew spelling by how it sounds, and says so', () => {
    const m = match('התקשרה אליי מגייסת ממאנדיי');
    assert.equal(m.length, 1);
    assert.equal(m[0]!.key, 'monday com');
    assert.equal(m[0]!.how, 'sounds');
    assert.equal(m[0]!.word, 'מאנדיי');
  });

  it('prefers a name written out over a resemblance', () => {
    const m = match('wix או מאנדיי');
    assert.deepEqual(m.map((x) => x.key), ['wix']);
  });

  it('uses the person’s own list of spellings', () => {
    const m = match('התקשרו מהפועלים', { 'bank hapoalim': ['הפועלים'] });
    assert.deepEqual(m.map((x) => [x.key, x.how]), [['bank hapoalim', 'alias']]);
  });

  it('does not mix up two companies whose names share letters', () => {
    const m = match('Mondelez called about the role');
    assert.deepEqual(m.map((x) => x.key), ['mondelez']);
  });

  it('never reads a common Hebrew word of the question as a company', () => {
    assert.deepEqual(match('על אילו מועמדויות אני מחכה לתשובה יותר משבועיים?'), []);
    assert.deepEqual(match('מה הדרישות העיקריות במשרה'), []);
  });

  it('does not match a two-letter name inside the question', () => {
    assert.deepEqual(match('help me with the hp question'), []);
  });

  it('finds nothing for a company it does not know', () => {
    assert.deepEqual(match('A recruiter from Globex called'), []);
  });
});
