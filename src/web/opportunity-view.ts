import type { Prisma } from '../generated/prisma/client';

export type OpportunityView = 'matches' | 'unreviewed';

const MARKET_COMP_SOURCE = { atsType: 'IMPORT', atsToken: 'comp-sync' } as const;

export function parseOpportunityView(raw: unknown): OpportunityView {
  return raw === 'unreviewed' ? 'unreviewed' : 'matches';
}
export function resolveOpportunityProfile(
  requested: number | 'all' | undefined,
  explicitStatus: boolean,
  primaryProfileId: number | null,
): number | null {
  if (requested === 'all') return null;
  if (typeof requested === 'number') return requested;
  return explicitStatus ? null : primaryProfileId;
}

export const showProfileSelection = (activeProfileCount: number): boolean => activeProfileCount > 0;

export function opportunityScoreNarrowing(input: {
  bypassProfileFit: boolean;
  explicitStatus: boolean;
  view: OpportunityView;
  profileId: number | null;
  minFitScore: number | null;
  openOnly: boolean;
}): Prisma.JobWhereInput {
  if (input.bypassProfileFit) {
    return input.openOnly ? { scores: { some: { locationMatch: true } } } : {};
  }

  if (input.profileId !== null && (input.view === 'matches' || input.explicitStatus)) {
    const score = {
      profileId: input.profileId,
      ...(input.explicitStatus && input.minFitScore !== null ? { fitScore: { gte: input.minFitScore } } : {}),
      ...(input.openOnly ? { locationMatch: true } : {}),
    };
    return { scores: { some: score } };
  }

  const where: Prisma.JobWhereInput = {};
  if (input.minFitScore !== null) where.fitScore = { gte: input.minFitScore };
  if (input.openOnly) where.scores = { some: { locationMatch: true } };
  return where;
}

export function opportunityViewWhere(input: {
  view: OpportunityView;
  explicitStatus: boolean;
  profileId: number | null;
  minFitScore: number;
}): Prisma.JobWhereInput | null {
  if (input.explicitStatus) return null;
  const marketComp = { company: MARKET_COMP_SOURCE } satisfies Prisma.JobWhereInput;
  if (input.view === 'unreviewed') return { OR: [{ fitScore: null }, marketComp] };

  const scored: Prisma.JobWhereInput = input.profileId === null
    ? { fitScore: input.minFitScore > 0 ? { gte: input.minFitScore } : { not: null } }
    : { scores: { some: { profileId: input.profileId, fitScore: { gte: input.minFitScore } } } };
  return { AND: [scored, { NOT: marketComp }] };
}
