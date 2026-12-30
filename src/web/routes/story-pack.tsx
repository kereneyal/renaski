/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { prisma } from '../../db';
import { employerKey, hiringName } from '../../employer';
import { getRound, listStories } from '../../interviews/store';
import { listResearch, toResearchRecord } from '../../research/store';
import { isExpired } from '../../research/model';
import { AUDIENCES, audienceFor, isAudience, rewardedCompetencies, type Audience } from '../../stories/audiences';
import { postingTerms, rankStories } from '../../stories/match';
import { DELIVERIES, PACK_CANDIDATES, PACK_LANGUAGES, carryEdits, draftStoryPack, focusTermsFor, reassessStory, storiesBlock, supportOf, type Delivery, type PackCandidate, type PackFailure, type PackLanguage } from '../../stories/pack';
import { awaitingAnswer, draftNextTurn, draftPracticeFeedback, firstQuestion, readAnswer, type PracticeContext } from '../../stories/practice';
import { StoryPracticePage } from '../pages/story-practice';
import { ANSWER_LENGTHS, type AnswerLength } from '../../stories/quality';
import { StoryPackError, deletePack, latestHiringBrief, saveHiringBrief, deletePractice, editPackStory, getPack, getPractice, latestPackForRound, packVersions, practicesForRound, savePack, startPractice, storyEvidence, updatePractice, type PracticeRecord } from '../../stories/store';
import { StoryPackPage, type StoryPackContext } from '../pages/story-pack';
import { briefForPack, draftHiringBrief, evidenceShown } from '../../stories/hiring-brief';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { emitFeatureUsedTelemetry } from '../../telemetry/hooks';
import { onceGuard } from '../once-guard';
import { idParam } from '../params';
import { prepareFeedbackPrompt } from '../../telemetry/feedback';
import type { MessageKey } from '../../i18n/catalog';
import { t } from '../../i18n/t';
import { currentLocale } from '../../i18n/locale';

/** What the person reads when no pack came back: the reason the code could tell, never the reply. */
const PACK_FAILURE_MESSAGE = {
  no_answer: 'storyPack.flash.failedNoAnswer',
  cut_off: 'storyPack.flash.failedCutOff',
  malformed: 'storyPack.flash.failedMalformed',
  shape: 'storyPack.flash.failedShape',
  language: 'storyPack.flash.failedLanguage',
  empty: 'storyPack.flash.failedEmpty',
} as const satisfies Record<PackFailure, MessageKey>;

/*
 * The interview story pack (ADR 1057): Interview Context → Story Matching →
 * Personalized Story Pack, for one round of a job the person already tracks.
 * A GET reads and ranks, and spends nothing; the one AI call is the explicit
 * POST. Every write is the person's act; nothing here is sent, and no
 * canonical story or Career Master item is written.
 */

export const storyPackRoute = new Hono();

type Round = NonNullable<Awaited<ReturnType<typeof getRound>>>;

/** The posting's terms: the newest stored brief's keywords, else the title's words. */
async function termsFor(jobId: number, title: string): Promise<string[]> {
  const row = await prisma.postingBrief.findFirst({ where: { jobId }, orderBy: { createdAt: 'desc' }, select: { brief: true } });
  const kws = (row?.brief as { keywords?: { term?: unknown }[] } | null)?.keywords;
  const terms = Array.isArray(kws) ? kws.map((k) => (typeof k?.term === 'string' ? k.term : '')).filter(Boolean) : null;
  return postingTerms(terms, title);
}

async function currentResearch(companyName: string | null) {
  const key = companyName ? employerKey(companyName) : null;
  if (!key) return [];
  const now = new Date();
  const rows = await listResearch({ employerKey: key });
  return rows.filter((row) => {
    const rec = toResearchRecord(row);
    return rec.retiredAt === null && !isExpired(rec, now);
  });
}

const defaultLanguage = (): PackLanguage => {
  const l = currentLocale().split('-')[0] ?? 'en';
  return (PACK_LANGUAGES as readonly string[]).includes(l) ? (l as PackLanguage) : 'en';
};

