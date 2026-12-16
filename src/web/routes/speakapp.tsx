/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { recordEvent } from '../../audit/store';
import { ClaimFieldsSchema, metricsIn, textKey } from '../../claims/model';
import { createClaim, listClaims } from '../../claims/store';
import { confirmedItems } from '../../career/store';
import { hiringName } from '../../employer';
import { addSpeakAppNotes, listRounds, listStories } from '../../interviews/store';
import { beginSpeakAppAuthorization, finishSpeakAppAuthorization, getSpeakAppTranscript, listSpeakAppRecordings, SpeakAppError } from '../../speakapp/client';
import { forgetSpeakAppConnection, speakAppConnectionStatus } from '../../speakapp/connection';
import { recordingRef } from '../../speakapp/model';
import { draftSpeakAppDebrief, draftSpeakAppIntelligence, type DebriefPromptOptions, type SpeakAppDebriefFailure } from '../../speakapp/debrief';
import { currentEmployerOf } from '../../speakapp/employers';
import { planRecovery, RECOVERY_LIMIT } from '../../speakapp/recovery';
import { getAiRuntime } from '../../ai-runtime';
import { AI_PROVIDER_LABELS, type AiProviderId } from '../../ai-engine';
import { localCalendarDay } from '../../speakapp/grounding';
import { displayZone } from '../display-zone';
import { setSpeakAppCoreFailure, setSpeakAppIntelligence, speakAppCoreFailure, speakAppIntelligence, setSpeakAppRecoveryOffer, speakAppRecoveryOffer, speakAppRecoveryUsed, consumeSpeakAppRecovery, clearSpeakAppDebrief, clearSpeakAppSession, setSpeakAppDebrief, setSpeakAppRefreshFailed, setSpeakAppRecordings, setSpeakAppReview, speakAppCursor, speakAppDebrief, speakAppRecordings, speakAppReview } from '../../speakapp/session';
import { isRefreshStale } from '../../speakapp/inbox';
import { clearRefreshedAt, dismiss, getRefreshedAt, inboxByRef, markLinked, markReviewed, pendingInboxCount, recordRefresh, restore } from '../../speakapp/inbox-store';
import { suggestRound, type RecordingMeta, type RoundCandidate, type RoundSuggestion } from '../../speakapp/match';
import { toStringArray } from '../../text-utils';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { logger } from '../../logger';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { onceGuard } from '../once-guard';
import { SpeakAppConnectionPage, SpeakAppPage } from '../pages/speakapp';

export const speakAppRoute = new Hono();
const reviewRoute = new Hono();

/*
 * ADR 1054: the inbox and its review live under Interviews; Settings keeps the
 * connection alone, and with it the OAuth callback a provider has on record.
 * A GET here asks nothing of SpeakApp: a list is read on Refresh, a transcript
 * on Review, each a POST the person pressed.
 */
const INBOX = '/interviews/speakapp';
const CONNECTION = '/settings/speakapp';

const callbackUrl = (requestUrl: string): string => `${new URL(requestUrl).origin}${CONNECTION}/callback`;
const failure = (error: unknown): string => error instanceof SpeakAppError ? error.message : t('speakapp.failedFlash');

/** Parse a recording's free-form date string to a Date for proximity matching, or null if unparseable. */
const recordingDate = (value: string | null): Date | null => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

type RoundRow = Awaited<ReturnType<typeof listRounds>>[number];
const roundLabel = (round: RoundRow): string => {
  const company = hiringName(round.job.employer, round.job.company);
  return `${round.job.title}${company ? ` · ${company}` : ''}`;
};
const roundCandidate = (round: RoundRow): RoundCandidate => ({
  id: round.id,
  name: round.name,
  jobTitle: round.job.title,
  companyName: hiringName(round.job.employer, round.job.company),
  scheduledAt: round.scheduledAt,
});

