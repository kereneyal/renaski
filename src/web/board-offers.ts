import { prisma } from '../db';
import { listActiveProfiles } from '../profiles';
import { isBlankProfile } from '../profile-guards';
import { boardsForSearches, type BoardSuggestion } from '../starter-packs/board-suggest';
import { measuredCatalog } from '../starter-packs/markets';
import { keyOf } from '../starter-packs/resolve';

/** How many single boards the card lists; the rest stay in their packs. */
const BOARD_OFFER_LIMIT = 12;

/**
 * Single catalog boards that hire where the running searches look, read off
 * the measured markets (Smart Source Discovery, phase 2). A board in a pack
 * the page already offers whole is left to that pack. No vendor is asked.
 */
export async function boardOffers(offeredPacks: readonly string[]): Promise<BoardSuggestion[]> {
  const [profiles, tracked] = await Promise.all([
    listActiveProfiles(),
    prisma.company.findMany({ select: { atsType: true, atsToken: true } }),
  ]);
  return boardsForSearches(profiles.filter((p) => !isBlankProfile(p)), measuredCatalog(), {
    tracked: new Set(tracked.map((r) => keyOf(r.atsType, r.atsToken))),
    offeredPacks: new Set(offeredPacks),
    limit: BOARD_OFFER_LIMIT,
  });
}
