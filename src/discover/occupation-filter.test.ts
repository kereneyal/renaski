import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occupationColumns } from '../occupations/listing';
import { TAXONOMY } from '../occupations/taxonomy';
import {
  NO_OCCUPATION_FILTER,
  occupationFilterActive,
  occupationParams,
  occupationWhere,
  readOccupationFilter,
} from './occupation-filter';

const query = (q: Record<string, string>) => (name: string) => q[name];

test('filter: unknown values are dropped, never passed to the database', () => {
  const f = readOccupationFilter(query({ family: "x'; drop", employment: 'forever', noExperience: 'yes' }));
  assert.deepEqual(f, NO_OCCUPATION_FILTER);
  assert.equal(occupationFilterActive(f), false);
  assert.deepEqual(occupationWhere(f), []);
});

test('filter: a family reads only confident readings', () => {
  const f = readOccupationFilter(query({ family: 'healthcare' }));
  assert.deepEqual(occupationWhere(f), [
    { occupationFamilies: { has: 'healthcare' }, occupationConfidence: { in: ['high', 'medium'] } },
  ]);
});

test('filter: no degree hides only a listing that requires one', () => {
  assert.deepEqual(occupationWhere({ ...NO_OCCUPATION_FILTER, noDegree: true }), [{ degreeRequirement: { not: 'required' } }]);
});

test('filter: no experience keeps stated ones, and silent ones in entry-level occupations', () => {
  const [w] = occupationWhere({ ...NO_OCCUPATION_FILTER, noExperience: true });
  const or = (w as { OR: Record<string, unknown>[] }).OR;
  assert.deepEqual(or[0], { experienceRequirement: 'none-required' });
  const entry = (or[1] as { occupationIds: { hasSome: string[] } }).occupationIds.hasSome;
  assert.ok(entry.includes('cashier') && entry.includes('warehouse-worker'));
  assert.ok(!entry.includes('registered-nurse') && !entry.includes('vp-product'));
});

test('filter: links carry exactly the filters in force', () => {
  const p = new URLSearchParams();
  occupationParams({ family: 'logistics', employment: 'part-time', noExperience: true, noDegree: false }, p);
  assert.equal(p.toString(), 'family=logistics&employment=part-time&noExperience=1');
  const back = readOccupationFilter((n) => p.get(n) ?? undefined);
  assert.deepEqual(back, { family: 'logistics', employment: 'part-time', noExperience: true, noDegree: false });
});

test('columns: a listing stores its occupation and what it asks, at the current taxonomy version', () => {
  const c = occupationColumns({
    title: 'נהג/ת משאית',
    department: null,
    descriptionText: 'רישיון נהיגה C חובה.',
    employmentType: 'Full-time',
  });
  assert.deepEqual(c.occupationIds, ['truck-driver']);
  assert.deepEqual(c.occupationFamilies, ['transportation']);
  assert.equal(c.occupationConfidence, 'high');
  assert.equal(c.taxonomyVersion, TAXONOMY.version);
  assert.deepEqual(c.employmentTypes, ['full-time']);
  assert.deepEqual(c.requiredLicenses, ['driving-license-c']);
  assert.equal(c.degreeRequirement, 'unknown');
});

test('columns: a product listing still reads as product', () => {
  const c = occupationColumns({ title: 'Director of Product', department: 'Product', descriptionText: '', employmentType: null });
  assert.deepEqual(c.occupationFamilies, ['product']);
});

test('columns: nothing found stays unknown', () => {
  const c = occupationColumns({ title: 'Team Member', department: null, descriptionText: 'Join us.', employmentType: null });
  assert.deepEqual(c.occupationIds, []);
  assert.equal(c.occupationConfidence, 'unknown');
  assert.equal(c.experienceRequirement, 'unknown');
});