/** The inbox as stored: what the last Refresh listed, and the hashed dispositions. Nothing is asked of SpeakApp here. */
speakAppRoute.get(INBOX, async (c) => {
  const connection = await speakAppConnectionStatus();
  const [rounds, refreshedAt, pending] = await Promise.all([listRounds(), getRefreshedAt(), pendingInboxCount()]);
  const recordings = speakAppRecordings();
  const states = await inboxByRef(recordings.map((r) => recordingRef(r.id)));
  const candidates = rounds.map(roundCandidate);
  const now = new Date();
  const items = recordings.map((recording) => {
    const ref = recordingRef(recording.id);
    const stored = states.get(ref);
    const state = stored?.state ?? 'new';
    const meta: RecordingMeta = { title: recording.title, date: recordingDate(recording.date) };
    // Only suggest for items still to be placed; linked items show their own round.
    const suggestion: RoundSuggestion | null = state === 'new' || state === 'reviewed' ? suggestRound(meta, candidates, now) : null;
    return { recording, state, confirmedRoundId: stored?.confirmedRoundId ?? null, suggestion };
  });
  return c.html(<SpeakAppPage
  connection={connection}
  items={items}
  hasMore={speakAppCursor() !== null}
  review={speakAppReview()}
  debrief={speakAppDebrief()}
  intelligence={speakAppIntelligence()}
  coreFailure={speakAppCoreFailure()}
  recovery={speakAppRecoveryOffer()}
  rounds={rounds.map((round) => ({ id: round.id, name: round.name, jobTitle: roundLabel(round) }))}
  refreshedAt={refreshedAt}
  refreshStale={isRefreshStale(refreshedAt, now)}
  pending={pending}
  flash={parseFlashCookie(c.req.header('cookie'))}
/>, 200, { 'Set-Cookie': clearFlashCookie() });
});

/** The connection alone: connect, disconnect, and the way to the inbox. */
speakAppRoute.get(CONNECTION, async (c) => c.html(
  <SpeakAppConnectionPage connection={await speakAppConnectionStatus()} flash={parseFlashCookie(c.req.header('cookie'))} />,
  200,
  { 'Set-Cookie': clearFlashCookie() },
));

/** What both stages know of the interview: the round, the person's own facts and stories. Read-only. */
async function debriefOptions(round: Awaited<ReturnType<typeof listRounds>>[number], review: NonNullable<ReturnType<typeof speakAppReview>>, engine?: AiProviderId): Promise<DebriefPromptOptions> {
  const [careerItems, claims, stories] = await Promise.all([
    confirmedItems().catch(() => []),
    listClaims().catch(() => []),
    listStories().catch(() => []),
  ]);
  const existingFacts = [
    ...careerItems.map((item) => ({
      text: item.text,
      employer: item.employer,
      role: item.role,
      startDate: item.startDate,
      endDate: item.endDate,
    })),
    ...claims.map((claim) => ({
      text: claim.canonicalText,
    })),
  ];
  const existingStories = stories.map((s) => s.title ? `${s.title}: ${s.situation || ''}` : (s.situation || ''));
  return {
    jobTitle: round.job.title,
    ...(engine && { engine }),
    companyName: hiringName(round.job.employer, round.job.company),
    // The interview's own calendar day in the dashboard's zone: a late call is not counted into the next day.
    interviewDate: (() => { const at = round.scheduledAt ?? recordingDate(review.recording.date); return at ? localCalendarDay(at, displayZone()) : null; })(),
    interviewers: round.interviewers,
    employers: careerItems.flatMap((item) => (item.employer ? [item.employer] : [])),
    currentEmployer: currentEmployerOf(careerItems),
    existingFacts,
    existingStories,
  };
}

/** What the person reads when no draft came back: whose fault, and what to do. */
const DEBRIEF_FAILURE: Record<SpeakAppDebriefFailure, MessageKey> = {
  'no-engine': 'speakapp.debriefFailed',
  unreadable: 'speakapp.debriefUnreadable',
  'cut-off': 'speakapp.debriefCutOff',
  timeout: 'speakapp.debriefTimeout',
};

