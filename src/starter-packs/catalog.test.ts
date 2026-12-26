import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOG,
  RETIRED,
  companiesInSegments,
  countsBySegment,
  findCompany,
  segments,
} from './catalog';
import { RESOLVE_ORDER, keyOf } from './resolve';

test('every company points at a declared segment', () => {
  const ids = new Set(segments().map((s) => s.id));
  for (const c of CATALOG.companies) {
    assert.ok(ids.has(c.segment), `${c.name} has unknown segment "${c.segment}"`);
  }
});

test('every segment is non-empty', () => {
  const counts = countsBySegment();
  for (const s of segments()) {
    assert.ok((counts.get(s.id) ?? 0) > 0, `segment "${s.id}" has no companies`);
  }
});

test('no board is listed twice', () => {
  const seen = new Set<string>();
  for (const c of CATALOG.companies) {
    const key = keyOf(c.atsType, c.atsToken);
    assert.ok(!seen.has(key), `${key} appears twice (${c.name})`);
    seen.add(key);
  }
});

test('no company name repeats inside a segment', () => {
  const seen = new Set<string>();
  for (const c of CATALOG.companies) {
    const key = `${c.segment}:${c.name}`;
    assert.ok(!seen.has(key), `${key} appears twice`);
    seen.add(key);
  }
});

test('every pinned board uses a per-company vendor we can probe', () => {
  for (const c of CATALOG.companies) {
    assert.ok(
      RESOLVE_ORDER.includes(c.atsType),
      `${c.name} pins ${c.atsType}, which the resolver cannot probe`,
    );
  }
});

test('no field contains the "|" the confirm form splits on', () => {
  for (const c of CATALOG.companies) {
    for (const field of [c.name, c.segment, c.atsType, c.atsToken]) {
      assert.ok(!field.includes('|'), `"${field}" would break the pick value`);
    }
  }
});

test('companiesInSegments filters by segment and ignores unknown ids', () => {
  const first = segments()[0];
  assert.ok(first);
  const picked = companiesInSegments([first.id, 'no-such-segment']);
  assert.equal(picked.length, countsBySegment().get(first.id));
  assert.ok(picked.every((c) => c.segment === first.id));
  assert.deepEqual(companiesInSegments([]), []);
});

test('findCompany matches on the (segment, name) pair the form round-trips', () => {
  const sample = CATALOG.companies[0];
  assert.ok(sample);
  assert.deepEqual(findCompany(sample.segment, sample.name), sample);
  assert.equal(findCompany('no-such-segment', sample.name), null);
  assert.equal(findCompany(sample.segment, 'No Such Company'), null);
});

test('Monday.com in il-product uses ASHBY:monday.com and not GREENHOUSE:mondaydotcom', () => {
  const ashbyMonday = CATALOG.companies.filter(
    (c) => c.atsType === 'ASHBY' && c.atsToken === 'monday.com',
  );
  assert.equal(ashbyMonday.length, 1);
  assert.equal(ashbyMonday[0]?.segment, 'il-product');
  assert.equal(ashbyMonday[0]?.name, 'monday.com');

  const ghMonday = CATALOG.companies.filter(
    (c) => c.atsType === 'GREENHOUSE' && c.atsToken === 'mondaydotcom',
  );
  assert.equal(ghMonday.length, 0);
});

test('Batch 2 il-product employers are present exactly once', () => {
  const batch2 = [
    ['Databricks', 'GREENHOUSE', 'databricks'],
    ['Datadog', 'GREENHOUSE', 'datadog'],
    ['Figma', 'GREENHOUSE', 'figma'],
    ['Okta', 'GREENHOUSE', 'okta'],
    ['Zscaler', 'GREENHOUSE', 'zscaler'],
    ['BioCatch', 'LEVER', 'biocatch'],
    ['ServiceNow', 'SMARTRECRUITERS', 'servicenow'],
    ['Datarails', 'GREENHOUSE', 'datarails'],
    ['Finout', 'ASHBY', 'finout'],
    ['HUMAN Security', 'ASHBY', 'human'],
    ['Viz.ai', 'ASHBY', 'viz.ai'],
    ['Pontera', 'GREENHOUSE', 'pontera'],
    ['At-Bay', 'GREENHOUSE', 'atbayjobs'],
    ['Cymulate', 'GREENHOUSE', 'cymulate'],
    ['SafeBreach', 'GREENHOUSE', 'safebreach'],
  ] as const;

  for (const [name, atsType, atsToken] of batch2) {
    const matches = CATALOG.companies.filter(
      (c) => c.atsType === atsType && c.atsToken === atsToken,
    );
    assert.equal(matches.length, 1, `Expected 1 entry for ${atsType}:${atsToken}`);
    assert.equal(matches[0]?.segment, 'il-product');
    assert.equal(matches[0]?.name, name);
  }
});

