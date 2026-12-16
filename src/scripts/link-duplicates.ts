import { prisma } from '../db';
import { logger } from '../logger';
import { planExistingLinks, urlCleanups } from '../duplicates/link-existing';
import { loadReviewJobs } from '../duplicates/jobs';
import { decidePair, differentKeys, loadDecisions } from '../duplicates/store';

/*
 * `npm run duplicates:link` shows what it would do and changes nothing;
 * `npm run duplicates:link -- --apply` does it. Links the rows that name one
 * posting (each undoable on /duplicates) and takes a mail's parameters off the
 * stored LinkedIn links. It deletes nothing and sends nothing, and it never
 * prints a link: they hold the recipient's tokens until they are cleaned.
 */

const say = (line: string) => process.stdout.write(`${line}\n`);

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const jobs = await loadReviewJobs();
  const [decisions, copies, worked] = await Promise.all([
    loadDecisions(),
    prisma.job.findMany({ where: { crossListedOfJobId: { not: null } }, select: { crossListedOfJobId: true } }),
    prisma.job.findMany({ where: { OR: [{ pipelineStage: { not: null } }, { status: 'APPLIED' }] }, select: { id: true } }),
  ]);
  const originals = new Set(copies.map((c) => c.crossListedOfJobId));
  const plan = planExistingLinks(jobs, {
    different: differentKeys(decisions),
    workedOn: new Set(worked.map((w) => w.id)),
    hasCopies: (id) => originals.has(id),
  });
  const cleanups = urlCleanups(jobs);

  say(apply ? 'Applying.' : 'Dry run: nothing is changed. Add --apply to do it.');
  say(`\n${plan.links.length} rows to mark as copies:`);
  for (const l of plan.links) say(`  #${l.copy.id} → copy of #${l.original.id}  ${l.copy.title} (${l.postingId})`);
  say(`\n${plan.skipped.length} rows left alone:`);
  for (const s of plan.skipped) say(`  #${s.job.id} ${s.reason}  ${s.job.title} (${s.postingId})`);
  say(`\n${cleanups.length} stored links to clean of mail parameters.`);
  if (!apply) return;

  let linked = 0;
  for (const l of plan.links) {
    const outcome = await decidePair(l.original.id, l.copy.id, 'same', l.seen);
    if (outcome.ok) linked++;
    else say(`  #${l.copy.id} refused: ${outcome.reason}`);
  }
  let cleaned = 0;
  for (const c of cleanups) cleaned += (await prisma.job.updateMany({ where: { id: c.id }, data: { url: c.url } })).count;
  say(`\nDone: ${linked} marked as copies, ${cleaned} links cleaned.`);
}

main()
  .catch((err: unknown) => {
    logger.error({ err }, 'link-duplicates: failed');
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
