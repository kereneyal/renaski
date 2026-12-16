import type { AtsType } from './generated/prisma/client';
import { prisma } from './db';
import { logger } from './logger';
import { setSourceRollout } from './settings';
import { installableDefinitions } from './source-catalog/registry';
import { FRESH_INSTALL_ROLLOUT } from './source-catalog/rollout';

/*
 * The seed creates nothing any more (ADR 1056). It once wrote the same list
 * into every install on every boot: rows a search in Tel Aviv has no use for,
 * and rows the person had deleted, back again. What a source covers is the
 * registry's; which rows exist is the reconciler's (source-catalog/store.ts),
 * once a search says a place. What stays here:
 *  - on a first boot, the rollout stage that makes that true from the start;
 *  - on any later boot, the catalog's own spelling of the rows it knows.
 * It deletes nothing either: deleting a company takes its jobs with it.
 */
export async function runSeed(): Promise<{ renamed: number; fresh: boolean }> {
  const fresh = (await prisma.company.count()) === 0;
  if (fresh) {
    await setSourceRollout(FRESH_INSTALL_ROLLOUT);
    logger.info({ stage: FRESH_INSTALL_ROLLOUT }, 'seed: first boot, sources follow the searches');
    return { renamed: 0, fresh };
  }
  let renamed = 0;
  for (const def of installableDefinitions()) {
    if (def.install?.seededActive === undefined) continue;
    const [atsType, ...token] = def.catalogKey.split(':');
    const { count } = await prisma.company.updateMany({
      where: { atsType: atsType as AtsType, atsToken: token.join(':'), NOT: { name: def.install.name, careerUrl: def.install.careerUrl } },
      data: { name: def.install.name, careerUrl: def.install.careerUrl },
    });
    renamed += count;
  }
  return { renamed, fresh };
}

if (require.main === module) {
  runSeed()
    .then((done) => {
      logger.info(done, 'seed: done');
      return prisma.$disconnect();
    })
    .then(() => process.exit(0))
    .catch((err) => {
      logger.error({ err }, 'seed: failed');
      void prisma.$disconnect().finally(() => process.exit(1));
    });
}