test('Batch 3 il-product employers are present exactly once and totals match', () => {
  const batch3 = [
    ['Lendbuzz', 'LEVER', 'lendbuzz'],
    ['Unit', 'ASHBY', 'unit'],
    ['Augury', 'GREENHOUSE', 'augury'],
    ['Optimove', 'GREENHOUSE', 'optimove'],
    ['Singular', 'ASHBY', 'singular'],
    ['Hello Heart', 'GREENHOUSE', 'helloheart'],
    ['Loora', 'ASHBY', 'loora'],
    ['accessiBe', 'GREENHOUSE', 'accessibe'],
    ['Nanit', 'GREENHOUSE', 'nanit'],
    ['Lightrun', 'GREENHOUSE', 'lightrun'],
    ['Lumana', 'ASHBY', 'lumana'],
    ['Verifone', 'GREENHOUSE', 'verifone'],
  ] as const;

  for (const [name, atsType, atsToken] of batch3) {
    const matches = CATALOG.companies.filter(
      (c) => c.atsType === atsType && c.atsToken === atsToken,
    );
    assert.equal(matches.length, 1, `Expected 1 entry for ${atsType}:${atsToken}`);
    assert.equal(matches[0]?.segment, 'il-product');
    assert.equal(matches[0]?.name, name);
  }

  assert.ok(CATALOG.companies.length >= 250);
  assert.ok((countsBySegment().get('il-product') ?? 0) >= 80);
});

test('the 2026-12-24 board check: verified US and Israeli boards are present exactly once', () => {
  const checked = [
    ['Stripe', 'us-product', 'GREENHOUSE', 'stripe'],
    ['Anthropic', 'us-product', 'GREENHOUSE', 'anthropic'],
    ['DoorDash', 'us-product', 'GREENHOUSE', 'doordashusa'],
    ['HubSpot', 'us-product', 'GREENHOUSE', 'hubspotjobs'],
    ['OpenAI', 'us-product', 'ASHBY', 'openai'],
    ['Ramp', 'us-product', 'ASHBY', 'ramp'],
    ['Palantir', 'us-product', 'LEVER', 'palantir'],
    ['HoneyBook', 'il-product', 'ASHBY', 'honeybook'],
    ['Legit Security', 'il-product', 'GREENHOUSE', 'legitsecurity'],
    ['Nexxen', 'il-product', 'ASHBY', 'nexxen'],
  ] as const;
  for (const [name, segment, atsType, atsToken] of checked) {
    const matches = CATALOG.companies.filter((c) => c.atsType === atsType && c.atsToken === atsToken);
    assert.equal(matches.length, 1, `Expected 1 entry for ${atsType}:${atsToken}`);
    assert.equal(matches[0]?.segment, segment);
    assert.equal(matches[0]?.name, name);
  }
  // Candidates the check could not verify stay out (docs/source-catalog/board-check-2026-12-24.md).
  for (const [atsType, atsToken] of [['GREENHOUSE', 'intercom'], ['GREENHOUSE', 'poshmark'], ['ASHBY', 'mercury'], ['ASHBY', 'sentra']]) {
    assert.equal(CATALOG.companies.some((c) => c.atsType === atsType && c.atsToken === atsToken), false, `${atsType}:${atsToken} was not verified`);
  }
  assert.equal(CATALOG.companies.length, 265);
  assert.equal(countsBySegment().get('us-product'), 90);
  assert.equal(countsBySegment().get('il-product'), 84);
});

test('the 2026-12-24 catalog check: moved boards are re-pinned, dead pins are gone', () => {
  const has = (atsType: string, atsToken: string) => CATALOG.companies.some((c) => c.atsType === atsType && c.atsToken === atsToken);
  for (const [atsType, atsToken] of [['ASHBY', 'snyk'], ['LEVER', 'walkme'], ['LEVER', 'cloudinary'], ['ASHBY', 'amplitude']] as const) {
    assert.ok(has(atsType, atsToken), `${atsType}:${atsToken} is the board the check found`);
  }
  // docs/source-catalog/catalog-check-2026-12-24.md: no board on any vendor under these tokens.
  for (const [atsType, atsToken] of [['GREENHOUSE', 'snyk'], ['GREENHOUSE', 'hibob'], ['GREENHOUSE', 'fiverr'], ['LEVER', 'appsflyer'], ['GREENHOUSE', 'postman']] as const) {
    assert.equal(has(atsType, atsToken), false, `${atsType}:${atsToken} answered no board`);
  }
});

test('retired boards keep their name, old pin, reason and evidence, and are never in the catalog', () => {
  assert.equal(RETIRED.length, 70);
  const live = new Set(CATALOG.companies.map((c) => `${c.atsType}:${c.atsToken}`));
  for (const r of RETIRED) {
    assert.equal(live.has(`${r.atsType}:${r.atsToken}`), false, `${r.atsType}:${r.atsToken} is retired`);
    assert.ok(r.evidence.includes('HTTP 404'), `${r.name}: removed on a 404, not a timeout`);
    if (r.reason === 'moved') assert.ok(r.movedTo && live.has(r.movedTo), `${r.name} moved to a live pin`);
  }
  const hibob = RETIRED.find((r) => r.atsType === 'GREENHOUSE' && r.atsToken === 'hibob');
  assert.equal(hibob?.segment, 'il-product');
  assert.equal(hibob?.reason, 'no_board');
});
