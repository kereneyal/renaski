import type { HiringBrief as HiringBriefRow, InterviewStoryPack } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { confirmedItems } from '../career/store';
import { usableAsResumeFact } from '../career/model';
import { isAudience, type Audience } from './audiences';
import { PACK_LANGUAGES, type PackLanguage, type PackStory, type StoryBrief, type StoryPackContent } from './pack';
import { ANSWER_LENGTHS, type AnswerLength } from './quality';
import type { PracticeFeedback, PracticeTurn } from './practice';
import type { InterviewPractice } from '../generated/prisma/client';
import type { StoryEvidence } from './model';
import { readHiringBrief, type HiringBrief } from './hiring-brief';

/*
 * Story packs (ADR 1057), practice sessions (ADR 1058) and hiring briefs
 * (ADR 1059): the only file that touches `interview_story_pack`,
 * `interview_practice` and `hiring_brief`.
 * A generation is the person's explicit act and a new version; an edit lands
 * on its version under an optimistic `rev`. Nothing here writes a canonical
 * story (interviews/store.ts owns `star_story`), Career Master, or sends
 * anything.
 */

export class StoryPackError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'stale',
  ) {
    super(message);
    this.name = 'StoryPackError';
  }
}

export interface PackEvidenceRefs {
  jobId: number;
  storyIds: number[];
  careerItemIds: number[];
  researchIds: number[];
}

export interface StoryPackRecord {
  id: number;
  roundId: number;
  jobId: number;
  version: number;
  rev: number;
  model: string;
  audience: Audience;
  interviewerName: string | null;
  interviewerRole: string | null;
  language: PackLanguage;
  answerLength: AnswerLength;
  brief: StoryBrief;
  pack: StoryPackContent;
  evidenceRefs: PackEvidenceRefs;
  createdAt: Date;
}

/**
 * Everything a story may lean on: the person's confirmed, achieved Career
 * Master items (`usableAsResumeFact`) and their verified claims. A target, a
 * plan or a draft item is never evidence.
 */
export async function storyEvidence(): Promise<StoryEvidence[]> {
  const [items, claims] = await Promise.all([
    confirmedItems(),
    prisma.claim.findMany({ where: { verificationStatus: 'verified' }, select: { id: true, canonicalText: true } }),
  ]);
  return [
    ...items.filter((i) => usableAsResumeFact(i)).map((i): StoryEvidence => ({ source: 'career', id: i.id, text: i.text, level: i.evidenceLevel })),
    ...claims.map((c): StoryEvidence => ({ source: 'claim', id: c.id, text: c.canonicalText, level: 'verified' })),
  ];
}

const nums = (a: unknown): number[] => (Array.isArray(a) ? a.filter((n): n is number => Number.isInteger(n)) : []);

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const EMPTY_BRIEF: StoryBrief = { winningPoint: '', competencies: [], interviewerPriorities: [], strengths: [], gaps: [], likelyQuestions: [] };
const EMPTY_PACK: StoryPackContent = {
  introduction: { text: '', quality: { overall: 0, dims: { relevance: 0, evidence: 0, impact: 0, structure: 0, clarity: 0 }, issues: [], blocked: false } },
  stories: [],
  questionMap: [],
  talkingPoints: [],
  objections: [],
  questionsToAsk: [],
  cheatSheet: [],
};

function toRecord(r: InterviewStoryPack): StoryPackRecord {
  const refs = parseJson<Partial<PackEvidenceRefs>>(r.evidenceRefs, {});
  return {
    id: r.id,
    roundId: r.roundId,
    jobId: r.jobId,
    version: r.version,
    rev: r.rev,
    model: r.model,
    audience: isAudience(r.audience) ? r.audience : 'other',
    interviewerName: r.interviewerName,
    interviewerRole: r.interviewerRole,
    language: (PACK_LANGUAGES as readonly string[]).includes(r.language) ? (r.language as PackLanguage) : 'en',
    answerLength: (ANSWER_LENGTHS as readonly string[]).includes(r.answerLength) ? (r.answerLength as AnswerLength) : 'standard',
    brief: { ...EMPTY_BRIEF, ...parseJson<Partial<StoryBrief>>(r.brief, {}) },
    pack: { ...EMPTY_PACK, ...parseJson<Partial<StoryPackContent>>(r.pack, {}) },
    evidenceRefs: { jobId: r.jobId, storyIds: nums(refs.storyIds), careerItemIds: nums(refs.careerItemIds), researchIds: nums(refs.researchIds) },
    createdAt: r.createdAt,
  };
}

