import type { Notice } from '../generated/prisma/client';
import { prisma } from '../db';
import { logger } from '../logger';
import { recordEvent } from '../audit/store';
import { hiringName } from '../employer';
import { getNoticePrefs, getSchedule, setNoticePrefsValue } from '../settings';
import {
  INBOX_LIMIT,
  NOTICE_KEEP_DAYS,
  NOTICE_KINDS,
  dayInZone,
  followUpEvents,
  packKey,
  planNotice,
  type NoticeEvent,
  type NoticeKind,
  type NoticePrefs,
  type NoticeRow,
} from './model';

/*
 * Local notices (ADR 1026): the only file that touches `notice`. A notice is
 * written once per `dedupKey` and never sent anywhere: the inbox at
 * /notifications is where it is read.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Packs finished this recently are looked at by the beat; older ones were noticed already or predate the inbox. */
const PACK_LOOKBACK_MS = 2 * DAY_MS;

const kindOf = (value: string): NoticeKind => ((NOTICE_KINDS as readonly string[]).includes(value) ? (value as NoticeKind) : 'match');

function toNoticeRow(row: Notice): NoticeRow {
  return {
    id: row.id,
    kind: kindOf(row.kind),
    title: row.title,
    company: row.company,
    jobId: row.jobId,
    taskId: row.taskId,
    fit: row.fit,
    dueOn: row.dueOn ? row.dueOn.toISOString().slice(0, 10) : null,
    viaDigest: row.viaDigest,
    deliverAfter: row.deliverAfter,
    readAt: row.readAt,
  };
}

/**
 * Plans and stores events as notices. An event whose key is already stored
 * is skipped, so a beat may offer the same event every time it runs.
 * Returns how many were new.
 */
export async function enqueueNotices(events: readonly NoticeEvent[], now = new Date()): Promise<number> {
  if (events.length === 0) return 0;
  const [prefs, schedule] = await Promise.all([getNoticePrefs(), getSchedule()]);
  const data = events.flatMap((event) => {
    const plan = planNotice(event, prefs, now, schedule.timezone);
    if (!plan) return [];
    return [
      {
        kind: event.kind,
        dedupKey: event.key,
        title: event.title,
        company: event.company,
        jobId: event.jobId,
        taskId: event.taskId,
        fit: event.fit,
        dueOn: event.dueOn ? new Date(`${event.dueOn}T00:00:00Z`) : null,
        deliverAfter: plan.deliverAfter,
        viaDigest: plan.viaDigest,
      },
    ];
  });
  if (data.length === 0) return 0;
  const { count } = await prisma.notice.createMany({ data, skipDuplicates: true });
  return count;
}

/**
 * The worker's beat: follow-ups due today or earlier and packs that became
 * ready, offered as events. Matches are offered where they are stored
 * (`jobs/process-jobs.ts`).
 */
export async function collectNotices(now = new Date()): Promise<number> {
  const { timezone } = await getSchedule();
  const today = dayInZone(now, timezone);
  const [tasks, packs] = await Promise.all([
    prisma.task.findMany({
      where: { doneAt: null, dueOn: { lte: new Date(`${today}T00:00:00Z`) } },
      select: { id: true, title: true, dueOn: true, jobId: true },
    }),
    prisma.applicationPack.findMany({
      where: { status: 'ready', sentAt: null, finishedAt: { gte: new Date(now.getTime() - PACK_LOOKBACK_MS) } },
      select: { id: true, finishedAt: true, jobId: true, job: { select: { title: true, employer: true, company: { select: { name: true, atsType: true } } } } },
    }),
  ]);
  const events: NoticeEvent[] = [
    ...followUpEvents(
      tasks.map((task) => ({ id: task.id, title: task.title, dueOn: task.dueOn.toISOString().slice(0, 10), jobId: task.jobId })),
      today,
    ),
    ...packs.flatMap((pack) =>
      pack.finishedAt
        ? [
            {
              kind: 'pack' as const,
              key: packKey(pack.id, pack.finishedAt),
              title: pack.job.title,
              company: hiringName(pack.job.employer, pack.job.company),
              jobId: pack.jobId,
              taskId: null,
              fit: null,
              dueOn: null,
            },
          ]
        : [],
    ),
  ];
  const added = await enqueueNotices(events, now);
  if (added > 0) logger.info({ added }, 'notices: collected');
  return added;
}

/** Every notice the inbox may show or count, newest first; the oldest past `INBOX_LIMIT` are left out. */
export async function listNotices(): Promise<NoticeRow[]> {
  const rows = await prisma.notice.findMany({ orderBy: [{ deliverAfter: 'desc' }, { id: 'desc' }], take: INBOX_LIMIT });
  return rows.map(toNoticeRow);
}

/** Reads a notice and says where it points; null when there is no such notice. */
export async function openNotice(id: number): Promise<{ jobId: number | null; kind: NoticeKind } | null> {
  const row = await prisma.notice.findUnique({ where: { id }, select: { jobId: true, kind: true } });
  if (!row) return null;
  await markRead(id);
  return { jobId: row.jobId, kind: kindOf(row.kind) };
}

export async function markRead(id: number): Promise<void> {
  await prisma.notice.updateMany({ where: { id, readAt: null }, data: { readAt: new Date() } });
}

/** Marks every notice shown now as read; one still waiting stays unread. */
export async function markAllRead(now = new Date()): Promise<number> {
  const { count } = await prisma.notice.updateMany({ where: { readAt: null, deliverAfter: { lte: now } }, data: { readAt: now } });
  return count;
}

export async function deleteNotice(id: number): Promise<void> {
  await prisma.notice.deleteMany({ where: { id } });
}

/** The person's own choice, stored and recorded: references only, as every audit row. */
export async function saveNoticePrefs(prefs: NoticePrefs): Promise<void> {
  await setNoticePrefsValue(prefs);
  await recordEvent({
    actor: 'user',
    action: 'notice.prefs.changed',
    entityType: 'settings',
    entityId: 'notices',
    details: {
      match: prefs.modes.match,
      pack: prefs.modes.pack,
      followUp: prefs.modes['follow-up'],
      minFit: prefs.minFit,
      quiet: prefs.quiet.enabled,
      digestHour: prefs.digestHour,
      telegram: prefs.channels.telegram,
      whatsapp: prefs.channels.whatsapp,
    },
  });
}

/** `cleanup-job.ts`: a notice is kept `NOTICE_KEEP_DAYS`, read or not. */
export async function forgetOldNotices(now = new Date()): Promise<number> {
  const { count } = await prisma.notice.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - NOTICE_KEEP_DAYS * DAY_MS) } } });
  return count;
}
