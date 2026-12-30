import { analysePosting } from './search';
import { TAXONOMY } from './taxonomy';
import type { Confidence } from './classify';

/*
 * What a Discovery listing stores of its occupation and requirements
 * (ADR 1083): the columns `discover_listing` carries, computed from the
 * listing's own title, department, text and the source's employment type.
 * Pure. Written at every insert and update of a listing, and by the
 * backfill for rows read under an older taxonomy version.
 */

export interface OccupationColumns {
  occupationIds: string[];
  occupationFamilies: string[];
  /** The strongest reading's confidence; `unknown` when nothing was found. */
  occupationConfidence: Confidence | 'unknown';
  taxonomyVersion: number;
  experienceRequirement: string;
  degreeRequirement: string;
  employmentTypes: string[];
  requiredLicenses: string[];
  requiredLanguages: string[];
}

export interface ListingText {
  title: string;
  department: string | null;
  descriptionText: string;
  /** The source's own employment type ("Full-time", "Part time"), when it gave one. */
  employmentType: string | null;
}

export function occupationColumns(l: ListingText): OccupationColumns {
  const description = [l.employmentType ?? '', l.descriptionText].filter((s) => s.length > 0).join('\n');
  const a = analysePosting({ id: '', title: l.title, department: l.department, description });
  const matches = a.classification.matches;
  return {
    occupationIds: [...new Set(matches.map((m) => m.occupationId))],
    occupationFamilies: [...new Set(matches.map((m) => m.familyId))],
    occupationConfidence: matches[0]?.confidence ?? 'unknown',
    taxonomyVersion: TAXONOMY.version,
    experienceRequirement: a.requirements.experience,
    degreeRequirement: a.requirements.degree,
    employmentTypes: a.requirements.employmentTypes,
    requiredLicenses: a.requirements.licenses,
    requiredLanguages: a.requirements.languages,
  };
}

/** Occupations commonly open with no experience: what "no experience" admits when a posting is silent. */
export const ENTRY_LEVEL_OCCUPATIONS: readonly string[] = TAXONOMY.occupations.filter((o) => o.entryLevel).map((o) => o.id);
