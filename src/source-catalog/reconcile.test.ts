import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deriveUserMarkets, type MarketProfile } from './markets';
import { fetchBlocked, geoTelemetry, planBackfill, planIsEmpty, planReconcile, systemManaged, tallyYield, type CatalogRow } from './reconcile';
import { installableDefinitions } from './registry';
import { rolloutReached, parseRolloutStage, ROLLOUT_STAGES } from './rollout';

const search = (over: Partial<MarketProfile> = {}): MarketProfile => ({ name: 'Main', countries: [], regions: [], workplace: ['ONSITE'], residence: null, relocation: 'no', ...over });
const ISRAEL = deriveUserMarkets([search({ residence: 'IL', countries: ['IL'] })]);
const NOWHERE = deriveUserMarkets([search({ workplace: ['REMOTE'] })]);

let nextId = 1;
function row(atsType: string, atsToken: string, over: Partial<CatalogRow> = {}): CatalogRow {
  return { id: nextId++, name: atsToken, atsType, atsToken, active: true, watched: false, catalogKey: null, sourceOrigin: 'system', locationManaged: true, manualOverride: false, pinned: false, ...over };
}

/** Applies a plan the way store.ts does, for the idempotence tests. */
function applied(rows: CatalogRow[], plan: ReturnType<typeof planReconcile>): CatalogRow[] {
  const off = new Set(plan.disable.map((r) => r.id));
  const on = new Set(plan.enable.map((r) => r.id));
  const kept = rows.map((r) => (off.has(r.id) ? { ...r, active: false } : on.has(r.id) ? { ...r, active: true } : r));
  const [created] = [plan.create.map((d) => row(d.catalogKey.split(':')[0]!, d.catalogKey.slice(d.catalogKey.indexOf(':') + 1)))];
  return [...kept, ...created];
}

describe('planBackfill', () => {
  it('classifies only what type and token prove', () => {
    const rows = [
      row('REMOTIVE', 'remotive', { sourceOrigin: 'legacy', locationManaged: false }),
      row('GREENHOUSE', 'taboola', { sourceOrigin: 'legacy', locationManaged: false }),
      row('FEED', 'https://x.example/feed', { sourceOrigin: 'legacy', locationManaged: false }),
      row('GREENHOUSE', 'unheard-of', { sourceOrigin: 'legacy', locationManaged: false }),
    ];
    const plan = planBackfill(rows, 'backfill');
    assert.deepEqual(plan.map((c) => c.sourceOrigin), ['system', 'starter_pack', 'manual', 'legacy']);
    assert.equal(plan[0]?.locationManaged, true);
    assert.equal(plan[1]?.locationManaged, false);
  });

  it('leaves what it cannot prove as it was, and so not the system\'s', () => {
    const legacy = row('GREENHOUSE', 'unheard-of', { sourceOrigin: 'legacy', locationManaged: false });
    assert.equal(systemManaged(legacy), false);
  });

  it('reads a seeded row the person switched as theirs', () => {
    const [off] = planBackfill([row('REMOTIVE', 'remotive', { sourceOrigin: 'legacy', locationManaged: false, active: false })], 'backfill');
    assert.deepEqual([off?.sourceOrigin, off?.manualOverride, off?.locationManaged], ['system', true, false]);
    const [on] = planBackfill([row('SOLIDJOBS', 'solidjobs', { sourceOrigin: 'legacy', locationManaged: false, active: true })], 'backfill');
    assert.equal(on?.manualOverride, true);
  });

  it('does not manage a watched row', () => {
    const [c] = planBackfill([row('REMOTIVE', 'remotive', { sourceOrigin: 'legacy', locationManaged: false, watched: true })], 'backfill');
    assert.deepEqual([c?.manualOverride, c?.locationManaged], [true, false]);
  });

  it('classifies before the backfill stage but manages nothing', () => {
    const [c] = planBackfill([row('REMOTIVE', 'remotive', { sourceOrigin: 'legacy', locationManaged: false })], 'ui');
    assert.deepEqual([c?.sourceOrigin, c?.locationManaged], ['system', false]);
  });

  it('is empty the second time', () => {
    const rows = [row('REMOTIVE', 'remotive', { sourceOrigin: 'legacy', locationManaged: false })];
    const once = planBackfill(rows, 'backfill');
    const after = rows.map((r) => ({ ...r, ...once[0]! }));
    assert.deepEqual(planBackfill(after, 'backfill'), []);
  });
});