/** The context the page shows and the POST reads: the round's facts, and the person's choices, prefilled. */
async function contextFor(round: Round, override: { audience?: string; interviewerRole?: string }): Promise<StoryPackContext> {
  const companyName = hiringName(round.job.employer, round.job.company);
  const latest = await latestPackForRound(round.id);
  const interviewerRole = override.interviewerRole ?? latest?.interviewerRole ?? null;
  const guess = audienceFor({ interviewerRole, interviewers: round.interviewers, roundKind: round.kind });
  const chosen = override.audience && isAudience(override.audience) ? override.audience : (latest?.audience ?? null);
  const audience: Audience = chosen ?? guess.audience;
  const [stories, evidence, terms] = await Promise.all([listStories(), storyEvidence(), termsFor(round.jobId, round.job.title)]);
  const ranked = rankStories(stories, evidence, { audience, terms });
  return {
    round,
    companyName,
    audience,
    audienceInferred: chosen === null,
    interviewerName: latest?.interviewerName ?? round.interviewers ?? null,
    interviewerRole,
    language: latest?.language ?? defaultLanguage(),
    answerLength: latest?.answerLength ?? 'standard',
    terms,
    rewarded: rewardedCompetencies(audience),
    ranked,
    evidence,
    bankSize: stories.filter((s) => s.status !== 'archived').length,
  };
}

