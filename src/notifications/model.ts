import { z } from 'zod';
import { zonedParts } from '../user-schedule';

/*
 * Local notifications (ADR 1026), pure. A notice is a row in this install's
 * own inbox: nothing here sends, and no chat, mail or system service is
 * touched. What arrives, when it shows and what counts as the same notice
 * twice is decided here; `store.ts` only writes what this module planned.
 */

export const NOTICE_KINDS = ['match', 'pack', 'follow-up'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** instant: shows as it arrives (after quiet hours); digest: waits for the digest hour, shown as one group; off: never stored. */
export const NOTICE_MODES = ['instant', 'digest', 'off'] as const;
export type NoticeMode = (typeof NOTICE_MODES)[number];

const DEFAULT_QUIET_FROM = 22;
const DEFAULT_QUIET_TO = 7;
const DEFAULT_DIGEST_HOUR = 8;
/** How long a notice is kept, read or not (`cleanup-job.ts`). */
export const NOTICE_KEEP_DAYS = 90;
/** The inbox lists this many at most; the rest are counted. */
export const INBOX_LIMIT = 100;

const QUARTER_MS = 15 * 60 * 1000;
/** Two days of quarter hours: every hour of the day comes round inside it, DST included. */
const SEARCH_STEPS = 2 * 24 * 4;

/** Chat channels a notice could go to (ADR 1028). Nothing here sends: `preview` shows on the page what a message would say. */
export const CHAT_CHANNELS = ['telegram', 'whatsapp'] as const;
export type ChatChannel = (typeof CHAT_CHANNELS)[number];
export const CHANNEL_MODES = ['off', 'preview'] as const;
export type ChannelMode = (typeof CHANNEL_MODES)[number];

const Hour = z.number().int().min(0).max(23);
const Mode = z.enum(NOTICE_MODES);

const NoticePrefsSchema = z.object({
  modes: z
    .object({
      match: Mode.default('instant'),
      pack: Mode.default('instant'),
      'follow-up': Mode.default('digest'),
    })
    .prefault({}),
  /** A match under this fit is not a notice; null = every match the search keeps. */
  minFit: z.number().int().min(0).max(100).nullable().default(null),
  quiet: z
    .object({
      enabled: z.boolean().default(false),
      from: Hour.default(DEFAULT_QUIET_FROM),
      to: Hour.default(DEFAULT_QUIET_TO),
    })
    .prefault({}),
  digestHour: Hour.default(DEFAULT_DIGEST_HOUR),
  /** Feature flags, off by default. There is no live mode: a real channel needs an ADR, the secret store and an approval first. */
  channels: z
    .object({
      telegram: z.enum(CHANNEL_MODES).default('off'),
      whatsapp: z.enum(CHANNEL_MODES).default('off'),
    })
    .prefault({}),
});
export type NoticePrefs = z.infer<typeof NoticePrefsSchema>;

export function defaultNoticePrefs(): NoticePrefs {
  return NoticePrefsSchema.parse({});
}

/** A stored value that no longer reads is the defaults, never an error a page shows. */
export function parseNoticePrefs(raw: unknown): NoticePrefs {
  const parsed = NoticePrefsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : defaultNoticePrefs();
}

/** Quiet hours run from `from` up to, not including, `to`; 22 → 7 wraps past midnight. Equal ends are no quiet hours. */
export function inQuietHours(hour: number, quiet: NoticePrefs['quiet']): boolean {
  if (!quiet.enabled || quiet.from === quiet.to) return false;
  return quiet.from < quiet.to ? hour >= quiet.from && hour < quiet.to : hour >= quiet.from || hour < quiet.to;
}

/**
 * The first instant after `now` at which the clock in `zone` turns `hour`.
 * Walked in quarter hours, so a half-hour zone and a DST change land on the
 * real turn; an hour a DST change skips gives the next day's.
 */
export function nextHourStart(now: Date, zone: string, hour: number): Date {
  let at = Math.floor(now.getTime() / QUARTER_MS) * QUARTER_MS;
  let before = zonedParts(new Date(at), zone).hour;
  for (let i = 0; i < SEARCH_STEPS; i++) {
    at += QUARTER_MS;
    const h = zonedParts(new Date(at), zone).hour;
    if (h === hour && before !== hour) return new Date(at);
    before = h;
  }
  return new Date(now.getTime() + 24 * 60 * 60 * 1000);
}

/** When the hour `now` is in began, in `zone`: every digest notice of one hour shares it, so they read as one group. */
export function currentHourStart(now: Date, zone: string): Date {
  const hour = zonedParts(now, zone).hour;
  let at = Math.floor(now.getTime() / QUARTER_MS) * QUARTER_MS;
  while (zonedParts(new Date(at - QUARTER_MS), zone).hour === hour) at -= QUARTER_MS;
  return new Date(at);
}

export interface NoticeEvent {
  kind: NoticeKind;
  /** What makes two events the same notice (`matchKey`, `packKey`, `followUpKey`). */
  key: string;
  /** Data: a posting's or a task's own title. */
  title: string;
  company: string | null;
  jobId: number | null;
  taskId: number | null;
  fit: number | null;
  /** A follow-up's day (YYYY-MM-DD). */
  dueOn: string | null;
}

export interface NoticePlan {
  deliverAfter: Date;
  viaDigest: boolean;
}

/** When an event shows in the inbox, or null when the person asked not to have it. */
export function planNotice(event: NoticeEvent, prefs: NoticePrefs, now: Date, zone: string): NoticePlan | null {
  const mode = prefs.modes[event.kind];
  if (mode === 'off') return null;
  if (event.kind === 'match' && prefs.minFit !== null && (event.fit === null || event.fit < prefs.minFit)) return null;
  const hour = zonedParts(now, zone).hour;
  if (mode === 'digest') {
    return { deliverAfter: hour === prefs.digestHour ? currentHourStart(now, zone) : nextHourStart(now, zone, prefs.digestHour), viaDigest: true };
  }
  if (inQuietHours(hour, prefs.quiet)) return { deliverAfter: nextHourStart(now, zone, prefs.quiet.to), viaDigest: false };
  return { deliverAfter: now, viaDigest: false };
}

/** One notice a role: another source's copy of a posting already noticed is the same notice. */
export function matchKey(jobId: number, crossListedOfJobId: number | null): string {
  return `match:${crossListedOfJobId ?? jobId}`;
}

/** A pack prepared again is news again; the same preparation is not. */
export function packKey(packId: number, finishedAt: Date): string {
  return `pack:${packId}:${finishedAt.toISOString()}`;
}

/** A follow-up moved to another day is due again on that day. */
export function followUpKey(taskId: number, dueOn: string): string {
  return `follow-up:${taskId}:${dueOn}`;
}

/** The calendar day an instant falls on in `zone`, as YYYY-MM-DD. */
export function dayInZone(at: Date, zone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export interface DueTask {
  id: number;
  title: string;
  dueOn: string;
  jobId: number | null;
}

/** Open follow-ups due today or earlier, as events. A task done is not passed in. */
export function followUpEvents(tasks: readonly DueTask[], today: string): NoticeEvent[] {
  return tasks
    .filter((task) => task.dueOn <= today)
    .map((task) => ({
      kind: 'follow-up' as const,
      key: followUpKey(task.id, task.dueOn),
      title: task.title,
      company: null,
      jobId: task.jobId,
      taskId: task.id,
      fit: null,
      dueOn: task.dueOn,
    }));
}

export interface NoticeRow {
  id: number;
  kind: NoticeKind;
  title: string;
  company: string | null;
  jobId: number | null;
  taskId: number | null;
  fit: number | null;
  dueOn: string | null;
  viaDigest: boolean;
  deliverAfter: Date;
  readAt: Date | null;
}

export interface DigestGroup {
  at: Date;
  notices: NoticeRow[];
  counts: Record<NoticeKind, number>;
}

export interface Inbox {
  /** Shown one by one, newest first. */
  instant: NoticeRow[];
  /** Digest notices that are due, one group per digest hour, newest first. */
  digests: DigestGroup[];
  unread: number;
  /** Not shown yet: waiting for quiet hours to end or for the digest hour. */
  waiting: number;
  /** The earliest time one of them shows. */
  nextAt: Date | null;
}

const emptyCounts = (): Record<NoticeKind, number> => ({ match: 0, pack: 0, 'follow-up': 0 });

/** What the inbox shows at `now`: due notices split into the instant list and the digest groups. */
export function inboxView(rows: readonly NoticeRow[], now: Date): Inbox {
  const due = rows.filter((r) => r.deliverAfter.getTime() <= now.getTime());
  const later = rows.filter((r) => r.deliverAfter.getTime() > now.getTime());
  const newestFirst = (a: NoticeRow, b: NoticeRow): number => b.deliverAfter.getTime() - a.deliverAfter.getTime() || b.id - a.id;
  const groups = new Map<number, DigestGroup>();
  for (const row of due.filter((r) => r.viaDigest).sort(newestFirst)) {
    const at = row.deliverAfter.getTime();
    const group = groups.get(at) ?? { at: row.deliverAfter, notices: [], counts: emptyCounts() };
    group.notices.push(row);
    group.counts[row.kind]++;
    groups.set(at, group);
  }
  const nextAt = later.reduce<Date | null>((min, r) => (min === null || r.deliverAfter < min ? r.deliverAfter : min), null);
  return {
    instant: due.filter((r) => !r.viaDigest).sort(newestFirst),
    digests: [...groups.values()].sort((a, b) => b.at.getTime() - a.at.getTime()),
    unread: due.filter((r) => r.readAt === null).length,
    waiting: later.length,
    nextAt,
  };
}

const formHour = (value: unknown): number | null => {
  const n = typeof value === 'string' && /^\d{1,2}$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : null;
};

const formMode = (value: unknown): NoticeMode | null =>
  typeof value === 'string' && (NOTICE_MODES as readonly string[]).includes(value) ? (value as NoticeMode) : null;

/** The preferences form, read whole: one field it cannot read and nothing is saved. The channel flags have a form of their own. */
export function prefsFromForm(form: Record<string, unknown>): Omit<NoticePrefs, 'channels'> | null {
  const match = formMode(form['mode.match']);
  const pack = formMode(form['mode.pack']);
  const followUp = formMode(form['mode.follow-up']);
  const from = formHour(form.quietFrom);
  const to = formHour(form.quietTo);
  const digestHour = formHour(form.digestHour);
  const fitText = typeof form.minFit === 'string' ? form.minFit.trim() : '';
  const minFit = fitText === '' ? null : /^\d{1,3}$/.test(fitText) && Number(fitText) <= 100 ? Number(fitText) : NaN;
  if (!match || !pack || !followUp || from === null || to === null || digestHour === null || Number.isNaN(minFit)) return null;
  return {
    modes: { match, pack, 'follow-up': followUp },
    minFit,
    quiet: { enabled: form.quiet === 'on', from, to },
    digestHour,
  };
}

/** An hour as the form and the page write it: 07:00. */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

/** The channel flags' form: a value it does not know saves nothing. */
export function channelsFromForm(form: Record<string, unknown>): NoticePrefs['channels'] | null {
  const read = (value: unknown): ChannelMode | null =>
    typeof value === 'string' && (CHANNEL_MODES as readonly string[]).includes(value) ? (value as ChannelMode) : null;
  const telegram = read(form['channel.telegram']);
  const whatsapp = read(form['channel.whatsapp']);
  return telegram && whatsapp ? { telegram, whatsapp } : null;
}