reviewRoute.post('/debrief', onceGuard(() => 'speakapp:debrief', () => INBOX), async (c) => {
  const review = speakAppReview();
  const parsed = z.object({ roundId: z.coerce.number().int().positive(), recover: z.string().optional(), engine: z.string().optional() }).safeParse(await c.req.parseBody());
  if (!review || !parsed.success) return flashRedirect(INBOX, 'err', t('speakapp.debriefFailed'));
  // A recovery is one more paid call on one named engine, only for the offer shown to the person and only while the allowance lasts.
  const recovering = parsed.data.recover === '1';
  const offer = speakAppRecoveryOffer();
  if (recovering && (!offer || offer.roundId !== parsed.data.roundId || offer.engine !== parsed.data.engine || speakAppRecoveryUsed(recordingRef(review.recording.id)) >= RECOVERY_LIMIT)) {
    return flashRedirect(INBOX, 'err', t('speakapp.debriefRecoverRefused'));
  }
  if (recovering) consumeSpeakAppRecovery(recordingRef(review.recording.id));
  const round = await listRounds().then((rows) => rows.find((row) => row.id === parsed.data.roundId));
  if (!round) return flashRedirect(INBOX, 'err', t('speakapp.debriefFailed'));
  try {
    const result = await draftSpeakAppDebrief(
      review.transcript,
      undefined,
      { jobId: round.jobId },
      await debriefOptions(round, review, recovering ? (parsed.data.engine as AiProviderId) : undefined),
    );
    if (!result.ok) {
      logger.warn({ reason: result.reason, transcriptChars: review.transcript.length }, 'speakapp: debrief not drafted');
      setSpeakAppCoreFailure({ roundId: round.id, reason: result.reason });
      if (result.reason === 'cut-off' && !recovering) {
        const chain = (await getAiRuntime()).chainFor('analysis');
        const plan = planRecovery({ reason: result.reason, cutOffEngine: result.cutOffEngine, tried: result.tried ?? [], chain, used: speakAppRecoveryUsed(recordingRef(review.recording.id)) });
        if (plan.ok) setSpeakAppRecoveryOffer({ roundId: round.id, engine: plan.engine, engineLabel: AI_PROVIDER_LABELS[plan.engine] });
      }
      return flashRedirect(INBOX, 'err', t(DEBRIEF_FAILURE[result.reason]));
    }
    const draft = result.debrief;
    setSpeakAppDebrief({ ...draft, roundId: round.id });
    await recordEvent({
      actor: 'user',
      action: 'speakapp.read',
      entityType: 'speakapp-recording',
      entityId: recordingRef(review.recording.id),
      details: { outcome: 'drafted', sections: 4, hasIntelligence: Boolean(draft.intelligence) },
    });
    return flashRedirect(INBOX, 'ok', t('speakapp.debriefReady'));
  } catch (err) {
    // The name only: a provider's message may echo the prompt, and the prompt is the transcript.
    logger.warn({ error: err instanceof Error ? err.name : typeof err }, 'speakapp: debrief threw');
    return flashRedirect(INBOX, 'err', t('speakapp.debriefFailed'));
  }
});

const INTELLIGENCE_FAILURE: Record<SpeakAppDebriefFailure, MessageKey> = {
  'no-engine': 'speakapp.intelligence.failedFlash',
  unreadable: 'speakapp.intelligence.unreadableFlash',
  'cut-off': 'speakapp.intelligence.cutOffFlash',
  timeout: 'speakapp.intelligence.timeoutFlash',
};

/**
 * The optional second stage (ADR 1062): the interview intelligence, asked for by this press and nothing else.
 * It needs the summary draft to exist, one request, no recovery; a failure is its own and leaves the draft as it was.
 */
