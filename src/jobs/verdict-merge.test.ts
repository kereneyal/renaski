import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../generated/prisma/client';
import {
  buildVerdicts,
  decideDismissReason,
  mergeVerdicts,
  openThroughGroup,
  onsiteAtResidence,
  type ProfileVerdict,
} from './verdict-merge';
import type { StoredPlace } from './location-merge';
import type { ClaudeClassification } from '../types';
import { DEFAULT_FIT_WEIGHTS } from '../fit/weighted';

const classification = (fit: number, over: Partial<ClaudeClassification> = {}): ClaudeClassification => ({
  fit_score: fit,
  location_match: true,
  salary_min: null,
  salary_max: null,
  tech_match: [],
  red_flags: [],
  summary: `fit ${fit}`,
  ...over,
});

const verdict = (
  profileId: number,
  profileName: string,
  fit: number,
  dismissReason: ProfileVerdict['dismissReason'] = null,
  over: Partial<ProfileVerdict> = {},
): ProfileVerdict => ({
  profileId,
  profileName,
  classification: classification(fit),
  dismissReason,
  priorityRulesApplied: [],
  notificationTargetId: null,
  ...over,
});

test('the winner is the search that wanted it, not the one that scored it highest', () => {
  // 88 is the top score, but that search dismissed on a country lock; the
  // row is kept by the 71, so the 71 must be the one speaking for it.
  const merged = mergeVerdicts([
    verdict(1, 'Backend', 88, 'location-mismatch'),
    verdict(2, 'QA', 71),
  ]);
  assert.equal(merged?.winner.profileId, 2);
  assert.equal(merged?.kept, true);
});

test('among searches that want it, the highest score wins', () => {
  const merged = mergeVerdicts([
    verdict(1, 'Backend', 74),
    verdict(2, 'QA', 91),
    verdict(3, 'Platform', 12, 'low-fit'),
  ]);
  assert.equal(merged?.winner.profileId, 2);
  assert.equal(merged?.kept, true);
});

test('when every search rejects it, the best rejection speaks for the row', () => {
  const merged = mergeVerdicts([
    verdict(1, 'Backend', 44, 'low-fit'),
    verdict(2, 'QA', 66, 'location-mismatch'),
  ]);
  assert.equal(merged?.kept, false);
  assert.equal(merged?.winner.profileId, 2);
});

test('the score line names every search, best first', () => {
  const merged = mergeVerdicts([
    verdict(2, 'QA', 41),
    verdict(1, 'Backend', 87),
    verdict(3, 'Platform', 63),
  ]);
  assert.equal(merged?.scoreLine, 'Backend 87 · Platform 63 · QA 41');
});

test('ties break on profile id, so a re-classify is stable', () => {
  const a = mergeVerdicts([verdict(5, 'Later', 80), verdict(2, 'Earlier', 80)]);
  const b = mergeVerdicts([verdict(2, 'Earlier', 80), verdict(5, 'Later', 80)]);
  assert.equal(a?.winner.profileId, 2);
  assert.equal(b?.winner.profileId, 2);
  assert.equal(a?.scoreLine, b?.scoreLine);
});

test('the winner carries the routing for the alert', () => {
  const merged = mergeVerdicts([
    verdict(1, 'Backend', 55, null, { notificationTargetId: 10 }),
    verdict(2, 'QA', 90, null, { notificationTargetId: 20 }),
  ]);
  assert.equal(merged?.winner.notificationTargetId, 20);
});

test('no verdicts means no merge — never a fabricated zero', () => {
  assert.equal(mergeVerdicts([]), null);
});

/* -------------------------------------------------------------------- */

const profile = (id: number, over: Partial<Profile> = {}): Profile =>
  ({
    id,
    name: `search ${id}`,
    minFitScore: 70,
    minSalaryUsd: 0,
    priorityRules: [],
    notificationTargetId: null,
    countries: ['US'],
    regions: [],
    workplace: ['REMOTE'],
    residence: null,
    ...over,
  }) as unknown as Profile;

const JOB = { title: 'Senior Backend Engineer', description: 'We use Laravel.', location: 'Remote, US' };
const PLACE: StoredPlace = { workplace: 'REMOTE', countries: ['US'], regions: [], source: 'parsed' };

