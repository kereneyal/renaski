import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  computeDiscoverFitFingerprint,
  DISCOVER_FIT_OCCUPATION_VERSION,
  DISCOVER_FIT_VERSION,
  DiscoverFitBreakdownSchema,
  evaluateDiscoverFit,
  type FitListingInput,
  type FitProfileInput,
} from './fit';
import {
  cleanLicenses,
  cleanOccupationIds,
  isOccupationProfile,
  PROFILE_LICENSES,
  profileAcceptsTitle,
  titlesForOccupations,
} from './occupation-fit';
import { SYNTHETIC_POSTINGS } from '../occupations/fixtures/synthetic-postings';

/* SYNTHETIC profiles and listings, written for these tests; none is a real vacancy. */

function seeker(overrides: Partial<FitProfileInput> = {}): FitProfileInput {
  return {
    id: 7,
    countries: ['IL'],
    regions: [],
    cities: [],
    workplace: [],
    includedTitles: [],
    excludedTerms: [],
    seniority: [],
    careerSourceId: null,
    occupationIds: [],
    experienceYears: null,
    hasDegree: null,
    licenses: [],
    ...overrides,
  };
}

function listing(title: string, descriptionText: string, overrides: Partial<FitListingInput> = {}): FitListingInput {
  return {
    id: 1,
    title,
    normalizedTitle: title.toLowerCase(),
    seniority: null,
    primaryLocation: 'Israel',
    countries: ['IL'],
    regions: [],
    city: null,
    workplace: 'ONSITE',
    locationConfidence: 'high',
    department: null,
    descriptionText,
    contentHash: `h-${title}`,
    ...overrides,
  };
}

const RN = listing(
  'דרוש/ה אח/ות מוסמך/ת למחלקה פנימית',
  'רישיון משרד הבריאות - חובה. עבודה במשמרות כולל משמרות לילה וסופ"ש. משרה מלאה. מחלקה פנימית בבית חולים גדול במרכז.',
);
const CASHIER = listing(
  'קופאי/ת לסניף רשת',
  'משרה חלקית או מלאה, משמרות בוקר וערב. ללא ניסיון, אנחנו מכשירים. מתאים לסטודנטים ולמי שמחפש עבודה ראשונה.',
);
const TRUCK = listing(
  'נהג/ת משאית C לחלוקה באזור המרכז',
  'רישיון נהיגה C חובה. ניסיון של שנתיים לפחות - 2 שנות ניסיון. משרה מלאה, יציאה מוקדמת מהמרלו"ג באזור המרכז.',
);
const TEACHER = listing(
  'Elementary School Teacher, Grade 2',
  "Teaching license required. Bachelor's degree required. Full-time position at a public elementary school, starting September.",
);
const ADMIN_SILENT = listing(
  'Administrative Assistant',
  'Support a small office team with scheduling, filing and phone calls. Full-time, central location, friendly team.',
);
const VP = listing(
  'VP Product',
  'Lead a product organization of 18 product managers across fintech payments, SaaS platform, and AI roadmap. Own executive stakeholders and P&L.',
);

function fit(profile: FitProfileInput, l: FitListingInput) {
  return evaluateDiscoverFit({ profile, listing: l, careerItems: [], claims: [] });
}