export async function latestPackForRound(roundId: number): Promise<StoryPackRecord | null> {
  const row = await prisma.interviewStoryPack.findFirst({ where: { roundId }, orderBy: { version: 'desc' } });
  return row ? toRecord(row) : null;
}

export async function getPack(id: number): Promise<StoryPackRecord | null> {
  const row = await prisma.interviewStoryPack.findUnique({ where: { id } });
  return row ? toRecord(row) : null;
}

/** Earlier versions for a round, newest first: their number and when. */
export function packVersions(roundId: number) {
  return prisma.interviewStoryPack.findMany({ where: { roundId }, orderBy: { version: 'desc' }, select: { id: true, version: true, createdAt: true, audience: true } });
}

export interface NewPack {
  model: string;
  audience: Audience;
  interviewerName: string | null;
  interviewerRole: string | null;
  language: PackLanguage;
  answerLength: AnswerLength;
  brief: StoryBrief;
  pack: StoryPackContent;
  refs: PackEvidenceRefs;
}

export async function savePack(roundId: number, jobId: number, p: NewPack): Promise<StoryPackRecord> {
  const row = await prisma.$transaction(async (tx) => {
    const last = await tx.interviewStoryPack.findFirst({ where: { roundId }, orderBy: { version: 'desc' }, select: { version: true } });
    return tx.interviewStoryPack.create({
      data: {
        roundId,
        jobId,
        version: (last?.version ?? 0) + 1,
        model: p.model,
        audience: p.audience,
        interviewerName: p.interviewerName,
        interviewerRole: p.interviewerRole,
        language: p.language,
        answerLength: p.answerLength,
        brief: JSON.stringify(p.brief),
        pack: JSON.stringify(p.pack),
        evidenceRefs: JSON.stringify(p.refs),
      },
    });
  });
  await recordEvent({ actor: 'user', action: 'interview.storypack.generated', entityType: 'interview', entityId: roundId, details: { version: row.version, stories: p.pack.stories.length, audience: p.audience } });
  return toRecord(row);
}

/** Replace one story's telling on a version; `expectedRev` refuses an edit made over a newer one. */
export async function editPackStory(id: number, story: PackStory, expectedRev: number): Promise<StoryPackRecord> {
  const current = await getPack(id);
  if (!current) throw new StoryPackError(`pack ${id} not found`, 'not_found');
  if (current.rev !== expectedRev) throw new StoryPackError(`pack ${id} changed`, 'stale');
  const stories = current.pack.stories.map((s) => (s.storyId === story.storyId ? story : s));
  const { count } = await prisma.interviewStoryPack.updateMany({ where: { id, rev: expectedRev }, data: { pack: JSON.stringify({ ...current.pack, stories }), rev: { increment: 1 } } });
  if (count === 0) throw new StoryPackError(`pack ${id} changed`, 'stale');
  await recordEvent({ actor: 'user', action: 'interview.storypack.edited', entityType: 'interview', entityId: current.roundId, details: { version: current.version } });
  return (await getPack(id))!;
}

export async function deletePack(id: number): Promise<number> {
  const row = await prisma.interviewStoryPack.findUnique({ where: { id }, select: { roundId: true } });
  if (!row) throw new StoryPackError(`pack ${id} not found`, 'not_found');
  await prisma.interviewStoryPack.delete({ where: { id } });
  await recordEvent({ actor: 'user', action: 'interview.storypack.deleted', entityType: 'interview', entityId: row.roundId });
  return row.roundId;
}

/*
 * Practice sessions (ADR 1058). Each answer and each interviewer turn lands
 * under an optimistic `rev`, so a double press cannot write a turn twice.
 */

export interface PracticeRecord {
  id: number;
  roundId: number;
  jobId: number;
  packId: number | null;
  audience: Audience;
  language: PackLanguage;
  status: 'open' | 'finished';
  turns: PracticeTurn[];
  feedback: PracticeFeedback | null;
  model: string;
  rev: number;
  createdAt: Date;
  updatedAt: Date;
}

