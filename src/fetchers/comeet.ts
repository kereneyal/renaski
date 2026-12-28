import { fetchComeetDiscovery, parseComeetBoardToken } from '../discover/comeet';
import type { DiscoveredJobCandidate } from '../discover/normalize';
import type { NormalizedJob } from '../types';
import type { FetchContext } from './fetch-context';
import { listedInFull } from './listing';

/*
 * A Comeet pilot board in the hourly walk (ADR 1065 addendum 2026-12-27).
 *
 * The AtsType enum has no COMEET: the Discover module stores a Comeet board
 * as a `CAREER_PAGE` row whose `atsToken` is the public `uid::token`
 * (`discover/comeet.ts`). Until this file the hourly walk handed such a row
 * to the change watch, which read the token as an address and refused it
 * every hour as an "unknown error", so the three pilot boards of the live
 * install never reached a search, a score or an alert (2026-12-27 RCA).
 *
 * The board is read here with Discover's own adapter and under the same gate:
 * `AppSettings.discoverComeetEnabled`, COMEET not in `disabledSources`, the
 * board on `COMEET_PILOT_ALLOWLIST`. With Comeet off the walk does not ask
 * the row at all (`comeetSkipped`): that is the person's choice, not a fault.
 */

/** A `CAREER_PAGE` row that holds a Comeet board's `uid::token`, not an address. */
export function isComeetRow(company: { atsType: string; atsToken: string | null }): boolean {
  return company.atsType === 'CAREER_PAGE' && company.atsToken !== null && parseComeetBoardToken(company.atsToken) !== null;
}

/** A Comeet row the walk leaves alone because Comeet is switched off. */
export function comeetSkipped(company: { atsType: string; atsToken: string | null }, context: Pick<FetchContext, 'comeet'>): boolean {
  return isComeetRow(company) && context.comeet !== true;
}

/** One Comeet position as the hourly pipeline stores it. Pure. */
export function comeetJob(c: DiscoveredJobCandidate, readAt: Date): NormalizedJob {
  const countries = [...(c.structuredCountries ?? [])];
  const workplace = c.workplace && c.workplace !== 'UNKNOWN' ? c.workplace : undefined;
  return {
    companyId: c.companyId,
    externalId: c.externalId,
    title: c.title,
    url: c.url,
    location: c.rawLocation,
    description: c.descriptionHtmlOrText,
    postedAt: c.postedAt ?? readAt,
    ...(c.postedAtKnown ? {} : { undated: true }),
    ...(c.sourceUpdatedAt ? { sourceUpdatedAt: c.sourceUpdatedAt } : {}),
    ...(countries.length > 0 || workplace ? { locationHints: { ...(countries.length > 0 ? { countries } : {}), ...(workplace ? { workplace } : {}) } } : {}),
  };
}

export async function fetchComeetBoard(
  company: { id: number; name: string; atsToken: string },
  context: Pick<FetchContext, 'comeet' | 'now'>,
): Promise<NormalizedJob[]> {
  const { candidates, listedInFull: whole } = await fetchComeetDiscovery(
    { companyId: company.id, companyName: company.name, boardToken: company.atsToken },
    { comeetEnabled: context.comeet === true },
  );
  if (whole) listedInFull(company.id);
  const readAt = context.now ?? new Date();
  return candidates.map((c) => comeetJob(c, readAt));
}
