/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { prisma } from '../../db';
import { hiringName } from '../../employer';
import { OFFER_STATUSES, ROUND_KINDS, ROUND_OUTCOMES, WORK_MODES, compareOffers, parseDay, wallTimeToUtc, type OfferFields, type RoundFields } from '../../interviews/model';
import { InterviewError, checkStory, countVerifiedStories, createFollowUpTasks, createStoryDrafts, saveGeneratedDrafts, setStoryState, createRound, deleteOffer, deletePrep, deleteRehearsal, deleteRound, deleteStory, editPrep, editRound, followUpTasksForRound, getPrep, getRehearsal, getRound, latestPrepForRound, listOffers, listRounds, listStories, rehearsalsForRound, savePrep, saveOffer, saveRehearsal, saveStory } from '../../interviews/store';
import { draftGeneratedStories } from '../../stories/generate';
import { followUpLines, pickFollowUpLines } from '../../interviews/follow-up-lines';
import { draftInterviewPrep, type InterviewPrepFields, type PrepEvidence, type PrepEvidenceRefs, type PrepInput, type PrepResearch } from '../../interviews/prep';
import { draftRehearsalReview, questionKey, rehearsalQuestionsFromPrep, type RehearsalEvidenceRefs } from '../../interviews/rehearsal';
import { postInterviewActionCenter } from '../../interviews/post-interview';
import { confirmedItems } from '../../career/store';
import { usableAsResumeFact } from '../../career/model';
import { listResearch, toResearchRecord } from '../../research/store';
import { getCompanyCompSummaries } from '../../compensation/store';
import { isExpired } from '../../research/model';
import { employerKey } from '../../employer';
import { toStringArray } from '../../text-utils';
import { dayIn } from '../applications-export';
import { dayOf } from '../today';
import { InterviewsPage, OffersPage, RoundPage } from '../pages/interviews';
import { STORY_FILTERS, StoryBankPage, type StoryCardView, type StoryFilter } from '../pages/story-bank';
import { STORY_STATES, clarifications, displayOf, draftsFromCareer, linkedEvidence, verifyBlockers, type StoryDisplay, type StoryEvidence } from '../../stories/model';
import { latestPackForRound, storyEvidence } from '../../stories/store';
import { prepareFeedbackPrompt } from '../../telemetry/feedback';
import type { StarStory } from '../../generated/prisma/client';
import type { FactCheckResult } from '../../resume/fact-check';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { onceGuard } from '../once-guard';
import { displayZone } from '../display-zone';
import { idParam } from '../params';
import { t } from '../../i18n/t';

/*
 * Interviews, STAR stories and offers (ADR 1016). Every POST is the person's
 * own act; nothing here sends anything.
 */

export const interviewsRoute = new Hono();

const JOB_CHOICES = 100;

/** The postings a round or an offer may be about: the latest, dismissed ones left out. */
async function jobChoices() {
  const jobs = await prisma.job.findMany({
    where: { status: { not: 'DISMISSED' } },
    orderBy: { id: 'desc' },
    take: JOB_CHOICES,
    select: { id: true, title: true, employer: true, company: { select: { name: true, atsType: true } } },
  });
  return jobs.map((j) => ({ id: j.id, title: j.title, company: hiringName(j.employer, j.company) }));
}

const RoundFormSchema = z.object({
  name: z.string(),
  kind: z.enum(ROUND_KINDS),
  scheduledAt: z.string().optional(),
  interviewers: z.string().optional(),
  prep: z.string().optional(),
  questionsAsked: z.string().optional(),
  feedback: z.string().optional(),
  followUps: z.string().optional(),
  outcome: z.enum(ROUND_OUTCOMES).default('pending'),
});

const roundFields = (f: z.infer<typeof RoundFormSchema>): RoundFields => ({
  name: f.name,
  kind: f.kind,
  scheduledAt: wallTimeToUtc(f.scheduledAt, displayZone()),
  interviewers: f.interviewers ?? null,
  prep: f.prep ?? null,
  questionsAsked: f.questionsAsked ?? null,
  feedback: f.feedback ?? null,
  followUps: f.followUps ?? null,
  outcome: f.outcome,
});

