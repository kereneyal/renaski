import { classifyOccupation, confidentMatches, type Classification } from './classify';
import { readRequirements, type EmploymentType, type PostingRequirements } from './requirements';
import { occupationById, TAXONOMY, type Taxonomy } from './taxonomy';
import { findPhrase, foldOccupationText, tokens } from './text';

/*
 * Universal search over postings of any profession. Pure, no AI.
 *
 * A filter turns a posting away only on what the posting itself says. A
 * seeker with no degree is never turned away from a posting that does not
 * ask for one; a seeker with no experience is shown postings that say they
 * take none, and postings in occupations that commonly do when the posting
 * says nothing (marked `inferred`, so the page can say "experience not
 * stated"). A requirement the posting names and the seeker lacks is a
 * reason, never a silent drop. No criterion reads age, gender, origin,
 * family or health.
 */

export interface PostingInput {
  id: string;
  title: string;
  department?: string | null;
  description?: string | null;
}

export interface AnalysedPosting {
  posting: PostingInput;
  classification: Classification;
  requirements: PostingRequirements;
}

export interface SeekerQuery {
  /** Family ids (healthcare, logistics …); any of them. */
  families?: readonly string[];
  /** Occupation ids; any of them. Wins over families when both are given. */
  occupations?: readonly string[];
  /** Free words, matched in the title the way a title synonym is. */
  text?: string;
  employmentTypes?: readonly EmploymentType[];
  /** The seeker has no previous experience for this kind of work. */
  noExperience?: boolean;
  /** The seeker has no academic degree. */
  noDegree?: boolean;
  /** Licence ids the seeker holds. When given, a posting naming another required licence is turned away. */
  licensesHeld?: readonly string[];
  /** The seeker will not work night shifts. */
  noNightShifts?: boolean;
}

export type Reason =
  | 'occupation'
  | 'family'
  | 'text'
  | 'employment-type'
  | 'no-experience-stated'
  | 'no-experience-inferred'
  | 'degree-not-asked';

export type Refusal =
  | 'other-occupation'
  | 'unclassified'
  | 'text'
  | 'employment-type'
  | 'experience-required'
  | 'degree-required'
  | 'license-missing'
  | 'night-shifts';

export interface SearchVerdict {
  id: string;
  included: boolean;
  reasons: Reason[];
  refusals: Refusal[];
}

export function analysePosting(posting: PostingInput, taxonomy: Taxonomy = TAXONOMY): AnalysedPosting {
  return {
    posting,
    classification: classifyOccupation(posting, taxonomy),
    requirements: readRequirements(posting.title, posting.description),
  };
}

function textMatches(title: string, text: string): boolean {
  const wanted = tokens(foldOccupationText(text));
  if (wanted.length === 0) return true;
  return findPhrase(tokens(foldOccupationText(title)), wanted).length > 0;
}

export function judgePosting(a: AnalysedPosting, q: SeekerQuery): SearchVerdict {
  const reasons: Reason[] = [];
  const refusals: Refusal[] = [];
  const matches = confidentMatches(a.classification);

  if (q.occupations && q.occupations.length > 0) {
    if (matches.some((m) => q.occupations!.includes(m.occupationId))) reasons.push('occupation');
    else refusals.push(matches.length === 0 ? 'unclassified' : 'other-occupation');
  } else if (q.families && q.families.length > 0) {
    if (matches.some((m) => q.families!.includes(m.familyId))) reasons.push('family');
    else refusals.push(matches.length === 0 ? 'unclassified' : 'other-occupation');
  }

  if (q.text && q.text.trim().length > 0) {
    if (textMatches(a.posting.title, q.text)) reasons.push('text');
    else refusals.push('text');
  }

  if (q.employmentTypes && q.employmentTypes.length > 0) {
    if (a.requirements.employmentTypes.some((t) => q.employmentTypes!.includes(t))) reasons.push('employment-type');
    else refusals.push('employment-type');
  }

  if (q.noExperience) {
    if (a.requirements.experience === 'none-required') reasons.push('no-experience-stated');
    else if (a.requirements.experience === 'required') refusals.push('experience-required');
    else if (matches.some((m) => occupationById(m.occupationId)?.entryLevel)) reasons.push('no-experience-inferred');
    else refusals.push('experience-required');
  }

  if (q.noDegree) {
    if (a.requirements.degree === 'required') refusals.push('degree-required');
    else reasons.push('degree-not-asked');
  }

  if (q.licensesHeld) {
    const held = new Set(q.licensesHeld);
    if (a.requirements.licenses.some((l) => !held.has(l))) refusals.push('license-missing');
  }

  if (q.noNightShifts && a.requirements.shifts?.night) refusals.push('night-shifts');

  return { id: a.posting.id, included: refusals.length === 0, reasons, refusals };
}

/** The postings a query keeps, in the order given. */
export function searchPostings(postings: readonly AnalysedPosting[], q: SeekerQuery): AnalysedPosting[] {
  return postings.filter((p) => judgePosting(p, q).included);
}
