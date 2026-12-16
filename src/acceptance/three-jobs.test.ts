import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Profile } from '../generated/prisma/client';
import { parseClassifications } from '../classifier';
import type { ClaimRecord } from '../claims/model';
import { DEFAULT_FIT_WEIGHTS } from '../fit/weighted';
import { buildVerdicts } from '../jobs/verdict-merge';
import type { StoredPlace } from '../jobs/location-merge';
import { parseMatchResponse } from '../resume/prompts';
import { tailoring } from '../tailoring/model';
import { assembleDraft, type UsableItem } from '../tailoring/draft';

/*
 * Backlog 17's three-job acceptance rehearsal, made safe for CI. These are
 * deliberately synthetic composites: no employer identity, candidate name,
 * live posting, model call, database, or subjective score is kept here.
 * The value of the test is the composition of production seams that otherwise
 * have only isolated unit coverage.
 */

const NOW = new Date('2026-10-26T12:00:00Z');

function profile(): Profile {
  return {
    id: 1,
    name: 'Product search',
    minFitScore: 60,
    minSalaryUsd: 0,
    stackRequired: ['Payments', 'AI'],
    stackNiceToHave: ['Reconciliation'],
    roleTypes: ['Product Manager'],
    countries: ['IL'],
    regions: [],
    workplace: ['ONSITE', 'HYBRID'],
    residence: 'IL',
    priorityRules: [],
    notificationTargetId: null,
  } as unknown as Profile;
}

function claim(id: number, text: string, skills: string[], over: Partial<ClaimRecord> = {}): ClaimRecord {
  return {
    id,
    type: 'achievement',
    canonicalText: text,
    employer: null,
    role: null,
    project: null,
    startDate: null,
    endDate: null,
    metrics: [],
    skills,
    evidence: [],
    approvedVariants: [],
    sensitivity: 'normal',
    externalUseAllowed: true,
    verificationStatus: 'verified',
    origin: 'user',
    confidence: null,
    version: 1,
    ...over,
  };
}

const CLAIMS = [
  claim(11, 'Led payment ledger and reconciliation products', ['Payments', 'Reconciliation']),
  claim(12, 'Built internal AI-assisted workflows', ['AI']),
];

interface Scenario {
  name: string;
  title: string;
  description: string;
  place: StoredPlace;
  reply: Record<string, unknown>;
  expectedDismissal: null | 'location-mismatch' | 'low-fit';
}

const scenarios: Scenario[] = [
  {
    name: 'clear fit, same-country office',
    title: 'Staff Product Manager',
    description: 'Lead Payments and AI products. Own reconciliation workflows for a fintech platform.',
    place: { workplace: 'ONSITE', countries: ['IL'], regions: [], source: 'parsed' },
    reply: {
      fit_score: 86,
      location_match: false,
      tech_match: ['Payments', 'AI', 'Reconciliation'],
      red_flags: [],
      summary: 'Strong product and domain fit.',
      dimensions: {
        requirements: { grade: 'strong', quote: 'Payments and AI products' },
        role: { grade: 'strong', quote: 'Staff Product Manager' },
        skills: { grade: 'strong', quote: 'reconciliation workflows' },
        domain: { grade: 'strong', quote: 'fintech platform' },
      },
    },
    expectedDismissal: null,
  },
  {
    name: 'borderline fit with an authorization restriction',
    title: 'Senior Product Manager',
    description: 'Build Payments tools from our Tel Aviv office. Applicants must already hold unrestricted work authorization.',
    place: { workplace: 'ONSITE', countries: ['IL'], regions: [], source: 'parsed' },
    reply: {
      fit_score: 63,
      location_match: false,
      tech_match: ['Payments'],
      red_flags: ['work-permit-required'],
      summary: 'Some relevant experience, but authorization is unresolved.',
      dimensions: {
        requirements: { grade: 'partial', quote: 'Payments tools' },
        role: { grade: 'partial', quote: 'Senior Product Manager' },
        skills: { grade: 'weak', quote: 'Payments tools' },
        // Intentionally invented: anchoring must remove its credit.
        domain: { grade: 'strong', quote: 'global banking network' },
      },
    },
    // Score threshold is checked first, while the location assertion below
    // separately proves the authorization rejection was not overridden.
    expectedDismissal: 'low-fit',
  },
  {
    name: 'clear non-fit',
    title: 'Clinical Research Director',
    description: 'Lead clinical trials and regulatory submissions for a laboratory network.',
    place: { workplace: 'HYBRID', countries: ['IL'], regions: [], source: 'parsed' },
    reply: {
      fit_score: 24,
      location_match: true,
      tech_match: [],
      red_flags: ['domain-mismatch'],
      summary: 'The required profession and domain are absent.',
      dimensions: {
        requirements: { grade: 'none', quote: null },
        role: { grade: 'none', quote: null },
        skills: { grade: 'none', quote: null },
        domain: { grade: 'none', quote: null },
      },
    },
    expectedDismissal: 'low-fit',
  },
];

