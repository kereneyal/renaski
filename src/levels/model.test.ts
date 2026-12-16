import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureOf, keyIsPlausible, LEVELS_API_BASE, MAX_ROWS, parsePercentiles, percentilesRequest, queryFromForm } from './model';

test('the form becomes a query of slugs, or nothing', () => {
  assert.deepEqual(queryFromForm({ jobFamilySlug: ' Software-Engineer ', locationSlugs: 'tel-aviv, new-york-city-area,tel-aviv', salaryType: 'base_salary', timeRange: '0-12' }), {
    jobFamilySlug: 'software-engineer', locationSlugs: ['tel-aviv', 'new-york-city-area'], salaryType: 'base_salary', timeRange: '0-12',
  });
  assert.equal(queryFromForm({ jobFamilySlug: '../admin', locationSlugs: 'x', salaryType: 'base_salary', timeRange: '0-12' }), null);
  assert.equal(queryFromForm({ jobFamilySlug: 'software-engineer', locationSlugs: '', salaryType: 'base_salary', timeRange: '0-12' }), null);
  assert.equal(queryFromForm({ jobFamilySlug: 'software-engineer', locationSlugs: 'a,b,c,d,e,f,g,h', salaryType: 'base_salary', timeRange: '0-12' }), null);
  assert.equal(queryFromForm({ jobFamilySlug: 'software-engineer', locationSlugs: 'x', salaryType: 'years_of_experience', timeRange: '0-12' }), null);
  assert.equal(queryFromForm({ jobFamilySlug: 'software-engineer', locationSlugs: 'x', salaryType: 'base_salary', timeRange: '0-3' }), null);
});

test('the request goes to the pinned host only, with the key in its header and nothing else', () => {
  const q = queryFromForm({ jobFamilySlug: 'product-manager', locationSlugs: 'israel', salaryType: 'total_compensation', timeRange: '0-24' });
  assert.ok(q);
  const r = percentilesRequest(q, 'key-123456789');
  assert.equal(r.url, `${LEVELS_API_BASE}/v1/api/benchmark/product-manager`);
  assert.ok(r.url.startsWith('https://api.levels.fyi/'));
  assert.equal(r.init.method, 'POST');
  assert.equal(r.init.headers['x-api-key'], 'key-123456789');
  assert.deepEqual(JSON.parse(r.init.body), { locationSlugs: ['israel'], salaryType: 'total_compensation', timeRange: '0-24' });
  assert.ok(!r.init.body.includes('key-123456789'));
  assert.throws(() => percentilesRequest({ ...q, jobFamilySlug: 'a/b' }, 'k'));
});

test('a reply is held to the documented shape and sorted up the ladder', () => {
  const rows = parsePercentiles([
    { level: 'Senior', order: 3, sampleSize: 40, p25: 100, p50: 120.4, p75: 150, p90: 'n/a' },
    { level: 'Junior', order: 1, sampleSize: 12, p50: 70 },
  ]);
  assert.deepEqual(rows?.map((r) => r.level), ['Junior', 'Senior']);
  assert.equal(rows?.[1]?.p90, undefined);
  assert.equal(parsePercentiles({ error: 'x' }), null);
  assert.equal(parsePercentiles([{ level: 'x', order: 1, sampleSize: 1 }]), null);
  assert.equal(parsePercentiles([{ level: 'x', order: 1, sampleSize: 1, p50: -1 }]), null);
  assert.deepEqual(parsePercentiles([]), []);
  const many = Array.from({ length: MAX_ROWS + 10 }, (_, i) => ({ level: `L${i}`, order: i, sampleSize: 1, p50: 1 }));
  assert.equal(parsePercentiles(many)?.length, MAX_ROWS);
});

test('a status says why, and a key is only checked for being one', () => {
  assert.equal(failureOf(401), 'unauthorized');
  assert.equal(failureOf(403), 'forbidden');
  assert.equal(failureOf(429), 'rate-limited');
  assert.equal(failureOf(500), 'bad-reply');
  assert.ok(keyIsPlausible('lv_abcdefgh1234'));
  assert.ok(!keyIsPlausible('short'));
  assert.ok(!keyIsPlausible('has space inside'));
});