describe('planReconcile', () => {
  it('does nothing before the reconcile stage', () => {
    for (const stage of ['shadow', 'ui', 'new_installs', 'backfill'] as const) {
      assert.ok(planIsEmpty(planReconcile([], ISRAEL, stage)));
    }
  });

  it('creates nothing regional, and nothing on a guess, with no place said', () => {
    assert.ok(planIsEmpty(planReconcile([], NOWHERE, 'enforce')));
  });

  it('never switches off on a guess', () => {
    assert.deepEqual(planReconcile([row('SOLIDJOBS', 'solidjobs')], NOWHERE, 'enforce').disable, []);
  });

  it('creates nothing for an office search in Israel, whose boards the person picks as a pack', () => {
    assert.deepEqual(planReconcile([], ISRAEL, 'reconcile').create, []);
  });

  it('creates what a remote search from Israel can use, and only that', () => {
    const m = deriveUserMarkets([search({ residence: 'IL', countries: ['IL'], workplace: ['REMOTE'] })]);
    assert.deepEqual(planReconcile([], m, 'reconcile').create.map((d) => d.catalogKey), ['REMOTIVE:remotive', 'WEWORKREMOTELY:back-end-programming', 'HIMALAYAS:himalayas']);
  });

  it('adds Germany and takes it away again without deleting anything', () => {
    const both = deriveUserMarkets([search({ residence: 'IL', countries: ['IL', 'DE'] })]);
    const added = planReconcile([], both, 'enforce');
    assert.deepEqual(added.create.map((d) => d.catalogKey), ['DEVITJOBS:germantechjobs.de']);
    let rows = applied([], added);
    const gone = planReconcile(rows, ISRAEL, 'enforce');
    assert.deepEqual(gone.disable.map((r) => r.atsToken), ['germantechjobs.de']);
    rows = applied(rows, gone);
    assert.equal(rows.length, 1, 'the row stays');
    assert.equal(rows[0]?.active, false);
    assert.deepEqual(planReconcile(rows, both, 'enforce').enable.map((r) => r.atsToken), ['germantechjobs.de']);
  });

  it('switches off only at enforce', () => {
    const rows = [row('SOLIDJOBS', 'solidjobs')];
    assert.deepEqual(planReconcile(rows, ISRAEL, 'reconcile').disable, []);
    assert.equal(planReconcile(rows, ISRAEL, 'enforce').disable.length, 1);
  });

  it('never touches a row that is the person\'s', () => {
    const rows = [
      row('SOLIDJOBS', 'solidjobs', { sourceOrigin: 'manual', locationManaged: false }),
      row('DEVITJOBS', 'devitjobs.uk', { manualOverride: true }),
      row('DEVITJOBS', 'devitjobs.nl', { pinned: true }),
      row('DEVITJOBS', 'germantechjobs.de', { watched: true }),
      row('LANDINGJOBS', 'landingjobs', { sourceOrigin: 'legacy', locationManaged: false }),
      row('JOBTECH', 'occupation-field=apaJ_2ja_LuF', { sourceOrigin: 'starter_pack', locationManaged: false }),
    ];
    assert.deepEqual(planReconcile(rows, ISRAEL, 'enforce').disable, []);
  });

  it('does not switch back on a system source the person switched off', () => {
    const m = deriveUserMarkets([search({ countries: ['PL'] })]);
    assert.deepEqual(planReconcile([row('SOLIDJOBS', 'solidjobs', { active: false, manualOverride: true })], m, 'enforce').enable, []);
    assert.equal(planReconcile([row('SOLIDJOBS', 'solidjobs', { active: false })], m, 'enforce').enable.length, 1);
  });

  it('never disables an unknown source and never enables one', () => {
    const m = deriveUserMarkets([search({ residence: 'IL', workplace: ['REMOTE'] })]);
    const rows = [row('LARAJOBS_RSS', 'larajobs'), row('GOLANGPROJECTS', 'golangprojects', { active: false })];
    const plan = planReconcile(rows, m, 'enforce');
    assert.deepEqual([plan.enable, plan.disable], [[], []]);
  });

  it('leaves a possibly relevant source as it stands', () => {
    const m = deriveUserMarkets([search({ residence: 'IL', workplace: ['REMOTE'] })]);
    const plan = planReconcile([row('REMOTEOK', 'remoteok'), row('WORKINGNOMADS', 'workingnomads', { active: false })], m, 'enforce');
    assert.deepEqual([plan.enable, plan.disable], [[], []]);
  });

  it('does not create again what the person deleted', () => {
    const m = deriveUserMarkets([search({ countries: ['PL'] })]);
    assert.deepEqual(planReconcile([], m, 'enforce', { declined: ['SOLIDJOBS:solidjobs'] }).create, []);
  });

  it('is empty the second time, at every market', () => {
    for (const markets of [ISRAEL, NOWHERE, deriveUserMarkets([search({ residence: 'IL', countries: ['IL', 'US', 'DE', 'PL'], workplace: ['REMOTE', 'HYBRID'] })])]) {
      const start = [row('SOLIDJOBS', 'solidjobs'), row('REMOTIVE', 'remotive')];
      const rows = applied(start, planReconcile(start, markets, 'enforce'));
      assert.ok(planIsEmpty(planReconcile(rows, markets, 'enforce')));
    }
  });
});