function classifierJson(s: Scenario): string {
  return JSON.stringify({
    salary_min: null,
    salary_max: null,
    salary_currency: null,
    salary_period: null,
    location: { ...s.place, note: null },
    scores: [{ profile_id: 1, ...s.reply }],
  });
}

describe('three anonymized job acceptance rehearsal', () => {
  test('keeps score evidence, claim links, and location decisions coherent across three archetypes', () => {
    const search = profile();
    const scores: number[] = [];

    for (const scenario of scenarios) {
      const parsed = parseClassifications(classifierJson(scenario), [search]);
      assert.ok(parsed, scenario.name);
      const { verdicts } = buildVerdicts(
        parsed.results,
        [search],
        { title: scenario.title, description: scenario.description, location: 'Tel Aviv, Israel' },
        scenario.place,
        { weights: DEFAULT_FIT_WEIGHTS, postedAt: NOW, dated: true, warm: false, now: NOW, claims: [CLAIMS[0]!] },
      );
      const verdict = verdicts[0]!;
      scores.push(verdict.classification.fit_score);
      assert.equal(verdict.dismissReason, scenario.expectedDismissal, scenario.name);
      assert.ok(verdict.classification.fit_score >= 0 && verdict.classification.fit_score <= 100, scenario.name);

      for (const dimension of verdict.classification.breakdown!.dimensions) {
        if (dimension.basis === 'quote') {
          assert.ok(`${scenario.title}\n${scenario.description}`.toLowerCase().includes(dimension.quote!.toLowerCase()), `${scenario.name}: ${dimension.dimension}`);
        }
      }
    }

    assert.ok(scores[0]! > scores[1]! && scores[1]! > scores[2]!, `unexpected ordering: ${scores.join(' > ')}`);

    const clear = parseClassifications(classifierJson(scenarios[0]!), [search])!;
    const clearVerdict = buildVerdicts(clear.results, [search], { title: scenarios[0]!.title, description: scenarios[0]!.description, location: 'Tel Aviv, Israel' }, scenarios[0]!.place, {
      weights: DEFAULT_FIT_WEIGHTS, postedAt: NOW, dated: true, warm: false, now: NOW, claims: [CLAIMS[0]!],
    }).verdicts[0]!;
    assert.equal(clearVerdict.classification.location_match, true, 'same-country on-site should be opened');
    const requirements = clearVerdict.classification.breakdown!.dimensions.find((d) => d.dimension === 'requirements')!;
    assert.deepEqual(requirements.claimIds, [11]);
    assert.deepEqual(requirements.unbacked, ['AI']);

    const restricted = parseClassifications(classifierJson(scenarios[1]!), [search])!;
    const restrictedVerdict = buildVerdicts(restricted.results, [search], { title: scenarios[1]!.title, description: scenarios[1]!.description, location: 'Tel Aviv, Israel' }, scenarios[1]!.place, {
      weights: DEFAULT_FIT_WEIGHTS, postedAt: NOW, dated: true, warm: false, now: NOW, claims: [CLAIMS[0]!],
    }).verdicts[0]!;
    assert.equal(restrictedVerdict.classification.location_match, false, 'authorization restriction must not be opened');
    const invented = restrictedVerdict.classification.breakdown!.dimensions.find((d) => d.dimension === 'domain')!;
    assert.equal(invented.grade, 'unknown');
    assert.equal(invented.credit, null);
    const restrictedRequirements = restrictedVerdict.classification.breakdown!.dimensions.find((d) => d.dimension === 'requirements')!;
    assert.deepEqual(restrictedRequirements.claimIds, [11]);
    assert.deepEqual(restrictedRequirements.unbacked, []);
  });

  test('builds a tailoring draft only from reviewed, achieved evidence', () => {
    const match = parseMatchResponse(JSON.stringify({
      summary: 'Synthetic comparison',
      alignment: { title: 'strong', summary: 'partial', recent_role: 'strong' },
      keywords: [
        { term: 'Payments', priority: 1, requirement: 'must', primary: true, status: 'present', aliases: [], where: 'experience', note: null },
        { term: 'AI', priority: 1, requirement: 'must', primary: true, status: 'add', aliases: [], where: null, note: null },
        { term: 'Reconciliation', priority: 2, requirement: 'preferred', primary: false, status: 'add', aliases: [], where: null, note: null },
        { term: 'Risk', priority: 2, requirement: 'preferred', primary: false, status: 'add', aliases: [], where: null, note: null },
      ],
    }));
    assert.equal(match.ok, true);
    if (!match.ok) return;

    const view = tailoring(match.data.keywords, 'Staff Product Manager', [
      ...CLAIMS,
      claim(13, 'Worked on private risk models', ['Risk'], { sensitivity: 'confidential' }),
    ]);
    assert.equal(view.gaps.find((g) => g.term === 'AI')?.state, 'backed');
    assert.equal(view.gaps.find((g) => g.term === 'Reconciliation')?.state, 'backed');
    assert.equal(view.gaps.find((g) => g.term === 'Risk')?.state, 'private');

    const items: UsableItem[] = [
      { id: 21, kind: 'achievement', text: 'Built AI-assisted product workflows', evidenceLevel: 'user_confirmed', employer: null, role: null, startDate: null, endDate: null, context: null, skills: ['AI'], status: 'confirmed' },
      { id: 22, kind: 'achievement', text: 'Target: improve reconciliation by 40%', evidenceLevel: 'target_kpi', employer: null, role: null, startDate: null, endDate: null, context: null, skills: ['Reconciliation'], status: 'confirmed' },
      { id: 23, kind: 'achievement', text: 'Proposed a risk strategy', evidenceLevel: 'strategy_proposal', employer: null, role: null, startDate: null, endDate: null, context: null, skills: ['Risk'], status: 'confirmed' },
      { id: 24, kind: 'achievement', text: 'Draft reconciliation fact', evidenceLevel: 'verified', employer: null, role: null, startDate: null, endDate: null, context: null, skills: ['Reconciliation'], status: 'draft' },
    ];
    const draft = assembleDraft({
      selections: items.map((item) => ({ itemId: item.id, text: item.text })),
      skillTerms: ['AI', 'Reconciliation', 'Risk'],
      gapTerms: view.gaps.map((gap) => gap.term),
      items,
    });
    assert.deepEqual(draft.lines.map((line) => line.text), ['AI', 'Built AI-assisted product workflows']);
    assert.deepEqual(draft.lines.flatMap((line) => line.sources), [
      { itemId: 21, evidenceLevel: 'user_confirmed' },
      { itemId: 21, evidenceLevel: 'user_confirmed' },
    ]);
    assert.deepEqual(draft.dropped.map((item) => [item.itemId, item.reason]), [
      [22, 'not_usable'],
      [23, 'not_usable'],
      [24, 'not_usable'],
    ]);
  });
});