storyPackRoute.get('/interviews/:id/stories', async (c) => {
  const id = idParam(c.req.param('id'));
  const round = Number.isNaN(id) ? null : await getRound(id);
  if (!round) return c.notFound();
  const versionId = idParam(c.req.query('version'));
  const [context, latest, versions, hiringBrief] = await Promise.all([
    contextFor(round, { audience: c.req.query('audience'), interviewerRole: c.req.query('interviewerRole') }),
    latestPackForRound(round.id),
    packVersions(round.id),
    latestHiringBrief(round.jobId),
  ]);
  const shown = !Number.isNaN(versionId) ? await getPack(versionId) : latest;
  const pack = shown && shown.roundId === round.id ? shown : latest;
  const feedbackAllowed = pack !== null ? await prepareFeedbackPrompt('story') : false;
  return c.html(<StoryPackPage context={context} pack={pack} latestId={latest?.id ?? null} versions={versions} hiringBrief={hiringBrief} flash={parseFlashCookie(c.req.header('cookie'))} feedbackAllowed={feedbackAllowed} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

const GenerateSchema = z.object({
  audience: z.enum(AUDIENCES),
  interviewerName: z.string().trim().max(200).optional(),
  interviewerRole: z.string().trim().max(200).optional(),
  language: z.enum(PACK_LANGUAGES).default('en'),
  answerLength: z.enum(ANSWER_LENGTHS).default('standard'),
  delivery: z.enum(DELIVERIES).default('spoken'),
});

storyPackRoute.post('/interviews/:id/stories', onceGuard((c) => `story-pack:${c.req.param('id')}`, (c) => `/interviews/${c.req.param('id')}/stories`), async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/interviews/${id}/stories`;
  const round = await getRound(id);
  if (!round) return c.notFound();
  const parsed = GenerateSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('storyPack.flash.invalid'));
  const f = parsed.data;
  const context = await contextFor(round, { audience: f.audience, interviewerRole: f.interviewerRole ?? '' });
  // Only stories with evidence and no number nothing backs go to the model.
  const candidates: PackCandidate[] = context.ranked
    .filter((m) => m.parts.evidence > 0)
    .slice(0, PACK_CANDIDATES)
    .map((m) => m.story);
  if (candidates.length === 0) return flashRedirect(back, 'err', t('storyPack.flash.noStories'));
  try {
    const [job, research, previous, hiringBrief] = await Promise.all([
      prisma.job.findUnique({ where: { id: round.jobId }, select: { description: true } }),
      currentResearch(context.companyName),
      latestPackForRound(id),
      latestHiringBrief(round.jobId),
    ]);
    const input = {
      jobTitle: round.job.title,
      companyName: context.companyName,
      roundKind: round.kind,
      audience: f.audience,
      interviewerName: f.interviewerName || null,
      interviewerRole: f.interviewerRole || null,
      language: f.language,
      delivery: f.delivery as Delivery,
      posting: job?.description ?? '',
      research: research.map((r) => ({ subject: r.subject, statement: r.statement })),
      roundNotes: round.prep,
      candidates,
      evidence: context.evidence,
      hiringBrief: hiringBrief ? briefForPack(hiringBrief.brief) : [],
    };
    let reason: PackFailure = 'no_answer';
    const draft = await draftStoryPack(input, context.terms, undefined, { jobId: round.jobId }, (r) => { reason = r; });
    if (!draft) return flashRedirect(back, 'err', t(PACK_FAILURE_MESSAGE[reason]));
    const usable = new Set(candidates.map((s) => s.id));
    const pack = carryEdits(previous?.pack ?? null, draft.pack, usable);
    const storyIds = pack.stories.map((s) => s.storyId);
    const careerItemIds = [...new Set(candidates.filter((s) => storyIds.includes(s.id)).flatMap((s) => s.careerItemIds))];
    await savePack(id, round.jobId, {
      model: draft.model,
      audience: f.audience,
      interviewerName: input.interviewerName,
      interviewerRole: input.interviewerRole,
      language: f.language,
      answerLength: f.answerLength,
      brief: draft.brief,
      pack,
      refs: { jobId: round.jobId, storyIds: candidates.map((s) => s.id), careerItemIds, researchIds: research.map((r) => r.id) },
    });
    void emitFeatureUsedTelemetry('story_bank');
    return flashRedirect(back, 'ok', t('storyPack.flash.generated'));
  } catch {
    return flashRedirect(back, 'err', t('storyPack.flash.failed'));
  }
});

/*
 * ADR 1059: the Hiring Intelligence Brief for this round's job. One explicit
 * POST, one call; it reads the posting and the person's verified evidence,
 * and the story pack reads it back on its next generation.
 */
const BriefSchema = z.object({ language: z.enum(PACK_LANGUAGES).default('en') });

storyPackRoute.post('/interviews/:id/stories/hiring-brief', onceGuard((c) => `hiring-brief:${c.req.param('id')}`, (c) => `/interviews/${c.req.param('id')}/stories#hiring-brief`), async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/interviews/${id}/stories#hiring-brief`;
  const round = await getRound(id);
  if (!round) return c.notFound();
  const parsed = BriefSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('storyPack.flash.invalid'));
  try {
    const [job, evidence] = await Promise.all([prisma.job.findUnique({ where: { id: round.jobId }, select: { description: true } }), storyEvidence()]);
    const input = { jobTitle: round.job.title, companyName: hiringName(round.job.employer, round.job.company), language: parsed.data.language, posting: job?.description ?? '', evidence };
    const draft = await draftHiringBrief(input, undefined, { jobId: round.jobId });
    if (!draft) return flashRedirect(back, 'err', t('storyPack.flash.briefFailed'));
    const shown = evidenceShown(evidence);
    await saveHiringBrief(round.jobId, {
      model: draft.model,
      language: parsed.data.language,
      brief: draft.brief,
      refs: { careerItemIds: shown.filter((e) => e.source === 'career').map((e) => e.id), claimIds: shown.filter((e) => e.source === 'claim').map((e) => e.id) },
    });
    return flashRedirect(back, 'ok', t('storyPack.flash.briefGenerated'));
  } catch {
    return flashRedirect(back, 'err', t('storyPack.flash.briefFailed'));
  }
});

const EditSchema = z.object({ short: z.string().max(8_000).default(''), standard: z.string().max(8_000).default(''), deep: z.string().max(8_000).default(''), rev: z.coerce.number().int().min(0) });

storyPackRoute.post('/interviews/:id/stories/:packId/story/:storyId', async (c) => {
  const id = idParam(c.req.param('id'));
  const packId = idParam(c.req.param('packId'));
  const storyId = idParam(c.req.param('storyId'));
  if ([id, packId, storyId].some(Number.isNaN)) return c.notFound();
  const pack = await getPack(packId);
  if (!pack || pack.roundId !== id) return c.notFound();
  const back = `/interviews/${id}/stories?version=${packId}#pack-story-${storyId}`;
  const current = pack.pack.stories.find((s) => s.storyId === storyId);
  if (!current) return c.notFound();
  const parsed = EditSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('storyPack.flash.invalid'));
  const [stories, evidence, round] = await Promise.all([listStories(), storyEvidence(), getRound(id)]);
  const story = stories.find((s) => s.id === storyId);
  // The canonical story may have been deleted since: its support is then only what the pack said.
  const support = story ? supportOf(story, evidence) : '';
  const terms = round ? await termsFor(round.jobId, round.job.title) : [];
  const texts = Object.fromEntries(ANSWER_LENGTHS.map((l) => [l, parsed.data[l]])) as Record<AnswerLength, string>;
  try {
    await editPackStory(packId, reassessStory(current, texts, support, focusTermsFor(terms, pack.brief.competencies)), parsed.data.rev);
    return flashRedirect(back, 'ok', t('storyPack.flash.saved'));
  } catch (err) {
    if (err instanceof StoryPackError && err.code === 'stale') return flashRedirect(back, 'err', t('storyPack.flash.stale'));
    return flashRedirect(back, 'err', t('storyPack.flash.invalid'));
  }
});

