import type { Job, Profile } from '../generated/prisma/client';
import { countriesOf } from '../countries';
import { toUsdPerYear } from '../currency';
import { placesOverlap } from '../filter';
import { applyPriorityFloor, parsePriorityRules } from '../priority-rules';
import { capFitForMissingStack } from '../profile-guards';
import { anchorDimensions, weightedFit, type FitWeights } from '../fit/weighted';
import { withClaimLinks, type LinkableClaim } from '../fit/claim-links';
import type { ClaudeClassification } from '../types';
import type { ClassificationsByProfile } from '../classifier';
import type { StoredPlace } from './location-merge';

/*
 * ADR 0028: one posting, one verdict per active search. `Job` still carries a
 * single score, summary and flag list, because every list, badge, sort and
 * digest in the product reads them — so something has to decide which search
 * speaks for the row. That decision is here: pure, so it is unit-tested rather
 * than inferred from a persist path.
 */

export type DismissReason = 'low-fit' | 'location-mismatch' | 'low-salary';

/** What one search made of one posting. */
export interface ProfileVerdict {
  profileId: number;
  profileName: string;
  classification: ClaudeClassification;
  /** null when this search wants the posting. */
  dismissReason: DismissReason | null;
  priorityRulesApplied: string[];
  /** Where this search's alerts go; null = broadcast to all active targets. */
  notificationTargetId: number | null;
}

export interface MergedVerdict {
  /** The search whose numbers land on the Job row. */
  winner: ProfileVerdict;
  /** True when at least one search wants the posting. */
  kept: boolean;
  /** Every search, best first: "Backend 87 · QA 41". */
  scoreLine: string;
}

/**
 * The winner is the search that wanted the posting most — highest fit among
 * those that did NOT dismiss it. Ranking by raw fit instead would let a search
 * that scored 85 and then dismissed on a country lock put its summary on a row
 * another search is keeping, so the visible verdict would contradict the status.
 * When every search dismissed, the highest fit wins: the row is going to
 * DISMISSED either way, and the best of the rejections is the most useful thing
 * to show if someone opens it.
 *
 * Ties break on profile id, so a re-classify over the same scores is stable.
 */
export function mergeVerdicts(verdicts: ProfileVerdict[]): MergedVerdict | null {
  if (verdicts.length === 0) return null;

  const kept = verdicts.filter((v) => v.dismissReason === null);
  const winner = best(kept.length > 0 ? kept : verdicts);

  return {
    winner,
    kept: kept.length > 0,
    scoreLine: [...verdicts]
      .sort(byFitThenId)
      .map((v) => `${v.profileName} ${v.classification.fit_score}`)
      .join(' · '),
  };
}

function byFitThenId(a: ProfileVerdict, b: ProfileVerdict): number {
  return b.classification.fit_score - a.classification.fit_score || a.profileId - b.profileId;
}

function best(verdicts: ProfileVerdict[]): ProfileVerdict {
  return [...verdicts].sort(byFitThenId)[0]!;
}

/**
 * Turn one shared reply into a verdict per search: each search's own priority
 * rules lift its own score, and each search's own thresholds decide whether it
 * wants the posting. Pure, and the only place those two steps live — the fetch
 * tick, "Re-classify" and the per-job button all read from here, so a rule
 * change cannot apply in one path and not the others.
 *
 * Searches with no entry in the reply are skipped rather than defaulted: a
 * missing verdict is missing information, and inventing a zero would dismiss
 * a posting nobody judged.
 *
 * `place` is the posting's place as it will be stored, the model's reading
 * merged in (location-merge.ts).
 *
 * `fit` turns on the weighted score (ADR 1012): with it, a reply that graded
 * the dimensions is scored by the code; without it (or without dimensions)
 * the model's own number stands, as before.
 */
