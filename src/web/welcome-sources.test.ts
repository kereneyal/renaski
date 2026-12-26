import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRecommendedSources, filterApprovedSources } from './welcome-sources';
import { deriveUserMarkets } from '../source-catalog/markets';
import type { CatalogRow, ReconcilePlan } from '../source-catalog/reconcile';

test('buildRecommendedSources keeps active rows, adds plan.create, and marks keyed sources', () => {
  const rows: CatalogRow[] = [
    {
      id: 1,
      name: 'Remotive',
      atsType: 'REMOTIVE',
      atsToken: 'remotive',
      active: true,
      watched: false,
      catalogKey: 'REMOTIVE:remotive',
      sourceOrigin: 'system',
      locationManaged: true,
      manualOverride: false,
      pinned: false,
    },
  ];
  const plan: ReconcilePlan = {
    create: [
      {
        catalogKey: 'HIMALAYAS:himalayas',
        coverage: 'COUNTRIES',
        countries: ['IL'],
        regions: [],
        remoteEligible: true,
        queryCapability: 'HARD_GEO_FILTER',
        evidence: 'verified',
        lastVerifiedAt: '2026-11-07',
        activation: 'auto-eligible',
        install: { name: 'Himalayas', careerUrl: 'https://himalayas.app', seededActive: false },
      },
    ],
    enable: [],
    disable: [],
  };
  const markets = deriveUserMarkets([{ residence: 'IL', relocation: 'no', countries: ['IL'], regions: [], workplace: ['REMOTE'] }]);
  const out = buildRecommendedSources({
    rows,
    plan,
    suggestions: [
      {
        atsType: 'ADZUNA',
        atsToken: 'gb',
        name: 'Adzuna UK',
        careerUrl: 'https://www.adzuna.co.uk',
        companyId: null,
        reason: 'Requires API key',
        state: 'missing',
      },
    ],
    markets,
  });

  assert.equal(out.length, 3);
  assert.equal(out[0]?.name, 'Remotive');
  assert.equal(out[0]?.selected, true);
  assert.equal(out[1]?.name, 'Himalayas');
  assert.equal(out[1]?.selected, true);
  assert.equal(out[2]?.name, 'Adzuna UK');
  assert.equal(out[2]?.needsConnection, true);
  assert.equal(out[2]?.selected, false);
});

test('filterApprovedSources rejects stale, manipulated, or connection-required keys and deduplicates', () => {
  const eligible = [
    {
      key: 'company:1',
      companyId: 1,
      catalogKey: 'REMOTIVE:remotive',
      name: 'Remotive',
      reason: 'Remote worldwide',
      selected: true,
      needsConnection: false,
      techDetail: 'REMOTIVE:remotive', wasActive: false, boardPick: null,
    },
    {
      key: 'catalog:ADZUNA:gb',
      companyId: null,
      catalogKey: 'ADZUNA:gb',
      name: 'Adzuna UK',
      reason: 'Requires API key',
      selected: false,
      needsConnection: true,
      techDetail: 'ADZUNA:gb', wasActive: false, boardPick: null,
    },
  ];
  const res = filterApprovedSources(['company:1', 'company:1', 'company:999', 'catalog:ADZUNA:gb'], eligible);
  assert.equal(res.approved.length, 1);
  assert.equal(res.approved[0]?.key, 'company:1');
  assert.deepEqual(res.rejectedKeys, ['company:999', 'catalog:ADZUNA:gb']);
});

test('a feed of another field is listed unticked, and a board is ticked only on a role-and-place match (D2, ONB-001)', () => {
  const row = (id: number, atsType: string, atsToken: string, active: boolean): CatalogRow => ({
    id, name: `${atsType} ${atsToken}`, atsType, atsToken, active, watched: false, catalogKey: `${atsType}:${atsToken}`,
    sourceOrigin: 'system', locationManaged: true, manualOverride: false, pinned: false,
  });
  const rows = [row(1, 'WEWORKREMOTELY', 'back-end-programming', true), row(2, 'REMOTIVE', 'remotive', true)];
  const markets = deriveUserMarkets([{ residence: 'IL', relocation: 'no', countries: ['IL'], regions: ['WORLDWIDE'], workplace: ['REMOTE'] }]);
  const board = (name: string, families?: string[]) => ({
    suggestion: {
      board: { name, segment: 'il-tech', atsType: 'GREENHOUSE', atsToken: name.toLowerCase() },
      reasons: [{ kind: 'roles_in' as const, country: 'IL', roles: 4, remote: 0, ...(families ? { families } : {}) }],
      searches: ['Product'], weight: 4, countries: 1,
    },
    pick: `il-tech|${name}|GREENHOUSE|${name.toLowerCase()}`,
    reason: '4 roles in Israel',
  });
  const out = buildRecommendedSources({
    rows, plan: { create: [], enable: [], disable: [] }, suggestions: [], markets,
    boards: [board('Acme', ['product']), board('Beta')], families: ['product'],
  });
  const by = (name: string) => out.find((s) => s.name === name);
  assert.equal(by('WEWORKREMOTELY back-end-programming')?.selected, false);
  assert.equal(by('WEWORKREMOTELY back-end-programming')?.wasActive, true);
  assert.match(by('WEWORKREMOTELY back-end-programming')?.reason ?? '', /another/);
  // Remotive is read for software jobs only (fetchers/remotive.ts), so a product search leaves it unticked too.
  assert.equal(by('REMOTIVE remotive')?.selected, false);
  assert.equal(by('Acme')?.selected, true);
  assert.equal(by('Acme')?.key, 'board:il-tech|Acme|GREENHOUSE|acme');
  assert.equal(by('Beta')?.selected, false, 'a board matched by place alone is offered, not ticked');
  // With no titles picked, nothing is held back for its field.
  const open = buildRecommendedSources({ rows, plan: { create: [], enable: [], disable: [] }, suggestions: [], markets });
  assert.equal(open.find((s) => s.name.startsWith('WEWORK'))?.selected, true);
  // A board key round-trips through approval.
  assert.equal(filterApprovedSources(['board:il-tech|Acme|GREENHOUSE|acme'], out).approved[0]?.boardPick, 'il-tech|Acme|GREENHOUSE|acme');
});
