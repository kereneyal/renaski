/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { prisma } from '../../db';
import { companyForPage, withoutMuted } from '../../employer';
import { mutedKeys } from '../../jobs/employer-store';
import { hiddenInferredJobs } from '../../compensation/store';
import { getSettings } from '../../settings';
import { getActiveProfile, listActiveProfiles } from '../../profiles';
import { placeUnverifiedReason } from '../place-unverified';
import { recordEvent } from '../../audit/store';
import { logger } from '../../logger';
import { t } from '../../i18n/t';
import { idParam } from '../params';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { statusLabel } from '../format';
import { columnLabel } from '../board-labels';
import { labelFor, parseStageConfig } from '../stage-config';
import { BOARD_COLUMNS, BOARD_COLUMN_LIMIT, boardLanes, boardHref, boardWhere, appliedColumnOf as appliedColumnOfJob, canMove, columnStatus, endedOutcome, isAppliedColumn, parseBoardFilters, stageForColumn, type BoardColumnKey } from '../jobs-board';
import { cardDate } from '../board-dates';
import { lastProgress, snoozeUntil, suggestsNoResponse } from '../no-response';
import { stageChangeEvent } from '../stage-events';
import { asPersonsChange, personsChangeMark } from '../../jobs/status-history';
import { SETTINGS_ID } from '../../settings';
import { readManualEdits, scorePending } from '../../jobs/manual-edits';
import { BoardPage, type BoardCard, type BoardColumn } from '../pages/board';

// ADR 1031: every job by its status, with the moves each card may make. A
// move changes a status on this machine and nothing else.
export const boardRoute = new Hono();

