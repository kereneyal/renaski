import { placeCheck, type FilterProfile } from '../filter';
import type { WorkplaceCode } from '../location';
import { placeName } from '../i18n/places';
import { t } from '../i18n/t';

/*
 * "Location unverified" on a page (ADR 1078), pure: a stored posting whose
 * arrangement is unknown and whose place lies outside every running search.
 * It is kept so a remote role read as an office is not lost, but it is never
 * shown as a match for where the person looks, and no model was asked about
 * it on its own. This is a separate fact from "Not scored": a posting can be
 * one, the other, or both.
 */

type PlaceColumns = { workplace: WorkplaceCode; countries: readonly string[]; regions: readonly string[] };
type SearchPlaces = Pick<FilterProfile, 'countries' | 'regions' | 'residence'>;

/** True when every running search reads the posting's place as unverified. */
export function isPlaceUnverified(job: PlaceColumns, searches: readonly SearchPlaces[]): boolean {
  return searches.length > 0 && searches.every((s) => placeCheck({ ...job, countries: [...job.countries], regions: [...job.regions] }, s) === 'unverified');
}

/** The sentence that says why, naming the posting's places in the reader's language; null when the place is not unverified. */
export function placeUnverifiedReason(job: PlaceColumns, searches: readonly SearchPlaces[]): string | null {
  if (!isPlaceUnverified(job, searches)) return null;
  const codes = job.countries.length > 0 ? job.countries : job.regions;
  return t('job.placeUnverified.reason', { places: codes.map(placeName).join(', ') });
}