describe('fetchBlocked', () => {
  it('stops a system row out of market, at enforce only', () => {
    const r = row('SOLIDJOBS', 'solidjobs');
    assert.equal(fetchBlocked(r, ISRAEL, 'enforce'), true);
    assert.equal(fetchBlocked(r, ISRAEL, 'reconcile'), false);
  });

  it('never stops the person\'s row, an unknown one, or a row with no place said', () => {
    assert.equal(fetchBlocked(row('SOLIDJOBS', 'solidjobs', { manualOverride: true }), ISRAEL, 'enforce'), false);
    assert.equal(fetchBlocked(row('SOLIDJOBS', 'solidjobs', { sourceOrigin: 'manual' }), ISRAEL, 'enforce'), false);
    assert.equal(fetchBlocked(row('LARAJOBS_RSS', 'larajobs'), ISRAEL, 'enforce'), false);
    assert.equal(fetchBlocked(row('SOLIDJOBS', 'solidjobs'), NOWHERE, 'enforce'), false);
  });
});

describe('the rollout', () => {
  it('orders its stages, and reads anything else as the safe default', () => {
    assert.ok(rolloutReached('enforce', 'shadow'));
    assert.ok(!rolloutReached('ui', 'reconcile'));
    assert.equal(parseRolloutStage('nonsense'), 'ui');
    assert.equal(ROLLOUT_STAGES.length, 6);
  });
});

describe('the catalog', () => {
  it('lists every row an older seed wrote, so a row is never orphaned', () => {
    assert.equal(installableDefinitions().filter((d) => d.install?.seededActive !== undefined).length, 27);
  });
});

describe('geoTelemetry', () => {
  it('reads the waste rate and what an out-of-market source was worth', () => {
    const tally = new Map([
      [1, { pulled: 8, passedLocation: 2, stored: 1, scored: 1 }],
      [2, { pulled: 2, passedLocation: 2, stored: 2, scored: 2 }],
    ]);
    const rows = [
      { id: 1, atsType: 'SOLIDJOBS', atsToken: 'solidjobs' },
      { id: 2, atsType: 'GREENHOUSE', atsToken: 'taboola' },
    ];
    assert.deepEqual(geoTelemetry(tally, rows, ISRAEL), { pulled: 10, passedLocation: 4, stored: 3, scored: 3, geoWasteRate: 0.6, usefulFromOutOfMarket: 1, outOfMarketSources: 1 });
  });

  it('has no rate for a walk that read nothing', () => {
    assert.equal(geoTelemetry(new Map(), [], ISRAEL).geoWasteRate, null);
  });

  it('counts only what it is told', () => {
    const tally = new Map();
    tallyYield(undefined, 1, 'pulled');
    tallyYield(tally, 1, 'pulled');
    tallyYield(tally, 1, 'pulled');
    assert.equal(tally.get(1).pulled, 2);
  });
});

describe('a board retired from the catalog (2026-12-24)', () => {
  it('keeps its pack for a row already added, so the removal switches nothing', () => {
    const il = deriveUserMarkets([{ name: 'IL', countries: ['IL'], regions: [], workplace: [] }]);
    const added = row('GREENHOUSE', 'hibob', { sourceOrigin: 'starter_pack', locationManaged: true });
    assert.equal(fetchBlocked(added, il, 'enforce'), false);
    assert.deepEqual(planReconcile([added], il, 'enforce').disable, []);
    const [legacy] = planBackfill([row('GREENHOUSE', 'hibob', { sourceOrigin: 'legacy', locationManaged: false })], 'backfill');
    assert.equal(legacy?.sourceOrigin, 'starter_pack');
  });
});
