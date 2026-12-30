import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withLocale } from '../i18n/locale';
import { occupationProfileName, readSeekerForm } from './discover-seeker-form';

describe('the Discover profile editor’s seeker fields (ADR 1083)', () => {
  it('an empty form is "not stated" everywhere, never "none"', () => {
    assert.deepEqual(readSeekerForm({}), { occupationIds: [], experienceYears: null, hasDegree: null, licenses: [] });
    assert.deepEqual(readSeekerForm({ experienceYears: '', hasDegree: '' }).experienceYears, null);
  });

  it('reads the picks, keeps known ids only, and tells 0 years from not stated', () => {
    const f = readSeekerForm({
      occupationIds: ['cashier', 'made-up', 'registered-nurse'],
      experienceYears: '0',
      hasDegree: 'no',
      licenses: ['driving-license-b', 'pilot'],
    });
    assert.deepEqual(f.occupationIds, ['registered-nurse', 'cashier']);
    assert.equal(f.experienceYears, 0);
    assert.equal(f.hasDegree, false);
    assert.deepEqual(f.licenses, ['driving-license-b']);
    assert.equal(readSeekerForm({ hasDegree: 'yes' }).hasDegree, true);
    assert.equal(readSeekerForm({ experienceYears: '-2' }).experienceYears, null);
    assert.equal(readSeekerForm({ experienceYears: '2.5' }).experienceYears, null);
  });

  it('names an unnamed profile after its first occupation, in the reader’s language', () => {
    assert.equal(withLocale('he', () => occupationProfileName(['cashier'])), 'קופאי/ת');
    assert.equal(withLocale('en', () => occupationProfileName(['cashier'])), 'Cashier');
    assert.equal(occupationProfileName([]), null);
  });
});
