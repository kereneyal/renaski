import { prisma } from '../db';
import { logger } from '../logger';
import { listActiveProfiles } from '../profiles';
import { getSettings } from '../settings';
import { deriveUserMarkets, type UserMarkets } from './markets';
import { EMPTY_PLAN, planBackfill, planIsEmpty, planReconcile, type CatalogRow, type ReconcilePlan } from './reconcile';
import { parseRolloutStage } from './rollout';

/*
 * The source catalog's I/O (ADR 1056): the only file that writes provenance or
 * lets the system switch a source. It never deletes a row, and it writes
 * `active` only through a where clause that repeats the proof the row is the
 * system's, so a person's press between the plan and the write wins.
 */

export const CATALOG_ROW = {
  id: true,
  name: true,
  atsType: true,
  atsToken: true,
  active: true,
  watched: true,
  catalogKey: true,
  sourceOrigin: true,
  locationManaged: true,
  manualOverride: true,
  pinned: true,
} as const;

/** Where the running searches stand. Every running search counts: a blank one can still say where the person lives. */
export async function loadMarkets(): Promise<UserMarkets> {
  return deriveUserMarkets(await listActiveProfiles());
}

async function loadRows(): Promise<CatalogRow[]> {
  return prisma.company.findMany({ select: CATALOG_ROW, orderBy: { id: 'asc' } });
}

async function applyPlan(plan: ReconcilePlan): Promise<void> {
  if (plan.create.length > 0) {
    await prisma.company.createMany({
      data: plan.create.flatMap((def) => {
        if (!def.install) return [];
        const split = def.catalogKey.indexOf(':');
        return [
          {
            name: def.install.name,
            atsType: def.catalogKey.slice(0, split) as never,
            atsToken: def.catalogKey.slice(split + 1),
            careerUrl: def.install.careerUrl,
            active: true,
            catalogKey: def.catalogKey,
            sourceOrigin: 'system',
            locationManaged: true,
          },
        ];
      }),
      skipDuplicates: true,
    });
  }
  const managed = { sourceOrigin: 'system', locationManaged: true, manualOverride: false, pinned: false, watched: false };
  if (plan.enable.length > 0) {
    await prisma.company.updateMany({ where: { id: { in: plan.enable.map((r) => r.id) }, ...managed }, data: { active: true } });
  }
  if (plan.disable.length > 0) {
    await prisma.company.updateMany({ where: { id: { in: plan.disable.map((r) => r.id) }, ...managed }, data: { active: false } });
  }
}

/** Classify what can be proved, then bring the rows in line with the searches, as far as the rollout allows. */
export async function syncSources(trigger: string): Promise<ReconcilePlan> {
  const settings = await getSettings();
  const stage = parseRolloutStage(settings.sourceRollout);
  for (const { id, ...data } of planBackfill(await loadRows(), stage)) {
    await prisma.company.updateMany({ where: { id }, data });
  }
  const plan = planReconcile(await loadRows(), await loadMarkets(), stage, { declined: settings.sourceDeclined });
  if (planIsEmpty(plan)) return plan;
  await applyPlan(plan);
  logger.info(
    { trigger, stage, created: plan.create.map((d) => d.catalogKey), enabled: plan.enable.map((r) => r.name), disabled: plan.disable.map((r) => r.name) },
    'sources: reconciled',
  );
  return plan;
}

/** After anything that moves the searches. Sources are not worth failing a save for: the next change tries again. */
export async function afterSearchChange(trigger: string): Promise<ReconcilePlan> {
  try {
    return await syncSources(trigger);
  } catch (err) {
    logger.warn({ err, trigger }, 'sources: not reconciled');
    return EMPTY_PLAN;
  }
}
