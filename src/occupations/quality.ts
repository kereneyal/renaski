import type { Classification } from './classify';
import type { AnalysedPosting } from './search';
import { foldOccupationText } from './text';

/*
 * Data quality of one posting, as flags a page can show beside it, so a
 * reader can tell what is known from what is not. Pure. A flag never
 * changes the posting and never fills a gap: a missing employer stays
 * missing, and the flag says so.
 */

export type QualityFlag =
  | 'missing-employer'
  | 'missing-location'
  | 'missing-description'
  | 'unverified-availability'
  | 'missing-apply-url'
  | 'invalid-apply-url'
  | 'low-classification-confidence'
  | 'unclassified'
  | 'suspected-duplicate'
  | 'multi-vacancy';

export interface QualityInput {
  employer: string | null | undefined;
  location: string | null | undefined;
  applyUrl: string | null | undefined;
  /** When the posting was last confirmed open by its own source; null = never. */
  lastVerifiedAt: Date | null;
  /** Set by the deduplication pass, never guessed here. */
  suspectedDuplicate?: boolean;
}

/** Under this many characters a description is a teaser, not a posting. */
const MIN_DESCRIPTION = 80;
/** A posting confirmed open longer ago than this reads as unverified. */
const VERIFIED_WITHIN_MS = 7 * 24 * 60 * 60 * 1000;
const PLACEHOLDER = /^(?:n\/?a|none|unknown|לא\s+צוין|-+)$/iu;
const MULTI_VACANCY = /\b\d+\s+(?:positions|openings|vacancies|roles)\b|\bvarious\s+(?:positions|roles)\b|מגוון\s+(?:משרות|תפקידים)|\d+\s+משרות|דרושים\s+לחברה/iu;

function blank(v: string | null | undefined): boolean {
  return !v || v.trim().length === 0 || PLACEHOLDER.test(v.trim());
}

/** A title that names two different jobs, or text that advertises many, is an advertisement, not one vacancy. */
function isMultiVacancy(title: string, description: string | null | undefined, c: Classification): boolean {
  const inTitle = c.matches.filter((m) => m.field === 'title');
  if (new Set(inTitle.map((m) => m.occupationId)).size >= 2) return true;
  return MULTI_VACANCY.test(foldOccupationText(title)) || MULTI_VACANCY.test(`${title}\n${description ?? ''}`);
}

export function qualityFlags(a: AnalysedPosting, q: QualityInput, now: Date): QualityFlag[] {
  const flags: QualityFlag[] = [];
  if (blank(q.employer)) flags.push('missing-employer');
  if (blank(q.location)) flags.push('missing-location');
  if ((a.posting.description ?? '').trim().length < MIN_DESCRIPTION) flags.push('missing-description');
  if (!q.lastVerifiedAt || now.getTime() - q.lastVerifiedAt.getTime() > VERIFIED_WITHIN_MS) {
    flags.push('unverified-availability');
  }
  if (blank(q.applyUrl)) flags.push('missing-apply-url');
  else if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(q.applyUrl!.trim())) flags.push('invalid-apply-url');
  if (a.classification.status === 'unknown') flags.push('unclassified');
  else if (a.classification.matches.every((m) => m.confidence === 'low')) flags.push('low-classification-confidence');
  if (q.suspectedDuplicate) flags.push('suspected-duplicate');
  if (isMultiVacancy(a.posting.title, a.posting.description, a.classification)) flags.push('multi-vacancy');
  return flags;
}