interviewsRoute.get('/interviews', async (c) => {
  const [rounds, jobs] = await Promise.all([listRounds(), jobChoices()]);
  const preselect = idParam(c.req.query('job'));
  return c.html(<InterviewsPage rounds={rounds} jobs={jobs} preselect={Number.isNaN(preselect) ? null : preselect} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, {
    'Set-Cookie': clearFlashCookie(),
  });
});

interviewsRoute.post('/interviews', async (c) => {
  const body = await c.req.parseBody();
  const parsed = RoundFormSchema.safeParse(body);
  const jobId = idParam(typeof body.jobId === 'string' ? body.jobId : undefined);
  if (!parsed.success || Number.isNaN(jobId)) return flashRedirect('/interviews', 'err', t('interviews.flash.invalid'));
  try {
    const row = await createRound(jobId, roundFields(parsed.data), { task: body.thankYouTask === '1', zone: displayZone() });
    return flashRedirect(`/interviews/${row.id}`, 'ok', t('interviews.flash.added'));
  } catch {
    return flashRedirect('/interviews', 'err', t('interviews.flash.invalid'));
  }
});

const STORY_CLAIM_CHOICES = 200;

const StoryFormSchema = z.object({
  title: z.string(),
  situation: z.string().optional(),
  challenge: z.string().optional(),
  task: z.string().optional(),
  action: z.string().optional(),
  result: z.string().optional(),
  lessons: z.string().optional(),
  version: z.coerce.number().int().min(0).optional(),
});

/** The bank's stories as cards: state, linked evidence, what blocks verifying, the questions to ask (ADR 1057). */
function storyViews(stories: StarStory[], evidence: StoryEvidence[], gates: (FactCheckResult | null)[]): StoryCardView[] {
  return stories.map((story, i) => ({
    story,
    display: displayOf(story, evidence),
    linked: linkedEvidence(story, evidence),
    blockers: verifyBlockers(story, evidence),
    questions: clarifications(story, evidence),
    gate: gates[i] ?? null,
  }));
}

const DISPLAY_RANK: Record<StoryDisplay, number> = { verified: 0, draft: 1, incomplete: 2, archived: 3 };

interviewsRoute.get('/interviews/stories', async (c) => {
  const raw = c.req.query('state') ?? 'active';
  const filter: StoryFilter = (STORY_FILTERS as readonly string[]).includes(raw) ? (raw as StoryFilter) : 'active';
  const [stories, claims, evidence, items] = await Promise.all([
    listStories(),
    prisma.claim.findMany({ where: { verificationStatus: 'verified' }, orderBy: { id: 'desc' }, take: STORY_CLAIM_CHOICES, select: { id: true, canonicalText: true } }),
    storyEvidence(),
    confirmedItems(),
  ]);
  const gates = await Promise.all(stories.map((s) => checkStory(s)));
  const all = storyViews(stories, evidence, gates).sort((a, b) => DISPLAY_RANK[a.display] - DISPLAY_RANK[b.display] || b.story.id - a.story.id);
  const counts: Record<StoryFilter, number> = {
    active: all.filter((v) => v.display !== 'archived').length,
    verified: all.filter((v) => v.display === 'verified').length,
    draft: all.filter((v) => v.display === 'draft' || v.display === 'incomplete').length,
    archived: all.filter((v) => v.display === 'archived').length,
  };
  const views = all.filter((v) => (filter === 'active' ? v.display !== 'archived' : filter === 'draft' ? v.display === 'draft' || v.display === 'incomplete' : v.display === filter));
  const usableItems = items.filter((i) => usableAsResumeFact(i));
  const draftable = draftsFromCareer(usableItems, stories).length;
  const generateHint: 'ok' | 'no-items' | 'no-confirmed' = usableItems.length > 0 ? 'ok' : items.length === 0 ? 'no-items' : 'no-confirmed';
  return c.html(<StoryBankPage views={views} counts={counts} filter={filter} evidence={evidence} claims={claims} draftable={draftable} generateHint={generateHint} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, {
    'Set-Cookie': clearFlashCookie(),
  });
});