export function buildVerdicts(
  results: ClassificationsByProfile,
  profiles: Profile[],
  job: Pick<Job, 'title' | 'description' | 'location'>,
  place: StoredPlace,
  fit?: FitScoring,
): { verdicts: ProfileVerdict[]; boosted: number } {
  const verdicts: ProfileVerdict[] = [];
  let boosted = 0;
  for (const profile of profiles) {
    const raw = results.get(profile.id);
    if (!raw) continue;
    // The location verdict is settled before the sum reads it; a priority rule lifts the sum last.
    const opened =
      !raw.location_match && (openThroughGroup(place, profile) || onsiteAtResidence(place, profile, raw))
        ? { ...raw, location_match: true }
        : raw;
    const scored = fit ? withWeightedFit(opened, profile, job, fit) : opened;
    const priority = applyPriorityFloor(scored, parsePriorityRules(profile.priorityRules), job);
    if (priority.applied.length > 0) boosted++;
    const classification = priority.classification;
    verdicts.push({
      profileId: profile.id,
      profileName: profile.name,
      classification,
      dismissReason: decideDismissReason(classification, profile),
      priorityRulesApplied: priority.applied.map((r) => r.label),
      notificationTargetId: profile.notificationTargetId,
    });
  }
  return { verdicts, boosted };
}

/** What the weighted score needs besides the reply (ADR 1012). */
export interface FitScoring {
  weights: FitWeights;
  postedAt: Date;
  /** False when the source gave no date (`Job.postedAtKnown`). */
  dated: boolean;
  /** A watched company, or a posting the person brought (`rescore-status.ts:handPickedSource`). */
  warm: boolean;
  now: Date;
  /** The verified claims the breakdown links (ADR 1021); none read = no links. */
  claims?: readonly LinkableClaim[];
}

/**
 * The model's grades held to the posting's words and summed with the
 * approved weights; the model's own number moves to `model_fit`. The
 * blank-profile cap (issue #50) applies to the sum as it did to the model's number.
 */
function withWeightedFit(
  c: ClaudeClassification,
  profile: Pick<Profile, 'minSalaryUsd' | 'stackRequired' | 'stackNiceToHave' | 'roleTypes'>,
  job: Pick<Job, 'title' | 'description'>,
  fit: FitScoring,
): ClaudeClassification {
  if (!c.dimensions) return c;
  const breakdown = weightedFit(
    anchorDimensions(c.dimensions, `${job.title}\n${job.description}`),
    {
      locationMatch: c.location_match,
      salaryUsd: toUsdPerYear(c.salary_min, c.salary_currency, c.salary_period),
      minSalaryUsd: profile.minSalaryUsd,
      postedAt: fit.postedAt,
      dated: fit.dated,
      warm: fit.warm,
      now: fit.now,
    },
    fit.weights,
    c.fit_score,
  );
  const linked = fit.claims ? withClaimLinks(breakdown, profile, fit.claims) : breakdown;
  return capFitForMissingStack({ ...c, fit_score: breakdown.score, model_fit: c.fit_score, breakdown: linked }, profile);
}

/**
 * Whether a remote posting's own place proves it open to the search (#530):
 * a group it names holds a country the search hunts in (EUROPE holds PL), or
 * the whole of a group the search hunts in. The model wrote "remote EUROPE
 * excludes PL/DE" and dismissed a 92 for it, so the code overrules its
 * `location_match: false` here, as ADR 0045 does for presence.
 *
 * Only where the columns settle it: never WORLDWIDE (proves no country),
 * never a place the model itself changed (`source: 'ai'` — it read a narrower
 * one in the description), and when the search says where the candidate
 * lives, only for a group that holds that country inside the search's own
 * places — elsewhere, work rights are the model's call (ADR 0033).
 */
export function openThroughGroup(place: StoredPlace, profile: GroupProfile): boolean {
  return openingGroup(place, profile) !== null;
}

type GroupProfile = Pick<Profile, 'countries' | 'regions' | 'workplace' | 'residence'>;

/**
 * The group that opens a remote posting to the search, as `openThroughGroup`
 * decides it, and the search's places it holds — the residence alone when the
 * search names one. Read again on the job page from the stored place, so the
 * page can say why beside a summary that may say the opposite (#605).
 */
