import type { InterviewPrep, InterviewRehearsal, InterviewRound, Offer, StarStory } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { gateFacts, toRecord } from '../claims/store';
import { usableExternally } from '../claims/model';
import { factCheck, type FactCheckResult } from '../resume/fact-check';
import { t } from '../i18n/t';
import { appendInterviewNote, OfferFieldsSchema, RoundFieldsSchema, StoryFieldsSchema, thankYouDay, type OfferFields, type RoundFields, type StoryInput } from './model';
import { PrepFieldsSchema, type InterviewPrepDraft, type InterviewPrepFields, type PrepEvidenceRefs } from './prep';
import { questionKey, type RehearsalEvidenceRefs, type RehearsalReviewDraft } from './rehearsal';
import { missingFollowUpTitles } from './follow-up-lines';
import { cleanCompetencies } from '../stories/competencies';
import { usableAsResumeFact } from '../career/model';
import { statusAfterEdit, verifyBlockers, type StoryDraft, type StoryEvidence, type StoryState } from '../stories/model';
import type { GeneratedStoryDraft } from '../stories/generate';

/*
 * Interviews and offers (ADR 1016): the only file that touches
 * `interview_round`, `star_story` and `offer`. Every write is the person's
 * own act from the page; nothing here sends anything. A thank-you note due
 * is a task on Today (ADR 1010), never a message.
 */

export class InterviewError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'invalid',
  ) {
    super(message);
    this.name = 'InterviewError';
  }
}

async function jobTitle(jobId: number): Promise<string> {
  const job = await prisma.job.findUnique({ where: { id: jobId }, select: { title: true } });
  if (!job) throw new InterviewError(`job ${jobId} not found`, 'not_found');
  return job.title;
}

/**
 * A new round; with `thankYouTask` and a time, the note due the day after
 * (in `zone`) lands on Today as a task.
 */
export async function createRound(jobId: number, input: RoundFields, thankYou: { task: boolean; zone: string }): Promise<InterviewRound> {
  const fields = RoundFieldsSchema.parse(input);
  const title = await jobTitle(jobId);
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.interviewRound.create({ data: { ...fields, jobId } });
    if (thankYou.task && fields.scheduledAt) {
      await tx.task.create({ data: { title: t('interviews.thankYouTask', { round: fields.name, job: title }), dueOn: thankYouDay(fields.scheduledAt, thankYou.zone), jobId } });
    }
    return created;
  });
  await recordEvent({ actor: 'user', action: 'interview.saved', entityType: 'interview', entityId: row.id, details: { job: jobId, kind: row.kind, created: true } });
  return row;
}

export async function editRound(id: number, input: RoundFields): Promise<InterviewRound> {
  const fields = RoundFieldsSchema.parse(input);
  const { count } = await prisma.interviewRound.updateMany({ where: { id }, data: fields });
  if (count === 0) throw new InterviewError(`round ${id} not found`, 'not_found');
  await recordEvent({ actor: 'user', action: 'interview.saved', entityType: 'interview', entityId: id, details: { outcome: fields.outcome } });
  return prisma.interviewRound.findUniqueOrThrow({ where: { id } });
}

export async function deleteRound(id: number): Promise<number> {
  const row = await prisma.interviewRound.findUnique({ where: { id }, select: { jobId: true } });
  if (!row) throw new InterviewError(`round ${id} not found`, 'not_found');
  await prisma.interviewRound.delete({ where: { id } });
  await recordEvent({ actor: 'user', action: 'interview.deleted', entityType: 'interview', entityId: id });
  return row.jobId;
}

export function listRounds() {
  return prisma.interviewRound.findMany({
    orderBy: [{ scheduledAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    include: { job: { select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } } },
  });
}

/** The rounds still ahead inside `until`, soonest first, whether each has a preparation pack (Today, ADR 1054). */
export function upcomingRounds(now: Date, until: Date, take: number) {
  return prisma.interviewRound.findMany({
    where: { outcome: 'pending', scheduledAt: { gte: now, lte: until } },
    orderBy: { scheduledAt: 'asc' },
    take,
    select: {
      id: true,
      name: true,
      scheduledAt: true,
      job: { select: { title: true, employer: true, company: { select: { name: true, atsType: true } } } },
      _count: { select: { prepPacks: true } },
    },
  });
}

/** One job's rounds, soonest first (ADR 1030's case file). */
export function roundsForJob(jobId: number) {
  return prisma.interviewRound.findMany({ where: { jobId }, orderBy: [{ scheduledAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }] });
}

export function getRound(id: number) {
  return prisma.interviewRound.findUnique({ where: { id }, include: { job: { select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } } } });
}