test('each search is judged against its OWN threshold', () => {
  const results = new Map([
    [1, classification(75)],
    [2, classification(75)],
  ]);
  const { verdicts } = buildVerdicts(results, [profile(1, { minFitScore: 70 }), profile(2, { minFitScore: 80 })], JOB, PLACE);
  assert.equal(verdicts.find((v) => v.profileId === 1)?.dismissReason, null);
  assert.equal(verdicts.find((v) => v.profileId === 2)?.dismissReason, 'low-fit');
});

test('a search with no verdict in the reply is skipped, not defaulted to zero', () => {
  const { verdicts } = buildVerdicts(new Map([[1, classification(80)]]), [profile(1), profile(2)], JOB, PLACE);
  assert.deepEqual(
    verdicts.map((v) => v.profileId),
    [1],
  );
});

test("one search's priority rule lifts only its own score", () => {
  const rules = [{ label: 'PHP remote-US floor', techsAny: ['laravel'], regionsAny: ['US'], minFitFloor: 90 }];
  const results = new Map([
    [1, classification(40, { location_match: false })],
    [2, classification(40, { location_match: false })],
  ]);
  const { verdicts, boosted } = buildVerdicts(results, [profile(1, { priorityRules: rules }), profile(2)], JOB, PLACE);
  assert.equal(boosted, 1);
  assert.equal(verdicts.find((v) => v.profileId === 1)?.classification.fit_score, 90);
  assert.equal(verdicts.find((v) => v.profileId === 2)?.classification.fit_score, 40);
  // The floor forces location_match too, so only search 1 keeps the posting;
  // search 2 is still on the raw 40 and fails its own threshold first.
  assert.equal(verdicts.find((v) => v.profileId === 1)?.dismissReason, null);
  assert.equal(verdicts.find((v) => v.profileId === 2)?.dismissReason, 'low-fit');
});

test('a remote posting open to a group that holds the search\'s country is not dismissed on place (#530)', () => {
  const plDe = profile(1, { minFitScore: 70, countries: ['PL', 'DE'], regions: [], workplace: ['REMOTE', 'HYBRID'], residence: null });
  const europe: StoredPlace = { workplace: 'REMOTE', countries: [], regions: ['EUROPE'], source: 'structured' };
  // Lemon.io on 2026-10-18: 92, then dismissed as a location mismatch.
  const { verdicts } = buildVerdicts(new Map([[1, classification(92, { location_match: false })]]), [plDe], JOB, europe);
  assert.equal(verdicts[0]?.classification.location_match, true);
  assert.equal(verdicts[0]?.dismissReason, null);
  // A union of places proves it as well: "Europe, USA, Canada, APAC".
  assert.equal(openThroughGroup({ ...europe, countries: ['US', 'CA'], regions: ['EUROPE', 'APAC'] }, plDe), true);
  assert.equal(openThroughGroup({ ...europe, regions: ['EMEA', 'LATAM'] }, plDe), true);
  // A group the search lists, or one that holds all of it.
  assert.equal(openThroughGroup(europe, { ...plDe, countries: [], regions: ['EU'] }), true);
});

test('the place overrules the model only where the columns settle it', () => {
  const plDe = profile(1, { countries: ['PL', 'DE'], regions: [], workplace: ['REMOTE'], residence: null });
  const europe: StoredPlace = { workplace: 'REMOTE', countries: [], regions: ['EUROPE'], source: 'parsed' };
  assert.equal(openThroughGroup({ ...europe, regions: ['LATAM'] }, plDe), false);
  assert.equal(openThroughGroup({ ...europe, regions: ['WORLDWIDE'] }, plDe), false);
  assert.equal(openThroughGroup({ ...europe, regions: [], countries: ['PL'] }, plDe), false);
  // The model read a narrower place in the description ("Europe — Spain or Portugal only").
  assert.equal(openThroughGroup({ ...europe, countries: ['ES', 'PT'], source: 'ai' }, plDe), false);
  // An office somewhere in Europe is not an office in Poland.
  assert.equal(openThroughGroup({ ...europe, workplace: 'HYBRID' }, { ...plDe, workplace: ['REMOTE', 'HYBRID'] }), false);
  assert.equal(openThroughGroup(europe, { ...plDe, workplace: ['HYBRID'] }), false);
  // Anywhere: a search with no places.
  assert.equal(openThroughGroup(europe, { ...plDe, countries: [] }), false);
  // Where the candidate lives: inside the search's places and the group, or the model decides.
  assert.equal(openThroughGroup(europe, { ...plDe, residence: 'PL' }), true);
  assert.equal(openThroughGroup(europe, { ...plDe, residence: 'UA' }), false);
  assert.equal(openThroughGroup({ ...europe, regions: ['NORTH_AMERICA'] }, { ...plDe, countries: ['PL', 'US'], residence: 'PL' }), false);
});

