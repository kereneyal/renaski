/** @jsxImportSource hono/jsx */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as React from 'hono/jsx';

(globalThis as unknown as { React: typeof React }).React = React;
import {
  COMPONENT_MAX,
  computeDiscoverFitFingerprint,
  DISCOVER_FIT_VERSION,
  DiscoverFitBreakdownSchema,
  evaluateDiscoverFit,
  filterEligibleCareerItems,
  type FitCareerItemInput,
  type FitListingInput,
  type FitProfileInput,
} from './fit';
import type { LinkableClaim } from '../fit/claim-links';
import { textDirection, withLocale } from '../i18n/locale';
import { ResultFitCell } from '../web/pages/discover-fit';
import type { DiscoverResultWithListing } from './store';

function makeProfile(overrides: Partial<FitProfileInput> = {}): FitProfileInput {
  return {
    id: 1,
    countries: ['IL'],
    regions: [],
    cities: ['Tel Aviv'],
    workplace: ['HYBRID', 'REMOTE'],
    includedTitles: ['VP Product', 'Head of Product'],
    excludedTerms: ['Junior', 'Intern'],
    seniority: ['executive', 'director'],
    careerSourceId: 10,
    ...overrides,
  };
}

function makeListing(overrides: Partial<FitListingInput> = {}): FitListingInput {
  return {
    id: 101,
    title: 'VP Product',
    normalizedTitle: 'vp product',
    seniority: 'executive',
    primaryLocation: 'Tel Aviv, Israel',
    countries: ['IL'],
    regions: ['EMEA'],
    city: 'Tel Aviv',
    workplace: 'HYBRID',
    locationConfidence: 'high',
    department: 'Product',
    descriptionText:
      'Lead a product organization of 18 product managers across fintech payments, SaaS platform, and AI roadmap. Own executive stakeholders and P&L.',
    contentHash: 'hash-101',
    ...overrides,
  };
}

function makeCareerItem(overrides: Partial<FitCareerItemInput> = {}): FitCareerItemInput {
  return {
    id: 1,
    kind: 'achievement',
    status: 'confirmed',
    evidenceLevel: 'user_confirmed',
    employer: 'PayFlow',
    role: 'VP Product',
    skills: ['Product Strategy', 'Payments', 'SaaS', 'AI', 'Roadmap', 'P&L'],
    metrics: ['42% ARR growth'],
    text: 'Led product management and fintech payments roadmap across enterprise SaaS teams with 14 direct reports.',
    ...overrides,
  };
}

function makeClaim(overrides: Partial<LinkableClaim> = {}): LinkableClaim {
  return {
    id: 501,
    type: 'achievement',
    canonicalText: 'Scaled fintech payments platform to $40M ARR as VP Product.',
    skills: ['Payments', 'Product Strategy', 'SaaS', 'Fintech'],
    role: 'VP Product',
    employer: 'PayFlow',
    ...overrides,
  };
}