storyPackRoute.post('/interviews/:id/stories/:packId/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  const packId = idParam(c.req.param('packId'));
  if (Number.isNaN(id) || Number.isNaN(packId)) return c.notFound();
  const pack = await getPack(packId);
  if (!pack || pack.roundId !== id) return c.notFound();
  await deletePack(packId);
  return flashRedirect(`/interviews/${id}/stories`, 'ok', t('storyPack.flash.deleted'));
});

/*
 * ADR 1058: text interview practice. Starting a session spends nothing (the
 * first question is the pack's); each answer is read by code, then one call
 * asks the next question; finishing is one call for the feedback. The
 * stories practised are the round's pack's when there is one, else the bank's
 * best for this function — the same stories serve every round and stage.
 */

async function practiceContext(round: Round, audience: Audience, language: PackLanguage): Promise<{ ctx: PracticeContext; packId: number | null; first: string }> {
  const context = await contextFor(round, { audience });
  const pack = await latestPackForRound(round.id);
  const inPack = new Set(pack?.pack.stories.map((s) => s.storyId) ?? []);
  const usable = context.ranked.filter((m) => m.parts.evidence > 0).map((m) => m.story);
  const stories: PackCandidate[] = inPack.size > 0 ? usable.filter((s) => inPack.has(s.id)) : usable.slice(0, PACK_CANDIDATES);
  const job = await prisma.job.findUnique({ where: { id: round.jobId }, select: { description: true } });
  const ctx: PracticeContext = {
    jobTitle: round.job.title,
    companyName: context.companyName,
    roundKind: round.kind,
    audience,
    language,
    storiesText: storiesBlock(stories, context.evidence),
    support: stories.map((s) => supportOf(s, context.evidence)).join('\n'),
    focusTerms: focusTermsFor(context.terms, pack?.brief.competencies.length ? pack.brief.competencies : context.rewarded),
    posting: job?.description ?? '',
  };
  return { ctx, packId: pack?.id ?? null, first: firstQuestion(pack) };
}

const practiceBack = (roundId: number, pid?: number) => `/interviews/${roundId}/practice${pid ? `?session=${pid}` : ''}`;

