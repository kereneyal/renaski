import type { Prisma } from '../generated/prisma/client';
import { ENTRY_LEVEL_OCCUPATIONS } from '../occupations/listing';
import { TAXONOMY } from '../occupations/taxonomy';

/*
 * The occupation filters of /discover (ADR 1083), read from the query and
 * turned into a `discover_listing` where. Pure.
 *
 * Each filter turns a listing away only on what the listing says: "no
 * degree" hides a listing that requires one and nothing else, "no
 * experience" keeps listings that say they take none and, when a listing
 * is silent, those in occupations that commonly do. A family filter reads
 * only `high` and `medium` readings: a guess from the description never
 * decides it.
 */

const EMPLOYMENT = ['full-time', 'part-time', 'temporary', 'freelance'] as const;
export type EmploymentFilter = (typeof EMPLOYMENT)[number];

export interface OccupationFilter {
  family: string;
  employment: EmploymentFilter | '';
  noExperience: boolean;
  noDegree: boolean;
}

export const NO_OCCUPATION_FILTER: OccupationFilter = { family: '', employment: '', noExperience: false, noDegree: false };

const FAMILY_IDS = new Set(TAXONOMY.families.map((f) => f.id));

/** Unknown values are dropped, never passed to the database. */
export function readOccupationFilter(get: (name: string) => string | undefined): OccupationFilter {
  const family = (get('family') ?? '').trim();
  const employment = (get('employment') ?? '').trim();
  return {
    family: FAMILY_IDS.has(family) ? family : '',
    employment: (EMPLOYMENT as readonly string[]).includes(employment) ? (employment as EmploymentFilter) : '',
    noExperience: get('noExperience') === '1',
    noDegree: get('noDegree') === '1',
  };
}

export function occupationFilterActive(f: OccupationFilter): boolean {
  return f.family !== '' || f.employment !== '' || f.noExperience || f.noDegree;
}

export function occupationWhere(f: OccupationFilter): Prisma.DiscoverListingWhereInput[] {
  const and: Prisma.DiscoverListingWhereInput[] = [];
  if (f.family) {
    and.push({ occupationFamilies: { has: f.family }, occupationConfidence: { in: ['high', 'medium'] } });
  }
  if (f.employment) and.push({ employmentTypes: { has: f.employment } });
  if (f.noExperience) {
    and.push({
      OR: [
        { experienceRequirement: 'none-required' },
        { experienceRequirement: 'unknown', occupationIds: { hasSome: [...ENTRY_LEVEL_OCCUPATIONS] } },
      ],
    });
  }
  if (f.noDegree) and.push({ degreeRequirement: { not: 'required' } });
  return and;
}

/** The query parameters a link carries for these filters. */
export function occupationParams(f: OccupationFilter, params: URLSearchParams): void {
  if (f.family) params.set('family', f.family);
  if (f.employment) params.set('employment', f.employment);
  if (f.noExperience) params.set('noExperience', '1');
  if (f.noDegree) params.set('noDegree', '1');
}