test('an on-site posting in the country the candidate lives in is not dismissed on place (Israel/on-site)', () => {
  // ExampleInsure Staff PM on 2026-10-26: on-site in Tel Aviv, residence Israel,
  // on-site accepted — the model still called it a wrong-country lock and
  // dismissed it. The office is where the candidate lives; the code overrules.
  const il = profile(1, { minFitScore: 70, countries: ['IL'], regions: [], workplace: ['ONSITE', 'HYBRID'], residence: 'IL' });
  const telAviv: StoredPlace = { workplace: 'ONSITE', countries: ['IL'], regions: [], source: 'parsed' };
  const { verdicts } = buildVerdicts(new Map([[1, classification(88, { location_match: false })]]), [il], JOB, telAviv);
  assert.equal(verdicts[0]?.classification.location_match, true);
  assert.equal(verdicts[0]?.dismissReason, null);
});

test('onsiteAtResidence overrules only where the columns settle it', () => {
  const il = profile(1, { countries: ['IL'], regions: [], workplace: ['ONSITE', 'HYBRID'], residence: 'IL' });
  const telAviv: StoredPlace = { workplace: 'ONSITE', countries: ['IL'], regions: [], source: 'parsed' };
  const unrestricted = classification(88, { location_match: false });
  // On-site and hybrid in the residence country, for a search that accepts it.
  assert.equal(onsiteAtResidence(telAviv, il, unrestricted), true);
  assert.equal(onsiteAtResidence({ ...telAviv, workplace: 'HYBRID' }, il, unrestricted), true);
  // A search that lists no arrangement accepts any.
  assert.equal(onsiteAtResidence(telAviv, { ...il, workplace: [] }, unrestricted), true);
  // No residence set: the model decides, as before.
  assert.equal(onsiteAtResidence(telAviv, { ...il, residence: null }, unrestricted), false);
  // Remote is openThroughGroup's case, never this one.
  assert.equal(onsiteAtResidence({ ...telAviv, workplace: 'REMOTE' }, il, unrestricted), false);
  // The office is in another country than the one the candidate lives in.
  assert.equal(onsiteAtResidence({ ...telAviv, countries: ['US'] }, il, unrestricted), false);
  // Only a named country — a region or silence could hide a narrower lock.
  const emea: StoredPlace = { workplace: 'ONSITE', countries: [], regions: ['EMEA'], source: 'parsed' };
  assert.equal(onsiteAtResidence(emea, il, unrestricted), false);
  // The search does not accept on-site.
  assert.equal(onsiteAtResidence(telAviv, { ...il, workplace: ['REMOTE'] }, unrestricted), false);
  // The search does not hunt where the candidate lives.
  assert.equal(onsiteAtResidence(telAviv, { ...il, countries: ['US'] }, unrestricted), false);
});

test('on-site residence does not overrule work authorization, sponsorship, or residency restrictions', () => {
  const il = profile(1, { countries: ['IL'], regions: [], workplace: ['ONSITE', 'HYBRID'], residence: 'IL' });
  const telAviv: StoredPlace = { workplace: 'ONSITE', countries: ['IL'], regions: [], source: 'parsed' };

  for (const redFlag of ['work-permit-required', 'no-visa-sponsorship', 'residency-required']) {
    const restricted = classification(88, { location_match: false, red_flags: [redFlag] });
    assert.equal(onsiteAtResidence(telAviv, il, restricted), false, redFlag);

    const { verdicts } = buildVerdicts(new Map([[1, restricted]]), [il], JOB, telAviv);
    assert.equal(verdicts[0]?.classification.location_match, false, redFlag);
    assert.equal(verdicts[0]?.dismissReason, 'location-mismatch', redFlag);
  }
});