export function openingGroup(
  place: Pick<StoredPlace, 'workplace' | 'regions'> & { source: string | null },
  profile: GroupProfile,
): { group: string; places: string[] } | null {
  if (place.workplace !== 'REMOTE' || place.source === 'ai') return null;
  if (profile.workplace.length > 0 && !profile.workplace.includes('REMOTE')) return null;
  const residence = profile.residence ?? null;
  if (residence !== null && !placesOverlap({ countries: [residence], regions: [] }, profile)) return null;
  for (const group of place.regions) {
    if (group === 'WORLDWIDE') continue;
    const members = countriesOf(group);
    const places =
      residence !== null
        ? [residence].filter((c) => members.includes(c))
        : [
            ...profile.countries.filter((c) => members.includes(c)),
            ...profile.regions.filter((g) => g === group || countriesOf(g).every((c) => members.includes(c))),
          ];
    if (places.length > 0) return { group, places };
  }
  return null;
}

type ResidenceProfile = Pick<Profile, 'countries' | 'regions' | 'workplace' | 'residence'>;

const RESIDENCE_AUTHORIZATION_FLAGS = new Set(['work-permit-required', 'no-visa-sponsorship', 'residency-required']);

/**
 * Whether an on-site or hybrid posting stands in the very country the
 * candidate lives in, for a search that hunts there and accepts that
 * arrangement (ADR 0033 addendum). The model conflated "on-site" with a
 * country lock — a Tel Aviv role scored a 28 and flagged
 * `onsite-required-wrong-country` while residence was Israel and on-site was
 * accepted — so the code overrules its `location_match: false`, as
 * openThroughGroup does for the remote case (#530). Living in the country is
 * the strongest proof the place is open: the office is reachable, and no
 * permit or relocation is in question.
 *
 * Narrow on purpose. REMOTE is openThroughGroup's case, never this one. The
 * posting must NAME the residence country itself (a region or silence stays
 * the model's call — WORLDWIDE, "EMEA", an unstated place could hide a
 * narrower lock), the search must ACCEPT the arrangement, and it must list
 * the residence country among the places it hunts — a search that targets
 * only the US does not want a Tel Aviv office just because its owner lives
 * there. Work authorization past physical presence is still the model's
 * call: an explicit authorization, sponsorship, or residency red flag keeps
 * the model's rejection intact.
 */
export function onsiteAtResidence(
  place: Pick<StoredPlace, 'workplace' | 'countries'>,
  profile: ResidenceProfile,
  classification: Pick<ClaudeClassification, 'red_flags'>,
): boolean {
  const residence = profile.residence ?? null;
  if (residence === null) return false;
  if (classification.red_flags.some((flag) => RESIDENCE_AUTHORIZATION_FLAGS.has(flag))) return false;
  if (place.workplace !== 'ONSITE' && place.workplace !== 'HYBRID') return false;
  if (!place.countries.includes(residence)) return false;
  if (profile.workplace.length > 0 && !profile.workplace.includes(place.workplace)) return false;
  return placesOverlap({ countries: [residence], regions: [] }, profile);
}

/** Would THIS search drop the posting? Its own threshold, its own regions. */
export function decideDismissReason(
  c: Pick<ClaudeClassification, 'fit_score' | 'location_match' | 'salary_min' | 'salary_currency' | 'salary_period'>,
  profile: Pick<Profile, 'minFitScore' | 'minSalaryUsd'>,
): DismissReason | null {
  if (c.fit_score < profile.minFitScore) return 'low-fit';
  if (!c.location_match) return 'location-mismatch';
  // The posting may quote złoty a month; the target is USD a year. One
  // pure conversion decides, with the rate table src/currency.ts dates.
  const salaryUsd = toUsdPerYear(c.salary_min, c.salary_currency, c.salary_period);
  if (profile.minSalaryUsd > 0 && salaryUsd !== null && salaryUsd < profile.minSalaryUsd) {
    return 'low-salary';
  }
  return null;
}