const ids = (v: unknown) =>
  toStringArray(v)
    .map((x) => idParam(x))
    .filter((n) => !Number.isNaN(n));

async function postStory(id: number | null, body: Record<string, string | File | (string | File)[]>) {
  const parsed = StoryFormSchema.safeParse(Object.fromEntries(Object.entries(body).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])));
  const back = id === null ? '/interviews/stories' : `/interviews/stories#story-${id}`;
  if (!parsed.success) return flashRedirect(back, 'err', t('interviews.flash.storyInvalid'));
  const f = parsed.data;
  try {
    const row = await saveStory(
      id,
      {
        title: f.title,
        situation: f.situation ?? null,
        challenge: f.challenge ?? null,
        task: f.task ?? null,
        action: f.action ?? null,
        result: f.result ?? null,
        lessons: f.lessons ?? null,
        claimIds: ids(body.claimIds),
        careerItemIds: ids(body.careerItemIds),
        competencies: toStringArray(body.competencies),
      },
      id === null ? undefined : f.version,
    );
    return flashRedirect(`/interviews/stories#story-${row.id}`, 'ok', t('interviews.flash.storySaved'));
  } catch (err) {
    if (err instanceof InterviewError && err.code === 'not_found') return flashRedirect('/interviews/stories', 'err', t('interviews.flash.notFound'));
    if (err instanceof InterviewError && err.code === 'invalid') return flashRedirect(back, 'err', t('stories.flash.stale'));
    return flashRedirect(back, 'err', t('interviews.flash.storyInvalid'));
  }
}

interviewsRoute.post('/interviews/stories', async (c) => postStory(null, await c.req.parseBody({ all: true })));

// ADR 1057: first drafts read off the person's confirmed, achieved Career Master items. Drafts only.
interviewsRoute.post('/interviews/stories/draft', onceGuard(() => 'story-drafts', () => '/interviews/stories'), async (c) => {
  const [items, stories] = await Promise.all([confirmedItems(), listStories()]);
  const count = await createStoryDrafts(draftsFromCareer(items.filter((i) => usableAsResumeFact(i)), stories));
  return flashRedirect('/interviews/stories?state=draft', 'ok', t('stories.flash.drafted', { count }));
});

// AI-powered story generation (ADR 1057): discovers 5-10 candidates from confirmed Career Master evidence.
interviewsRoute.post('/interviews/stories/generate', onceGuard(() => 'story-generate', () => '/interviews/stories'), async (c) => {
  const items = await confirmedItems();
  if (items.length === 0) return flashRedirect('/interviews/stories', 'warn', t('stories.flash.generateNoItems'));
  const usable = items.filter((i) => usableAsResumeFact(i));
  if (usable.length === 0) return flashRedirect('/interviews/stories', 'warn', t('stories.flash.generateNoConfirmed'));
  const [existing, claimRows] = await Promise.all([
    listStories(),
    prisma.claim.findMany({ where: { verificationStatus: 'verified' }, select: { id: true, canonicalText: true }, take: 200 }),
  ]);
  const existingTitles = existing.map((s) => s.title);
  const drafts = await draftGeneratedStories(usable, existingTitles, claimRows);
  if (drafts.length === 0) return flashRedirect('/interviews/stories', 'warn', t('stories.flash.generateFailed'));
  const count = await saveGeneratedDrafts(drafts);
  return flashRedirect('/interviews/stories?state=draft', 'ok', t('stories.flash.generated', { count: String(count) }));
});

const StateFormSchema = z.object({ to: z.enum(STORY_STATES), version: z.coerce.number().int().min(0) });

interviewsRoute.post('/interviews/stories/:id/state', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/interviews/stories#story-${id}`;
  const parsed = StateFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('interviews.flash.storyInvalid'));
  try {
    await setStoryState(id, parsed.data.to, parsed.data.version, await storyEvidence());
    return flashRedirect(back, 'ok', t(`stories.flash.state.${parsed.data.to}`));
  } catch (err) {
    if (err instanceof InterviewError && err.code === 'not_found') return flashRedirect('/interviews/stories', 'err', t('interviews.flash.notFound'));
    return flashRedirect(back, 'err', t(parsed.data.to === 'verified' ? 'stories.flash.cannotVerify' : 'stories.flash.stale'));
  }
});