test('dismiss reasons keep their order of precedence', () => {
  const p = profile(1, { minFitScore: 70, minSalaryUsd: 100_000 });
  assert.equal(decideDismissReason(classification(50), p), 'low-fit');
  assert.equal(decideDismissReason(classification(80, { location_match: false }), p), 'location-mismatch');
  assert.equal(decideDismissReason(classification(80, { salary_min: 60_000 }), p), 'low-salary');
  assert.equal(decideDismissReason(classification(80, { salary_min: 120_000 }), p), null);
});

const NOW = new Date('2026-10-22T12:00:00Z');
const FIT = { weights: DEFAULT_FIT_WEIGHTS, postedAt: NOW, dated: true, warm: false, now: NOW };
const graded = (fit: number, over: Partial<ClaudeClassification> = {}) =>
  classification(fit, {
    dimensions: {
      requirements: { grade: 'strong', quote: 'We use Laravel.' },
      role: { grade: 'partial', quote: 'Senior Backend Engineer' },
      skills: { grade: 'unknown', quote: null },
      domain: { grade: 'unknown', quote: null },
    },
    ...over,
  });

test('with the weights on, the code sums the score and keeps the model number beside it (ADR 1012)', () => {
  const p = profile(1, { stackRequired: ['laravel'] });
  const { verdicts } = buildVerdicts(new Map([[1, graded(55)]]), [p], JOB, PLACE, FIT);
  const c = verdicts[0]!.classification;
  // (30 + 20·0.6 + 15 + 10) / 75 → 89, over the model's 55 — must-haves are evidenced.
  assert.equal(c.fit_score, 89);
  assert.equal(c.model_fit, 55);
  assert.equal(c.breakdown?.weightsVersion, '30-20-15-15-10-10');
  assert.equal(verdicts[0]!.dismissReason, null);
  // Without the weights, or without dimensions, the model's number stands.
  assert.equal(buildVerdicts(new Map([[1, graded(55)]]), [p], JOB, PLACE).verdicts[0]!.classification.fit_score, 55);
  assert.equal(buildVerdicts(new Map([[1, classification(55)]]), [p], JOB, PLACE, FIT).verdicts[0]!.classification.fit_score, 55);
});

test('a quote the posting does not carry earns nothing; the stack cap and a priority floor still apply', () => {
  const invented = graded(60, {
    dimensions: {
      requirements: { grade: 'strong', quote: 'Ten years of Go' },
      role: { grade: 'strong', quote: 'Senior Backend Engineer' },
      skills: { grade: 'unknown', quote: null },
      domain: { grade: 'unknown', quote: null },
    },
  });
  const unproven = buildVerdicts(new Map([[1, invented]]), [profile(1, { stackRequired: ['laravel'] })], JOB, PLACE, FIT).verdicts[0]!;
  assert.equal(unproven.classification.fit_score, 60, 'held at the model number');
  assert.equal(unproven.classification.breakdown?.cap, 'thin-evidence');

  const roleBased = buildVerdicts(
    new Map([[1, graded(55, { red_flags: ['no-salary-listed', 'apply-url-not-an-application'] })]]),
    [profile(1, { stackRequired: [], roleTypes: ['product manager'] })],
    JOB,
    PLACE,
    FIT,
  ).verdicts[0]!;
  assert.equal(roleBased.classification.fit_score, 89, 'role-based searches need no required stack');
  assert.deepEqual(roleBased.classification.red_flags, ['no-salary-listed', 'apply-url-not-an-application']);

  const blank = buildVerdicts(
    new Map([[1, graded(55)]]),
    [profile(1, { stackRequired: [], roleTypes: [] })],
    JOB,
    PLACE,
    FIT,
  ).verdicts[0]!;
  assert.equal(blank.classification.fit_score, 50, 'a truly blank search is capped at 50 (#50)');

  const rules = [{ label: 'Laravel floor', techsAny: ['laravel'], minFitFloor: 95 }];
  const lifted = buildVerdicts(new Map([[1, graded(55, { tech_match: ['laravel'] })]]), [profile(1, { stackRequired: ['laravel'], priorityRules: rules })], JOB, PLACE, FIT).verdicts[0]!;
  assert.equal(lifted.classification.fit_score, 95);
});