/**
 * Save only the notes the person reviewed and typed beside a SpeakApp
 * transcript. Reviewed follow-ups land in their own field (ADR 1047), kept
 * verbatim so the round page can turn each line into a local task on request.
 */
export async function addSpeakAppNotes(id: number, source: string, notes: { questionsAsked: string; feedback: string; followUps?: string }): Promise<InterviewRound> {
  const row = await prisma.interviewRound.findUnique({ where: { id } });
  if (!row) throw new InterviewError(`round ${id} not found`, 'not_found');
  const followUpsNote = notes.followUps?.trim() ?? '';
  if (!notes.questionsAsked.trim() && !notes.feedback.trim() && !followUpsNote) throw new InterviewError('no reviewed notes supplied', 'invalid');
  let questionsAsked: string | null;
  let feedback: string | null;
  let followUps: string | null;
  try {
    questionsAsked = appendInterviewNote(row.questionsAsked, source, notes.questionsAsked);
    feedback = appendInterviewNote(row.feedback, source, notes.feedback);
    followUps = appendInterviewNote(row.followUps, source, followUpsNote);
  } catch {
    throw new InterviewError('reviewed notes are too long', 'invalid');
  }
  const saved = await prisma.interviewRound.update({ where: { id }, data: { questionsAsked, feedback, followUps } });
  await recordEvent({
    actor: 'user',
    action: 'interview.saved',
    entityType: 'interview',
    entityId: id,
    details: { source: 'speakapp', questions: Boolean(notes.questionsAsked.trim()), feedback: Boolean(notes.feedback.trim()), followUps: Boolean(followUpsNote) },
  });
  return saved;
}

/**
 * One round's follow-up tasks: every open one, then the most recently done,
 * open first (ADR 1047). The done stay in view so a tick can be taken back.
 */
export async function followUpTasksForRound(roundId: number): Promise<{ id: number; title: string; dueOn: Date; done: boolean }[]> {
  const [open, done] = await Promise.all([
    prisma.task.findMany({ where: { interviewRoundId: roundId, doneAt: null }, orderBy: [{ dueOn: 'asc' }, { id: 'asc' }], select: { id: true, title: true, dueOn: true } }),
    prisma.task.findMany({ where: { interviewRoundId: roundId, doneAt: { not: null } }, orderBy: { doneAt: 'desc' }, take: FOLLOW_UP_DONE_SHOWN, select: { id: true, title: true, dueOn: true } }),
  ]);
  return [
    ...open.map((r) => ({ id: r.id, title: r.title, dueOn: r.dueOn, done: false })),
    ...done.map((r) => ({ id: r.id, title: r.title, dueOn: r.dueOn, done: true })),
  ];
}

/** How many already-done follow-up tasks the round page keeps in view, newest first. */
const FOLLOW_UP_DONE_SHOWN = 10;

/**
 * Create local follow-up tasks from the lines the person chose on the round
 * page (ADR 1047). Each task is linked to the round and its job, so it shows on
 * the interview page, the job's Follow-ups rail and Today. Nothing is sent, no
 * outcome changes, and the titles are only lines already stored on the round —
 * the caller passes them through `pickFollowUpLines`, never free text.
 */
export async function createFollowUpTasks(roundId: number, titles: readonly string[], dueOn: Date): Promise<number> {
  if (titles.length === 0) return 0;
  const row = await prisma.interviewRound.findUnique({ where: { id: roundId }, select: { jobId: true } });
  if (!row) throw new InterviewError(`round ${roundId} not found`, 'not_found');
  // ADR 1051: retries and double-clicks must not duplicate a round's action.
  const existing = await prisma.task.findMany({ where: { interviewRoundId: roundId, title: { in: [...titles] } }, select: { title: true } });
  const fresh = missingFollowUpTitles(titles, existing.map((task) => task.title));
  if (fresh.length === 0) return 0;
  const { count } = await prisma.task.createMany({
    data: fresh.map((title) => ({ title, dueOn, jobId: row.jobId, interviewRoundId: roundId, priority: 'normal' })),
  });
  return count;
}

/** The claim ids a story names that exist, so a deleted claim is not kept as a dangling link. */
async function existingClaims(ids: readonly number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.claim.findMany({ where: { id: { in: [...ids] } }, select: { id: true } });
  const found = new Set(rows.map((r) => r.id));
  return ids.filter((id) => found.has(id));
}