interviewsRoute.post('/interviews/stories/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  return postStory(id, await c.req.parseBody({ all: true }));
});

interviewsRoute.post('/interviews/stories/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  try {
    await deleteStory(id);
  } catch {
    return flashRedirect('/interviews/stories', 'err', t('interviews.flash.notFound'));
  }
  return flashRedirect('/interviews/stories', 'ok', t('interviews.flash.storyDeleted'));
});

interviewsRoute.get('/interviews/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const round = Number.isNaN(id) ? null : await getRound(id);
  if (!round) return c.notFound();
  const zone = displayZone();
  const [candidates, tasks, prep, attempts, usableEvidence, speakAppLinks, storyPack, verifiedStories] = await Promise.all([
    Promise.resolve(followUpLines(round.followUps)),
    followUpTasksForRound(round.id),
    latestPrepForRound(round.id),
    rehearsalsForRound(round.id),
    usableEvidenceFor(),
    prisma.speakAppRecording.count({ where: { confirmedRoundId: round.id, state: 'linked' } }),
    latestPackForRound(round.id),
    countVerifiedStories(),
  ]);
  const followUp = {
    candidates,
    tasks: tasks.map((task) => ({ id: task.id, title: task.title, dueOn: dayOf(task.dueOn), done: task.done })),
    today: dayIn(new Date(), zone),
  };
  const rehearsal = {
    attempts,
    questions: rehearsalQuestionsFromPrep(prep?.likelyQuestions),
    prefill: rehearsalPrefill(c.req.query('q'), c.req.query('rehearseFrom'), attempts),
    hasEvidence: usableEvidence.length > 0,
  };
  const actionCenter = postInterviewActionCenter({
    linkedToSpeakApp: speakAppLinks > 0,
    jobTitle: round.job.title,
    companyName: hiringName(round.job.employer, round.job.company),
    interviewers: round.interviewers,
    questionsAsked: round.questionsAsked,
    feedback: round.feedback,
    followUps: round.followUps,
  });
  const prepFeedbackAllowed = prep !== null ? await prepareFeedbackPrompt('interview_prep') : false;
  const debriefFeedbackAllowed =
    round.feedback || round.questionsAsked || round.followUps
      ? await prepareFeedbackPrompt('debrief')
      : false;
  return c.html(<RoundPage round={round} zone={zone} followUp={followUp} prep={prep} rehearsal={rehearsal} actionCenter={actionCenter} storyPack={storyPack ? { version: storyPack.version, stories: storyPack.pack.stories.length, audience: storyPack.audience } : null} verifiedStories={verifiedStories} flash={parseFlashCookie(c.req.header('cookie'))} prepFeedbackAllowed={prepFeedbackAllowed} debriefFeedbackAllowed={debriefFeedbackAllowed} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

/** The compose box's starting values: a chosen suggestion (`?q=`), or a past attempt reopened to try again (`?rehearseFrom=`). */
function rehearsalPrefill(q: string | undefined, from: string | undefined, attempts: Awaited<ReturnType<typeof rehearsalsForRound>>): { question: string; answer: string } {
  const fromId = from ? idParam(from) : NaN;
  if (!Number.isNaN(fromId)) {
    const prior = attempts.find((a) => a.id === fromId);
    if (prior) return { question: prior.question, answer: prior.answer };
  }
  return { question: (q ?? '').slice(0, 2_000), answer: '' };
}

/*
 * ADR 1048: the interview preparation pack. Generation happens only on this
 * explicit POST. The draft rests on the job, the company's current research and
 * the person's confirmed, achieved-result Career Master evidence (and nothing
 * else about the candidate). It is stored as a new version, editable in place,
 * and never sent, never a verified claim, never written back to Career Master.
 */

/** Assemble the evidence the draft may use: the posting, current company research, and usable career items. */
async function loadPrepInput(round: NonNullable<Awaited<ReturnType<typeof getRound>>>): Promise<{ input: PrepInput; refs: PrepEvidenceRefs }> {
  const companyName = hiringName(round.job.employer, round.job.company);
  const key = companyName ? employerKey(companyName) : null;
  const now = new Date();
  const [job, researchRows, items] = await Promise.all([
    prisma.job.findUnique({ where: { id: round.jobId }, select: { description: true } }),
    key ? listResearch({ employerKey: key }) : Promise.resolve([]),
    confirmedItems(),
  ]);
  const research: PrepResearch[] = researchRows
    .filter((row) => {
      const rec = toResearchRecord(row);
      return rec.retiredAt === null && !isExpired(rec, now);
    })
    .map((row) => ({ id: row.id, subject: row.subject, statement: row.statement }));
  const evidence: PrepEvidence[] = items
    .filter((item) => usableAsResumeFact(item))
    .map((item) => ({ id: item.id, kind: item.kind, text: item.text, employer: item.employer, role: item.role }));
  const input: PrepInput = { jobTitle: round.job.title, companyName, posting: job?.description ?? '', research, evidence };
  const refs: PrepEvidenceRefs = { jobId: round.jobId, careerItemIds: evidence.map((e) => e.id), researchIds: research.map((r) => r.id) };
  return { input, refs };
}

interviewsRoute.post('/interviews/:id/prep', onceGuard((c) => `interview-prep:${c.req.param('id')}`, (c) => `/interviews/${c.req.param('id')}`), async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/interviews/${id}`;
  const round = await getRound(id);
  if (!round) return c.notFound();
  try {
    const { input, refs } = await loadPrepInput(round);
    const draft = await draftInterviewPrep(input, undefined, { jobId: round.jobId });
    if (!draft) return flashRedirect(back, 'err', t('interviews.prep.failed'));
    await savePrep(id, round.jobId, draft, refs);
    return flashRedirect(back, 'ok', t('interviews.prep.generated'));
  } catch {
    return flashRedirect(back, 'err', t('interviews.prep.failed'));
  }
});

const PrepEditSchema = z.object({
  roleSummary: z.string().max(4_000).default(''),
  fitPoints: z.string().max(4_000).default(''),
  likelyQuestions: z.string().max(4_000).default(''),
  suggestedStories: z.string().max(4_000).default(''),
  gapsRisks: z.string().max(4_000).default(''),
  questionsToAsk: z.string().max(4_000).default(''),
  rev: z.coerce.number().int().min(0),
});

interviewsRoute.post('/interviews/:id/prep/:prepId', async (c) => {
  const id = idParam(c.req.param('id'));
  const prepId = idParam(c.req.param('prepId'));
  if (Number.isNaN(id) || Number.isNaN(prepId)) return c.notFound();
  const back = `/interviews/${id}`;
  const prep = await getPrep(prepId);
  if (!prep || prep.roundId !== id) return c.notFound();
  const parsed = PrepEditSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('interviews.prep.editInvalid'));
  const { rev, ...fields } = parsed.data;
  try {
    await editPrep(prepId, fields as InterviewPrepFields, rev);
    return flashRedirect(back, 'ok', t('interviews.prep.saved'));
  } catch (err) {
    if (err instanceof InterviewError && err.code === 'invalid') return flashRedirect(back, 'err', t('interviews.prep.stale'));
    return flashRedirect(back, 'err', t('interviews.prep.editInvalid'));
  }
});

interviewsRoute.post('/interviews/:id/prep/:prepId/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  const prepId = idParam(c.req.param('prepId'));
  if (Number.isNaN(id) || Number.isNaN(prepId)) return c.notFound();
  const back = `/interviews/${id}`;
  const prep = await getPrep(prepId);
  if (!prep || prep.roundId !== id) return c.notFound();
  try {
    await deletePrep(prepId);
  } catch {
    return flashRedirect(back, 'err', t('interviews.prep.failed'));
  }
  return flashRedirect(back, 'ok', t('interviews.prep.deleted'));
});

/*
 * ADR 1049: interview answer rehearsal. The person picks a likely question
 * (from a prep pack or typed in), writes an answer, and reviews it on one
 * explicit POST. The review may state as fact about the candidate only what
 * the verified, achieved-result Career Master evidence supports; it is stored
 * as a new version per question so attempts can be compared, and is never sent,
 * never a verified claim, never written back to Career Master.
 */

/** The verified, achieved-result Career Master items a review may use as candidate fact. */
async function usableEvidenceFor(): Promise<PrepEvidence[]> {
  const items = await confirmedItems();
  return items.filter((item) => usableAsResumeFact(item)).map((item) => ({ id: item.id, kind: item.kind, text: item.text, employer: item.employer, role: item.role }));
}

const RehearsalFormSchema = z.object({
  question: z.string().max(2_000).default(''),
  answer: z.string().max(12_000).default(''),
});

interviewsRoute.post('/interviews/:id/rehearsal', onceGuard((c) => `interview-rehearsal:${c.req.param('id')}`, (c) => `/interviews/${c.req.param('id')}`), async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/interviews/${id}#rehearse`;
  const round = await getRound(id);
  if (!round) return c.notFound();
  const parsed = RehearsalFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('interviews.rehearsal.invalid'));
  const question = parsed.data.question.trim();
  const answer = parsed.data.answer.trim();
  if (!question) return flashRedirect(back, 'err', t('interviews.rehearsal.noQuestion'));
  if (!answer) return flashRedirect(back, 'err', t('interviews.rehearsal.noAnswer'));
  try {
    const evidence = await usableEvidenceFor();
    const companyName = hiringName(round.job.employer, round.job.company);
    // Record which prep pack the question came from, when it matches one of its likely questions.
    const prep = await latestPrepForRound(id);
    const keys = new Set(rehearsalQuestionsFromPrep(prep?.likelyQuestions).map((q) => questionKey(q)));
    const promptId = prep && keys.has(questionKey(question)) ? prep.id : null;
    const review = await draftRehearsalReview({ jobTitle: round.job.title, companyName, question, answer, evidence }, undefined, { jobId: round.jobId });
    if (!review) return flashRedirect(back, 'err', t('interviews.rehearsal.failed'));
    const refs: RehearsalEvidenceRefs = { jobId: round.jobId, careerItemIds: evidence.map((e) => e.id) };
    await saveRehearsal(id, round.jobId, promptId, question, answer, review, refs);
    return flashRedirect(back, 'ok', t('interviews.rehearsal.reviewed'));
  } catch {
    return flashRedirect(back, 'err', t('interviews.rehearsal.failed'));
  }
});

