import { prisma } from '../db';
import { logger } from '../logger';
import { alertChannel, sendPageChangeAlert, type Delivery } from '../notifier';
import { checkPostingUrl } from './posting-url';
import { pageStats, takePageChanges } from '../watchlist/page-changes';
import { shouldDeliverHeld, type Schedule } from '../user-schedule';
import { readContentWatch, type ContentWatch } from '../watchlist/page-hash';
import type { Prisma } from '../generated/prisma/client';

function asJson(watch: ContentWatch): Prisma.InputJsonValue {
  return watch as unknown as Prisma.InputJsonValue;
}

/**
 * Delivery for the change watch (TASKS §17 stage C, ADR 0036).
 *
 * `fetchers/career-page.ts` stages what it saw during the walk. After the walk
 * `recordPageChanges` writes it down: a first read stores its hash, a change
 * becomes the row's `pendingContentHash`. `deliverPageChanges` sends every
 * pending change in one grouped message and only then advances
 * `lastContentHash`, so a change that could not be delivered stays pending.
 *
 * The notice keeps to the held matches' rules (TASKS §16): it goes out on
 * the first heartbeat the schedule allows — any hour with alerts sent right
 * away, the hours of the window, the digest times — with Alerts on and a chat
 * to send to. It is on the row, not in memory, because the page may not be
 * read again at such an hour: a weekly check, or a 304 that says nothing new.
 * With no chat at all the row on /companies is the report ("changed 2h ago"),
 * so the change is taken as reported at once — as a match with no chat stays
 * New on the dashboard rather than waiting.
 */

/**
 * After the walk: a first read stores its hash and says nothing; a change
 * waits to be sent; a change held by the once-a-day rule writes nothing.
 * Returns what the walk found, for the run's stats (#533).
 */
export async function recordPageChanges(): Promise<ReturnType<typeof pageStats>> {
  const changes = takePageChanges();
  for (const change of changes) {
    if (change.kind === 'held') continue;
    if (change.kind === 'changed') {
      // Seeing the same pending hash again must not make an old change new.
      const row = await prisma.company.findUnique({ where: { id: change.companyId }, select: { contentWatch: true } });
      const watch = readContentWatch(row?.contentWatch ?? null);
      if (watch === null) continue;
      await prisma.company.updateMany({
        where: { id: change.companyId, OR: [{ pendingContentHash: null }, { pendingContentHash: { not: change.hash } }] },
        data: {
          pendingContentHash: change.hash,
          pendingContentChangedAt: new Date(),
          contentWatch: asJson({ lines: watch.lines, pending: change.change }),
        },
      });
    } else if (change.kind === 'reverted') {
      const row = await prisma.company.findUnique({ where: { id: change.companyId }, select: { contentWatch: true } });
      const watch = readContentWatch(row?.contentWatch ?? null);
      await prisma.company.update({
        where: { id: change.companyId },
        data: { pendingContentHash: null, pendingContentChangedAt: null, ...(watch && { contentWatch: asJson({ lines: watch.lines }) }) },
      });
      logger.info({ company: change.companyName }, 'page-change: back to the reported version; the waiting notice is dropped');
    } else {
      await prisma.company.update({
        where: { id: change.companyId },
        data: { lastContentHash: change.hash, contentWatch: asJson({ lines: change.lines }) },
      });
    }
  }
  return pageStats(changes);
}

/**
 * Called at the top of the fetch tick — above the pause and the fetch
 * schedule, like the held matches — and again after the walk, so a change
 * seen inside the alert hours goes out in the tick that saw it.
 */
export async function deliverPageChanges(now: Date, schedule: Schedule): Promise<{ alerted: number }> {
  const channel = await alertChannel();
  if (channel === 'alerts-off' || (channel === 'open' && !shouldDeliverHeld(now, schedule))) return { alerted: 0 };
  const pending = await prisma.company.findMany({
    where: { pendingContentHash: { not: null }, active: true },
    select: { id: true, name: true, atsToken: true, pendingContentHash: true, contentWatch: true },
    orderBy: { name: 'asc' },
  });
  // The link the fetcher reads (`career-page.ts:careerPageUrl`). A URL the
  // check now refuses is one the fetcher refuses too; it is left out rather
  // than failing everyone else's notice.
  const linked = pending.flatMap((c) => {
    const checked = checkPostingUrl(c.atsToken);
    return checked.ok ? [{ ...c, url: checked.url.toString(), watch: readContentWatch(c.contentWatch) }] : [];
  });
  if (linked.length === 0) return { alerted: 0 };

  if (channel === 'open') {
    let delivery: Delivery;
    try {
      delivery = await sendPageChangeAlert(
        linked.map((c) => ({
          companyName: c.name,
          url: c.url,
          // A change recorded before the watch went line by line has nothing to say beyond "changed".
          ...(c.watch?.pending && { added: c.watch.pending.added, addedCount: c.watch.pending.addedCount, removedCount: c.watch.pending.removedCount }),
        })),
      );
    } catch (err) {
      // Every chat refused it; the rows keep their pending hash for the next heartbeat.
      logger.error({ err, pages: linked.length }, 'page-change: send failed, leaving them pending');
      return { alerted: 0 };
    }
    // Switched off since the check above.
    if (delivery.skipped === 'alerts-off') return { alerted: 0 };
  }

  for (const company of linked) {
    // Only the hash that was reported: a newer one written by a tick that
    // ran meanwhile ("Fetch now" beside the cron) stays pending.
    await prisma.company.updateMany({
      where: { id: company.id, pendingContentHash: company.pendingContentHash },
      data: {
        lastContentHash: company.pendingContentHash,
        lastContentAlertAt: now,
        pendingContentHash: null,
        pendingContentChangedAt: null,
        // The reported version is the one the next read compares with.
        ...(company.watch?.pending && { contentWatch: asJson({ lines: company.watch.pending.lines }) }),
      },
    });
  }
  logger.info({ pages: linked.length }, 'page-change: reported');
  return { alerted: linked.length };
}