describe('Discover fit by occupation (ADR 1083)', () => {
  it('a nurse with no Career Master and no AI gets a real score, not "insufficient evidence"', () => {
    const r = fit(seeker({ occupationIds: ['registered-nurse'], licenses: ['nursing-license'] }), RN);
    assert.equal(r.breakdown.version, DISCOVER_FIT_OCCUPATION_VERSION);
    assert.equal(r.breakdown.model, 'occupation');
    assert.notEqual(r.band, 'insufficient_evidence');
    assert.ok(r.breakdown.positiveReasons.includes('reason.occupation_match'));
    assert.ok(r.breakdown.positiveReasons.includes('reason.license_held'));
    assert.equal(r.breakdown.components.titleRole.score, 25);
    assert.ok(['strong', 'good'].includes(r.band), r.band);
    assert.ok(DiscoverFitBreakdownSchema.safeParse(r.breakdown).success);
  });

  it('a first-job cashier: "no experience" in the listing is a reason, and no degree is asked of anyone', () => {
    const r = fit(seeker({ occupationIds: ['cashier'], experienceYears: 0, hasDegree: false }), CASHIER);
    assert.ok(r.breakdown.positiveReasons.includes('reason.no_experience_needed'));
    assert.ok(!r.breakdown.gapReasons.some((g) => g.startsWith('gap.degree') || g.startsWith('gap.experience')));
    assert.equal(r.band, 'strong');
  });

  it('a licence: held, not listed (a gap), or another one listed (a hard constraint)', () => {
    const held = fit(seeker({ occupationIds: ['truck-driver'], experienceYears: 5, licenses: ['driving-license-c'] }), TRUCK);
    assert.ok(held.breakdown.positiveReasons.includes('reason.license_held'));
    assert.deepEqual(held.breakdown.hardConstraintCodes, []);

    const unlisted = fit(seeker({ occupationIds: ['truck-driver'], experienceYears: 5 }), TRUCK);
    assert.ok(unlisted.breakdown.gapReasons.includes('gap.license_unlisted'));
    assert.deepEqual(unlisted.breakdown.hardConstraintCodes, []);

    const other = fit(seeker({ occupationIds: ['truck-driver'], experienceYears: 5, licenses: ['driving-license-b'] }), TRUCK);
    assert.ok(other.breakdown.hardConstraintCodes.includes('constraint.license_missing'));
    assert.ok(other.score < held.score);
  });

  it('experience: asked and met, asked and short, asked and not stated, not mentioned', () => {
    const occ = { occupationIds: ['truck-driver'], licenses: ['driving-license-c'] };
    const met = fit(seeker({ ...occ, experienceYears: 2 }), TRUCK);
    const short = fit(seeker({ ...occ, experienceYears: 1 }), TRUCK);
    const unstated = fit(seeker({ ...occ, experienceYears: null }), TRUCK);
    assert.ok(met.breakdown.positiveReasons.includes('reason.experience_meets'));
    assert.ok(short.breakdown.gapReasons.includes('gap.experience_short'));
    assert.ok(unstated.breakdown.unknownReasons.includes('unknown.experience_unstated'));
    assert.ok(!unstated.breakdown.gapReasons.includes('gap.experience_short'));
    assert.ok(met.score > unstated.score && unstated.score > short.score);

    const silent = fit(seeker({ occupationIds: ['administrative-assistant'], experienceYears: 0 }), ADMIN_SILENT);
    assert.ok(silent.breakdown.unknownReasons.includes('unknown.experience_unspecified'));
    assert.ok(!silent.breakdown.gapReasons.some((g) => g.startsWith('gap.experience')));
  });

  it('degree: required and held, required and not held, required and not stated, never asked', () => {
    const occ = { occupationIds: ['elementary-teacher'], licenses: ['teaching-license'] };
    const held = fit(seeker({ ...occ, hasDegree: true }), TEACHER);
    const none = fit(seeker({ ...occ, hasDegree: false }), TEACHER);
    const unstated = fit(seeker({ ...occ, hasDegree: null }), TEACHER);
    assert.ok(held.breakdown.positiveReasons.includes('reason.degree_meets'));
    assert.ok(none.breakdown.gapReasons.includes('gap.degree_required'));
    assert.ok(unstated.breakdown.unknownReasons.includes('unknown.degree_unstated'));
    assert.ok(held.score > unstated.score && unstated.score > none.score);

    // The listing never mentions a degree: having none costs nothing.
    const silentNo = fit(seeker({ occupationIds: ['administrative-assistant'], hasDegree: false }), ADMIN_SILENT);
    const silentYes = fit(seeker({ occupationIds: ['administrative-assistant'], hasDegree: true }), ADMIN_SILENT);
    assert.equal(silentNo.score, silentYes.score);
    assert.ok(silentNo.breakdown.unknownReasons.includes('unknown.degree_unspecified'));
  });

  it('another occupation is a gap; an unread one is unknown, not a mismatch', () => {
    const other = fit(seeker({ occupationIds: ['cashier'] }), RN);
    assert.ok(other.breakdown.gapReasons.includes('gap.occupation_mismatch'));
    assert.equal(other.band, 'weak');
    const vague = fit(seeker({ occupationIds: ['cashier'] }), listing('דרושים עובדים', 'פרטים בטלפון.'));
    assert.ok(vague.breakdown.unknownReasons.includes('unknown.occupation_unclassified'));
    assert.equal(vague.band, 'insufficient_evidence');
  });

  it('a VP Product picked as an occupation is scored by the same rules', () => {
    const r = fit(seeker({ occupationIds: ['vp-product'], experienceYears: 12, hasDegree: true }), VP);
    assert.ok(r.breakdown.positiveReasons.includes('reason.occupation_match'));
    assert.notEqual(r.band, 'insufficient_evidence');
  });
});

