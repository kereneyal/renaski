import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FIT_WEIGHTS,
  FitWeightsSchema,
  ModelDimensionsSchema,
  REQUIREMENTS_NONE_CAP,
  anchorDimensions,
  pointsOf,
  readBreakdown,
  readFitWeights,
  weightedFit,
  weightsVersion,
  type FitFacts,
  type ModelDimensions,
} from './weighted';

const POSTING = `Senior Backend Engineer (Node.js)
We build payments infrastructure for European banks.
• 5+ years with Node.js and TypeScript in production
• Experience with PostgreSQL; Kafka is a plus`;

const NOW = new Date('2026-10-22T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

const FACTS: FitFacts = {
  locationMatch: true,
  salaryUsd: null,
  minSalaryUsd: 0,
  postedAt: daysAgo(2),
  dated: true,
  warm: false,
  now: NOW,
};

function dims(over: Partial<ModelDimensions> = {}): ModelDimensions {
  return {
    requirements: { grade: 'strong', quote: '5+ years with Node.js and TypeScript in production' },
    role: { grade: 'strong', quote: 'Senior Backend Engineer' },
    skills: { grade: 'partial', quote: 'Kafka is a plus' },
    domain: { grade: 'weak', quote: 'payments infrastructure for European banks' },
    ...over,
  };
}

test('the spec weights are the default, and only six that add up to 100 are accepted', () => {
  assert.equal(weightsVersion(DEFAULT_FIT_WEIGHTS), '30-20-15-15-10-10');
  assert.ok(FitWeightsSchema.safeParse({ ...DEFAULT_FIT_WEIGHTS, role: '25', skills: '10' }).success);
  assert.equal(FitWeightsSchema.safeParse({ ...DEFAULT_FIT_WEIGHTS, role: 25 }).success, false, 'sums to 105');
  assert.equal(FitWeightsSchema.safeParse({ ...DEFAULT_FIT_WEIGHTS, requirements: 0, role: 50 }).success, false, 'no must-have weight');
  assert.equal(FitWeightsSchema.safeParse({ ...DEFAULT_FIT_WEIGHTS, domain: 10.5, freshness: 9.5 }).success, false, 'whole numbers');
  assert.deepEqual(readFitWeights(null), DEFAULT_FIT_WEIGHTS);
  assert.deepEqual(readFitWeights({ requirements: 90 }), DEFAULT_FIT_WEIGHTS);
});

test('a reply block with odd or missing dimensions reads as unknown, never as a failure', () => {
  const read = ModelDimensionsSchema.parse({ requirements: { grade: 'STRONG', quote: ' x ' }, role: { grade: 'great' }, skills: 'yes' });
  assert.deepEqual(read.requirements, { grade: 'strong', quote: 'x' });
  assert.deepEqual(read.role, { grade: 'unknown', quote: null });
  assert.deepEqual(read.skills, { grade: 'unknown', quote: null });
  assert.deepEqual(read.domain, { grade: 'unknown', quote: null });
});

test('a grade stands only on words the posting carries', () => {
  const anchored = anchorDimensions(
    dims({
      role: { grade: 'strong', quote: '“senior backend   engineer”' },
      skills: { grade: 'partial', quote: 'Experience with Redis' },
      domain: { grade: 'none', quote: 'anything' },
    }),
    POSTING,
  );
  assert.equal(anchored.requirements.grade, 'strong');
  assert.equal(anchored.role.grade, 'strong', 'case, curly quotes and spacing do not matter');
  assert.deepEqual(anchored.skills, { grade: 'unknown', quote: null }, 'Redis is not in the posting');
  assert.deepEqual(anchored.domain, { grade: 'none', quote: null });
  assert.equal(anchorDimensions(dims({ role: { grade: 'strong', quote: null } }), POSTING).role.grade, 'unknown');
});

test('the six add up with their weights', () => {
  const b = weightedFit(anchorDimensions(dims(), POSTING), FACTS, DEFAULT_FIT_WEIGHTS, 80);
  // 30·1 + 20·1 + 15·0.6 + 15·1 + 10·0.3 + 10·1 = 87
  assert.equal(b.score, 87);
  assert.equal(b.evidenced, 1);
  assert.equal(b.cap, null);
  assert.equal(b.modelFit, 80);
  assert.deepEqual(
    b.dimensions.map((d) => [d.dimension, pointsOf(d)]),
    [['requirements', 30], ['role', 20], ['skills', 9], ['preferences', 15], ['domain', 3], ['freshness', 10]],
  );
});

test('changed weights change the number', () => {
  const weights = { requirements: 50, role: 10, skills: 10, preferences: 10, domain: 10, freshness: 10 };
  const b = weightedFit(anchorDimensions(dims({ requirements: { grade: 'partial', quote: 'Experience with PostgreSQL' } }), POSTING), FACTS, weights, 80);
  // 50·0.6 + 10 + 6 + 10 + 3 + 10 = 69
  assert.equal(b.score, 69);
  assert.equal(b.weightsVersion, '50-10-10-10-10-10');
});

test('a dimension with no evidence leaves the sum; the rest scale to 100', () => {
  const b = weightedFit(dims({ domain: { grade: 'unknown', quote: null } }), FACTS, DEFAULT_FIT_WEIGHTS, 99);
  // (30 + 20 + 9 + 15 + 10) / 90
  assert.equal(b.score, Math.round((100 * 84) / 90));
  assert.equal(b.evidenced, 0.9);
});

test('the core stack absent caps the score, whatever else is strong', () => {
  const b = weightedFit(dims({ requirements: { grade: 'none', quote: null } }), FACTS, DEFAULT_FIT_WEIGHTS, 90);
  assert.equal(b.score, REQUIREMENTS_NONE_CAP);
  assert.equal(b.cap, 'requirements-none');
});

test('without evidence for the must-haves the sum never rises above the model', () => {
  const b = weightedFit(dims({ requirements: { grade: 'unknown', quote: null } }), FACTS, DEFAULT_FIT_WEIGHTS, 60);
  assert.equal(b.score, 60);
  assert.equal(b.cap, 'thin-evidence');
  const lower = weightedFit(dims({ requirements: { grade: 'unknown', quote: null }, role: { grade: 'weak', quote: 'x' } }), FACTS, DEFAULT_FIT_WEIGHTS, 95);
  assert.equal(lower.cap, null, 'a lower sum stands');
});

test('preferences read the location verdict and the pay against the floor', () => {
  const at = (over: Partial<FitFacts>) => weightedFit(dims(), { ...FACTS, ...over }, DEFAULT_FIT_WEIGHTS, 80).dimensions.find((d) => d.dimension === 'preferences')!;
  assert.equal(at({}).credit, 1);
  assert.equal(at({ locationMatch: false }).credit, 0);
  assert.equal(at({ salaryUsd: 90_000, minSalaryUsd: 100_000 }).credit, 0.5);
  assert.equal(at({ salaryUsd: 120_000, minSalaryUsd: 100_000 }).basis, 'salary');
  assert.equal(at({ salaryUsd: 90_000, minSalaryUsd: 0 }).credit, 1, 'no floor, pay says nothing');
});

test('freshness: a warm channel is full, an undated posting has none, an old one little', () => {
  const at = (over: Partial<FitFacts>) => weightedFit(dims(), { ...FACTS, ...over }, DEFAULT_FIT_WEIGHTS, 80).dimensions.find((d) => d.dimension === 'freshness')!;
  assert.equal(at({ postedAt: daysAgo(10) }).credit, 0.8);
  assert.equal(at({ postedAt: daysAgo(20) }).credit, 0.5);
  assert.equal(at({ postedAt: daysAgo(90) }).credit, 0.2);
  assert.equal(at({ dated: false }).credit, null);
  assert.deepEqual([at({ postedAt: daysAgo(90), warm: true }).credit, at({ warm: true }).basis], [1, 'warm']);
});

test('a stored breakdown reads back; anything else is null', () => {
  const b = weightedFit(dims(), FACTS, DEFAULT_FIT_WEIGHTS, 80);
  assert.deepEqual(readBreakdown(JSON.parse(JSON.stringify(b))), b);
  assert.equal(readBreakdown(null), null);
  assert.equal(readBreakdown({ score: 3 }), null);
});

// Failure injection (backlog 31): a broken stored value, a hostile reply or an
// empty posting must fall back to a safe reading, never throw or raise a score.
test('broken stored weights all read as the default', () => {
  const broken: unknown[] = [
    null,
    'not weights',
    [30, 20, 15, 15, 10, 10],
    { ...DEFAULT_FIT_WEIGHTS, role: 21 },
    { ...DEFAULT_FIT_WEIGHTS, role: -20, skills: 35 },
    { ...DEFAULT_FIT_WEIGHTS, requirements: 0, role: 50 },
    { ...DEFAULT_FIT_WEIGHTS, domain: undefined },
    { ...DEFAULT_FIT_WEIGHTS, freshness: Number.NaN },
    { ...DEFAULT_FIT_WEIGHTS, role: 20.5 },
  ];
  for (const stored of broken) assert.deepEqual(readFitWeights(stored), DEFAULT_FIT_WEIGHTS, JSON.stringify(stored));
});

test('a reply that is not the dimensions object is refused or reads as unknown, never throws', () => {
  for (const reply of [null, 'text', 42, [], { requirements: 'strong' }, { requirements: { grade: 7, quote: { a: 1 } } }]) {
    const parsed = ModelDimensionsSchema.safeParse(reply);
    if (!parsed.success) continue;
    for (const d of Object.values(parsed.data)) assert.equal(d.grade, 'unknown');
  }
});

test('an oversized quote is cut, and a regex-looking quote is matched as plain text', () => {
  const long = ModelDimensionsSchema.parse({ requirements: { grade: 'strong', quote: 'x'.repeat(5000) } });
  assert.equal(long.requirements.quote!.length, 240);
  const odd = anchorDimensions(
    dims({ role: { grade: 'strong', quote: '(.*)+$[\\]^{}|' } }),
    'Senior engineer (.*)+$[\\]^{}| role',
  );
  assert.equal(odd.role.grade, 'strong', 'a regex-looking quote is matched as text');
});

test('an empty posting leaves every model grade unknown; the score holds at the model number', () => {
  const anchored = anchorDimensions(dims({ requirements: { grade: 'strong', quote: 'Node.js' } }), '');
  assert.equal(anchored.requirements.grade, 'unknown');
  const b = weightedFit(anchored, FACTS, DEFAULT_FIT_WEIGHTS, 70);
  assert.equal(b.cap, 'thin-evidence');
  assert.equal(b.score, 70);
});

test('a non-finite model number never becomes the score', () => {
  const b = weightedFit(dims(), FACTS, DEFAULT_FIT_WEIGHTS, Number.NaN);
  assert.ok(Number.isFinite(b.score), `score ${b.score}`);
});