interviewsRoute.post('/interviews/:id/rehearsal/:rid/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  const rid = idParam(c.req.param('rid'));
  if (Number.isNaN(id) || Number.isNaN(rid)) return c.notFound();
  const back = `/interviews/${id}#rehearse`;
  const row = await getRehearsal(rid);
  if (!row || row.roundId !== id) return c.notFound();
  try {
    await deleteRehearsal(rid);
  } catch {
    return flashRedirect(back, 'err', t('interviews.rehearsal.failed'));
  }
  return flashRedirect(back, 'ok', t('interviews.rehearsal.deleted'));
});

// ADR 1047: turn the person's chosen, already-approved follow-up lines into
// local tasks linked to this round. Explicit click only; the titles can only be
// lines stored on the round (pickFollowUpLines), never free text; nothing is
// sent and no outcome changes.
const FollowUpFormSchema = z.object({ line: z.array(z.string()).max(50).default([]), dueOn: z.string().optional() });

interviewsRoute.post('/interviews/:id/follow-ups', onceGuard((c) => `interview-follow-ups:${c.req.param('id')}`, (c) => `/interviews/${c.req.param('id')}`), async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/interviews/${id}`;
  const round = await getRound(id);
  if (!round) return c.notFound();
  const body = await c.req.parseBody({ all: true });
  const parsed = FollowUpFormSchema.safeParse({ line: toStringArray(body.line), dueOn: body.dueOn });
  if (!parsed.success) return flashRedirect(back, 'err', t('interviews.followUps.invalid'));
  const titles = pickFollowUpLines(round.followUps, parsed.data.line);
  if (titles.length === 0) return flashRedirect(back, 'err', t('interviews.followUps.pickOne'));
  const dueOn = parseDay(parsed.data.dueOn) ?? new Date(`${dayIn(new Date(), displayZone())}T00:00:00Z`);
  try {
    const count = await createFollowUpTasks(id, titles, dueOn);
    return flashRedirect(back, 'ok', t('interviews.followUps.created', { count }));
  } catch {
    return flashRedirect(back, 'err', t('interviews.followUps.invalid'));
  }
});

interviewsRoute.post('/interviews/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/interviews/${id}`;
  const parsed = RoundFormSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('interviews.flash.invalid'));
  try {
    await editRound(id, roundFields(parsed.data));
  } catch (err) {
    if (err instanceof InterviewError && err.code === 'not_found') return c.notFound();
    return flashRedirect(back, 'err', t('interviews.flash.invalid'));
  }
  return flashRedirect(back, 'ok', t('interviews.flash.saved'));
});