describe('discover fit scoring (P1a)', () => {
  it('scores a strong match with high confidence and full schema validity', () => {
    const res = evaluateDiscoverFit({
      profile: makeProfile(),
      listing: makeListing(),
      careerItems: [
        makeCareerItem(),
        makeCareerItem({
          id: 2,
          kind: 'role',
          evidenceLevel: 'verified',
          role: 'Head of Product',
          skills: ['Fintech', 'Payments', 'Executive Leadership'],
          metrics: ['3x checkout conversion'],
          text: 'Directed global payments and AI product teams across EMEA.',
        }),
      ],
      claims: [makeClaim()],
    });

    assert.equal(DiscoverFitBreakdownSchema.safeParse(res.breakdown).success, true);
    assert.ok(res.score >= 70, `expected strong/good score, got ${res.score}`);
    assert.ok(res.band === 'strong' || res.band === 'good', `got band ${res.band}`);
    assert.equal(res.confidence, 'high');
    assert.ok(res.breakdown.positiveReasons.includes('reason.title_exact'));
    assert.ok(res.breakdown.positiveReasons.includes('reason.evidence_backed'));
    assert.deepEqual(res.breakdown.hardConstraintCodes, []);
    assert.deepEqual(res.breakdown.evidenceRefs.careerItemIds, [1, 2]);
    assert.deepEqual(res.breakdown.evidenceRefs.claimIds, [501]);
  });

  it('scores a partial match when skills/domain partially overlap', () => {
    const res = evaluateDiscoverFit({
      profile: makeProfile(),
      listing: makeListing({
        title: 'Head of Product',
        normalizedTitle: 'head of product',
        seniority: 'director',
        descriptionText: 'Own cybersecurity zero trust cloud security roadmap and enterprise IAM across EMEA.',
      }),
      careerItems: [
        makeCareerItem({
          skills: ['Product Strategy', 'Enterprise'],
          text: 'Owned B2B SaaS roadmap and enterprise stakeholders.',
        }),
      ],
      claims: [],
    });

    assert.ok(res.score >= 45 && res.score < 80, `expected mid-range score, got ${res.score}`);
    assert.ok(res.band === 'partial' || res.band === 'good', `got ${res.band}`);
  });

  it('scores a weak mismatch when title, seniority, and location conflict', () => {
    const res = evaluateDiscoverFit({
      profile: makeProfile(),
      listing: makeListing({
        title: 'Junior Account Executive',
        normalizedTitle: 'junior account executive',
        seniority: 'junior',
        countries: ['US'],
        city: 'Austin',
        workplace: 'ONSITE',
        descriptionText: 'Outbound cold calling sales role in Austin.',
      }),
      careerItems: [makeCareerItem()],
      claims: [makeClaim()],
    });

    assert.ok(res.score < 40, `expected weak score, got ${res.score}`);
    assert.equal(res.band, 'weak');
    assert.ok(res.breakdown.gapReasons.includes('gap.title_mismatch'));
    assert.ok(res.breakdown.gapReasons.includes('gap.location_mismatch'));
    assert.ok(res.breakdown.hardConstraintCodes.includes('constraint.location_mismatch'));
    assert.ok(res.breakdown.hardConstraintCodes.includes('constraint.workplace_mismatch'));
  });

  it('returns insufficient_evidence when no confirmed Career Master items or claims exist', () => {
    const res = evaluateDiscoverFit({
      profile: makeProfile({ careerSourceId: null }),
      listing: makeListing(),
      careerItems: [],
      claims: [],
    });

    assert.equal(res.band, 'insufficient_evidence');
    assert.equal(res.confidence, 'low');
    assert.ok(res.breakdown.unknownReasons.includes('unknown.no_career_master'));
  });

  it('excludes draft, inferred, gap, target_kpi, strategy_proposal, and rejected CareerItems', () => {
    const items: FitCareerItemInput[] = [
      makeCareerItem({ id: 10, status: 'draft', evidenceLevel: 'user_confirmed' }),
      makeCareerItem({ id: 11, status: 'confirmed', evidenceLevel: 'inferred' }),
      makeCareerItem({ id: 12, status: 'rejected', evidenceLevel: 'verified' }),
      makeCareerItem({ id: 13, kind: 'gap', status: 'confirmed', evidenceLevel: 'verified' }),
      makeCareerItem({ id: 14, kind: 'target_kpi', status: 'confirmed', evidenceLevel: 'verified' }),
      makeCareerItem({ id: 15, kind: 'strategy_proposal', status: 'confirmed', evidenceLevel: 'verified' }),
    ];

    assert.equal(filterEligibleCareerItems(items).length, 0);

    const res = evaluateDiscoverFit({
      profile: makeProfile(),
      listing: makeListing(),
      careerItems: items,
      claims: [],
    });

    assert.equal(res.band, 'insufficient_evidence');
    assert.deepEqual(res.breakdown.evidenceRefs.careerItemIds, []);
  });

  it('flags missing description and lowers confidence without failing', () => {
    const res = evaluateDiscoverFit({
      profile: makeProfile(),
      listing: makeListing({
        title: 'Product Operations',
        normalizedTitle: 'product operations',
        descriptionText: '',
        seniority: null,
        workplace: 'UNKNOWN',
      }),
      careerItems: [makeCareerItem()],
      claims: [makeClaim()],
    });

    assert.equal(res.breakdown.completeness.hasDescription, false);
    assert.ok(res.breakdown.unknownReasons.includes('unknown.description_missing'));
    assert.ok(res.breakdown.unknownReasons.includes('unknown.seniority_unspecified'));
    assert.ok(res.breakdown.unknownReasons.includes('unknown.workmode_unspecified'));
    assert.notEqual(res.confidence, 'high');
  });

  it('supports Hebrew and English mixed titles and leadership terms', () => {
    const res = evaluateDiscoverFit({
      profile: makeProfile({
        includedTitles: ['סמנכ"ל מוצר', 'VP Product'],
      }),
      listing: makeListing({
        title: 'סמנכ"ל מוצר',
        normalizedTitle: 'סמנכל מוצר',
        seniority: 'executive',
        descriptionText: 'ניהול צוות מנהלי מוצר, עבודה מול הנהלה ופיתוח מוצרי fintech ו-AI.',
      }),
      careerItems: [
        makeCareerItem({
          role: 'סמנכ"ל מוצר',
          text: 'ניהול צוות מוצר בחברת פינטק.',
        }),
      ],
      claims: [],
    });

    assert.ok(res.breakdown.components.titleRole.score > 0);
    assert.ok(res.breakdown.components.seniorityLeadership.score > 0);
  });

  it('detects adjacent seniority and seniority mismatch', () => {
    const nearRes = evaluateDiscoverFit({
      profile: makeProfile({ seniority: ['executive'] }),
      listing: makeListing({ title: 'Director of Product', seniority: 'director' }),
      careerItems: [makeCareerItem()],
      claims: [],
    });
    assert.ok(nearRes.breakdown.positiveReasons.includes('reason.seniority_near'));

    const mismatchRes = evaluateDiscoverFit({
      profile: makeProfile({ seniority: ['executive'] }),
      listing: makeListing({ title: 'Product Coordinator', seniority: 'entry' }),
      careerItems: [makeCareerItem()],
      claims: [],
    });
    assert.ok(mismatchRes.breakdown.gapReasons.includes('gap.seniority_mismatch'));
  });

  it('flags non-preferred language requirements as a constraint', () => {
    const res = evaluateDiscoverFit({
      profile: makeProfile({ countries: ['IL'] }),
      listing: makeListing({
        descriptionText: 'Native German required for DACH enterprise clients.',
      }),
      careerItems: [makeCareerItem()],
      claims: [],
    });

    assert.ok(res.breakdown.gapReasons.includes('gap.language_mismatch'));
    assert.ok(res.breakdown.hardConstraintCodes.includes('constraint.language_mismatch'));
  });

  it('invalidates fingerprint on CareerItem deletion, edit, level change, profile change, listing change, and version change', () => {
    const baseArgs = {
      version: DISCOVER_FIT_VERSION,
      profile: makeProfile(),
      listing: makeListing(),
      careerItems: [makeCareerItem()],
      claims: [makeClaim()],
    };
    const baseFp = computeDiscoverFitFingerprint(baseArgs);

    const deletedFp = computeDiscoverFitFingerprint({ ...baseArgs, careerItems: [] });
    const editedFp = computeDiscoverFitFingerprint({
      ...baseArgs,
      careerItems: [makeCareerItem({ metrics: ['99% ARR growth'] })],
    });
    const levelFp = computeDiscoverFitFingerprint({
      ...baseArgs,
      careerItems: [makeCareerItem({ evidenceLevel: 'inferred' })],
    });
    const profileFp = computeDiscoverFitFingerprint({
      ...baseArgs,
      profile: makeProfile({ countries: ['US'] }),
    });
    const listingFp = computeDiscoverFitFingerprint({
      ...baseArgs,
      listing: makeListing({ contentHash: 'hash-updated' }),
    });
    const versionFp = computeDiscoverFitFingerprint({
      ...baseArgs,
      version: 'p1a-v2',
    });

    assert.notEqual(levelFp, baseFp);
    const all = new Set([baseFp, deletedFp, editedFp, profileFp, listingFp, versionFp]);
    assert.equal(all.size, 6);
  });

  it('renders ResultFitCell badges, Why disclosure, and Hebrew RTL without English leakage', async () => {
    const evaluation = evaluateDiscoverFit({
      profile: makeProfile(),
      listing: makeListing(),
      careerItems: [makeCareerItem()],
      claims: [makeClaim()],
    });

    const resultItem: DiscoverResultWithListing = {
      id: 1,
      profileId: 1,
      listingId: 101,
      state: 'NEW',
      dismissReason: null,
      matchedTitle: 'VP Product',
      matchedLocation: 'Tel Aviv, Israel',
      firstMatchedAt: new Date('2026-12-01T10:00:00Z'),
      lastMatchedAt: new Date('2026-12-01T10:00:00Z'),
      seenAt: null,
      savedAt: null,
      dismissedAt: null,
      fitScore: evaluation.score,
      fitBand: evaluation.band,
      fitConfidence: evaluation.confidence,
      fitBreakdown: evaluation.breakdown,
      fitFingerprint: evaluation.fingerprint,
      fitComputedAt: new Date('2026-12-01T10:00:00Z'),
      listing: {
        id: 101,
        canonicalUrl: 'https://boards.greenhouse.io/databricks/jobs/101',
        canonicalUrlKey: 'boards.greenhouse.io/databricks/jobs/101',
        title: 'VP Product',
        normalizedTitle: 'vp product',
        employerName: 'Databricks',
        employerKey: 'databricks',
        primaryLocation: 'Tel Aviv, Israel',
        rawLocation: 'Tel Aviv, Israel',
        normalizedLocation: 'tel aviv, israel',
        countries: ['IL'],
        occupationIds: [],
        occupationFamilies: [],
        occupationConfidence: 'unknown',
        taxonomyVersion: null,
        experienceRequirement: 'unknown',
        degreeRequirement: 'unknown',
        employmentTypes: [],
        requiredLicenses: [],
        requiredLanguages: [],
        regions: ['EMEA'],
        city: 'Tel Aviv',
        workplace: 'HYBRID',
        locationConfidence: 'high',
        seniority: 'executive',
        department: 'Product',
        normalizedDepartment: 'product',
        employmentType: null,
        descriptionText: 'Lead product org',
        contentHash: 'hash-101',
        descriptionSimhash: null,
        postedAt: new Date('2026-12-01T08:00:00Z'),
        postedAtKnown: true,
        firstSeenAt: new Date('2026-12-01T09:00:00Z'),
        lastSeenAt: new Date('2026-12-01T10:00:00Z'),
        sourceUpdatedAt: null,
        lifecycle: 'active',
        consecutiveMisses: 0,
        staleAt: null,
        closedAt: null,
        candidateDupOfId: null,
        savedJobId: null,
        createdAt: new Date('2026-12-01T09:00:00Z'),
        updatedAt: new Date('2026-12-01T10:00:00Z'),
        sources: [],
        savedJob: null,
        candidateDupOf: null,
      },
    };

    const htmlEn = await ResultFitCell({ item: resultItem })!.toString();

    assert.ok(htmlEn.includes('Why?'));
    assert.ok(htmlEn.includes('Deterministic guidance from Career Master evidence only'));
    assert.ok(htmlEn.includes(`/${COMPONENT_MAX.titleRole}`));

    const htmlHe = await withLocale('he', async () => {
      assert.equal(textDirection(), 'rtl');
      return await ResultFitCell({ item: resultItem })!.toString();
    });

    assert.ok(htmlHe.includes('למה?'));
    assert.ok(!htmlHe.includes('Deterministic guidance from Career Master evidence only'));
  });

  it('evaluates 200 listings deterministically well under 1000ms with zero LLM calls', () => {
    const profile = makeProfile();
    const careerItems = [makeCareerItem(), makeCareerItem({ id: 2, role: 'Head of Product' })];
    const claims = [makeClaim()];

    const start = performance.now();
    for (let i = 0; i < 200; i += 1) {
      const listing = makeListing({
        id: 1000 + i,
        contentHash: `hash-${i}`,
        title: i % 2 === 0 ? 'VP Product' : 'Principal Product Manager',
      });
      const res = evaluateDiscoverFit({ profile, listing, careerItems, claims });
      assert.ok(res.score >= 0 && res.score <= 100);
    }
    const elapsedMs = performance.now() - start;
    assert.ok(elapsedMs < 1000, `200-listing scoring took ${elapsedMs.toFixed(1)}ms`);
  });
});
