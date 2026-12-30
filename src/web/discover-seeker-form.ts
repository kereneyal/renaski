import { cleanLicenses, cleanOccupationIds } from '../discover/occupation-fit';
import { currentLocale } from '../i18n/locale';
import { occupationById } from '../occupations/taxonomy';
import { toStringArray } from '../text-utils';

/*
 * The seeker half of the Discover profile editor (ADR 1083), read from the
 * form: the occupations picked, and what the seeker brings. An empty field
 * is "not stated", never "none": the fit tells the three apart.
 */

export interface SeekerForm {
  occupationIds: string[];
  experienceYears: number | null;
  hasDegree: boolean | null;
  licenses: string[];
}

type Body = Record<string, string | File | (string | File)[]>;

function text(body: Body, key: string): string {
  const v = body[key];
  return typeof v === 'string' ? v.trim() : '';
}

export function readSeekerForm(body: Body): SeekerForm {
  const years = text(body, 'experienceYears');
  const n = years === '' ? NaN : Number(years);
  const degree = text(body, 'hasDegree');
  return {
    occupationIds: cleanOccupationIds(toStringArray(body['occupationIds'])),
    experienceYears: Number.isInteger(n) && n >= 0 ? n : null,
    hasDegree: degree === 'yes' ? true : degree === 'no' ? false : null,
    licenses: cleanLicenses(toStringArray(body['licenses'])),
  };
}

/** A profile named after its first occupation when the person gave no name, in the reader's language. */
export function occupationProfileName(ids: readonly string[]): string | null {
  const first = ids.map((id) => occupationById(id)).find((o) => o !== undefined);
  if (!first) return null;
  return currentLocale() === 'he' ? first.he : first.en;
}