interviewsRoute.post('/interviews/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  try {
    await deleteRound(id);
  } catch {
    return flashRedirect('/interviews', 'err', t('interviews.flash.notFound'));
  }
  return flashRedirect('/interviews', 'ok', t('interviews.flash.deleted'));
});

const OfferFormSchema = z.object({
  jobId: z.string(),
  baseSalary: z.string().optional(),
  currency: z.string().optional(),
  period: z.string().optional(),
  bonusAnnual: z.string().optional(),
  equity: z.string().optional(),
  benefits: z.string().optional(),
  workMode: z.string().optional(),
  startDate: z.string().optional(),
  decisionBy: z.string().optional(),
  notes: z.string().optional(),
  status: z.enum(OFFER_STATUSES).default('open'),
});

/** A typed amount: digits with an optional decimal part, thousands separators allowed; anything else is no amount. */
function amountOf(raw: string | undefined): number | null {
  const cleaned = (raw ?? '').replace(/[\s,_]/g, '');
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

interviewsRoute.get('/offers', async (c) => {
  const [offers, jobs] = await Promise.all([listOffers(), jobChoices()]);
  const edit = idParam(c.req.query('job'));
  const withCompany = offers.map((o) => ({ ...o, company: hiringName(o.job.employer, o.job.company) }));
  const market = await getCompanyCompSummaries(
    withCompany.map((o) => (o.company ? employerKey(o.company) : null)).filter((k): k is string => Boolean(k)),
  );
  const rows = compareOffers(
    withCompany,
    new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z'),
  );
  return c.html(<OffersPage rows={rows} jobs={jobs} editJob={Number.isNaN(edit) ? null : edit} market={market} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

interviewsRoute.post('/offers', async (c) => {
  const parsed = OfferFormSchema.safeParse(await c.req.parseBody());
  const jobId = idParam(parsed.success ? parsed.data.jobId : undefined);
  if (!parsed.success || Number.isNaN(jobId)) return flashRedirect('/offers', 'err', t('interviews.flash.offerInvalid'));
  const f = parsed.data;
  const fields = {
    baseSalary: amountOf(f.baseSalary),
    currency: f.currency || 'USD',
    period: f.period || 'year',
    bonusAnnual: amountOf(f.bonusAnnual),
    equity: f.equity ?? null,
    benefits: f.benefits ?? null,
    workMode: (WORK_MODES as readonly string[]).includes(f.workMode ?? '') ? f.workMode : null,
    startDate: parseDay(f.startDate),
    decisionBy: parseDay(f.decisionBy),
    notes: f.notes ?? null,
    status: f.status,
  } as OfferFields;
  try {
    await saveOffer(jobId, fields);
  } catch {
    return flashRedirect(`/offers?job=${jobId}`, 'err', t('interviews.flash.offerInvalid'));
  }
  return flashRedirect('/offers', 'ok', t('interviews.flash.offerSaved'));
});

interviewsRoute.post('/offers/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  try {
    await deleteOffer(id);
  } catch {
    return flashRedirect('/offers', 'err', t('interviews.flash.notFound'));
  }
  return flashRedirect('/offers', 'ok', t('interviews.flash.offerDeleted'));
});