describe('Profiles that name no occupation keep what they had', () => {
  const legacy: FitProfileInput = {
    id: 1,
    countries: ['IL'],
    regions: [],
    cities: [],
    workplace: [],
    includedTitles: ['VP Product'],
    excludedTerms: [],
    seniority: [],
    careerSourceId: 10,
  };

  it('same version, no model mark, and the same fingerprint with or without the new empty fields', () => {
    const before = evaluateDiscoverFit({ profile: legacy, listing: VP, careerItems: [], claims: [] });
    const after = evaluateDiscoverFit({
      profile: { ...legacy, occupationIds: [], experienceYears: null, hasDegree: null, licenses: [] },
      listing: VP,
      careerItems: [],
      claims: [],
    });
    assert.equal(before.breakdown.version, DISCOVER_FIT_VERSION);
    assert.equal(before.breakdown.model, undefined);
    assert.deepEqual(after, before);
    assert.equal(
      computeDiscoverFitFingerprint({ version: DISCOVER_FIT_VERSION, profile: legacy, listing: VP, careerItems: [], claims: [] }),
      before.fingerprint,
    );
  });

  it('an occupation id the taxonomy does not know leaves the profile title-based', () => {
    assert.equal(isOccupationProfile({ occupationIds: ['no-such-job'] }), false);
    const r = evaluateDiscoverFit({ profile: { ...legacy, occupationIds: ['no-such-job'] }, listing: VP, careerItems: [], claims: [] });
    assert.equal(r.breakdown.version, DISCOVER_FIT_VERSION);
  });
});

describe('Which listings a run takes for an occupation profile', () => {
  it('a Hebrew gendered title the typed list cannot spell is taken by its occupation', () => {
    const p = { includedTitles: ['Cashier'], excludedTerms: [], occupationIds: ['cashier'] };
    assert.equal(profileAcceptsTitle('קופאית לסופר שכונתי', p), true);
    assert.equal(profileAcceptsTitle('Cashier', p), true);
    assert.equal(profileAcceptsTitle('Registered Nurse', p), false);
  });

  it('an excluded term still turns a listing away', () => {
    const p = { includedTitles: ['Cashier'], excludedTerms: ['אחראי'], occupationIds: ['cashier'] };
    assert.equal(profileAcceptsTitle('אחראי קופאים', p), false);
  });

  it('a profile with no occupation is the title gate alone', () => {
    const p = { includedTitles: ['VP Product'], excludedTerms: [] };
    assert.equal(profileAcceptsTitle('VP Product', p), true);
    assert.equal(profileAcceptsTitle('קופאית', p), false);
  });

  it('the starting titles come from the taxonomy, once each', () => {
    const titles = titlesForOccupations(['registered-nurse', 'registered-nurse', 'no-such-job']);
    assert.ok(titles.includes('Registered Nurse'));
    assert.equal(new Set(titles.map((s) => s.toLowerCase())).size, titles.length);
  });

  it('only known occupation and licence ids are stored', () => {
    assert.deepEqual(cleanOccupationIds(['cashier', 'nope', 'registered-nurse', 'cashier']), ['registered-nurse', 'cashier']);
    assert.deepEqual(cleanLicenses(['forklift-license', 'pilot']), ['forklift-license']);
  });

  it('every licence a profile may hold is one the requirements reader finds', () => {
    const source = readFileSync(path.join(__dirname, '..', 'occupations', 'requirements.ts'), 'utf8');
    for (const l of PROFILE_LICENSES) assert.ok(source.includes(`['${l}',`), l);
  });
});

describe('The fourteen acceptance seekers, scored with no Career Master and no AI', () => {
  // [seeker, occupation, synthetic posting]; every posting is from src/occupations/fixtures.
  const CASES: [string, string, string][] = [
    ['VP Product', 'vp-product', 's-vp-product'],
    ['registered nurse', 'registered-nurse', 's-rn-he'],
    ['truck driver', 'truck-driver', 's-truck-he'],
    ['cashier', 'cashier', 's-cashier-he'],
    ['elementary teacher', 'elementary-teacher', 's-teacher-he'],
    ['accountant', 'accountant', 's-accountant'],
    ['electrical technician', 'electrical-technician', 's-elec-tech'],
    ['warehouse worker', 'warehouse-worker', 's-warehouse-he'],
    ['part-time student', 'customer-service-rep', 's-csr-he'],
    ['first job', 'waiter', 's-waiter'],
    ['career changer', 'production-worker', 's-production'],
    ['administrative assistant', 'administrative-assistant', 's-admin-en'],
    ['public sector', 'social-worker', 's-social-worker'],
    ['hospitality', 'hotel-receptionist', 's-hotel'],
  ];

  for (const [who, occupationId, postingId] of CASES) {
    it(`${who}: the listing is read as their occupation and gets a score`, () => {
      const p = SYNTHETIC_POSTINGS.find((x) => x.id === postingId)!;
      const r = fit(seeker({ occupationIds: [occupationId] }), listing(p.title, p.description ?? ''));
      assert.ok(r.breakdown.positiveReasons.includes('reason.occupation_match'), `${who}: ${r.breakdown.unknownReasons.join(',')}`);
      assert.notEqual(r.band, 'insufficient_evidence');
      // The seeker said nothing about a degree or experience: neither is held against them.
      assert.ok(!r.breakdown.gapReasons.some((g) => g === 'gap.degree_required' || g === 'gap.experience_short'), who);
    });
  }
});
