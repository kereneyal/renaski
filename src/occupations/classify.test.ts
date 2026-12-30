import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyOccupation } from './classify';
import { readTaxonomy, TAXONOMY, TaxonomyError } from './taxonomy';
import { foldOccupationText } from './text';
import taxonomyJson from './taxonomy.json';

const ids = (title: string, extra: { department?: string; description?: string } = {}) =>
  classifyOccupation({ title, ...extra }).matches.map((m) => m.occupationId);

test('taxonomy: every occupation has a family, both names and a four-digit ISCO-08 group', () => {
  assert.ok(TAXONOMY.occupations.length >= 40);
  for (const o of TAXONOMY.occupations) {
    assert.match(o.isco, /^\d{4}$/);
    assert.equal(o.majorGroup, o.isco[0]);
    assert.ok(o.he && o.en);
    assert.ok(TAXONOMY.families.some((f) => f.id === o.familyId));
  }
  const families = new Set(TAXONOMY.occupations.map((o) => o.familyId));
  for (const f of ['healthcare', 'education', 'retail', 'logistics', 'transportation', 'trades', 'public-sector', 'hospitality', 'product', 'technology']) {
    assert.ok(families.has(f), f);
  }
});

test('taxonomy: a broken reference fails the read', () => {
  const broken = structuredClone(taxonomyJson) as { occupations: { subfamily?: string }[] };
  broken.occupations[0]!.subfamily = 'no-such-subfamily';
  assert.throws(() => readTaxonomy(broken), TaxonomyError);
});

test('fold: gender-inclusive, gershayim and niqqud spellings meet', () => {
  assert.equal(foldOccupationText('דרוש/ה אח/ות מוסמך/ת'), 'דרוש אח מוסמך');
  assert.equal(foldOccupationText('מוסמך (ת)'), 'מוסמך');
  assert.equal(foldOccupationText('סמנכ"ל מוצר'), foldOccupationText('סמנכ״ל מוצר'));
  assert.equal(foldOccupationText('סמנכ"ל מוצר'), 'סמנכל מוצר');
  assert.equal(foldOccupationText('מוֹרָה'), 'מורה');
});

test('classify: Hebrew and English titles reach the same occupation', () => {
  assert.deepEqual(ids('Registered Nurse'), ['registered-nurse']);
  assert.deepEqual(ids('דרוש/ה אח/ות מוסמך/ת'), ['registered-nurse']);
  assert.deepEqual(ids('נהג/ת משאית'), ['truck-driver']);
  assert.deepEqual(ids('Truck Driver'), ['truck-driver']);
  assert.deepEqual(ids('קופאית'), ['cashier']);
  assert.deepEqual(ids('VP Product'), ['vp-product']);
  assert.deepEqual(ids('סמנכ״ל מוצר'), ['vp-product']);
  assert.deepEqual(ids('מורה לבית ספר יסודי'), ['elementary-teacher']);
});

test('classify: the most specific phrase wins', () => {
  // "נהג" alone is a delivery driver; "נהג משאית" is not one.
  assert.deepEqual(ids('נהג משאית'), ['truck-driver']);
  // "מנהלת חשבונות" is a bookkeeper, not a manager of anything.
  assert.deepEqual(ids('מנהלת חשבונות'), ['bookkeeper']);
  assert.deepEqual(ids('Elementary School Teacher'), ['elementary-teacher']);
});

test('classify: a title that names two jobs gets both', () => {
  assert.deepEqual(new Set(ids('נהג/ת ומחסנאי/ת')), new Set(['delivery-driver', 'warehouse-worker']));
});

test('classify: confidence follows the field and the kind of evidence', () => {
  const title = classifyOccupation({ title: 'Cashier' }).matches[0]!;
  assert.equal(title.confidence, 'high');
  const abbr = classifyOccupation({ title: 'RN - ICU' }).matches[0]!;
  assert.equal(abbr.occupationId, 'registered-nurse');
  assert.equal(abbr.confidence, 'medium');
  const dept = classifyOccupation({ title: 'Team member', department: 'Warehouse worker pool' }).matches[0]!;
  assert.equal(dept.field, 'department');
  assert.equal(dept.confidence, 'medium');
  const desc = classifyOccupation({ title: 'Team member', description: 'You will join us as a forklift operator.' }).matches[0]!;
  assert.equal(desc.field, 'description');
  assert.equal(desc.confidence, 'low');
});

test('classify: an abbreviation in Latin letters needs its own case', () => {
  // "pm" in a sentence is not a product manager.
  assert.deepEqual(ids('Shift 2pm to 10pm'), []);
  assert.deepEqual(ids('Senior PM'), ['product-manager']);
});

test('classify: nothing found is unknown, never a nearest guess', () => {
  const c = classifyOccupation({ title: 'דרושים עובדים', description: 'פרטים בטלפון.' });
  assert.equal(c.status, 'unknown');
  assert.deepEqual(c.matches, []);
  assert.equal(c.taxonomyVersion, TAXONOMY.version);
});
