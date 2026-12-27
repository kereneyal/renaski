import { prisma } from '../db';
import { companyForPage, withoutMuted } from '../employer';
import { mutedKeys } from '../jobs/employer-store';
import { getActiveProfile } from '../profiles';
import { getSettings } from '../settings';
import { parseStageConfig } from './stage-config';
import { boardLanes, boardWhere, parseBoardFilters } from './jobs-board';
import { CHOICE_LANES, groupChoices, type ChoiceLane, type ChoiceRow, type JobChoiceGroup } from './interview-job-choices';

/*
 * Reads the Jobs board's lanes for the interview and offer pickers
 * (`interview-job-choices.ts`). Read-only, zero AI.
 */

/** Per lane: far more than the board draws (50), so a long Applied lane is offered whole. */
const CHOICE_LANE_LIMIT = 300;
const APPLIED_LANES: readonly ChoiceLane[] = ['APPLIED', 'FINAL', 'OFFER', 'ENDED'];

const SELECT = { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } as const;

export async function loadJobChoices(include: number | null = null): Promise<JobChoiceGroup[]> {
  const [settings, hidden, profile] = await Promise.all([getSettings(), mutedKeys(), getActiveProfile()]);
  const filters = parseBoardFilters({});
  const workKeys = parseStageConfig(settings.pipelineStages).map((s) => s.key);
  const unmuted = withoutMuted(hidden);
  const lanes = boardLanes(filters, workKeys).filter((l): l is ChoiceLane => (CHOICE_LANES as readonly string[]).includes(l));
  const perLane = await Promise.all(
    lanes.map(async (lane) => {
      const rows = await prisma.job.findMany({
        where: { AND: [boardWhere(lane, filters, profile?.id ?? null, profile?.minFitScore ?? 0, workKeys), ...(unmuted ? [unmuted] : [])] },
        // An applied job: the latest application first. The rest: the board's own order.
        orderBy: APPLIED_LANES.includes(lane) ? [{ appliedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }] : [{ fitScore: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
        take: CHOICE_LANE_LIMIT,
        select: SELECT,
      });
      return rows.map((r): ChoiceRow => ({ id: r.id, title: r.title, company: companyForPage(r.employer, r.company), lane }));
    }),
  );
  const extra = include !== null ? await prisma.job.findUnique({ where: { id: include }, select: SELECT }) : null;
  return groupChoices(perLane.flat(), extra ? { id: extra.id, title: extra.title, company: companyForPage(extra.employer, extra.company) } : null);
}
