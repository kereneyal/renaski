// ADR 1010: "What needs attention today" (spec §7.10) and the timeline, as
// pure functions over rows the route reads. Days are calendar days in the
// dashboard's zone, written YYYY-MM-DD, the way a task's due day is stored.

import { z } from 'zod';
import type { StageTimeLine } from './stage-time';

/** How far ahead "Coming up" looks. */
const UPCOMING_DAYS = 7;
/** The timeline's length: the newest moves, the rest stay in the ledger. */
export const TIMELINE_LIMIT = 200;
const TITLE_MAX = 200;

export interface TaskItem {
  id: number;
  title: string;
  /** YYYY-MM-DD. */
  dueOn: string;
  jobId: number | null;
  jobTitle: string | null;
}

export interface CardItem {
  id: number;
  title: string;
  company: string;
  stage: string;
  line: StageTimeLine | null;
}

export interface Attention {
  overdue: TaskItem[];
  dueToday: TaskItem[];
  /** Cards on Ready to apply: the next step is the person's. */
  ready: CardItem[];
  /** Cards that have not moved for a while (`stage-time.ts` says stalled). */
  stalled: CardItem[];
  upcoming: TaskItem[];
}

/** The day a stored DATE names, as YYYY-MM-DD (Prisma reads a DATE as UTC midnight). */
export function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** YYYY-MM-DD plus whole days. */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return dayOf(d);
}

/**
 * Open tasks and board cards sorted into what needs the person today. A task
 * is overdue before today, due today, or coming up within a week; later ones
 * wait. A card on Ready to apply, or one that stalled, is listed once, the
 * ready card first.
 */
export function attention(tasks: readonly TaskItem[], cards: readonly CardItem[], today: string): Attention {
  const byDue = [...tasks].sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id);
  const horizon = addDays(today, UPCOMING_DAYS);
  const ready = cards.filter((c) => c.stage === 'ready');
  return {
    overdue: byDue.filter((task) => task.dueOn < today),
    dueToday: byDue.filter((task) => task.dueOn === today),
    upcoming: byDue.filter((task) => task.dueOn > today && task.dueOn <= horizon),
    ready,
    stalled: cards.filter((c) => c.stage !== 'ready' && c.line?.stale === true),
  };
}

const TaskFormSchema = z.object({
  title: z.string().trim().min(1).max(TITLE_MAX),
  dueOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((day) => !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && dayOf(new Date(`${day}T00:00:00Z`)) === day),
  jobId: z.coerce.number().int().positive().optional(),
  contactId: z.coerce.number().int().positive().optional(),
  priority: z.enum(['high', 'normal', 'low']).default('normal'),
});

export type TaskInput = z.infer<typeof TaskFormSchema>;

const given = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** A task form read back: the title, a real calendar day, its priority, and the job and contact it names if any; null when it is not one. */
export function parseTaskForm(form: Readonly<Record<string, unknown>>): TaskInput | null {
  const parsed = TaskFormSchema.safeParse({
    title: form.title,
    dueOn: form.dueOn,
    ...(given(form.jobId) ? { jobId: form.jobId } : {}),
    ...(given(form.contactId) ? { contactId: form.contactId } : {}),
    ...(given(form.priority) ? { priority: form.priority } : {}),
  });
  return parsed.success ? parsed.data : null;
}

const TaskEditSchema = TaskFormSchema.pick({ dueOn: true, priority: true });

/** A follow-up moved to another day or priority (ADR 1033); null when the form is not one. */
export function parseTaskEdit(form: Readonly<Record<string, unknown>>): z.infer<typeof TaskEditSchema> | null {
  const parsed = TaskEditSchema.safeParse({ dueOn: form.dueOn, ...(given(form.priority) ? { priority: form.priority } : {}) });
  return parsed.success ? parsed.data : null;
}

export interface TimelineEvent {
  jobId: number;
  jobTitle: string;
  company: string;
  fromStage: string | null;
  toStage: string | null;
  occurredOn: Date;
  recordedAt: Date;
}

export interface TimelineDay {
  day: string;
  events: TimelineEvent[];
}

/** The ledger's moves by day, newest day first and, inside a day, the latest write first. */
export function timelineDays(events: readonly TimelineEvent[]): TimelineDay[] {
  const sorted = [...events].sort(
    (a, b) => b.occurredOn.getTime() - a.occurredOn.getTime() || b.recordedAt.getTime() - a.recordedAt.getTime(),
  );
  const days: TimelineDay[] = [];
  for (const event of sorted) {
    const day = dayOf(event.occurredOn);
    const last = days.at(-1);
    if (last?.day === day) last.events.push(event);
    else days.push({ day, events: [event] });
  }
  return days;
}