storyPackRoute.get('/interviews/:id/practice', async (c) => {
  const id = idParam(c.req.param('id'));
  const round = Number.isNaN(id) ? null : await getRound(id);
  if (!round) return c.notFound();
  const [context, sessions] = await Promise.all([contextFor(round, {}), practicesForRound(round.id)]);
  const want = idParam(c.req.query('session'));
  const session = sessions.find((s) => s.id === want) ?? sessions.find((s) => s.status === 'open') ?? null;
  return c.html(<StoryPracticePage context={context} sessions={sessions} session={session} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

const StartSchema = z.object({ audience: z.enum(AUDIENCES), language: z.enum(PACK_LANGUAGES).default('en') });

storyPackRoute.post('/interviews/:id/practice', async (c) => {
  const id = idParam(c.req.param('id'));
  const round = Number.isNaN(id) ? null : await getRound(id);
  if (!round) return c.notFound();
  const parsed = StartSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(practiceBack(id), 'err', t('storyPack.flash.invalid'));
  const { packId, first } = await practiceContext(round, parsed.data.audience, parsed.data.language);
  const row = await startPractice(id, round.jobId, { packId, audience: parsed.data.audience, language: parsed.data.language, first: { role: 'interviewer', text: first, kind: 'question' } });
  return flashRedirect(practiceBack(id, row.id), 'ok', t('practice.flash.started'));
});

/** The session a POST names, on this round, or null. */
async function sessionFor(c: { req: { param: (k: string) => string } }): Promise<{ round: Round; session: PracticeRecord } | null> {
  const id = idParam(c.req.param('id'));
  const pid = idParam(c.req.param('pid'));
  if (Number.isNaN(id) || Number.isNaN(pid)) return null;
  const [round, session] = await Promise.all([getRound(id), getPractice(pid)]);
  return round && session && session.roundId === id ? { round, session } : null;
}

/** Ask the next interviewer turn and store it; false when the engine gave nothing. */
async function askNext(round: Round, session: PracticeRecord): Promise<boolean> {
  const { ctx } = await practiceContext(round, session.audience, session.language);
  const next = await draftNextTurn(ctx, session.turns, undefined, { jobId: round.jobId });
  if (!next) return false;
  await updatePractice(session.id, session.rev, { turns: [...session.turns, next.turn], model: next.model });
  return true;
}

const AnswerSchema = z.object({ answer: z.string().max(8_000).default(''), rev: z.coerce.number().int().min(0) });

storyPackRoute.post('/interviews/:id/practice/:pid/answer', onceGuard((c) => `practice:${c.req.param('pid')}`, (c) => practiceBack(Number(c.req.param('id')), Number(c.req.param('pid')))), async (c) => {
  const found = await sessionFor(c);
  if (!found) return c.notFound();
  const { round, session } = found;
  const back = practiceBack(round.id, session.id) + '#turns';
  const parsed = AnswerSchema.safeParse(await c.req.parseBody());
  if (!parsed.success || !parsed.data.answer.trim()) return flashRedirect(back, 'err', t('practice.flash.noAnswer'));
  if (session.status !== 'open' || !awaitingAnswer(session.turns) || parsed.data.rev !== session.rev) return flashRedirect(back, 'err', t('practice.flash.stale'));
  try {
    const { ctx } = await practiceContext(round, session.audience, session.language);
    const saved = await updatePractice(session.id, session.rev, { turns: [...session.turns, readAnswer(parsed.data.answer, ctx)] });
    const ok = await askNext(round, saved);
    return ok ? c.redirect(back, 303) : flashRedirect(back, 'err', t('practice.flash.noTurn'));
  } catch (err) {
    if (err instanceof StoryPackError) return flashRedirect(back, 'err', t('practice.flash.stale'));
    return flashRedirect(back, 'err', t('practice.flash.noTurn'));
  }
});

storyPackRoute.post('/interviews/:id/practice/:pid/next', onceGuard((c) => `practice:${c.req.param('pid')}`, (c) => practiceBack(Number(c.req.param('id')), Number(c.req.param('pid')))), async (c) => {
  const found = await sessionFor(c);
  if (!found) return c.notFound();
  const { round, session } = found;
  const back = practiceBack(round.id, session.id) + '#turns';
  const last = session.turns[session.turns.length - 1];
  if (session.status !== 'open' || last?.role !== 'candidate') return flashRedirect(back, 'err', t('practice.flash.stale'));
  try {
    return (await askNext(round, session)) ? c.redirect(back, 303) : flashRedirect(back, 'err', t('practice.flash.noTurn'));
  } catch {
    return flashRedirect(back, 'err', t('practice.flash.noTurn'));
  }
});

storyPackRoute.post('/interviews/:id/practice/:pid/finish', onceGuard((c) => `practice:${c.req.param('pid')}`, (c) => practiceBack(Number(c.req.param('id')), Number(c.req.param('pid')))), async (c) => {
  const found = await sessionFor(c);
  if (!found) return c.notFound();
  const { round, session } = found;
  const back = practiceBack(round.id, session.id);
  if (session.status !== 'open') return flashRedirect(back, 'err', t('practice.flash.stale'));
  if (!session.turns.some((t) => t.role === 'candidate')) return flashRedirect(back, 'err', t('practice.flash.answerFirst'));
  try {
    const { ctx } = await practiceContext(round, session.audience, session.language);
    const result = await draftPracticeFeedback(ctx, session.turns, undefined, { jobId: round.jobId });
    if (!result) return flashRedirect(back, 'err', t('practice.flash.noFeedback'));
    await updatePractice(session.id, session.rev, { turns: session.turns, feedback: result.feedback, model: result.model });
    return flashRedirect(back + '#feedback', 'ok', t('practice.flash.finished'));
  } catch {
    return flashRedirect(back, 'err', t('practice.flash.noFeedback'));
  }
});

storyPackRoute.post('/interviews/:id/practice/:pid/delete', async (c) => {
  const found = await sessionFor(c);
  if (!found) return c.notFound();
  await deletePractice(found.session.id);
  return flashRedirect(practiceBack(found.round.id), 'ok', t('practice.flash.deleted'));
});