/** The Career Master item ids a story names that exist, so a deleted item is not kept as a dangling link. */
async function existingItems(ids: readonly number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.careerItem.findMany({ where: { id: { in: [...ids] } }, select: { id: true } });
  const found = new Set(rows.map((r) => r.id));
  return ids.filter((id) => found.has(id));
}

/**
 * Save a story's words (ADR 1016, ADR 1057). The person's own act. An edit of
 * a verified story's facts returns it to draft (`statusAfterEdit`); every
 * edit moves `version`, and `expectedVersion`, when given, refuses an edit
 * made over a newer one.
 */
export async function saveStory(id: number | null, input: StoryInput, expectedVersion?: number): Promise<StarStory> {
  const parsed = StoryFieldsSchema.parse(input);
  const fields = { ...parsed, competencies: cleanCompetencies(parsed.competencies) };
  const links = { claimIds: await existingClaims(fields.claimIds), careerItemIds: await existingItems(fields.careerItemIds) };
  const data = { ...fields, ...links };
  let row: StarStory;
  if (id === null) {
    row = await prisma.starStory.create({ data });
  } else {
    const before = await prisma.starStory.findUnique({ where: { id } });
    if (!before) throw new InterviewError(`story ${id} not found`, 'not_found');
    if (expectedVersion !== undefined && before.version !== expectedVersion) throw new InterviewError(`story ${id} changed since it was read`, 'invalid');
    const status = statusAfterEdit(before, data);
    const { count } = await prisma.starStory.updateMany({
      where: { id, version: before.version },
      data: { ...data, status, verifiedAt: status === 'verified' ? before.verifiedAt : null, version: { increment: 1 } },
    });
    if (count === 0) throw new InterviewError(`story ${id} changed since it was read`, 'invalid');
    row = await prisma.starStory.findUniqueOrThrow({ where: { id } });
  }
  await recordEvent({ actor: 'user', action: 'story.saved', entityType: 'story', entityId: row.id, details: { claims: row.claimIds.length, items: row.careerItemIds.length, created: id === null } });
  return row;
}

/**
 * Move a story between draft, verified and archived (ADR 1057). Only the
 * person does this. Verifying is refused while `verifyBlockers` names
 * anything (the caller passes the evidence that exists now).
 */
export async function setStoryState(id: number, to: StoryState, expectedVersion: number, evidence: readonly StoryEvidence[]): Promise<StarStory> {
  const before = await prisma.starStory.findUnique({ where: { id } });
  if (!before) throw new InterviewError(`story ${id} not found`, 'not_found');
  if (before.version !== expectedVersion) throw new InterviewError(`story ${id} changed since it was read`, 'invalid');
  if (to === 'verified' && verifyBlockers(before, evidence).length > 0) throw new InterviewError(`story ${id} cannot be verified yet`, 'invalid');
  const { count } = await prisma.starStory.updateMany({
    where: { id, version: expectedVersion },
    data: { status: to, verifiedAt: to === 'verified' ? new Date() : null, version: { increment: 1 } },
  });
  if (count === 0) throw new InterviewError(`story ${id} changed since it was read`, 'invalid');
  await recordEvent({ actor: 'user', action: 'story.state.changed', entityType: 'story', entityId: id, details: { from: before.status, to } });
  return prisma.starStory.findUniqueOrThrow({ where: { id } });
}

/** Store first drafts read off Career Master (ADR 1057): drafts only, never verified. */
export async function createStoryDrafts(drafts: readonly StoryDraft[]): Promise<number> {
  if (drafts.length === 0) return 0;
  const { count } = await prisma.starStory.createMany({
    data: drafts.map((d) => ({ title: d.title, situation: d.situation, result: d.result, competencies: d.competencies, careerItemIds: d.careerItemIds, origin: 'career', status: 'draft' })),
  });
  await recordEvent({ actor: 'user', action: 'story.drafted', entityType: 'story', details: { count } });
  return count;
}

/** Store AI-generated story drafts with full STAR fields (ADR 1057): drafts only, never verified. */
export async function saveGeneratedDrafts(drafts: readonly GeneratedStoryDraft[]): Promise<number> {
  if (drafts.length === 0) return 0;
  const { count } = await prisma.starStory.createMany({
    data: drafts.map((d) => ({
      title: d.title,
      situation: d.situation,
      challenge: d.challenge,
      task: d.task,
      action: d.action,
      result: d.result,
      lessons: d.lessons,
      competencies: d.competencies,
      careerItemIds: d.careerItemIds,
      origin: 'generated',
      status: 'draft',
    })),
  });
  await recordEvent({ actor: 'user', action: 'story.drafted', entityType: 'story', details: { count, origin: 'generated' } });
  return count;
}