boardRoute.get('/board', async (c) => {
  const filters = parseBoardFilters({ q: c.req.query('q'), fit: c.req.query('fit'), dismissed: c.req.query('dismissed'), tracked: c.req.query('tracked'), hideEnded: c.req.query('hideEnded') });
  const [settings, hidden, activeProfile, searches, inferred] = await Promise.all([getSettings(), mutedKeys(), getActiveProfile(), listActiveProfiles(), hiddenInferredJobs()]);
  const profileId = activeProfile?.id ?? null;
  const minFitScore = filters.minFit ?? activeProfile?.minFitScore ?? 0;
  const work = parseStageConfig(settings.pipelineStages);
  const workKeys = work.map((s) => s.key);
  const unmuted = withoutMuted(hidden);
  const now = new Date();
  const historySince = (await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { statusHistorySince: true } }))?.statusHistorySince ?? now;
  const columns: BoardColumn[] = await Promise.all(
    boardLanes(filters, workKeys).map(async (lane) => {
      const where = { AND: [boardWhere(lane, filters, profileId, minFitScore, workKeys), ...(unmuted ? [unmuted] : []), ...(inferred ? [inferred] : [])] };
      const [rows, total] = await Promise.all([
        prisma.job.findMany({
          where,
          orderBy: [{ fitScore: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
          take: BOARD_COLUMN_LIMIT,
          select: {
            id: true, title: true, fitScore: true, pipelineStage: true, employer: true, fetchedAt: true, alertedAt: true, appliedAt: true,
            noResponseSnoozedUntil: true, noResponseMuted: true,
            _count: { select: { crossListings: true } }, company: { select: { name: true, atsType: true } },
            statusEvents: { select: { toStatus: true, changedAt: true }, orderBy: { changedAt: 'desc' }, take: 20 },
            stageEvents: { select: { fromStage: true, toStage: true, occurredOn: true, recordedAt: true, source: true }, orderBy: { recordedAt: 'desc' }, take: 40 },
            interviewRounds: { select: { createdAt: true, scheduledAt: true } },
            status: true,
            manualEdits: true,
            workplace: true,
            countries: true,
            regions: true,
            offer: { select: { status: true } },
          },
        }),
        prisma.job.count({ where }),
      ]);
      // In-column deduplication: group duplicate identical titles from the same company (multi-location postings)
      const dedupedCards: BoardCard[] = [];
      const seen = new Map<string, BoardCard>();
      for (const r of rows) {
        // The column the card stands in, which its moves start from; in Ended, what ended it is its badge.
        const outcome = lane === 'ENDED' ? endedOutcome(r.pipelineStage, r.offer?.status, workKeys) : null;
        const column: BoardColumnKey = r.status === 'APPLIED' ? appliedColumnOfJob(r.pipelineStage, workKeys) : r.status;
        const companyName = companyForPage(r.employer, r.company);
        const key = `${companyName.toLowerCase().trim()}|${r.title.toLowerCase().trim()}|${column}|${outcome ?? ''}`;
        const existing = seen.get(key);
        if (existing) {
          existing.copies += 1 + r._count.crossListings;
          if (!existing.groupedIds) existing.groupedIds = [existing.id];
          existing.groupedIds.push(r.id);
        } else {
          const card: BoardCard = {
            id: r.id,
            from: column,
            outcome,
            groupedIds: [r.id],
            title: r.title,
            company: companyName,
            fitScore: r.fitScore,
            scoreStale: scorePending(readManualEdits(r.manualEdits)),
            placeUnverified: placeUnverifiedReason(r, searches),
            copies: r._count.crossListings,
            stage: r.pipelineStage ? labelFor(work, r.pipelineStage) : null,
            since: cardDate({ column, fetchedAt: r.fetchedAt, alertedAt: r.alertedAt, appliedAt: r.appliedAt, statusEvents: r.statusEvents, stageEvents: r.stageEvents, historySince, work: workKeys }, now),
            noResponse: suggestsNoResponse(
              {
                column,
                lastProgress: lastProgress(
                  {
                    appliedAt: r.appliedAt,
                    stageDays: r.stageEvents.filter((e) => e.toStage !== null && e.source !== 'backfill').map((e) => e.occurredOn),
                    roundDays: r.interviewRounds.flatMap((round) => (round.scheduledAt ? [round.createdAt, round.scheduledAt] : [round.createdAt])),
                  },
                  now,
                ),
                snoozedUntil: r.noResponseSnoozedUntil,
                muted: r.noResponseMuted,
              },
              now,
            ),
          };
          seen.set(key, card);
          dedupedCards.push(card);
        }
      }
      return {
        lane,
        total,
        cards: dedupedCards,
      };
    }),
  );
  return c.html(<BoardPage columns={columns} filters={filters} work={workKeys} now={now} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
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
  const [job, settings] = await Promise.all([
    prisma.job.findUnique({ where: { id }, select: { status: true, title: true, pipelineStage: true, appliedAt: true } }),
    getSettings(),
  ]);
  if (!job) return c.text(t('http.notFound'), 404);
  const workKeys = parseStageConfig(settings.pipelineStages).map((s) => s.key);
  // The page was drawn with the card elsewhere: it moved since, so nothing is changed.
  const standing: BoardColumnKey = job.status === 'APPLIED' ? appliedColumnOfJob(job.pipelineStage, workKeys) : job.status;
  if (standing !== from) return flashRedirect(back, 'err', t('board.flash.changed', { title: job.title }));
  if (!canMove(from, to, workKeys)) return flashRedirect(back, 'err', t('board.flash.notAllowed', { from: columnLabel(from), to: columnLabel(to) }));
  if (isAppliedColumn(to)) {
    const toStage = stageForColumn(to, workKeys);
    if (toStage === null) return flashRedirect(back, 'err', t('board.flash.notAllowed', { from: columnLabel(from), to: columnLabel(to) }));
    await moveStage(id, job.pipelineStage, toStage, job.appliedAt, 'ui');
    return flashRedirect(back, 'ok', t('board.flash.moved', { title: job.title, to: columnLabel(to) }));
  }
  await prisma.$transaction([personsChangeMark(), prisma.job.update({ where: { id }, data: { status: columnStatus(to) } })]);
  await recordEvent({ actor: 'user', action: 'job.status.changed', entityType: 'job', entityId: id, beforeRef: from, afterRef: to });
  return flashRedirect(back, 'ok', t('board.flash.moved', { title: job.title, to: columnLabel(to) }));
});

/** A stage move of an applied job: the stage, its ledger row and the activity log, as on /applications. */
async function moveStage(id: number, fromStage: string | null, toStage: string, appliedAt: Date | null, source: 'ui' | 'no-response'): Promise<void> {
  const event = stageChangeEvent(id, fromStage, toStage, appliedAt, new Date());
  if (!event) return;
  await prisma.$transaction([
    prisma.job.update({ where: { id }, data: { pipelineStage: toStage } }),
    prisma.jobStageEvent.create({ data: { ...event, source } }),
  ]);
  await recordEvent({ actor: 'user', action: 'job.stage.changed', entityType: 'job', entityId: id, beforeRef: event.fromStage ?? undefined, afterRef: toStage, details: source === 'no-response' ? { reason: 'no-response' } : undefined });
}

const NoResponseSchema = z.object({ do: z.enum(['confirm', 'later', 'never']), back: z.string().max(400).optional() });

/**
 * The "No response?" suggestion's three answers: move the card to No response
 * (a stage change, reversible from the board), ask again a period later, or
 * never for this job. Each is on the activity log.
 */
boardRoute.post('/board/jobs/:id/no-response', async (c) => {
  const id = idParam(c.req.param('id'));
  if (!Number.isFinite(id)) return c.text(t('http.badId'), 400);
  const parsed = NoResponseSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return c.text(t('http.invalidStatus'), 400);
  const back = backTo(parsed.data.back);
  const [job, settings] = await Promise.all([
    prisma.job.findUnique({ where: { id }, select: { status: true, title: true, pipelineStage: true, appliedAt: true } }),
    getSettings(),
  ]);
  if (!job) return c.text(t('http.notFound'), 404);
  const workKeys = parseStageConfig(settings.pipelineStages).map((s) => s.key);
  if (job.status !== 'APPLIED' || appliedColumnOfJob(job.pipelineStage, workKeys) !== 'APPLIED') {
    return flashRedirect(back, 'err', t('board.flash.changed', { title: job.title }));
  }
  if (parsed.data.do === 'confirm') {
    await moveStage(id, job.pipelineStage, 'ghosted', job.appliedAt, 'no-response');
    return flashRedirect(back, 'ok', t('board.noResponse.moved', { title: job.title }));
  }
  const data = parsed.data.do === 'later' ? { noResponseSnoozedUntil: snoozeUntil(new Date()) } : { noResponseMuted: true };
  await prisma.job.update({ where: { id }, data });
  await recordEvent({ actor: 'user', action: parsed.data.do === 'later' ? 'job.noResponse.snoozed' : 'job.noResponse.muted', entityType: 'job', entityId: id });
  return flashRedirect(back, 'ok', t(parsed.data.do === 'later' ? 'board.noResponse.snoozed' : 'board.noResponse.muted', { title: job.title }));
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
    await asPersonsChange(async (tx) => {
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