function toPractice(r: InterviewPractice): PracticeRecord {
  return {
    id: r.id,
    roundId: r.roundId,
    jobId: r.jobId,
    packId: r.packId,
    audience: isAudience(r.audience) ? r.audience : 'other',
    language: (PACK_LANGUAGES as readonly string[]).includes(r.language) ? (r.language as PackLanguage) : 'en',
    status: r.status === 'finished' ? 'finished' : 'open',
    turns: parseJson<PracticeTurn[]>(r.turns, []),
    feedback: r.feedback ? parseJson<PracticeFeedback | null>(r.feedback, null) : null,
    model: r.model,
    rev: r.rev,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export async function practicesForRound(roundId: number): Promise<PracticeRecord[]> {
  const rows = await prisma.interviewPractice.findMany({ where: { roundId }, orderBy: { id: 'desc' } });
  return rows.map(toPractice);
}

export async function getPractice(id: number): Promise<PracticeRecord | null> {
  const row = await prisma.interviewPractice.findUnique({ where: { id } });
  return row ? toPractice(row) : null;
}

export async function startPractice(roundId: number, jobId: number, p: { packId: number | null; audience: Audience; language: PackLanguage; first: PracticeTurn }): Promise<PracticeRecord> {
  const row = await prisma.interviewPractice.create({ data: { roundId, jobId, packId: p.packId, audience: p.audience, language: p.language, turns: JSON.stringify([p.first]) } });
  await recordEvent({ actor: 'user', action: 'interview.practice.started', entityType: 'interview', entityId: roundId, details: { practice: row.id, audience: p.audience } });
  return toPractice(row);
}

/** Write the session's turns (and, when finishing, its feedback) over the rev it was read at. */
export async function updatePractice(id: number, expectedRev: number, data: { turns: PracticeTurn[]; model?: string; feedback?: PracticeFeedback }): Promise<PracticeRecord> {
  const { count } = await prisma.interviewPractice.updateMany({
    where: { id, rev: expectedRev, status: 'open' },
    data: {
      turns: JSON.stringify(data.turns),
      ...(data.model ? { model: data.model } : {}),
      ...(data.feedback ? { feedback: JSON.stringify(data.feedback), status: 'finished' } : {}),
      rev: { increment: 1 },
    },
  });
  if (count === 0) throw new StoryPackError(`practice ${id} changed`, 'stale');
  const row = (await getPractice(id))!;
  if (data.feedback) await recordEvent({ actor: 'user', action: 'interview.practice.finished', entityType: 'interview', entityId: row.roundId, details: { practice: id, answers: data.turns.filter((t) => t.role === 'candidate').length } });
  return row;
}

export async function deletePractice(id: number): Promise<number> {
  const row = await prisma.interviewPractice.findUnique({ where: { id }, select: { roundId: true } });
  if (!row) throw new StoryPackError(`practice ${id} not found`, 'not_found');
  await prisma.interviewPractice.delete({ where: { id } });
  await recordEvent({ actor: 'user', action: 'interview.practice.deleted', entityType: 'interview', entityId: row.roundId });
  return row.roundId;
}

/*
 * Hiring Intelligence Briefs (ADR 1059): one per job, a new version per
 * generation, shared by every round of the job.
 */

export interface HiringBriefRecord {
  id: number;
  jobId: number;
  version: number;
  model: string;
  language: PackLanguage;
  brief: HiringBrief;
  createdAt: Date;
}

function toBrief(r: HiringBriefRow): HiringBriefRecord {
  return {
    id: r.id,
    jobId: r.jobId,
    version: r.version,
    model: r.model,
    language: (PACK_LANGUAGES as readonly string[]).includes(r.language) ? (r.language as PackLanguage) : 'en',
    brief: readHiringBrief(parseJson<unknown>(r.brief, null)),
    createdAt: r.createdAt,
  };
}

export async function latestHiringBrief(jobId: number): Promise<HiringBriefRecord | null> {
  const row = await prisma.hiringBrief.findFirst({ where: { jobId }, orderBy: { version: 'desc' } });
  return row ? toBrief(row) : null;
}

export async function saveHiringBrief(jobId: number, b: { model: string; language: PackLanguage; brief: HiringBrief; refs: { careerItemIds: number[]; claimIds: number[] } }): Promise<HiringBriefRecord> {
  const row = await prisma.$transaction(async (tx) => {
    const last = await tx.hiringBrief.findFirst({ where: { jobId }, orderBy: { version: 'desc' }, select: { version: true } });
    return tx.hiringBrief.create({ data: { jobId, version: (last?.version ?? 0) + 1, model: b.model, language: b.language, brief: JSON.stringify(b.brief), evidenceRefs: JSON.stringify(b.refs) } });
  });
  await recordEvent({ actor: 'user', action: 'interview.hiringbrief.generated', entityType: 'job', entityId: jobId, details: { version: row.version, strengths: b.brief.positioning.strengths.length } });
  return toBrief(row);
}