export function countVerifiedStories(): Promise<number> {
  return prisma.starStory.count({ where: { status: 'verified' } });
}

export async function deleteStory(id: number): Promise<void> {
  const { count } = await prisma.starStory.deleteMany({ where: { id } });
  if (count === 0) throw new InterviewError(`story ${id} not found`, 'not_found');
  await recordEvent({ actor: 'user', action: 'story.deleted', entityType: 'story', entityId: id });
}

export function listStories() {
  return prisma.starStory.findMany({ orderBy: { id: 'desc' } });
}

/**
 * What the fact gate reads in a story: its action and result against the
 * verified claims it names (and every verified one the person allows outside
 * use), and the gate's facts. A readout for the person; a story is never sent.
 */
export async function checkStory(story: Pick<StarStory, 'action' | 'result' | 'claimIds' | 'careerItemIds'>): Promise<FactCheckResult | null> {
  const text = [story.action, story.result].filter(Boolean).join('\n');
  if (!text) return null;
  const [claims, facts, items] = await Promise.all([
    prisma.claim.findMany({ where: { verificationStatus: 'verified' } }),
    gateFacts(),
    // ADR 1057: the confirmed, achieved Career Master items the story links back it too.
    story.careerItemIds.length ? prisma.careerItem.findMany({ where: { id: { in: story.careerItemIds } }, select: { text: true, status: true, evidenceLevel: true } }) : Promise.resolve([]),
  ]);
  const linked = new Set(story.claimIds);
  const sources = claims
    .map(toRecord)
    .filter((c) => linked.has(c.id) || usableExternally(c))
    .flatMap((c) => [c.canonicalText, ...c.approvedVariants])
    .concat(items.filter((i) => usableAsResumeFact(i as Parameters<typeof usableAsResumeFact>[0])).map((i) => i.text));
  return factCheck({ text, sources, facts });
}

/** One offer per job: the person's entry of what they were told, saved again as it changes. */
export async function saveOffer(jobId: number, input: OfferFields): Promise<Offer> {
  const fields = OfferFieldsSchema.parse(input);
  await jobTitle(jobId);
  const row = await prisma.offer.upsert({ where: { jobId }, create: { ...fields, jobId }, update: fields });
  await recordEvent({ actor: 'user', action: 'offer.saved', entityType: 'offer', entityId: row.id, details: { job: jobId, status: row.status } });
  return row;
}

export async function deleteOffer(id: number): Promise<void> {
  const { count } = await prisma.offer.deleteMany({ where: { id } });
  if (count === 0) throw new InterviewError(`offer ${id} not found`, 'not_found');
  await recordEvent({ actor: 'user', action: 'offer.deleted', entityType: 'offer', entityId: id });
}

export function offerForJob(jobId: number) {
  return prisma.offer.findUnique({ where: { jobId } });
}

export function listOffers() {
  return prisma.offer.findMany({ include: { job: { select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } } } } });
}

/*
 * Interview preparation packs (ADR 1048). A generated draft is the person's
 * own act (an explicit click); nothing here sends anything, writes Career
 * Master, or turns a draft into a fact. Each generation is a new version; the
 * earlier ones stay for auditability. Section edits move `rev` optimistically.
 */

export interface InterviewPrepRecord extends InterviewPrepFields {
  id: number;
  roundId: number;
  jobId: number;
  version: number;
  rev: number;
  model: string;
  evidenceRefs: PrepEvidenceRefs;
  createdAt: Date;
  updatedAt: Date;
}

function parseRefs(raw: string, jobId: number): PrepEvidenceRefs {
  try {
    const v = JSON.parse(raw) as Partial<PrepEvidenceRefs>;
    const nums = (a: unknown): number[] => (Array.isArray(a) ? a.filter((n): n is number => Number.isInteger(n)) : []);
    return { jobId: Number.isInteger(v.jobId) ? (v.jobId as number) : jobId, careerItemIds: nums(v.careerItemIds), researchIds: nums(v.researchIds) };
  } catch {
    return { jobId, careerItemIds: [], researchIds: [] };
  }
}