reviewRoute.post('/debrief/intelligence', onceGuard(() => 'speakapp:intelligence', () => INBOX), async (c) => {
  const review = speakAppReview();
  const draft = speakAppDebrief();
  const parsed = z.object({ roundId: z.coerce.number().int().positive() }).safeParse(await c.req.parseBody());
  if (!review || !draft || !parsed.success || draft.roundId !== parsed.data.roundId) return flashRedirect(INBOX, 'err', t('speakapp.intelligence.failedFlash'));
  const round = await listRounds().then((rows) => rows.find((row) => row.id === parsed.data.roundId));
  if (!round) return flashRedirect(INBOX, 'err', t('speakapp.intelligence.failedFlash'));
  try {
    const result = await draftSpeakAppIntelligence(review.transcript, undefined, { jobId: round.jobId }, await debriefOptions(round, review));
    if (!result.ok) {
      logger.warn({ reason: result.reason, transcriptChars: review.transcript.length }, 'speakapp: intelligence not drafted');
      setSpeakAppIntelligence({ roundId: round.id, status: 'failed', reason: result.reason });
      return flashRedirect(INBOX, 'err', t(INTELLIGENCE_FAILURE[result.reason]));
    }
    setSpeakAppIntelligence({ roundId: round.id, status: 'ready', intelligence: result.intelligence, model: result.model });
    await recordEvent({
      actor: 'user',
      action: 'speakapp.read',
      entityType: 'speakapp-recording',
      entityId: recordingRef(review.recording.id),
      details: { outcome: 'intelligence', hasIntelligence: Boolean(result.intelligence) },
    });
    return flashRedirect(INBOX, 'ok', t('speakapp.intelligence.readyFlash'));
  } catch (err) {
    // The name only: a provider's message may echo the prompt, and the prompt is the transcript.
    logger.warn({ error: err instanceof Error ? err.name : typeof err }, 'speakapp: intelligence threw');
    setSpeakAppIntelligence({ roundId: round.id, status: 'failed', reason: 'no-engine' });
    return flashRedirect(INBOX, 'err', t('speakapp.intelligence.failedFlash'));
  }
});

const DebriefSaveSchema = z.object({
  roundId: z.coerce.number().int().positive(),
  overview: z.string().max(4_000).default(''),
  questionsAsked: z.string().max(4_000).default(''),
  feedback: z.string().max(4_000).default(''),
  followUps: z.string().max(4_000).default(''),
  terms: z.string().max(4_000).default(''),
});

reviewRoute.post('/debrief/save', onceGuard(() => 'speakapp:debrief-save', () => INBOX), async (c) => {
  const review = speakAppReview();
  const draft = speakAppDebrief();
  const body = await c.req.parseBody({ all: true });
  const parsed = DebriefSaveSchema.safeParse(body);
  const selected = new Set(toStringArray(body.section));
  const factIndexes = [...new Set(toStringArray(body.fact).flatMap((value) => /^\d+$/.test(value) ? [Number(value)] : []))];
  if (!review || !draft || !parsed.success || draft.roundId !== parsed.data.roundId || (selected.size === 0 && factIndexes.length === 0)) return flashRedirect(INBOX, 'err', t('speakapp.saveFailed'));
  const questionsAsked = selected.has('questionsAsked') ? parsed.data.questionsAsked : '';
  const feedback = [
    selected.has('overview') && parsed.data.overview ? `${t('speakapp.debriefOverview')}\n${parsed.data.overview}` : '',
    selected.has('feedback') && parsed.data.feedback ? `${t('interviews.field.feedback')}\n${parsed.data.feedback}` : '',
    selected.has('terms') && parsed.data.terms ? `${t('speakapp.debriefTerms')}\n${parsed.data.terms}` : '',
  ].filter(Boolean).join('\n\n');
  // The follow-ups go to their own field verbatim (ADR 1047), so each line can
  // become a local follow-up task later; no heading is woven into the text.
  const followUps = selected.has('followUps') ? parsed.data.followUps : '';
  const chosenFacts = factIndexes.flatMap((index) => {
    const suggestion = draft.factSuggestions[index];
    const rawText = body[`factText.${index}`];
    if (!suggestion || typeof rawText !== 'string') return [];
    const canonicalText = rawText.trim();
    if (!canonicalText || canonicalText.length > 2_000) return [];
    return [{ suggestion, canonicalText }];
  });
  if (!questionsAsked.trim() && !feedback.trim() && !followUps.trim() && chosenFacts.length === 0) return flashRedirect(INBOX, 'err', t('speakapp.saveFailed'));
  const ref = recordingRef(review.recording.id).slice(0, 12);
  const source = `SpeakApp ${ref}${review.recording.date ? ` · ${review.recording.date}` : ''}`;
  try {
    if (questionsAsked.trim() || feedback.trim() || followUps.trim()) await addSpeakAppNotes(parsed.data.roundId, source, { questionsAsked, feedback, followUps });
    const existing = new Set((await listClaims()).map((claim) => claim.textKey));
    let addedFacts = 0;
    for (const { suggestion, canonicalText } of chosenFacts) {
      const key = textKey(canonicalText);
      if (existing.has(key)) continue;
      const fields = ClaimFieldsSchema.parse({
        type: suggestion.type,
        canonicalText,
        metrics: metricsIn(canonicalText),
        evidence: [{ kind: 'note', source, quote: suggestion.quote }],
        sensitivity: 'normal',
        externalUseAllowed: true,
      });
      await createClaim(fields, 'ai', 0.8);
      existing.add(key);
      addedFacts += 1;
    }
    await markLinked(recordingRef(review.recording.id), parsed.data.roundId);
    clearSpeakAppDebrief();
    return flashRedirect(`/interviews/${parsed.data.roundId}`, 'ok', addedFacts > 0 ? t('speakapp.savedNotesWithFacts', { count: addedFacts }) : t('speakapp.savedNotes'));
  } catch {
    return flashRedirect(INBOX, 'err', t('speakapp.saveFailed'));
  }
});

