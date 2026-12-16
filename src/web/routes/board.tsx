/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { prisma } from '../../db';
import { companyForPage, withoutMuted } from '../../employer';
import { mutedKeys } from '../../jobs/employer-store';
import { getSettings } from '../../settings';
import { getActiveProfile } from '../../profiles';
import { recordEvent } from '../../audit/store';
import { logger } from '../../logger';
import { t } from '../../i18n/t';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { statusLabel } from '../format';
import { labelFor, parseStageConfig } from '../stage-config';
import { BOARD_COLUMNS, BOARD_COLUMN_LIMIT, boardColumns, boardHref, boardWhere, canMove, parseBoardFilters } from '../jobs-board';
import { BoardPage, type BoardCard, type BoardColumn } from '../pages/board';

// ADR 1031: every job by its status, with the moves each card may make. A
// move changes a status on this machine and nothing else.
export const boardRoute = new Hono();

boardRoute.get('/board', async (c) => {
  const filters = parseBoardFilters({ q: c.req.query('q'), fit: c.req.query('fit'), dismissed: c.req.query('dismissed'), tracked: c.req.query('tracked') });
  const [settings, hidden, activeProfile] = await Promise.all([getSettings(), mutedKeys(), getActiveProfile()]);
  const profileId = activeProfile?.id ?? null;
  const minFitScore = filters.minFit ?? activeProfile?.minFitScore ?? 0;
  const work = parseStageConfig(settings.pipelineStages);
  const unmuted = withoutMuted(hidden);
  const columns: BoardColumn[] = await Promise.all(
    boardColumns(filters).map(async (status) => {
      const where = { AND: [boardWhere(status, filters, profileId, minFitScore), ...(unmuted ? [unmuted] : [])] };
      const [rows, total] = await Promise.all([
        prisma.job.findMany({
          where,
          orderBy: [{ fitScore: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
          take: BOARD_COLUMN_LIMIT,
          select: { id: true, title: true, fitScore: true, pipelineStage: true, employer: true, _count: { select: { crossListings: true } }, company: { select: { name: true, atsType: true } } },
        }),
        prisma.job.count({ where }),
      ]);
      // In-column deduplication: group duplicate identical titles from the same company (multi-location postings)
      const dedupedCards: BoardCard[] = [];
      const seen = new Map<string, BoardCard>();
      for (const r of rows) {
        const companyName = companyForPage(r.employer, r.company);
        const key = `${companyName.toLowerCase().trim()}|${r.title.toLowerCase().trim()}`;
        const existing = seen.get(key);
        if (existing) {
          existing.copies += 1 + r._count.crossListings;
          if (!existing.groupedIds) existing.groupedIds = [existing.id];
          existing.groupedIds.push(r.id);
        } else {
          const card: BoardCard = {
            id: r.id,
            groupedIds: [r.id],
            title: r.title,
            company: companyName,
            fitScore: r.fitScore,
            copies: r._count.crossListings,
            stage: r.pipelineStage ? labelFor(work, r.pipelineStage) : null,
          };
          seen.set(key, card);
          dedupedCards.push(card);
        }
      }
      return {
        status,
        total,
        cards: dedupedCards,
      };
    }),
  );
  return c.html(<BoardPage columns={columns} filters={filters} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

const MoveSchema = z.object({
  from: z.enum(BOARD_COLUMNS),
  to: z.enum(BOARD_COLUMNS),
  back: z.string().max(400).optional(),
});

/** Back to the board as it was filtered; anything that is not a board link goes to the plain board. */
function backTo(raw: string | undefined): string {
  return raw && /^\/board(\?[\w%=&.+-]*)?$/.test(raw) ? raw : boardHref(parseBoardFilters({}));
}

boardRoute.post('/board/jobs/:id/move', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const parsed = MoveSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return c.text(t('http.invalidStatus'), 400);
  const { from, to } = parsed.data;
  const back = backTo(parsed.data.back);
  const job = await prisma.job.findUnique({ where: { id }, select: { status: true, title: true } });
  if (!job) return c.text(t('http.notFound'), 404);
  // The page was drawn with another status: the card moved elsewhere since, so nothing is changed.
  if (job.status !== from) return flashRedirect(back, 'err', t('board.flash.changed', { title: job.title }));
  if (!canMove(from, to)) return flashRedirect(back, 'err', t('board.flash.notAllowed', { from: statusLabel(from), to: statusLabel(to) }));
  await prisma.job.update({ where: { id }, data: { status: to } });
  await recordEvent({ actor: 'user', action: 'job.status.changed', entityType: 'job', entityId: id, beforeRef: from, afterRef: to });
  return flashRedirect(back, 'ok', t('board.flash.moved', { title: job.title, to: statusLabel(to) }));
});

const BulkMoveSchema = z.object({
  ids: z.union([z.string(), z.array(z.string())]),
  do: z.enum(['SAVED', 'DISMISSED']),
  back: z.string().max(400).optional(),
});

boardRoute.post('/board/bulk', async (c) => {
  const body = await c.req.parseBody();
  const parsed = BulkMoveSchema.safeParse(body);
  const back = backTo(typeof body.back === 'string' ? body.back : undefined);
  if (!parsed.success) return flashRedirect(back, 'err', t('board.flash.invalidBulk'));
  const rawIds = Array.isArray(parsed.data.ids) ? parsed.data.ids : [parsed.data.ids];
  const ids = Array.from(
    new Set(
      rawIds
        .flatMap((x) => x.split(','))
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isFinite(n) && n > 0),
    ),
  );
  if (ids.length === 0) return flashRedirect(back, 'err', t('board.flash.noJobsSelected'));

  const toStatus = parsed.data.do;
  const jobs = await prisma.job.findMany({
    where: { id: { in: ids } },
    select: { id: true, status: true, title: true },
  });

  const movable = jobs.filter((j) => canMove(j.status, toStatus));
  if (movable.length === 0) {
    return flashRedirect(back, 'err', t('board.flash.noneMovable', { to: statusLabel(toStatus) }));
  }

  const movableIds = movable.map((j) => j.id);
  // Transactional batch update in chunks of 100 for safety, strictly scoped to selected movable IDs
  const CHUNK_SIZE = 100;
  try {
    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < movableIds.length; i += CHUNK_SIZE) {
        const chunk = movableIds.slice(i, i + CHUNK_SIZE);
        await tx.job.updateMany({
          where: { id: { in: chunk } },
          data: { status: toStatus },
        });
      }
    });
  } catch (err) {
    logger.error({ err, movableIds, toStatus }, 'board: bulk update transaction failed');
    return flashRedirect(back, 'err', t('board.flash.invalidBulk'));
  }

  // Audit event recording
  for (const job of movable) {
    await recordEvent({
      actor: 'user',
      action: 'job.status.changed',
      entityType: 'job',
      entityId: job.id,
      beforeRef: job.status,
      afterRef: toStatus,
      details: { bulk: true, total: movable.length },
    });
  }

  logger.info({ asked: ids.length, moved: movable.length, to: toStatus }, 'board: bulk status change');
  return flashRedirect(
    back,
    'ok',
    t('board.flash.bulkMoved', { n: movable.length, to: statusLabel(toStatus) }),
  );
});