function toPrep(r: InterviewPrep): InterviewPrepRecord {
  return {
    id: r.id,
    roundId: r.roundId,
    jobId: r.jobId,
    version: r.version,
    rev: r.rev,
    model: r.model,
    roleSummary: r.roleSummary,
    fitPoints: r.fitPoints,
    likelyQuestions: r.likelyQuestions,
    suggestedStories: r.suggestedStories,
    gapsRisks: r.gapsRisks,
    questionsToAsk: r.questionsToAsk,
    evidenceRefs: parseRefs(r.evidenceRefs, r.jobId),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** The current (newest) prep pack for a round, or null if none has been generated. */
export async function latestPrepForRound(roundId: number): Promise<InterviewPrepRecord | null> {
  const row = await prisma.interviewPrep.findFirst({ where: { roundId }, orderBy: { version: 'desc' } });
  return row ? toPrep(row) : null;
}

export async function getPrep(id: number): Promise<InterviewPrepRecord | null> {
  const row = await prisma.interviewPrep.findUnique({ where: { id } });
  return row ? toPrep(row) : null;
}

/** Store a freshly generated draft as the round's next version. The evidence refs are kept for auditability. */
export async function savePrep(roundId: number, jobId: number, draft: InterviewPrepDraft, refs: PrepEvidenceRefs): Promise<InterviewPrepRecord> {
  const round = await prisma.interviewRound.findUnique({ where: { id: roundId }, select: { jobId: true } });
  if (!round) throw new InterviewError(`round ${roundId} not found`, 'not_found');
  const row = await prisma.$transaction(async (tx) => {
    const latest = await tx.interviewPrep.findFirst({ where: { roundId }, orderBy: { version: 'desc' }, select: { version: true } });
    const version = (latest?.version ?? 0) + 1;
    return tx.interviewPrep.create({
      data: {
        roundId,
        jobId,
        version,
        model: draft.model,
        roleSummary: draft.roleSummary,
        fitPoints: draft.fitPoints,
        likelyQuestions: draft.likelyQuestions,
        suggestedStories: draft.suggestedStories,
        gapsRisks: draft.gapsRisks,
        questionsToAsk: draft.questionsToAsk,
        evidenceRefs: JSON.stringify(refs),
      },
    });
  });
  await recordEvent({
    actor: 'user',
    action: 'interview.prep.generated',
    entityType: 'interview-prep',
    entityId: row.id,
    details: { round: roundId, job: jobId, version: row.version, evidence: refs.careerItemIds.length, research: refs.researchIds.length },
  });
  return toPrep(row);
}

/** The person's edit of the draft's sections, in place, under the optimistic `rev` lock. */
export async function editPrep(id: number, fields: InterviewPrepFields, expectedRev: number): Promise<InterviewPrepRecord> {
  const parsed = PrepFieldsSchema.parse(fields);
  const current = await prisma.interviewPrep.findUnique({ where: { id } });
  if (!current) throw new InterviewError(`prep ${id} not found`, 'not_found');
  if (current.rev !== expectedRev) throw new InterviewError('the pack changed since this page was opened', 'invalid');
  const { count } = await prisma.interviewPrep.updateMany({ where: { id, rev: expectedRev }, data: { ...parsed, rev: { increment: 1 } } });
  if (count === 0) throw new InterviewError('the pack changed since this page was opened', 'invalid');
  await recordEvent({ actor: 'user', action: 'interview.prep.edited', entityType: 'interview-prep', entityId: id, details: { round: current.roundId } });
  return toPrep((await prisma.interviewPrep.findUnique({ where: { id } }))!);
}

/** Delete one prep pack version. Returns the round it belonged to. */
export async function deletePrep(id: number): Promise<number> {
  const row = await prisma.interviewPrep.findUnique({ where: { id }, select: { roundId: true } });
  if (!row) throw new InterviewError(`prep ${id} not found`, 'not_found');
  await prisma.interviewPrep.delete({ where: { id } });
  await recordEvent({ actor: 'user', action: 'interview.prep.deleted', entityType: 'interview-prep', entityId: id, details: { round: row.roundId } });
  return row.roundId;
}

/*
 * Interview answer rehearsals (ADR 1049). Each stored row is one reviewed
 * attempt: the question, the candidate's answer and the evidence-aware review
 * it earned. A review is created only on the person's explicit click; nothing
 * here sends anything, writes Career Master, or turns a review into a fact.
 * Attempts on one question (same `questionKey`) are versioned, so progress can
 * be compared; a later attempt is a new version, never an overwrite.
 */

export interface InterviewRehearsalRecord {
  id: number;
  roundId: number;
  jobId: number;
  promptId: number | null;
  question: string;
  questionKey: string;
  version: number;
  answer: string;
  model: string;
  structure: string;
  relevance: string;
  strengths: string;
  risky: string;
  missing: string;
  improved: string;
  evidenceRefs: RehearsalEvidenceRefs;
  createdAt: Date;
  updatedAt: Date;
}

function parseRehearsalRefs(raw: string, jobId: number): RehearsalEvidenceRefs {
  try {
    const v = JSON.parse(raw) as Partial<RehearsalEvidenceRefs>;
    const ids = Array.isArray(v.careerItemIds) ? v.careerItemIds.filter((n): n is number => Number.isInteger(n)) : [];
    return { jobId: Number.isInteger(v.jobId) ? (v.jobId as number) : jobId, careerItemIds: ids };
  } catch {
    return { jobId, careerItemIds: [] };
  }
}

function toRehearsal(r: InterviewRehearsal): InterviewRehearsalRecord {
  return {
    id: r.id,
    roundId: r.roundId,
    jobId: r.jobId,
    promptId: r.promptId,
    question: r.question,
    questionKey: r.questionKey,
    version: r.version,
    answer: r.answer,
    model: r.model,
    structure: r.structure,
    relevance: r.relevance,
    strengths: r.strengths,
    risky: r.risky,
    missing: r.missing,
    improved: r.improved,
    evidenceRefs: parseRehearsalRefs(r.evidenceRefs, r.jobId),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** Every rehearsal attempt for a round, newest first — the page groups them by question to compare progress. */
export async function rehearsalsForRound(roundId: number): Promise<InterviewRehearsalRecord[]> {
  const rows = await prisma.interviewRehearsal.findMany({ where: { roundId }, orderBy: [{ questionKey: 'asc' }, { version: 'desc' }] });
  return rows.map(toRehearsal);
}

export async function getRehearsal(id: number): Promise<InterviewRehearsalRecord | null> {
  const row = await prisma.interviewRehearsal.findUnique({ where: { id } });
  return row ? toRehearsal(row) : null;
}

/**
 * Store a reviewed attempt as the next version for its question. `question` is
 * the verbatim text the person rehearsed; `promptId` is the prep pack version
 * it was drawn from (or null for a typed-in question). The evidence refs are
 * kept so the evidence boundary can be traced.
 */
export async function saveRehearsal(
  roundId: number,
  jobId: number,
  promptId: number | null,
  question: string,
  answer: string,
  review: RehearsalReviewDraft,
  refs: RehearsalEvidenceRefs,
): Promise<InterviewRehearsalRecord> {
  const round = await prisma.interviewRound.findUnique({ where: { id: roundId }, select: { jobId: true } });
  if (!round) throw new InterviewError(`round ${roundId} not found`, 'not_found');
  const key = questionKey(question);
  const row = await prisma.$transaction(async (tx) => {
    const latest = await tx.interviewRehearsal.findFirst({ where: { roundId, questionKey: key }, orderBy: { version: 'desc' }, select: { version: true } });
    const version = (latest?.version ?? 0) + 1;
    return tx.interviewRehearsal.create({
      data: {
        roundId,
        jobId,
        promptId,
        question: question.slice(0, 2_000),
        questionKey: key,
        version,
        answer: answer.slice(0, 12_000),
        model: review.model,
        structure: review.structure,
        relevance: review.relevance,
        strengths: review.strengths,
        risky: review.risky,
        missing: review.missing,
        improved: review.improved,
        evidenceRefs: JSON.stringify(refs),
      },
    });
  });
  await recordEvent({
    actor: 'user',
    action: 'interview.rehearsal.reviewed',
    entityType: 'interview-rehearsal',
    entityId: row.id,
    details: { round: roundId, job: jobId, version: row.version, evidence: refs.careerItemIds.length },
  });
  return toRehearsal(row);
}

/** Delete one rehearsal attempt. Returns the round it belonged to. */
export async function deleteRehearsal(id: number): Promise<number> {
  const row = await prisma.interviewRehearsal.findUnique({ where: { id }, select: { roundId: true } });
  if (!row) throw new InterviewError(`rehearsal ${id} not found`, 'not_found');
  await prisma.interviewRehearsal.delete({ where: { id } });
  await recordEvent({ actor: 'user', action: 'interview.rehearsal.deleted', entityType: 'interview-rehearsal', entityId: id, details: { round: row.roundId } });
  return row.roundId;
}