speakAppRoute.post(`${CONNECTION}/connect`, onceGuard(() => 'speakapp:connect', () => CONNECTION), async (c) => {
  try {
    const authorizationUrl = await beginSpeakAppAuthorization(callbackUrl(c.req.url));
    if (!authorizationUrl) return flashRedirect(CONNECTION, 'ok', t('speakapp.connectedFlash'));
    return c.redirect(authorizationUrl.toString(), 303);
  } catch (error) {
    await recordEvent({ actor: 'user', action: 'speakapp.connect', entityType: 'speakapp', details: { outcome: 'failed' } });
    return flashRedirect(CONNECTION, 'err', failure(error));
  }
});

speakAppRoute.get(`${CONNECTION}/callback`, async (c) => {
  try {
    await finishSpeakAppAuthorization(callbackUrl(c.req.url), new URL(c.req.url).searchParams);
    await recordEvent({ actor: 'user', action: 'speakapp.connect', entityType: 'speakapp', details: { outcome: 'ok' } });
    return flashRedirect(CONNECTION, 'ok', t('speakapp.connectedFlash'));
  } catch (error) {
    await recordEvent({ actor: 'user', action: 'speakapp.connect', entityType: 'speakapp', details: { outcome: 'failed' } });
    return flashRedirect(CONNECTION, 'err', failure(error));
  }
});

speakAppRoute.post(`${CONNECTION}/disconnect`, async () => {
  await forgetSpeakAppConnection();
  clearSpeakAppSession();
  // Forget the refresh cooldown so a reconnect fetches fresh metadata at once.
  // The inbox dispositions (hashed refs only) persist across a disconnect.
  await clearRefreshedAt();
  await recordEvent({ actor: 'user', action: 'speakapp.disconnect', entityType: 'speakapp', details: { outcome: 'ok' } });
  return flashRedirect(CONNECTION, 'ok', t('speakapp.disconnectedFlash'));
});

async function loadPage(requestUrl: string, cursor: string | null): Promise<Response> {
  try {
    const page = await listSpeakAppRecordings(callbackUrl(requestUrl), cursor);
    setSpeakAppRecordings(cursor ? [...speakAppRecordings(), ...page.recordings] : page.recordings, page.nextCursor);
    await recordRefresh(page.recordings.map((r) => recordingRef(r.id)));
    setSpeakAppRefreshFailed(false);
    await recordEvent({ actor: 'user', action: 'speakapp.read', entityType: 'speakapp', details: { outcome: 'ok', recordings: page.recordings.length } });
    return flashRedirect(INBOX, 'ok', t('speakapp.loadedFlash'));
  } catch (error) {
    setSpeakAppRefreshFailed(true);
    await recordEvent({ actor: 'user', action: 'speakapp.read', entityType: 'speakapp', details: { outcome: 'failed' } });
    return flashRedirect(INBOX, 'err', failure(error));
  }
}

