/**
 * Where each catalog board was measured to hire (Smart Source Discovery,
 * phase 2). Pure — the JSON is written by `npm run board:check -- --catalog`
 * from the boards' own public answers and committed beside the catalog, so
 * nothing here asks a vendor at request time.
 */

import { z } from 'zod';
import marketsJson from './markets.json';
import { CATALOG } from './catalog';
import { keyOf } from './resolve';
import type { MeasuredBoard } from './board-suggest';

const MarketSchema = z.object({
  country: z.string().length(2),
  roles: z.number().int().nonnegative(),
  remote: z.number().int().nonnegative(),
  families: z.record(z.string(), z.number().int().positive()).optional(),
  remoteFamilies: z.record(z.string(), z.number().int().positive()).optional(),
});

const MarketsSchema = z.object({
  checkedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  boards: z.record(
    z.string(),
    z.object({
      markets: z.array(MarketSchema),
      worldwide: z.number().int().nonnegative(),
      worldwideFamilies: z.record(z.string(), z.number().int().positive()).optional(),
      jobs: z.number().int().nonnegative(),
    }),
  ),
});

export type MeasuredMarkets = z.infer<typeof MarketsSchema>;

/** Parsed once at import; a malformed file is a build-time mistake, as for the catalog. */
const MARKETS: MeasuredMarkets = MarketsSchema.parse(marketsJson);

/** The catalog's boards with what was measured of each; a board the check did not keep has no markets. */
export function measuredCatalog(markets: MeasuredMarkets = MARKETS): MeasuredBoard[] {
  return CATALOG.companies.map((c) => {
    const m = markets.boards[keyOf(c.atsType, c.atsToken)];
    return m
      ? { ...c, markets: m.markets, worldwide: m.worldwide, worldwideFamilies: m.worldwideFamilies, checkedAt: markets.checkedAt }
      : { ...c };
  });
}