reviewRoute.post('/recordings', onceGuard(() => 'speakapp:list', () => INBOX), (c) => loadPage(c.req.url, null));
reviewRoute.post('/recordings/more', onceGuard(() => 'speakapp:list', () => INBOX), (c) => loadPage(c.req.url, speakAppCursor()));

reviewRoute.post('/review', onceGuard(() => 'speakapp:review', () => INBOX), async (c) => {
  const parsed = z.object({ id: z.string().min(1).max(500) }).safeParse(await c.req.parseBody());
  const recording = parsed.success ? speakAppRecordings().find((row) => row.id === parsed.data.id) : undefined;
  if (!recording || recording.status.toLowerCase() !== 'done') return flashRedirect(INBOX, 'err', t('speakapp.failedFlash'));
  try {
    const transcript = await getSpeakAppTranscript(callbackUrl(c.req.url), recording.id);
    setSpeakAppReview({ recording, transcript, complete: true, readAt: new Date() });
    await markReviewed(recordingRef(recording.id));
    await recordEvent({ actor: 'user', action: 'speakapp.read', entityType: 'speakapp-recording', entityId: recordingRef(recording.id), details: { outcome: 'ok', chars: transcript.length } });
    return flashRedirect(INBOX, 'ok', t('speakapp.loadedFlash'));
  } catch (error) {
    await recordEvent({ actor: 'user', action: 'speakapp.read', entityType: 'speakapp-recording', entityId: recordingRef(recording.id), details: { outcome: 'failed' } });
    return flashRedirect(INBOX, 'err', failure(error));
  }
});

const LinkSchema = z.object({
  roundId: z.coerce.number().int().positive(),
  questionsAsked: z.string().max(8_000).default(''),
  feedback: z.string().max(8_000).default(''),
}).refine((value) => Boolean(value.questionsAsked.trim() || value.feedback.trim()));

reviewRoute.post('/link', onceGuard(() => 'speakapp:link', () => INBOX), async (c) => {
  const review = speakAppReview();
  const parsed = LinkSchema.safeParse(await c.req.parseBody());
  if (!review || !parsed.success) return flashRedirect(INBOX, 'err', t('speakapp.saveFailed'));
  const ref = recordingRef(review.recording.id).slice(0, 12);
  const source = `SpeakApp ${ref}${review.recording.date ? ` · ${review.recording.date}` : ''}`;
  try {
    await addSpeakAppNotes(parsed.data.roundId, source, parsed.data);
    await markLinked(recordingRef(review.recording.id), parsed.data.roundId);
    return flashRedirect(`/interviews/${parsed.data.roundId}`, 'ok', t('speakapp.savedNotes'));
  } catch {
    return flashRedirect(INBOX, 'err', t('speakapp.saveFailed'));
  }
});

const InboxIdSchema = z.object({ id: z.string().min(1).max(500) });

/** Dismiss a recording from the inbox (restorable). Only a recording currently in the session can be acted on. */
reviewRoute.post('/inbox/dismiss', async (c) => {
  const parsed = InboxIdSchema.safeParse(await c.req.parseBody());
  const recording = parsed.success ? speakAppRecordings().find((row) => row.id === parsed.data.id) : undefined;
  if (!recording) return flashRedirect(INBOX, 'err', t('speakapp.failedFlash'));
  await dismiss(recordingRef(recording.id));
  return flashRedirect(INBOX, 'ok', t('speakapp.inbox.dismissedFlash'));
});

/** Restore a dismissed recording to the inbox. */
reviewRoute.post('/inbox/restore', async (c) => {
  const parsed = InboxIdSchema.safeParse(await c.req.parseBody());
  const recording = parsed.success ? speakAppRecordings().find((row) => row.id === parsed.data.id) : undefined;
  if (!recording) return flashRedirect(INBOX, 'err', t('speakapp.failedFlash'));
  await restore(recordingRef(recording.id));
  return flashRedirect(INBOX, 'ok', t('speakapp.inbox.restoredFlash'));
});

// Answered at both prefixes, so a page drawn before the move still works.
speakAppRoute.route(INBOX, reviewRoute);
speakAppRoute.route(CONNECTION, reviewRoute);
