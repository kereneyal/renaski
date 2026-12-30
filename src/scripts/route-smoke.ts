/*
 * Every GET route of the dashboard gets one request, in-process, against a
 * database that has just been migrated — plus the POSTs that create the rows
 * the other pages need, and one clean PDF render. No browser, no AI (the one
 * background scan it starts fails fast with no engine), no network. A route
 * that answers 500, or 4xx where 2xx/3xx is expected, fails the run.
 *
 * Run it on a throwaway database only — it inserts a job, a resume, a
 * screening and an applicant (and a search, where nothing was seeded), and
 * switches employer mode on:
 *
 *   DATABASE_URL=postgresql://…/scratch npx prisma migrate deploy
 *   npm run build && DATABASE_URL=… AI_PROVIDER=claude_code npm run smoke:routes
 *
 * CI runs exactly that on a Postgres service (.github/workflows/test.yml).
 * 145 handlers had zero automated requests before this (audit 2026-09-10,
 * TEST-1); the unit tests cover the pure modules, this covers the wiring.
 */
import '../isolation/guard-now'; // first: nothing this run does leaves the machine (ADR 1077)
import { SMOKE_INBOX } from './route-smoke-env';
import { assertDisposableDatabase } from './smoke-guard';
import { config, explicitDatabaseUrl, usesBuiltInDatabase } from '../config';
import { assertDisposableIdentity } from '../isolation/probe';
import { networkGuardInstalled } from '../isolation/network-guard';
import { smokeIdentityMode } from '../isolation/identity';
import { isolatedRunFacts } from './isolated-run';
import { installPorts } from './install-facts';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { app } from '../web/app';
import { DEFAULT_BODY_BYTES } from '../web/body-limits';
import { prisma } from '../db';
import { clearSpeakAppSession, setSpeakAppRecordings, speakAppRecordings, speakAppRefreshFailed } from '../speakapp/session';
import { recordingRef } from '../speakapp/model';
import { createManualJob } from '../jobs/manual-job';
import { createMatch, createResume } from '../resume/store';
import { parseMatchResponse, PROMPT_VERSION } from '../resume/prompts';
import { scoreMatch } from '../resume/score';
import { getMonitorSeenAt, getPackSettings, getSettings, setAiBudgetCents, setEmployerMode, setFetchingEnabled } from '../settings';
import { blankProfileInput, listActiveProfiles } from '../profiles';
import { attributeCalls, markUnparsed, recordAiCall } from '../ai-ledger';
import { NO_USAGE } from '../ai-usage';
import { createApplicants, createScreening } from '../screening/store';
import { draftRubric } from '../screening/rubric';
import { fingerprintText } from '../screening/intake';
import { tryFetchLock } from '../jobs/fetch-lock';
import { addToFunnel } from '../jobs/funnel-store';
import { autoPacksToday, listUnnotifiedPacks } from '../pack/store';
import { getFetchRun } from '../web/fetch-runs';
import { claimRun, getRun } from '../web/target-runs';
import { getAiRuntime } from '../ai-runtime';
import { TIMED_FROM } from '../ai-spend';
import { parseFlashCookie } from '../web/flash';
import { writeFileSync } from 'node:fs';
import { PSEUDO_LOCALE } from '../i18n/locale';
import { hardcodedText } from '../i18n/pseudo';
import { SETTINGS_ID, addNotificationTarget, listNotificationTargets, setLocale, toggleNotificationTarget } from '../settings';
import { SMOKE_BOT_TOKEN } from './smoke-fixtures';
import { requestApproval } from '../approvals/store';
import { createClaim } from '../claims/store';
import { saveLetterReview } from '../claim-review/store';
import { reviewedHash } from '../claim-review/model';
import { keepDocument } from '../documents/store';
import { createRound, saveOffer, saveStory } from '../interviews/store';
import { createContact, createDraft } from '../contacts/store';
import { createResearch } from '../research/store';
import { employerKey } from '../employer';
import { createAnswer } from '../answers/store';

/** What a page may answer: itself, or a redirect to where the state lives. */
const ACCEPT = new Set([200, 302, 303]);
/** Routes whose subject is a run that has finished or a file that was never written: 404 is the honest answer. */
const MAY_404 = new Set([
  '/target/runs/:id/state',
  '/runs/fetch-now/:id/state',
  '/companies/watchlist/:id/state',
  '/jobs/:id/cover/:letterId/file/:fmt',
  // No letter is attached until the upload below runs.
  '/screen/:id/applicants/:aid/letters/:lid/file',
  // A pack keeps a file only once the worker has prepared it (ADR 0063); nothing here runs one.
  '/jobs/:id/pack/resume.docx',
  '/jobs/:id/pack/resume.pdf',
  // Nor a state to ask for until a pack is queued; the queued one is asked below.
  '/jobs/:id/pack/state',
  // The fixture company is a pasted job's, not a folder; the folder walk below asks a real one.
  '/companies/:id/files',
  // Needs ?source=, asked below with the career source id.
  '/career/items/new',
]);
/** GETs the route patterns do not reach: a page under its query parameters (`:id` = the fixture job). */
const QUERY_VARIANTS = [
  // Every /jobs filter at once, the panel open: the where-clause, the facet tally and the status counts together.
  '/jobs?panel=1&status=NEW&q=node&minFit=10&sort=fitScore_desc&verified=1&watched=1&open=1&muted=1&country=DE,EU,unknown&workplace=remote,unknown&posted=30d',
  // The jobs no source dated (#458), ordered by date: they sort after every dated one.
  '/jobs?panel=1&posted=unknown&sort=postedAt_desc',
  // Career Flightpath views: the default scored matches, its explicit review backlog,
  // and legacy status/profile links that must keep hand-picked and applied rows visible.
  '/jobs?view=unreviewed',
  '/jobs?status=SAVED',
  '/jobs?status=APPLIED',
  '/jobs?profile=all',
  // The job page's three other tabs, and a tab nobody offers — that one must fall back, not fail.
  '/jobs/:id?tab=match',
  '/jobs/:id?tab=letter',
  '/jobs/:id?tab=verify',
  '/jobs/:id?tab=pack',
  '/jobs/:id?tab=nonsense',
  // The AI ledger over each period, and a period nobody offers (ADR 0055).
  '/ai?period=month',
  '/ai?period=year',
  '/ai?period=nonsense',
  // Step 1 asks the default local addresses for a model server (TASKS S1); nothing answering is the usual case.
  '/welcome?step=ai',
  // ADR 1038: Career Master under a chosen source version, and the new-item form that needs one.
  '/career?source=:sourceId',
  '/career/items/new?source=:sourceId',
  // ADR 1055: Company monitoring's views under their filters, and a view nobody offers (it falls back to the Overview).
  '/companies?view=watched&filter=attention&sort=next&q=a',
  '/companies?view=sources&health=broken&kind=board&state=on&sort=checked&q=x',
  '/companies?view=muted',
  '/companies?view=employers&filter=gaps&q=a',
  '/companies?view=employers&filter=nonsense',
  '/companies?view=nonsense&sort=%3Cscript%3E',
  // ADR 1055 stage 3b: one employer's postings, and an employer nobody has.
  '/jobs?employer=nobody-at-all&panel=1',
];
/** Progress under its chart's parameters; asked last, once setup is skipped and a match and a day of the funnel exist. */
const PROGRESS_VARIANTS = [
  '/progress',
  '/progress?range=7d&stack=node.js',
  '/progress?range=90d',
  // A technology on a range the jobs no longer cover, and values nobody offers: both fall back, neither fails.
  '/progress?range=180d&stack=node.js',
  '/progress?range=nonsense&stack=%3Cscript%3E',
];
/**
 * Pages the route patterns draw once but that hold several: each tab and each
 * wizard step is its own screenful of words for the pseudo-language pass.
 */
const PSEUDO_VARIANTS = [
  '/companies?view=watched',
  '/companies?view=sources',
  '/companies?view=employers',
  '/companies?view=muted',
  '/jobs/:id?tab=match',
  '/jobs/:id?tab=letter',
  '/jobs/:id?tab=verify',
  '/settings?tab=sources',
  '/settings?tab=notifications',
  '/settings?tab=applications',
  '/settings?tab=automation',
  '/settings?tab=ai',
  '/settings?tab=general',
  '/settings?tab=screening',
  '/welcome?step=ai',
  '/welcome?step=profile',
  '/welcome?step=place',
  '/welcome?step=sources',
  '/welcome?step=search',
];
/** The words a page holds that are nobody's to translate: the product's name. */
const NOT_INTERFACE = /\bRenaski\b/g;
/** How many pages the summary names; `--pseudo-list <file>` writes every run of every page. */
const PSEUDO_TOP = 12;
/** A failing page names its first few runs, cut short: enough to find them in the code. */
const PSEUDO_SHOWN = 3;
const PSEUDO_RUN_CHARS = 60;
// app.request() builds no Host header of its own, and the origin guard
// compares Origin's host with it (same-origin.ts) — so the request says both.
const ORIGIN = { origin: 'http://localhost', host: 'localhost' };

const POSTING = [
  'Backend Engineer (Node.js, TypeScript, PostgreSQL). We build the services behind a scheduling product:',
  'REST APIs in Node.js and TypeScript, PostgreSQL with Prisma, Docker on a small VPS. You will own two',
  'services end to end, review pull requests, and keep the on-call rota honest. Remote within the EU.',
].join(' ');
const RESUME = [
  'Jane Example — Backend Engineer. Skills: Node.js, TypeScript, PostgreSQL, Prisma, Docker, Redis.',
  'Experience: Acme (2021–2026), backend engineer — built the billing service in Node.js and TypeScript,',
  'moved it from MySQL to PostgreSQL, cut p95 latency by 40%. Education: BSc Computer Science.',
].join('\n');

interface Fixtures {
  jobId: number;
  scoredProfileId: number;
  companyId: number;
  resumeId: number;
  screeningId: number;
  applicantId: number;
  /** TASKS N8: a watched careers page drawn in the browser, for the paste box. */
  browserPageId: number;
  /** ADR 1035: a board that failed its last read, with one walk's answer on record, for its health page. */
  sourceId: number;
  /** ADR 1036: a saved search with a weekly plan, so its page draws the draft line. */
  savedSearchId: number;
  targetId: number;
  /** ADR 1038: a career source and one confirmed, achieved-result item, for the Career Master page. */
  careerSourceId: number;
  careerItemId: number;
  /** ADR 1004: a word-for-word approval waiting, so its page draws the confirmation box. */
  approvalId: number;
  approvalHash: string;
  /** ADR 1006: a draft fact, so its page draws the form and the history. */
  claimId: number;
  /** ADR 1017: a kept document that invents a figure, and a clean one. */
  documentId: number;
  cleanDocumentId: number;
  /** ADR 1016: a round on the job, a story with an invented figure, an offer. */
  roundId: number;
  /** ADR 1048: a stored interview preparation pack on the round. */
  prepId: number;
  /** ADR 1049: a stored answer-rehearsal attempt on the round. */
  rehearsalId: number;
  storyId: number;
  /** ADR 1057: a story pack on the round, with one told story. */
  storyPackId: number;
  /** ADR 1058: an open practice session on the round, waiting for an answer. */
  practiceId: number;
  offerId: number;
  /** ADR 1015: a contact with a draft that invents a figure, and one marked do-not-contact. */
  contactId: number;
  draftId: number;
  dncContactId: number;
  /** ADR 1014: one confirmed finding, so its page and the company filter draw. */
  researchId: number;
  /** ADR 1013: a draft answer resting on that unverified fact, so its approval is refused. */
  answerId: number;
  /** ADR 1065: a candidate discovery profile with an ingested result. */
  discoverProfileId: number;
}

async function fixtures(): Promise<Fixtures> {
  const job = await createManualJob(
    { companyName: 'Smoke Co', title: 'Backend Engineer', url: '', location: 'Remote', description: POSTING },
    { classify: false },
  );
  const resume = await createResume({
    name: 'Smoke resume',
    sourceFilename: 'smoke.txt',
    mimeType: 'text/plain',
    original: Buffer.from(RESUME),
    text: RESUME,
  });
  await setEmployerMode(true);
  const screening = await createScreening({
    jobId: job.job.id,
    title: 'Smoke screening',
    postingText: POSTING,
    rubric: draftRubric(null),
    retainUntil: new Date(Date.now() + 7 * 86_400_000),
  });
  const print = fingerprintText(RESUME);
  const {
    created: [applicant],
  } = await createApplicants(screening.id, [
    {
      name: null,
      email: null,
      phone: null,
      sourceFilename: 'smoke.txt',
      mimeType: 'text/plain',
      original: Buffer.from(RESUME),
      text: RESUME,
      redactedTextFor: (n) => RESUME.replace('Jane Example', `Applicant №${n}`),
      redactions: [],
      parseStatus: 'ok',
      parseNote: null,
      sameAs: null,
      textHash: print.hash,
      simhash: print.simhash,
    },
  ]);
  if (!applicant) throw new Error('smoke fixture: the applicant was not written');
  // The ledger through its own write path: each kind of money, a timeout with
  // no usage, a model the price table does not know — and a one-cent budget,
  // so the billed row crosses it and the warning path runs (no chat here, so
  // it sends nothing).
  await setAiBudgetCents(1);
  const at = new Date();
  const usage = { ...NO_USAGE, inputTokens: 1_200, outputTokens: 300 };
  const call = { at, durationMs: 900, feature: 'resume-match' as const, viaFallback: false, jobId: job.job.id, resumeId: resume.id };
  await recordAiCall({ ...call, engine: 'anthropic_api', model: 'claude-opus-5', outcome: 'ok', billing: 'billed', spend: { usage, model: 'claude-opus-5', reportedUsd: null } });
  await recordAiCall({ ...call, engine: 'claude_code', model: 'claude-sonnet-5', outcome: 'ok', billing: 'plan', spend: { usage, model: 'claude-sonnet-5', reportedUsd: 0.004 } });
  await recordAiCall({ ...call, engine: 'openai_api', model: 'qwen2.5:14b', outcome: 'ok', billing: 'local', spend: { usage, model: 'qwen2.5:14b', reportedUsd: null } });
  await recordAiCall({ ...call, engine: 'openai_api', model: 'mystery-model', outcome: 'ok', billing: 'billed', spend: { usage, model: 'mystery-model', reportedUsd: null } });
  await recordAiCall({ ...call, engine: 'anthropic_api', model: 'claude-opus-5', outcome: 'timeout', billing: 'billed', spend: null });
  // One stored comparison, so the job page and the targeted view draw a keyword
  // table — the keyword matcher (a browser module imported by file URL) loads
  // on every OS the smoke runs on.
  const reply = parseMatchResponse(
    JSON.stringify({
      summary: 'Primary stack 2/2: Node.js and TypeScript present.',
      alignment: { title: 'strong', summary: 'strong', recent_role: 'strong' },
      keywords: [
        { term: 'Node.js', priority: 1, requirement: 'must', primary: true, status: 'present', aliases: ['node'], where: 'skills', note: null },
        { term: 'TypeScript', priority: 1, requirement: 'must', primary: true, status: 'present', aliases: [], where: 'skills', note: null },
        { term: 'PostgreSQL', priority: 2, requirement: 'must', primary: false, status: 'present', aliases: ['postgres'], where: 'skills', note: null, aliasOnly: 'Postgres' },
        // ADR 1040: a missing keyword a confirmed Career Master item ('testing') backs, so the tailoring and draft-builder pages render real content.
        { term: 'testing', priority: 2, requirement: 'preferred', primary: false, status: 'add', aliases: [], where: null, note: null },
      ],
    }),
  );
  if (!reply.ok) throw new Error(`smoke fixture: ${reply.error}`);
  await createMatch({
    jobId: job.job.id,
    resumeId: resume.id,
    resumeVersion: resume.version,
    resumeText: RESUME,
    resumeName: 'Smoke resume',
    draft: false,
    model: 'smoke',
    result: reply.data,
    breakdown: scoreMatch(reply.data.keywords, reply.data.alignment, 0),
    promptVersion: PROMPT_VERSION,
    mode: 'full',
    frame: 'first-run',
    verificationId: null,
    evidence: 'own',
  });
  const browserPage = await prisma.company.create({
    data: { name: 'Smoke Page', atsType: 'BROWSER_PAGE', atsToken: 'https://smoke.example/careers', watched: true, active: false },
  });
  // ADR 1035: a board whose last read failed, and the walk that says so, for /sources/:id. Off, so no walk reads it.
  const source = await prisma.company.create({
    data: { name: 'Smoke Board', atsType: 'GREENHOUSE', atsToken: 'smoke-board', active: false, lastFetchStatus: 'server', consecutiveFailures: 1, lastFetchedAt: new Date() },
  });
  await prisma.cronRun.create({
    data: { name: 'fetch', status: 'OK', finishedAt: new Date(), stats: { bySource: [{ name: source.name, id: source.id, kind: 'GREENHOUSE', status: 'server', count: 0, ms: 120 }] } },
  });
  const savedSearch = await prisma.savedSearch.create({
    data: { name: 'Smoke search', criteria: { keywords: ['engineer'], workplaces: ['REMOTE'] }, alertPlan: { mode: 'weekly', hour: 9, weekday: 1 } },
  });
  // ADR 1037: a target company with its research, contacts and a posting on file, and private notes the page shows.
  const target = await prisma.targetCompany.create({ data: { employerKey: employerKey('Smoke Co')!, name: 'Smoke Co', interest: 'very_interested', priority: 'high', sector: 'testing', notes: 'Smoke private note' } });
  // ADR 1038: a career source with one confirmed, achieved-result item and one still needing review.
  const careerSource = await prisma.careerSource.create({ data: { version: 1, filename: 'smoke.docx', rawText: 'Smoke Co | Director of Product\n2020-2022 - Israel\nVerified\n', readiness: 'draft' } });
  const careerItem = await prisma.careerItem.create({
    data: { sourceId: careerSource.id, kind: 'achievement', text: 'Led the smoke test suite to full coverage', evidenceLevel: 'user_confirmed', skills: JSON.stringify(['testing']), metrics: '[]', status: 'confirmed' },
  });
  await prisma.careerItem.create({ data: { sourceId: careerSource.id, kind: 'achievement', text: 'Draft item awaiting review', evidenceLevel: 'gap', skills: '[]', metrics: '[]', status: 'draft' } });
  // P0-3b: a channel's secret goes to the secret store; the row keeps a fingerprint. Off, so nothing is sent.
  const channel = await addNotificationTarget({ kind: 'TELEGRAM', name: 'Smoke bot', botToken: SMOKE_BOT_TOKEN, chatId: '-1001' });
  if (!channel) throw new Error('smoke: the Telegram target was not added');
  await toggleNotificationTarget(channel.id);
  const stored = await prisma.notificationTarget.findUniqueOrThrow({ where: { id: channel.id } });
  if (stored.botToken === SMOKE_BOT_TOKEN || JSON.stringify(stored).includes(SMOKE_BOT_TOKEN)) throw new Error('smoke: the bot token is in the database');
  if ((await listNotificationTargets()).find((t) => t.id === channel.id)?.botToken !== SMOKE_BOT_TOKEN) throw new Error('smoke: the bot token does not read back');
  const approval = await requestApproval({
    action: 'sensitive.disclose',
    target: `job ${job.job.id}`,
    recipient: 'recruiter@smoke.example',
    title: 'Smoke: salary expectation',
    content: 'Expected salary: 40,000 ILS gross a month.',
    risks: [{ kind: 'salary', note: 'Salary expectation' }],
    idempotencyKey: 'smoke-approval',
    requestedBy: 'worker',
  });
  const claim = await createClaim(
    { type: 'achievement', canonicalText: 'הובלתי צוות של 5 מפתחים · Led a team of 5', employer: 'Smoke Co', role: null, project: null, startDate: null, endDate: null, metrics: [], skills: ['Go'], evidence: [], approvedVariants: [], sensitivity: 'normal', externalUseAllowed: true },
    'user',
  );
  // ADR 1019: a letter with a claim review on record, so the Cover letter tab draws the second reader's findings.
  const letter = await prisma.coverLetter.create({
    data: { jobId: job.job.id, resumeId: resume.id, text: 'Dear team,\nI led a team of 5 engineers.\nI grew revenue 40%.', model: 'smoke', promptVersion: 1, gateVerdict: 'pass' },
  });
  await saveLetterReview({
    coverLetterId: letter.id,
    reviewedHash: reviewedHash(letter.text),
    findings: [
      { sentence: 'I led a team of 5 engineers.', verdict: 'claim', claimIds: [claim.id], resumeQuote: null, why: 'Claim says so.', overruled: false },
      { sentence: 'I grew revenue 40%.', verdict: 'overstated', claimIds: [], resumeQuote: null, why: 'No source states 40%.', overruled: true },
    ],
    needsLook: 1,
    dropped: 0,
    claimsGiven: 1,
    model: 'smoke',
    promptVersion: 1,
  });
  const docBase = { kind: 'resume' as const, origin: 'upload' as const, sourceRef: null, mimeType: 'text/plain' };
  const invented = 'Jane Smoke\nGrew revenue by 300% at Smoke Co';
  const document = await keepDocument(job.job.id, { ...docBase, name: 'Smoke resume', fileName: 'smoke.txt' }, Buffer.from(invented), invented);
  const clean = 'Jane Smoke\nSoftware engineer';
  const cleanDocument = await keepDocument(job.job.id, { ...docBase, name: 'Clean resume', fileName: 'clean.txt' }, Buffer.from(clean), clean);
  const round = await createRound(
    job.job.id,
    { name: 'Smoke screening', kind: 'screen', scheduledAt: new Date('2026-10-27T11:30:00Z'), interviewers: null, prep: null, questionsAsked: null, feedback: null, followUps: 'Send the code sample by Friday.\nAsk about the on-call rotation.', outcome: 'pending' },
    { task: false, zone: 'UTC' },
  );
  // ADR 1048: a stored interview preparation pack, so the round page draws it and
  // the edit / delete routes have a row to work on without an AI call.
  const prep = await prisma.interviewPrep.create({
    data: {
      roundId: round.id,
      jobId: job.job.id,
      version: 1,
      model: 'smoke',
      roleSummary: 'A backend role at Smoke Co.',
      fitPoints: '- Scaled a service [E1]',
      likelyQuestions: '- Tell me about a scaling challenge.',
      suggestedStories: '- The billing service rebuild [E1]',
      gapsRisks: '- No Kafka evidence yet.',
      questionsToAsk: '- What does the on-call rotation look like?',
      evidenceRefs: JSON.stringify({ jobId: job.job.id, careerItemIds: [], researchIds: [] }),
    },
  });
  // ADR 1049: a stored answer-rehearsal attempt, so the round page draws it and
  // the delete route has a row to work on without an AI call.
  const rehearsal = await prisma.interviewRehearsal.create({
    data: {
      roundId: round.id,
      jobId: job.job.id,
      promptId: prep.id,
      question: 'Tell me about a scaling challenge.',
      questionKey: 'tell me about a scaling challenge',
      version: 1,
      answer: 'At Smoke Co I led a billing service rebuild that cut latency.',
      model: 'smoke',
      structure: 'Clear situation and action; add a measurable result.',
      relevance: 'On point for a backend scaling question.',
      strengths: '- You led the rebuild [E1]',
      risky: '- "cut latency" has no number the evidence backs — verify or drop it',
      missing: '- The outcome in numbers',
      improved: 'At Smoke Co I led the billing service rebuild [E1].',
      evidenceRefs: JSON.stringify({ jobId: job.job.id, careerItemIds: [] }),
    },
  });
  const story = await saveStory(null, { title: 'Smoke story', situation: null, task: null, action: 'I led the release.', result: 'Revenue grew by 300%.', claimIds: [claim.id] });
  // ADR 1057: a stored story pack whose one story is the fixture story.
  const told = { text: 'I led the release.', quality: { overall: 70, dims: { relevance: 60, evidence: 100, impact: 50, structure: 50, clarity: 100 }, issues: [], blocked: false } };
  const storyPack = await prisma.interviewStoryPack.create({
    data: {
      roundId: round.id,
      jobId: job.job.id,
      version: 1,
      model: 'smoke',
      audience: 'cto_vp_rnd',
      brief: JSON.stringify({ winningPoint: 'Ships under pressure', competencies: ['delivery'], interviewerPriorities: ['Likely weighs delivery'], strengths: [{ text: 'Delivery', storyId: story.id }], gaps: [], likelyQuestions: ['Tell me about a release'] }),
      pack: JSON.stringify({ introduction: told, stories: [{ storyId: story.id, framework: 'star', why: 'Delivery', emphasis: 'The release', variants: { short: told, standard: told, deep: told }, edited: false }], questionMap: [{ question: 'A release?', storyId: story.id }], talkingPoints: [], objections: [], questionsToAsk: [], cheatSheet: ['Lead with the outcome'] }),
      evidenceRefs: JSON.stringify({ jobId: job.job.id, storyIds: [story.id], careerItemIds: [], researchIds: [] }),
    },
  });
  const practice = await prisma.interviewPractice.create({
    data: { roundId: round.id, jobId: job.job.id, audience: 'hr', turns: JSON.stringify([{ role: 'interviewer', text: 'Tell me about a release.', kind: 'question' }]) },
  });
  const offer = await saveOffer(job.job.id, { baseSalary: 30000, currency: 'ILS', period: 'month', bonusAnnual: null, equity: null, benefits: null, workMode: 'hybrid', startDate: null, decisionBy: null, notes: null, status: 'open' });
  const contactBase = { title: null, companyName: 'Smoke Co', strength: 'none' as const, email: null, phone: null, profileUrl: null, notes: null, doNotContactReason: null };
  const contact = await createContact({ ...contactBase, name: 'Dana Smoke', kind: 'recruiter', doNotContact: false });
  const draft = await createDraft(contact.id, { purpose: 'recruiter', text: 'Hi Dana, I grew revenue by 300% at Smoke Co.', jobId: null });
  const dnc = await createContact({ ...contactBase, name: 'Noa Smoke', kind: 'agency', doNotContact: true, doNotContactReason: 'asked not to' });
  const research = await createResearch({ companyName: 'Smoke Co', subject: 'product', statement: 'Smoke Co builds smoke tests.', sourceUrl: 'https://smoke.example/about', sourceTitle: null, sourceDate: null, kind: 'fact', confidence: 'high', expiresAt: null }, job.job.id);
  const answer = await createAnswer({ question: 'Tell us about a team you led', topic: 'experience', language: 'en', text: 'I led a team of 5 at Smoke Co.', claimIds: [claim.id], sensitive: false });
  // ADR 1021: a score whose must-haves link that claim, and name a term no claim backs.
  // An inactive search of its own, so no page that counts running searches moves.
  const scoredBy = await prisma.profile.create({ data: { ...blankProfileInput(), name: 'Smoke scored search', active: false } });
  await createManualJob(
    { companyName: 'Smoke Saved Co', title: 'Smoke Unscored Saved', url: '', location: 'Remote', description: POSTING },
    { classify: false },
  );
  const appliedUnscored = await createManualJob(
    { companyName: 'Smoke Applied Co', title: 'Smoke Unscored Applied', url: '', location: 'Remote', description: POSTING },
    { classify: false },
  );
  await prisma.$executeRaw`UPDATE "job" SET "status" = 'APPLIED' WHERE "id" = ${appliedUnscored.job.id}`;
  await prisma.jobScore.create({
    data: {
      jobId: job.job.id,
      profileId: scoredBy.id,
      fitScore: 72,
      locationMatch: true,
      techMatch: ['Go'],
      redFlags: [],
      breakdown: {
        weightsVersion: '30-20-15-15-10-10',
        score: 72,
        evidenced: 0.6,
        modelFit: 70,
        cap: null,
        claimsRead: 1,
        dimensions: [
          { dimension: 'requirements', weight: 30, credit: 1, grade: 'strong', quote: 'Go and Kafka in production', basis: 'quote', claimIds: [claim.id], unbacked: ['Kafka'] },
          { dimension: 'role', weight: 20, credit: null, grade: 'unknown', quote: null, basis: 'none', claimIds: [], unbacked: [] },
          { dimension: 'skills', weight: 15, credit: 0.6, grade: 'partial', quote: 'Docker is a plus', basis: 'quote', claimIds: [], unbacked: [] },
        ],
      },
    },
  });
  // The row's own score, so the job page draws its Classifier card. Raw: these columns carry no fingerprint, and fingerprint.test.ts reads every Prisma job write for one.
  await prisma.$executeRaw`UPDATE job SET "fitScore" = 72, "techMatch" = ARRAY['Go'], summary = 'Smoke: Go service work.' WHERE id = ${job.job.id}`;
  const discoverProfile = await prisma.discoverProfile.create({
    data: {
      name: 'Smoke Discover Profile',
      seedRole: 'VP Product',
      careerSourceId: careerSource.id,
      includedTitles: ['VP Product', 'Head of Product'],
      excludedTerms: ['Marketing'],
      titlesApproved: true,
      titlesApprovedAt: new Date(),
      countries: ['IL'],
      cities: ['Tel Aviv'],
      workplace: ['HYBRID'],
    },
  });
  const discoverListing = await prisma.discoverListing.create({
    data: {
      canonicalUrl: 'https://boards.greenhouse.io/smoke-board/jobs/123456',
      canonicalUrlKey: 'greenhouse:123456',
      title: 'VP Product',
      normalizedTitle: 'vp product',
      employerName: 'Smoke Board',
      employerKey: 'smoke board',
      primaryLocation: 'Tel Aviv, Israel',
      rawLocation: 'Tel Aviv, Israel',
      normalizedLocation: 'tel aviv',
      city: 'Tel Aviv',
      countries: ['IL'],
      regions: [],
      workplace: 'HYBRID',
      locationConfidence: 'parsed_primary',
      descriptionText: POSTING,
      contentHash: 'smoke-hash-123456',
      postedAt: new Date(),
      postedAtKnown: true,
      sources: {
        create: {
          companyId: source.id,
          provider: 'GREENHOUSE',
          boardToken: 'smoke-board',
          externalId: '123456',
          sourceUrl: 'https://boards.greenhouse.io/smoke-board/jobs/123456',
          rawLocation: 'Tel Aviv, Israel',
          primaryLocation: 'Tel Aviv, Israel',
          contentHash: 'smoke-hash-123456',
          postedAt: new Date(),
          postedAtKnown: true,
        },
      },
    },
  });
  await prisma.discoverResult.create({
    data: {
      profileId: discoverProfile.id,
      listingId: discoverListing.id,
      state: 'NEW',
      matchedTitle: 'VP Product',
      matchedLocation: 'Tel Aviv',
    },
  });
  return {
    claimId: claim.id,
    documentId: document.id,
    cleanDocumentId: cleanDocument.id,
    roundId: round.id,
    prepId: prep.id,
    rehearsalId: rehearsal.id,
    storyId: story.id,
    storyPackId: storyPack.id,
    practiceId: practice.id,
    offerId: offer.id,
    contactId: contact.id,
    draftId: draft.id,
    dncContactId: dnc.id,
    researchId: research.id,
    answerId: answer.id,
    approvalId: approval.id,
    approvalHash: approval.contentHash,
    jobId: job.job.id,
    scoredProfileId: scoredBy.id,
    companyId: job.job.companyId,
    resumeId: resume.id,
    screeningId: screening.id,
    applicantId: applicant.id,
    browserPageId: browserPage.id,
    sourceId: source.id,
    savedSearchId: savedSearch.id,
    targetId: target.id,
    careerSourceId: careerSource.id,
    careerItemId: careerItem.id,
    discoverProfileId: discoverProfile.id,
  };
}

/** A route pattern with its params filled from the fixtures. */
function fill(path: string, f: Fixtures): string {
  const id =
    path.startsWith('/jobs/') ? f.jobId
    : path.startsWith('/resumes/') ? f.resumeId
    : path.startsWith('/screen/') ? f.screeningId
    : path.startsWith('/companies/watchlist/') ? 'gone'
    : path.startsWith('/companies/') ? f.companyId
    : path.startsWith('/approvals/') ? f.approvalId
    : path.startsWith('/claims/') ? f.claimId
    : path.startsWith('/documents/') ? f.documentId
    : path.startsWith('/interviews/stories/') ? f.storyId
    : path.startsWith('/interviews/') ? f.roundId
    : path.startsWith('/offers/') ? f.offerId
    : path.startsWith('/contacts/') ? f.contactId
    : path.startsWith('/outreach/') ? f.draftId
    : path.startsWith('/research/') ? f.researchId
    : path.startsWith('/answers/') ? f.answerId
    : path.startsWith('/sources/') ? f.sourceId
    : path.startsWith('/saved-searches/') ? f.savedSearchId
    : path.startsWith('/discover/profiles/') ? f.discoverProfileId
    : path.startsWith('/targets/') ? f.targetId
    : path.startsWith('/career/items/') ? f.careerItemId
    : 'gone';
  return path
    .replace(':aid', String(f.applicantId))
    .replace(':letterId', '1')
    .replace(':lid', '1')
    .replace(':matchId', '1')
    .replace(':index', '0')
    .replace(':fmt', 'pdf')
    .replace(':key', 'applied')
    .replace(':sourceId', String(f.careerSourceId))
    .replace(':profileId', String(f.scoredProfileId))
    .replace(':id', String(id));
}

/** The flash a redirect carries, as text. */
function flashOf(res: Response): string {
  return parseFlashCookie((res.headers.get('set-cookie') ?? '').split(';')[0])?.text ?? '';
}

function form(fields: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  };
}

async function main(): Promise<void> {
  // Before any fixture is written: a live or built-in database stops the run here (smoke-guard.ts).
  assertDisposableDatabase({ explicitUrl: explicitDatabaseUrl, usesBuiltIn: usesBuiltInDatabase, disposableFlag: process.env.SMOKE_DISPOSABLE_DATABASE, isolated: isolatedRunFacts(process.env, { explicitDatabaseUrl: explicitDatabaseUrl !== undefined }), installPorts: installPorts() });
  // The server's own answers, not the URL (ADR 1077): this run's marker, or this run's own cluster, and no install's server.
  await assertDisposableIdentity(config.DATABASE_URL, smokeIdentityMode(process.env), process.env);
  if (!networkGuardInstalled()) throw new Error('smoke: the network guard is not installed');
  const f = await fixtures();
  const gets = [...new Set(app.routes.filter((r) => r.method === 'GET' && !r.path.includes('*')).map((r) => r.path))].sort();

  const rows: { route: string; url: string; status: number; ok: boolean }[] = [];
  for (const route of gets) {
    const url = fill(route, f);
    const res = await app.request(url, { headers: ORIGIN });
    const ok = ACCEPT.has(res.status) || (res.status === 404 && MAY_404.has(route));
    rows.push({ route, url, status: res.status, ok });
  }
  for (const url of QUERY_VARIANTS.map((v) => fill(v, f))) {
    const res = await app.request(url, { headers: ORIGIN });
    rows.push({ route: url, url, status: res.status, ok: res.status === 200 });
  }
  for (const [status, title] of [['SAVED', 'Smoke Unscored Saved'], ['APPLIED', 'Smoke Unscored Applied']] as const) {
    const url = `/jobs?status=${status}&profile=${f.scoredProfileId}&minFit=90`;
    const res = await app.request(url, { headers: ORIGIN });
    const html = await res.text();
    rows.push({ route: `${url} keeps its unscored row`, url, status: res.status, ok: res.status === 200 && html.includes(title) });
  }

  // The writes a first run makes, through the same guard a browser meets.
  const posts: { name: string; init: RequestInit; expect: (res: Response) => boolean | Promise<boolean> }[] = [
    {
      name: 'POST /jobs/new (a pasted posting)',
      init: form({ companyName: 'Smoke Two', title: 'Platform Engineer', url: '', location: 'Berlin', description: POSTING }),
      expect: (res) => res.status === 303 && /^\/jobs\/\d+/.test(res.headers.get('location') ?? ''),
    },
    {
      // ADR 1084: the assistant answers from the records and writes nothing.
      name: 'POST /assistant (a question answered as a page)',
      init: form({ question: 'Which applications have I been waiting on for more than two weeks?', context: '' }),
      expect: async (res) => res.status === 200 && (await res.text()).includes('data-assistant-exchange'),
    },
    {
      name: 'POST /assistant (the same question for the script, as a fragment)',
      init: (() => {
        const init = form({ question: 'Smoke Two called me, what is my status?', context: '' });
        return { ...init, headers: { ...(init.headers as Record<string, string>), Accept: 'application/json' } };
      })(),
      expect: async (res) => res.status === 200 && typeof ((await res.json()) as { html?: unknown }).html === 'string',
    },
    {
      name: 'POST /discover/profiles (create a discovery profile)',
      init: form({ name: 'Smoke Product Profile', seedRole: 'Head of Product', includedTitles: 'Head of Product\nVP Product', excludedTerms: 'Marketing', countries: 'IL', titlesApproved: '1' }),
      expect: (res) => res.status === 303 && /^\/discover\?profileId=\d+/.test(res.headers.get('location') ?? ''),
    },
    {
      name: 'POST /resumes (a .txt upload)',
      init: (() => {
        const body = new FormData();
        body.set('name', 'Smoke upload');
        body.set('file', new File([`${RESUME}\nLanguages: English, Ukrainian.`], 'smoke.txt', { type: 'text/plain' }));
        return { method: 'POST', headers: ORIGIN, body } satisfies RequestInit;
      })(),
      expect: (res) => res.status === 303 && (res.headers.get('location') ?? '').startsWith('/target/runs/'),
    },
    {
      // TASKS R16: the fixture's own text again is the resume already there — no second row, no scan.
      name: 'POST /resumes with the text of a saved resume (sent to it)',
      init: (() => {
        const body = new FormData();
        body.set('file', new File([RESUME], 'again.txt', { type: 'text/plain' }));
        return { method: 'POST', headers: ORIGIN, body } satisfies RequestInit;
      })(),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/resumes/${f.resumeId}`,
    },
    {
      // TASKS R14: the same resume as another file, read beside the saved one — a page, nothing stored.
      name: 'POST /resumes/:id/compare-format (the same resume as another file)',
      init: (() => {
        const body = new FormData();
        body.set('file', new File([`${RESUME}\nCertificates: AWS Solutions Architect.`], 'smoke.md', { type: 'text/markdown' }));
        return { method: 'POST', headers: ORIGIN, body } satisfies RequestInit;
      })(),
      expect: (res) => res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/html'),
    },
    {
      // TASKS H23/H25 + E4: one upload decided whole and written in one transaction — a repeat
      // of the fixture skipped, a new resume added, and one whose phone digits survive the
      // redaction held for a look before any model reads it.
      name: 'POST /screen/:id/applicants (a repeat, a new file, a leak held)',
      init: (() => {
        const body = new FormData();
        body.append('files', new File([RESUME], 'again.txt', { type: 'text/plain' }));
        body.append('files', new File([`${RESUME.replace('Jane Example', 'Mark Sample')}\nAlso built the invoicing API.`], 'mark.txt', { type: 'text/plain' }));
        body.append(
          'files',
          new File([`Olena Test — QA Engineer. Phone +380 67 123 45 67.\n${RESUME.replace('Jane Example', 'Olena Test')}\nOrder ref 38067x1234567.`], 'olena.txt', { type: 'text/plain' }),
        );
        // Two copies of one file no text comes out of: one unreadable row, the copy skipped — not a unique-key 500.
        body.append('files', new File(['x'], 'scan-a.txt', { type: 'text/plain' }));
        body.append('files', new File(['x'], 'scan-b.txt', { type: 'text/plain' }));
        // TASKS E3: a cover letter goes to its person (the file name's stem is Mark's), never scored; one with nobody's resume is left out.
        const letter = (who: string) =>
          `Dear Hiring Team,\n\nI would like to apply for the backend role. At Acme I built the billing service in Node.js and TypeScript, moved it from MySQL to PostgreSQL and cut p95 latency by 40%. I would bring the same care for the details to your scheduling product.\n\nKind regards,\n${who}`;
        body.append('files', new File([letter('Mark')], 'mark_cover_letter.txt', { type: 'text/plain' }));
        body.append('files', new File([letter('Zed')], 'Zed_Cover_Letter.txt', { type: 'text/plain' }));
        // Only its words call this one a letter and nobody's resume came with it: it may be a polite resume, so it is added as one.
        body.append('files', new File([letter('Quinn')], 'quinn.txt', { type: 'text/plain' }));
        return { method: 'POST', headers: ORIGIN, body } satisfies RequestInit;
      })(),
      expect: (res) => {
        const flash = flashOf(res);
        return (
          res.status === 303 &&
          flash.includes('3 applicants added') &&
          flash.includes('2 files already added') &&
          flash.includes('1 held for a look') &&
          flash.includes('1 file could not be read') &&
          flash.includes('1 cover letter attached') &&
          flash.includes('1 cover letter left out')
        );
      },
    },
    {
      name: 'POST /saved-searches (a new saved search)',
      init: form({ name: 'Smoke remote', keywords: 'engineer', workplace: 'remote', minFit: '50', mode: 'daily', hour: '8', weekday: '1' }),
      expect: (res) => res.status === 303 && /^\/saved-searches\/\d+$/.test(res.headers.get('location') ?? ''),
    },
    {
      name: 'POST /saved-searches with no name (refused, nothing saved)',
      init: form({ name: '' }),
      expect: (res) => res.status === 400,
    },
    {
      name: 'POST /targets (a new target company)',
      init: form({ name: 'Smoke Target', interest: 'exploring', priority: 'normal', sector: 'fintech', notes: 'mine' }),
      expect: (res) => res.status === 303 && /^\/targets\/\d+$/.test(res.headers.get('location') ?? ''),
    },
    {
      name: 'POST /targets for a company already tracked (refused, nothing saved)',
      init: form({ name: 'SMOKE CO.', interest: 'interested', priority: 'normal' }),
      expect: async (res) => res.status === 400 && (await res.text()).includes('data-existing-target'),
    },
    {
      name: 'POST /career/paste (a new career source version, read into draft items)',
      init: form({ text: 'Smoke Director | Smoke Employer\n2019-2021 - Remote\nVerified\n- Saved $1.2M in smoke costs\n' }),
      expect: (res) => res.status === 303 && /^\/career\?source=\d+$/.test(res.headers.get('location') ?? ''),
    },
    {
      name: 'POST /career/paste too short (refused, nothing saved)',
      init: form({ text: 'short' }),
      expect: (res) => res.status === 303 && (res.headers.get('set-cookie') ?? '').includes('flash='),
    },
    {
      name: `POST /career/items (a manual item, landing confirmed)`,
      init: form({ sourceId: String(f.careerSourceId), kind: 'skill', text: 'Double-entry bookkeeping', evidenceLevel: 'user_confirmed', skills: 'ledger, bookkeeping' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/career?source=${f.careerSourceId}`,
    },
    {
      name: 'POST /career/items with no text (refused, the form again)',
      init: form({ sourceId: String(f.careerSourceId), kind: 'skill', text: '', evidenceLevel: 'verified' }),
      expect: (res) => res.status === 400,
    },
    {
      name: `POST /career/items/${f.careerItemId}/confirm (the person's own review, never automatic)`,
      init: form({ version: '1' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/career?source=${f.careerSourceId}`,
    },
    {
      name: 'POST /settings/fetching-toggle',
      init: form({}),
      expect: (res) => res.status === 303,
    },
    {
      name: 'POST /jobs/:id/status from another origin (refused)',
      init: { method: 'POST', headers: { origin: 'http://evil.example', host: 'localhost', 'content-type': 'application/x-www-form-urlencoded' }, body: 'status=SAVED' },
      expect: (res) => res.status === 403,
    },
    {
      // The rail rides on every tab: a status change made on one returns to it, and only a known tab is echoed.
      name: 'POST /jobs/:id/status with tab=match (back to that tab)',
      init: form({ status: 'SAVED', tab: 'match' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/jobs/${f.jobId}?tab=match`,
    },
    {
      // `alertedAt` is when an alert went out: Applied by hand counted an alert nobody sent.
      name: 'POST /jobs/:id/status APPLIED (no alert stamped)',
      init: form({ status: 'APPLIED' }),
      expect: async (res) =>
        res.status === 303 && (await prisma.job.findUniqueOrThrow({ where: { id: f.jobId }, select: { alertedAt: true } })).alertedAt === null,
    },
    {
      name: 'POST /jobs/:id/status with a made-up tab (back to the posting)',
      init: form({ status: 'NEW', tab: 'https://evil.example' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/jobs/${f.jobId}`,
    },
    {
      // ADR 1047: a chosen, already-stored follow-up line becomes a local task
      // linked to the round. A line not on the round is ignored (evidence-backed).
      name: 'POST /interviews/:id/follow-ups (a chosen line becomes a task)',
      init: {
        method: 'POST',
        headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams([
          ['line', 'Send the code sample by Friday.'],
          ['line', 'Something nobody wrote.'],
          ['dueOn', '2026-11-01'],
        ]).toString(),
      },
      expect: async (res) => {
        if (res.status !== 303 || res.headers.get('location') !== `/interviews/${f.roundId}`) return false;
        const tasks = await prisma.task.findMany({ where: { interviewRoundId: f.roundId }, select: { title: true } });
        return tasks.length === 1 && tasks[0]?.title === 'Send the code sample by Friday.';
      },
    },
    {
      // Nothing ticked: the form comes back with the "pick at least one" message, no task made.
      name: 'POST /interviews/:id/follow-ups with nothing ticked (refused)',
      init: { method: 'POST', headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: '' },
      expect: (res) => res.status === 303 && res.headers.get('location') === `/interviews/${f.roundId}`,
    },
    {
      // ADR 1048: generation is an explicit POST (no GET reaches it). With no
      // engine configured the draft fails fast; the route lands back safely.
      name: 'POST /interviews/:id/prep (generate, explicit action)',
      init: form({}),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/interviews/${f.roundId}`,
    },
    {
      name: 'POST /interviews/:id/prep/:prepId (edit saves the sections)',
      init: form({ rev: '0', roleSummary: 'Edited summary', fitPoints: '- Edited point', likelyQuestions: '', suggestedStories: '', gapsRisks: '', questionsToAsk: '' }),
      expect: async (res) => {
        if (res.status !== 303 || res.headers.get('location') !== `/interviews/${f.roundId}`) return false;
        const row = await prisma.interviewPrep.findUnique({ where: { id: f.prepId }, select: { roleSummary: true, rev: true } });
        return row?.roleSummary === 'Edited summary' && row.rev === 1;
      },
    },
    {
      // The rev is now 1, so an edit that still carries rev 0 is refused and nothing moves.
      name: 'POST /interviews/:id/prep/:prepId with a stale rev (refused)',
      init: form({ rev: '0', roleSummary: 'Should not win', fitPoints: '', likelyQuestions: '', suggestedStories: '', gapsRisks: '', questionsToAsk: '' }),
      expect: async (res) => {
        if (res.status !== 303) return false;
        const row = await prisma.interviewPrep.findUnique({ where: { id: f.prepId }, select: { roleSummary: true } });
        return row?.roleSummary === 'Edited summary';
      },
    },
    {
      name: 'POST /interviews/:id/prep/:prepId/delete',
      init: form({}),
      expect: async (res) => res.status === 303 && (await prisma.interviewPrep.findUnique({ where: { id: f.prepId } })) === null,
    },
    {
      // ADR 1049: reviewing an answer is an explicit POST. With no engine the
      // review fails fast; the route lands back on the rehearsal section safely.
      name: 'POST /interviews/:id/rehearsal (review, explicit action)',
      init: form({ question: 'Tell me about a scaling challenge.', answer: 'At Smoke Co I led a rebuild.' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/interviews/${f.roundId}#rehearse`,
    },
    {
      // An empty answer is refused before any call (failure path, criterion 8).
      name: 'POST /interviews/:id/rehearsal with an empty answer (refused)',
      init: form({ question: 'Tell me about a scaling challenge.', answer: '' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/interviews/${f.roundId}#rehearse`,
    },
    {
      name: 'POST /interviews/:id/rehearsal/:rid/delete',
      init: form({}),
      expect: async (res) => res.status === 303 && (await prisma.interviewRehearsal.findUnique({ where: { id: f.rehearsalId } })) === null,
    },
    {
      // ADR 1057: the fixture story states 300%, which no linked evidence states — verifying is refused.
      name: 'POST /interviews/stories/:id/state verify with an unbacked number (refused)',
      init: form({ to: 'verified', version: '1' }),
      expect: async (res) => res.status === 303 && (await prisma.starStory.findUnique({ where: { id: f.storyId }, select: { status: true } }))?.status === 'draft',
    },
    {
      name: 'POST /interviews/stories/draft (drafts from Career Master, never verified)',
      init: form({}),
      expect: async (res) => res.status === 303 && (await prisma.starStory.count({ where: { status: 'verified' } })) === 0,
    },
    {
      // A GET ranks and spends nothing; the build is this explicit POST. No story has usable evidence, so it is refused before any call.
      name: 'POST /interviews/:id/stories (build, explicit action)',
      init: form({ audience: 'hr', language: 'en', answerLength: 'standard', delivery: 'spoken' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/interviews/${f.roundId}/stories`,
    },
    {
      name: 'POST /interviews/:id/stories/:packId/story/:storyId (edit re-checks, never touches the canonical story)',
      init: form({ rev: '0', short: 'I led the release, and revenue grew by 900%.', standard: 'I led the release.', deep: '' }),
      expect: async (res) => {
        if (res.status !== 303) return false;
        const row = await prisma.interviewStoryPack.findUnique({ where: { id: f.storyPackId }, select: { pack: true, rev: true } });
        const story = await prisma.starStory.findUnique({ where: { id: f.storyId }, select: { result: true } });
        const told = row ? (JSON.parse(row.pack) as { stories: { edited: boolean; variants: { short: { quality: { blocked: boolean } } } }[] }).stories[0] : null;
        return row?.rev === 1 && told?.edited === true && told.variants.short.quality.blocked === true && story?.result === 'Revenue grew by 300%.';
      },
    },
    {
      name: 'POST /interviews/:id/stories/:packId/story/:storyId with a stale rev (refused)',
      init: form({ rev: '0', short: 'Should not win', standard: '', deep: '' }),
      expect: async (res) => res.status === 303 && (await prisma.interviewStoryPack.findUnique({ where: { id: f.storyPackId }, select: { rev: true } }))?.rev === 1,
    },
    {
      name: 'POST /interviews/stories/:id/state archive',
      init: form({ to: 'archived', version: '1' }),
      expect: async (res) => res.status === 303 && (await prisma.starStory.findUnique({ where: { id: f.storyId }, select: { status: true } }))?.status === 'archived',
    },
    {
      name: 'POST /interviews/:id/stories/:packId/delete',
      init: form({}),
      expect: async (res) => res.status === 303 && (await prisma.interviewStoryPack.findUnique({ where: { id: f.storyPackId } })) === null,
    },
    {
      // ADR 1058: starting a session spends nothing — the first question is the pack's.
      name: 'POST /interviews/:id/practice (start, no AI)',
      init: form({ audience: 'hr', language: 'en' }),
      expect: async (res) => res.status === 303 && (res.headers.get('location') ?? '').startsWith(`/interviews/${f.roundId}/practice?session=`),
    },
    {
      name: 'POST /interviews/:id/practice/:pid/answer with an empty answer (refused before any call)',
      init: form({ answer: '  ', rev: '0' }),
      expect: async (res) => res.status === 303 && (await prisma.interviewPractice.findUnique({ where: { id: f.practiceId }, select: { rev: true } }))?.rev === 0,
    },
    {
      // The answer is read by code and stored before the interviewer's turn is asked; with no engine the turn fails and the answer stays.
      name: 'POST /interviews/:id/practice/:pid/answer (stored, read by code)',
      init: form({ answer: 'I led the release and revenue grew 900%.', rev: '0' }),
      expect: async (res) => {
        if (res.status !== 303) return false;
        const row = await prisma.interviewPractice.findUnique({ where: { id: f.practiceId }, select: { turns: true } });
        const turns = row ? (JSON.parse(row.turns) as { role: string; quality?: { blocked: boolean } }[]) : [];
        return turns[1]?.role === 'candidate' && turns[1].quality?.blocked === true;
      },
    },
    {
      name: 'POST /interviews/:id/practice/:pid/delete',
      init: form({}),
      expect: async (res) => res.status === 303 && (await prisma.interviewPractice.findUnique({ where: { id: f.practiceId } })) === null,
    },
    {
      name: 'POST /facts (not sure)',
      init: form({ term: 'Kubernetes', decision: 'unknown', back: '/resumes' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/resumes',
    },
    {
      name: 'POST /settings/ai/budget',
      init: form({ budget: '12.50' }),
      expect: (res) => res.status === 303 && (res.headers.get('location') ?? '').startsWith('/settings?tab=ai'),
    },
    {
      // #412: no posting carries a score yet, so the trial waits and nothing is spent.
      name: 'POST /settings/ai/trial with no scored posting (refused)',
      init: form({ provider: 'claude_code' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=ai' && /at least 5 scored postings/.test(flashOf(res)),
    },
    {
      // TASKS N8: the text of a page drawn in the browser, read into lines.
      name: 'POST /companies/:id/paste',
      init: form({ page: 'Acme careers\nSenior Backend Engineer (Remote)\nSales Manager' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/companies?view=watched#browser-pages',
    },
    {
      // ADR 0056: the pasted company above, muted from its posting's rail.
      name: 'POST /companies/mutes',
      init: form({ name: 'Smoke Two', reason: 'smoke', back: '/jobs' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/jobs',
    },
    {
      name: 'GET /jobs with a company muted (the hiding clause and its count)',
      init: { method: 'GET', headers: ORIGIN },
      expect: (res) => res.status === 200,
    },
    {
      name: 'POST /companies/mutes/delete',
      init: form({ key: 'smoke two', back: '/companies#muted' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/companies#muted',
    },
    {
      // ADR 1012: the form only asks; the change is an approval, and a sum other than 100 changes nothing.
      name: 'POST /settings/fit-weights (asks for approval)',
      init: form({ requirements: '35', role: '20', skills: '15', preferences: '10', domain: '10', freshness: '10' }),
      expect: (res) => res.status === 303 && /^\/approvals\/\d+$/.test(res.headers.get('location') ?? ''),
    },
    {
      name: 'POST /settings/fit-weights (not 100, refused)',
      init: form({ requirements: '50', role: '20', skills: '15', preferences: '10', domain: '10', freshness: '10' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=profile#weights' && (res.headers.get('set-cookie') ?? '').includes('flash='),
    },
    {
      name: 'POST /settings/reapply',
      init: form({ days: '90' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=applications#reapply',
    },
    {
      // Kept for the pages after it: Notifications then renders a stored address (#487).
      name: 'POST /settings/dashboard-url',
      init: form({ url: 'http://127.0.0.1:4747/' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=notifications#links',
    },
    {
      // The schedule is three forms on three tabs: each saves its own part and keeps the stored rest.
      name: 'POST /settings/schedule (alert timing, from Notifications)',
      init: form({ part: 'alerts', alertMode: 'digest', alertFrom: '9', alertTo: '18', alertDays: '1', digestAt: '8' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=notifications#alerts',
    },
    {
      // The daily summary's time pickers: an empty one ("—") is no hour, never 00:00.
      name: 'POST /settings/schedule (summary times with an empty picker)',
      init: { method: 'POST', headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: 'part=alerts&alertMode=digest&alertFrom=9&alertTo=18&alertDays=1&digestAt=8&digestAt=&digestAt=18&digestAt=' },
      expect: async (res) => {
        const stored = (await getSettings()).schedule as { alerts?: { digestAt?: number[] } } | null;
        return res.status === 303 && stored?.alerts?.digestAt?.join() === '8,18';
      },
    },
    {
      name: 'POST /settings/schedule (when to search, from Job search: the alert timing stays)',
      init: form({ part: 'fetch', fetchEvery: '2h', fetchFrom: '6', fetchTo: '22', fetchDays: '2' }),
      expect: async (res) => {
        const stored = (await getSettings()).schedule as { fetch?: { every?: string }; alerts?: { mode?: string; digestAt?: number[] } } | null;
        return (
          res.status === 303 &&
          res.headers.get('location') === '/settings?tab=profile#schedule' &&
          stored?.fetch?.every === '2h' &&
          stored.alerts?.mode === 'digest' &&
          stored.alerts.digestAt?.join() === '8,18'
        );
      },
    },
    {
      name: 'POST /settings/schedule (the time zone, from General: the hours stay)',
      init: form({ part: 'zone', timezone: 'Europe/Kyiv' }),
      expect: async (res) => {
        const stored = (await getSettings()).schedule as { timezone?: string; fetch?: { every?: string }; alerts?: { mode?: string } } | null;
        return (
          res.status === 303 &&
          res.headers.get('location') === '/settings?tab=general#timezone' &&
          stored?.timezone === 'Europe/Kyiv' &&
          stored.fetch?.every === '2h' &&
          stored.alerts?.mode === 'digest'
        );
      },
    },
    {
      // #538: saving the hours used to store the browser's zone the page slipped in, and every date moved.
      name: 'POST /settings/schedule (when to search, with a zone in the body: the zone stays)',
      init: form({ part: 'fetch', fetchEvery: '2h', fetchFrom: '6', fetchTo: '22', fetchDays: '2', timezone: 'America/Chicago' }),
      expect: async (res) => res.status === 303 && ((await getSettings()).schedule as { timezone?: string } | null)?.timezone === 'Europe/Kyiv',
    },
    {
      // The browser's zone, offered beside the hours: back to that tab, stored under its current name (#572).
      name: 'POST /settings/schedule (the browser\'s zone, from Job search)',
      init: form({ part: 'zone', from: 'fetch', timezone: 'Asia/Calcutta' }),
      expect: async (res) =>
        res.status === 303 &&
        res.headers.get('location') === '/settings?tab=profile#schedule' &&
        ((await getSettings()).schedule as { timezone?: string } | null)?.timezone === 'Asia/Kolkata',
    },
    {
      name: 'POST /settings/schedule (a city typed into the zone)',
      init: form({ part: 'zone', timezone: 'kyiv' }),
      expect: async (res) => res.status === 303 && ((await getSettings()).schedule as { timezone?: string } | null)?.timezone === 'Europe/Kyiv',
    },
    {
      // TASKS S1: the OpenAI-compatible engine's server, set here; one on this machine takes no key.
      name: 'POST /settings/ai/openai-base',
      init: form({ baseUrl: 'http://127.0.0.1:9/v1' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=ai',
    },
    {
      name: 'GET /settings?tab=ai with a local server that does not answer',
      init: { method: 'GET', headers: ORIGIN },
      expect: (res) => res.status === 200,
    },
    {
      name: 'POST /welcome/ai/local with nothing answering (nothing changes)',
      init: form({ base: 'http://127.0.0.1:9/v1', model: 'llama3.1:8b' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/welcome?step=ai',
    },
    {
      // TASKS S5: no launcher here, so the login entry is refused and nothing is written.
      name: 'POST /settings/login-item without the launcher (refused)',
      init: form({ on: '1' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=general#login',
    },
    {
      // ADR 0057: the local engine's Ollama root and its context window.
      name: 'POST /settings/ai/local (an address)',
      init: form({ baseUrl: 'http://127.0.0.1:9/v1' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=ai',
    },
    {
      name: 'POST /settings/ai/local (the context window)',
      init: form({ contextTokens: '32768' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=ai',
    },
    {
      name: 'POST /settings/ai/local clear=1 (back to .env)',
      init: form({ clear: '1' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=ai',
    },
    {
      name: 'POST /settings/ai/openai-base clear=1 (back to .env)',
      init: form({ clear: '1' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=ai',
    },
    {
      // The one route that reads files beside dist/: the PDF fonts a build must copy.
      name: 'POST /resumes/:id/render (a clean PDF)',
      init: form({ mode: 'pdf' }),
      expect: (res) => res.status === 200 && res.headers.get('content-type') === 'application/pdf',
    },
    {
      // #575: a section name the field does not know is refused with a sentence, and no file is drawn.
      name: 'POST /resumes/:id/render with an unknown section name (refused)',
      init: form({ mode: 'pdf', sectionOrder: 'summary,experiance' }),
      expect: async (res) => res.status === 200 && (await res.text()).includes('no section is called experiance'),
    },
    {
      // The Tailor page's document pane: the draft drawn as a file, nothing stored.
      name: 'POST /resumes/:id/document (the draft as a document)',
      init: form({ text: `${RESUME}\n- Shipped a notification service.`, baseText: RESUME }),
      expect: (res) => res.status === 200 && (res.headers.get('content-type') ?? '').startsWith('application/json'),
    },
    {
      name: 'POST /resumes/:id/document as=docx (the download)',
      init: form({ text: RESUME, baseText: RESUME, as: 'docx' }),
      expect: (res) => res.status === 200 && /attachment; filename=/.test(res.headers.get('content-disposition') ?? ''),
    },
    {
      name: 'POST /resumes/:id/document as=pdf (the clean PDF of the draft)',
      init: form({ text: RESUME, baseText: RESUME, as: 'pdf' }),
      expect: (res) => res.status === 200 && res.headers.get('content-type') === 'application/pdf',
    },
    {
      // ADR 0061: the switcher returns to the page it was pressed on, and says so in the language chosen.
      name: 'POST /settings/locale (Ukrainian, back to the page it was pressed on)',
      init: form({ locale: 'uk', back: '/jobs?status=NEW' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/jobs?status=NEW' && flashOf(res).includes('Інтерфейс тепер українською'),
    },
    {
      name: 'GET /jobs in Ukrainian (the page says which language it is in, and the menu speaks it)',
      init: { method: 'GET', headers: ORIGIN },
      expect: async (res) => {
        const html = res.status === 200 ? await res.text() : '';
        return html.includes('<html lang="uk" dir="ltr">') && html.includes('Вакансії');
      },
    },
    {
      name: 'POST /settings/locale with a language nobody offers (refused, in the language in use)',
      init: form({ locale: 'en-XA' }),
      expect: (res) => res.status === 303 && flashOf(res).includes('нічого не змінилося'),
    },
    {
      // ADR 1007: Hebrew is offered, and its pages are drawn right to left.
      name: 'POST /settings/locale (Hebrew)',
      init: form({ locale: 'he', back: '/jobs' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/jobs',
    },
    {
      name: 'GET /jobs in Hebrew (right to left, and the menu speaks it)',
      init: { method: 'GET', headers: ORIGIN },
      expect: async (res) => {
        const html = res.status === 200 ? await res.text() : '';
        return html.includes('<html lang="he" dir="rtl">') && html.includes('משרות');
      },
    },
    {
      name: 'POST /settings/locale (English, a way back that leaves the site ignored)',
      init: form({ locale: 'en', back: '//evil.example/jobs' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=general#language' && flashOf(res).includes('The interface is in English'),
    },
    {
      // ADR 0063: the settings form as a browser sends it — an unticked box absent, the sections repeated.
      name: 'POST /settings/pack (packs switched on)',
      init: { method: 'POST', headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: 'enabled=1&minFit=92&dailyLimit=0&maxAgeDays=14&coverLetter=asked&sections=title&sections=skills&maxBullets=1&keywords=1' },
      expect: (res) => res.status === 303 && res.headers.get('location') === '/settings?tab=automation#packs',
    },
    {
      name: 'GET /settings?tab=automation (the saved pack settings drawn)',
      init: { headers: ORIGIN },
      expect: (res) => res.status === 200,
    },
    {
      // #383: a value the form does not offer was stored as the default and reported as saved. It stores nothing now —
      // not the other fields, not the unticked switch — and the flash names the field for the page to mark.
      name: 'POST /settings/pack with a fit the form does not offer (refused, the field named, nothing stored)',
      init: { method: 'POST', headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: 'minFit=40&dailyLimit=3&maxAgeDays=14&coverLetter=asked&maxBullets=1' },
      expect: async (res) => {
        const flash = parseFlashCookie((res.headers.get('set-cookie') ?? '').split(';')[0]);
        const stored = await getPackSettings();
        return (
          res.status === 303 &&
          res.headers.get('location') === '/settings?tab=automation#packs' &&
          flash?.kind === 'err' &&
          flash.field?.form === '/settings/pack' &&
          flash.field.name === 'minFit' &&
          stored.enabled &&
          stored.minFit === 92 &&
          stored.dailyLimit === 0
        );
      },
    },
    {
      // The dashboard only queues; the worker prepares. With no worker here the row stays queued.
      name: 'POST /jobs/:id/pack (queued for the worker)',
      init: form({}),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/jobs/${f.jobId}?tab=pack`,
    },
    {
      name: 'POST /jobs/:id/pack again (already queued, not a second row)',
      init: form({}),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/jobs/${f.jobId}?tab=pack`,
    },
    {
      // The tab asks for the pack's state instead of reloading; a browser with no script gets the reload.
      name: 'GET /jobs/:id?tab=pack (a queued pack: the tab polls, a refresh only without script)',
      init: { headers: ORIGIN },
      expect: async (res) => {
        const html = res.status === 200 ? await res.text() : '';
        return html.includes('/static/pack-tab.mjs') && html.includes('<noscript><meta http-equiv="refresh"') && !/<head>(?:(?!<noscript>)[\s\S])*?<meta http-equiv="refresh"/.test(html.slice(0, html.indexOf('</head>')));
      },
    },
    {
      name: 'GET /jobs/:id/pack/state (a queued pack: busy, with its line)',
      init: { headers: ORIGIN },
      expect: async (res) => {
        const state = res.status === 200 ? ((await res.json()) as { busy?: unknown; line?: unknown; wait?: unknown }) : {};
        return state.busy === true && typeof state.line === 'string' && state.line.length > 0 && typeof state.wait === 'string';
      },
    },
    {
      // "I sent this file" from a page whose pack is no longer ready: nothing is recorded or frozen, and the pack tab says why.
      name: 'POST /jobs/:id/status naming a pack that is not ready (refused, nothing recorded)',
      init: form({ status: 'APPLIED', appliedResumeId: 'pack-1', tab: 'pack' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === `/jobs/${f.jobId}?tab=pack` && (res.headers.get('set-cookie') ?? '').includes('flash='),
    },
    {
      // ADR 1040: build an evidence-backed draft from the confirmed Career Master item that backs the 'testing' gap.
      name: 'POST /jobs/:id/tailoring/draft (a draft from a confirmed Career Master item)',
      init: form({ include: String(f.careerItemId), [`text_${f.careerItemId}`]: 'Drove the test suite to full coverage', skill: 'testing' }),
      expect: async (res) => res.status === 200 && (await res.text()).includes('Drove the test suite to full coverage'),
    },
    {
      name: 'POST /jobs/:id/tailoring/draft.md (the draft as a Markdown download, an explicit export)',
      init: form({ include: String(f.careerItemId), [`text_${f.careerItemId}`]: 'Drove the test suite to full coverage', skill: 'testing' }),
      expect: (res) => res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/markdown') && /attachment; filename=/.test(res.headers.get('content-disposition') ?? ''),
    },
    {
      name: 'POST /interviews/speakapp/inbox/dismiss (writes a dismissed row keyed by the hashed ref)',
      init: form({ id: 'smoke-rec-1' }),
      expect: async (res) =>
        res.status === 303 &&
        (await prisma.speakAppRecording.findUnique({ where: { recordingRef: recordingRef('smoke-rec-1') }, select: { state: true } }))?.state === 'dismissed',
    },
    {
      name: 'POST /interviews/speakapp/inbox/restore (restores the dismissed row to new)',
      init: form({ id: 'smoke-rec-1' }),
      expect: async (res) =>
        res.status === 303 &&
        (await prisma.speakAppRecording.findUnique({ where: { recordingRef: recordingRef('smoke-rec-1') }, select: { state: true } }))?.state === 'new',
    },
    {
      name: 'POST /settings/speakapp/inbox/dismiss (the old address, for a page drawn before the move)',
      init: form({ id: 'smoke-rec-1' }),
      expect: (res) => res.status === 303 && res.headers.get('location') === '/interviews/speakapp',
    },
  ];
  const postPaths = [
    '/jobs/new',
    '/assistant',
    '/assistant',
    '/discover/profiles',
    '/resumes',
    '/resumes',
    `/resumes/${f.resumeId}/compare-format`,
    `/screen/${f.screeningId}/applicants`,
    '/saved-searches',
    '/saved-searches',
    '/targets',
    '/targets',
    '/career/paste',
    '/career/paste',
    '/career/items',
    '/career/items',
    `/career/items/${f.careerItemId}/confirm`,
    '/settings/fetching-toggle',
    `/jobs/${f.jobId}/status`,
    `/jobs/${f.jobId}/status`,
    `/jobs/${f.jobId}/status`,
    `/jobs/${f.jobId}/status`,
    `/interviews/${f.roundId}/follow-ups`,
    `/interviews/${f.roundId}/follow-ups`,
    `/interviews/${f.roundId}/prep`,
    `/interviews/${f.roundId}/prep/${f.prepId}`,
    `/interviews/${f.roundId}/prep/${f.prepId}`,
    `/interviews/${f.roundId}/prep/${f.prepId}/delete`,
    `/interviews/${f.roundId}/rehearsal`,
    `/interviews/${f.roundId}/rehearsal`,
    `/interviews/${f.roundId}/rehearsal/${f.rehearsalId}/delete`,
    `/interviews/stories/${f.storyId}/state`,
    '/interviews/stories/draft',
    `/interviews/${f.roundId}/stories`,
    `/interviews/${f.roundId}/stories/${f.storyPackId}/story/${f.storyId}`,
    `/interviews/${f.roundId}/stories/${f.storyPackId}/story/${f.storyId}`,
    `/interviews/stories/${f.storyId}/state`,
    `/interviews/${f.roundId}/stories/${f.storyPackId}/delete`,
    `/interviews/${f.roundId}/practice`,
    `/interviews/${f.roundId}/practice/${f.practiceId}/answer`,
    `/interviews/${f.roundId}/practice/${f.practiceId}/answer`,
    `/interviews/${f.roundId}/practice/${f.practiceId}/delete`,
    '/facts',
    '/settings/ai/budget',
    '/settings/ai/trial',
    `/companies/${f.browserPageId}/paste`,
    '/companies/mutes',
    '/jobs',
    '/companies/mutes/delete',
    '/settings/fit-weights',
    '/settings/fit-weights',
    '/settings/reapply',
    '/settings/dashboard-url',
    '/settings/schedule',
    '/settings/schedule',
    '/settings/schedule',
    '/settings/schedule',
    '/settings/schedule',
    '/settings/schedule',
    '/settings/schedule',
    '/settings/ai/openai-base',
    '/settings?tab=ai',
    '/welcome/ai/local',
    '/settings/login-item',
    '/settings/ai/local',
    '/settings/ai/local',
    '/settings/ai/local',
    '/settings/ai/openai-base',
    `/resumes/${f.resumeId}/render`,
    `/resumes/${f.resumeId}/render`,
    `/resumes/${f.resumeId}/document`,
    `/resumes/${f.resumeId}/document`,
    `/resumes/${f.resumeId}/document`,
    '/settings/locale',
    '/jobs',
    '/settings/locale',
    '/settings/locale',
    '/jobs',
    '/settings/locale',
    '/settings/pack',
    '/settings?tab=automation',
    '/settings/pack',
    `/jobs/${f.jobId}/pack`,
    `/jobs/${f.jobId}/pack`,
    `/jobs/${f.jobId}?tab=pack`,
    `/jobs/${f.jobId}/pack/state`,
    `/jobs/${f.jobId}/status`,
    `/jobs/${f.jobId}/tailoring/draft`,
    `/jobs/${f.jobId}/tailoring/draft.md`,
    '/interviews/speakapp/inbox/dismiss',
    '/interviews/speakapp/inbox/restore',
    '/settings/speakapp/inbox/dismiss',
  ];
  // Seed the in-process SpeakApp review session so the inbox dismiss/restore
  // POSTs act on a real recording and write a row keyed by its hashed ref.
  setSpeakAppRecordings([{ id: 'smoke-rec-1', title: 'Smoke recruiter call', date: '2026-10-27', duration: 60, language: 'en', status: 'done' }], null);
  for (const [i, p] of posts.entries()) {
    const res = await app.request(postPaths[i]!, p.init);
    rows.push({ route: p.name, url: postPaths[i]!, status: res.status, ok: await p.expect(res) });
  }

  // What a request gets WRONG. Every one of these used to be a 500 or worse,
  // and a 500 anywhere fails the build — so the negative paths need naming
  // as explicitly as the happy ones.
  const negatives: { name: string; url: string; init: RequestInit; expect: (res: Response) => boolean | Promise<boolean> }[] = [
    {
      name: 'GET /jobs/:id with a non-numeric id (400, not a crash)',
      url: '/jobs/not-a-number',
      init: { headers: ORIGIN },
      expect: (res) => res.status === 400 || res.status === 404,
    },
    {
      name: 'GET /jobs/:id that does not exist (404)',
      url: '/jobs/99999999',
      init: { headers: ORIGIN },
      expect: (res) => res.status === 404,
    },
    {
      name: 'POST a body that is not the multipart it claims (400)',
      url: '/resumes',
      init: {
        method: 'POST',
        headers: { ...ORIGIN, 'content-type': 'multipart/form-data; boundary=----smoke' },
        body: 'this is not multipart at all',
      },
      expect: (res) => res.status === 400,
    },
    {
      // Just over DEFAULT_BODY_BYTES, not a round number of megabytes: the
      // point is the ceiling, and CI should not build a 30 MB string to
      // prove it.
      name: 'POST a body past the size limit (413)',
      url: '/jobs/new',
      init: {
        method: 'POST',
        headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
        body: `description=${'x'.repeat(DEFAULT_BODY_BYTES + 1024)}`,
      },
      expect: (res) => res.status === 413,
    },
    {
      // #549: a refused form comes back as it was typed, never emptied by a redirect.
      name: 'POST /settings/dashboard-url refused (the form again, as typed)',
      url: '/settings/dashboard-url',
      init: form({ url: 'ftp://nas.local/applypack' }),
      expect: async (res) => res.status === 422 && (await res.text()).includes('value="ftp://nas.local/applypack"'),
    },
    {
      // #607: a refused Discord webhook keeps its name — and never echoes the URL, a secret. Refused before any request.
      name: 'POST /settings/targets with a URL that is no Discord webhook (the form again, the name kept)',
      url: '/settings/targets',
      init: form({ kind: 'discord', name: 'Smoke channel', webhookUrl: 'https://example.com/not-a-discord-webhook' }),
      expect: async (res) => {
        const html = await res.text();
        return res.status === 422 && html.includes('value="Smoke channel"') && !html.includes('not-a-discord-webhook');
      },
    },
    {
      // ADR 1006: a resume broken into drafts — none verified.
      name: 'POST /claims/import (drafts from the fixture resume)',
      url: '/claims/import',
      init: form({ resumeId: String(f.resumeId) }),
      expect: async (res) => res.status === 303 && (await prisma.claim.count({ where: { origin: 'import' } })) > 0 && (await prisma.claim.count({ where: { origin: 'import', verificationStatus: { not: 'draft' } } })) === 0,
    },
    {
      // ADR 1006: a stale version is refused, the fact unchanged.
      name: 'POST /claims/:id with a stale version (refused)',
      url: `/claims/${f.claimId}`,
      init: form({ canonicalText: 'Changed', type: 'achievement', version: '99' }),
      expect: async (res) => res.status === 303 && (await prisma.claim.findUniqueOrThrow({ where: { id: f.claimId } })).canonicalText !== 'Changed',
    },
    {
      // ADR 1018: a retention outside the offered choices is refused, the stored one unchanged.
      name: 'POST /settings/data/retention with a period not offered (refused)',
      url: '/settings/data/retention',
      init: form({ activityDays: '3', dismissedDays: '30' }),
      expect: async (res) => res.status === 303 && (await prisma.appSettings.findFirstOrThrow()).activityRetentionDays === null,
    },
    {
      // ADR 1018: the activity log kept 180 days.
      name: 'POST /settings/data/retention (activity 180 days)',
      url: '/settings/data/retention',
      init: form({ activityDays: '180', dismissedDays: '30' }),
      expect: async (res) => res.status === 303 && (await prisma.appSettings.findFirstOrThrow()).activityRetentionDays === 180,
    },
    {
      // ADR 1018: without the typed word nothing is deleted.
      name: 'POST /settings/data/erase without the word (refused, every row kept)',
      url: '/settings/data/erase',
      init: form({ confirm: 'delete' }),
      expect: async (res) => res.status === 303 && (res.headers.get('location') ?? '').startsWith('/settings/data') && (await prisma.job.count()) > 0,
    },
    {
      // ADR 1017: a document that invents a figure is not approved.
      name: 'POST /documents/:id/move approve an invented figure (refused)',
      url: `/documents/${f.documentId}/move`,
      init: form({ move: 'approve', rev: '1' }),
      expect: async (res) => res.status === 303 && (await prisma.jobDocument.findUniqueOrThrow({ where: { id: f.documentId } })).status === 'draft',
    },
    {
      // ADR 1017: a clean one is approved as its exact bytes.
      name: 'POST /documents/:id/move approve a clean document',
      url: `/documents/${f.cleanDocumentId}/move`,
      init: form({ move: 'approve', rev: '1' }),
      expect: async (res) => {
        const doc = await prisma.jobDocument.findUniqueOrThrow({ where: { id: f.cleanDocumentId } });
        return res.status === 303 && doc.status === 'approved' && doc.approvedHash === doc.sha256;
      },
    },
    {
      // ADR 1017: "I sent it" says to whom, or records nothing.
      name: 'POST /documents/:id/move mark sent with no recipient (refused)',
      url: `/documents/${f.cleanDocumentId}/move`,
      init: form({ move: 'mark_sent', rev: '2', sentTo: '', channel: 'email' }),
      expect: async (res) => res.status === 303 && (await prisma.jobDocument.findUniqueOrThrow({ where: { id: f.cleanDocumentId } })).status === 'approved',
    },
    {
      name: 'POST /documents/:id/move mark sent',
      url: `/documents/${f.cleanDocumentId}/move`,
      init: form({ move: 'mark_sent', rev: '2', sentTo: 'Smoke Co careers form', channel: 'ats' }),
      expect: async (res) => {
        const doc = await prisma.jobDocument.findUniqueOrThrow({ where: { id: f.cleanDocumentId } });
        return res.status === 303 && doc.status === 'sent' && doc.sentTo === 'Smoke Co careers form' && doc.sentChannel === 'ats';
      },
    },
    {
      // ADR 1016: a round with a time puts the thank-you note on Today for the day after; nothing is sent.
      name: 'POST /interviews with a thank-you task',
      url: '/interviews',
      init: form({ jobId: String(f.jobId), name: 'Smoke technical', kind: 'technical', scheduledAt: '2026-10-27T10:00', thankYouTask: '1' }),
      expect: async (res) => {
        const task = await prisma.task.findFirst({ where: { title: { contains: 'Smoke technical' } } });
        return res.status === 303 && (await prisma.interviewRound.count({ where: { jobId: f.jobId } })) === 2 && task !== null && task.dueOn.toISOString().slice(0, 10) === '2026-10-28';
      },
    },
    {
      // ADR 1016: an offer in a money the rate table does not know is not stored.
      name: 'POST /offers with an unknown currency (refused)',
      url: '/offers',
      init: form({ jobId: String(f.jobId), baseSalary: '1000', currency: 'XYZ', period: 'year', status: 'open' }),
      expect: async (res) => res.status === 303 && (await prisma.offer.findUniqueOrThrow({ where: { id: f.offerId } })).currency === 'ILS',
    },
    {
      // ADR 1015: a draft that invents a figure is not approved.
      name: 'POST /outreach/:id/move approve an invented figure (refused)',
      url: `/outreach/${f.draftId}/move`,
      init: form({ move: 'approve', version: '1' }),
      expect: async (res) => res.status === 303 && (await prisma.outreachDraft.findUniqueOrThrow({ where: { id: f.draftId } })).status === 'draft',
    },
    {
      // ADR 1015: no draft is written to someone marked do-not-contact.
      name: 'POST /contacts/:id/drafts for a do-not-contact (refused)',
      url: `/contacts/${f.dncContactId}/drafts`,
      init: form({ purpose: 'recruiter' }),
      expect: async (res) => res.status === 303 && (await prisma.outreachDraft.count({ where: { contactId: f.dncContactId } })) === 0,
    },
    {
      // ADR 1015: an interaction with a follow-up day adds a task; nothing is sent.
      name: 'POST /contacts/:id/interactions with a follow-up',
      url: `/contacts/${f.contactId}/interactions`,
      init: form({ at: '2026-10-20', channel: 'phone', direction: 'inbound', summary: 'Screening call', followUpOn: '2026-10-27' }),
      expect: async (res) => res.status === 303 && (await prisma.interaction.count({ where: { contactId: f.contactId } })) === 1 && (await prisma.task.count({ where: { title: { contains: 'Dana Smoke' } } })) === 1,
    },
    {
      // ADR 1014: a "fact" with no source address is refused, nothing stored.
      name: 'POST /research a fact with no source (refused)',
      url: '/research',
      init: form({ companyName: 'Smoke Co', subject: 'news', statement: 'Unsourced claim', kind: 'fact', confidence: 'high' }),
      expect: async (res) => res.status === 303 && (await prisma.researchFact.count({ where: { statement: 'Unsourced claim' } })) === 0,
    },
    {
      // ADR 1014: a job with no verification files nothing, and says so.
      name: 'POST /jobs/:id/research/import with no check on record',
      url: `/jobs/${f.jobId}/research/import`,
      init: form({}),
      expect: async (res) => res.status === 303 && (await prisma.researchFact.count({ where: { origin: 'ai' } })) === 0,
    },
    {
      // ADR 1013: an answer resting on an unverified fact is not approved.
      name: 'POST /answers/:id/move approve while its fact is a draft (refused)',
      url: `/answers/${f.answerId}/move`,
      init: form({ move: 'approve', version: '1' }),
      expect: async (res) => res.status === 303 && (await prisma.answer.findUniqueOrThrow({ where: { id: f.answerId } })).status === 'draft',
    },
    {
      // ADR 1004: a yes without the word-for-word box ticked decides nothing.
      name: 'POST /approvals/:id/decide without the word-for-word confirmation (refused)',
      url: `/approvals/${f.approvalId}/decide`,
      init: form({ decision: 'approve', hash: f.approvalHash }),
      expect: async (res) => res.status === 303 && (await prisma.approval.findUniqueOrThrow({ where: { id: f.approvalId } })).status === 'pending',
    },
    {
      // ADR 1004: a yes to words other than the ones shown decides nothing.
      name: 'POST /approvals/:id/decide with another hash (refused)',
      url: `/approvals/${f.approvalId}/decide`,
      init: form({ decision: 'approve', hash: 'f'.repeat(64), verbatim: '1' }),
      expect: async (res) => res.status === 303 && (await prisma.approval.findUniqueOrThrow({ where: { id: f.approvalId } })).status === 'pending',
    },
    {
      // The fixture applicant is unscored, so its scorecard has no adjustment form to fill: the page and its flash are the check.
      name: 'POST /screen/:id/applicants/:aid/adjust with no reason (the scorecard again)',
      url: `/screen/${f.screeningId}/applicants/${f.applicantId}/adjust`,
      init: form({ points: '15', note: '' }),
      expect: async (res) => res.status === 422 && (await res.text()).includes('id="flash-text"'),
    },
  ];
  for (const n of negatives) {
    const res = await app.request(n.url, n.init);
    rows.push({ route: n.name, url: n.url, status: res.status, ok: await n.expect(res) });
  }

  // The same posting pasted twice at once: the unique key settles it and BOTH
  // requests get an answer, rather than the loser reading on an aborted
  // transaction and returning a 500.
  const twice = {
    companyName: 'Smoke Race',
    title: 'Race Engineer',
    url: '',
    location: 'Berlin',
    description: POSTING,
  };
  const raced = await Promise.all([app.request('/jobs/new', form(twice)), app.request('/jobs/new', form(twice))]);
  rows.push({
    route: 'POST /jobs/new twice at once (both 303)',
    url: '/jobs/new',
    status: raced[0]!.status,
    ok: raced.every((r) => r.status === 303 && /^\/jobs\/\d+/.test(r.headers.get('location') ?? '')),
  });

  // "Fetch now" while another fetch holds the lock, as the worker's tick
  // would: the run is accepted and does nothing — no source read, no alert,
  // no AI — because two at once would score the same postings twice.
  const held = await tryFetchLock();
  if (!held) throw new Error('route smoke: the fetch lock is already taken');
  try {
    const started = await app.request('/runs/fetch-now', form({}));
    const runId = (started.headers.get('location') ?? '').split('/').pop() ?? '';
    const run = await settled(() => getFetchRun(runId));
    rows.push({
      route: 'POST /runs/fetch-now while another fetch holds the lock (overlap)',
      url: '/runs/fetch-now',
      status: started.status,
      ok: started.status === 303 && run?.stats?.reason === 'overlap',
    });
  } finally {
    await held.release();
  }

  rows.push(...(await importChecks()));
  rows.push(...(await folderChecks()));
  rows.push(await packAgainCheck(f.jobId));
  rows.push(await packCancelCheck(f.jobId));
  rows.push(...(await engineTroubleChecks()));
  rows.push(await ledgerUpdateCheck(f.jobId));
  rows.push(await recordedBandCheck());
  rows.push(...(await compressionChecks()));
  rows.push(...(await pipelineChecks()));
  rows.push(...(await bulkChecks()));

  // Today and Progress. A fresh database sends `/` to /welcome, so until here
  // Today was never drawn at its own address: setup is skipped, a scored match
  // and a day of the funnel are put in place, and Progress is asked under every
  // range of its chart, under a technology, and under values nobody offers.
  await prisma.company.create({
    data: {
      name: 'Smoke Stats',
      atsType: 'MANUAL',
      atsToken: 'smoke-stats',
      active: false,
      jobs: {
        create: {
          externalId: 'smoke-match',
          title: 'Node Engineer',
          url: '',
          location: 'Remote',
          description: POSTING,
          postedAt: new Date(),
          status: 'ALERTED',
          fitScore: 88,
          alertedAt: new Date(),
          techMatch: ['node.js', 'typescript'],
        },
      },
    },
  });
  await addToFunnel(new Date(), { fetched: 40, filterRejected: 30, duplicate: 2, classified: 8, matched: 1, alerted: 1 });
  const skipped = await app.request('/welcome/skip', form({}));
  rows.push({ route: 'POST /welcome/skip (setup skipped)', url: '/welcome/skip', status: skipped.status, ok: skipped.status === 303 });
  for (const url of PROGRESS_VARIANTS) {
    const res = await app.request(url, { headers: ORIGIN });
    const html = res.status === 200 ? await res.text() : '';
    rows.push({
      route: `GET ${url} (Progress, with its chart)`,
      url,
      status: res.status,
      ok: res.status === 200 && html.includes('data-plot') && html.includes('Node.js'),
    });
  }
  rows.push(...(await shellChecks()));
  rows.push(...(await speakAppListChecks()));

  const pseudo = await pseudoPass([...gets, ...PSEUDO_VARIANTS].map((route) => fill(route, f)));
  rows.push(...pseudo.rows);

  const failed = rows.filter((r) => !r.ok);
  const width = Math.max(...rows.map((r) => r.route.length));
  for (const r of rows) console.log(`${r.ok ? 'ok ' : 'FAIL'}  ${r.status}  ${r.route.padEnd(width)}  ${r.url}`);
  console.log(`\n${rows.length} requests, ${rows.length - failed.length} as expected, ${failed.length} failed`);
  console.log(pseudo.report);
  await prisma.$disconnect();
  // A background scan the upload started may still hold a child; the answer is in.
  process.exit(failed.length > 0 ? 1 : 0);
}

/**
 * Refresh and Load earlier land on the inbox, answered or failed, at the inbox's
 * address and at the old one a page drawn before the move posts to (ADR 1054).
 * SpeakApp's endpoint is answered here: nothing leaves this process.
 */
async function speakAppListChecks(): Promise<{ route: string; url: string; status: number; ok: boolean }[]> {
  const rows: { route: string; url: string; status: number; ok: boolean }[] = [];
  const tools = ['list_recordings', 'get_recording'].map((name) => ({ name, inputSchema: { type: 'object' } }));
  const answers: Record<string, unknown> = {
    initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'smoke', version: '1' } },
    'tools/list': { tools },
    'tools/call': {
      content: [],
      structuredContent: { recordings: [{ id: 'smoke-list-1', title: 'Smoke list', date: '2026-10-27', status: 'done' }], nextCursor: '2' },
    },
  };
  let reachable = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!reachable) throw new Error('smoke: SpeakApp offline');
    if (init?.method !== 'POST') return new Response(null, { status: 405 });
    const call = JSON.parse(String(init.body)) as { id?: number; method: string };
    if (call.id === undefined) return new Response(null, { status: 202 });
    return Response.json({ jsonrpc: '2.0', id: call.id, result: answers[call.method] });
  }) as typeof fetch;
  const urls = ['/interviews/speakapp/recordings', '/interviews/speakapp/recordings/more', '/settings/speakapp/recordings', '/settings/speakapp/recordings/more'];
  try {
    for (const outcome of ['answered', 'failed'] as const) {
      reachable = outcome === 'answered';
      for (const url of urls) {
        const res = await app.request(url, form({}));
        const read = outcome === 'answered' ? !speakAppRefreshFailed() && speakAppRecordings().some((r) => r.id === 'smoke-list-1') : speakAppRefreshFailed();
        rows.push({
          route: `POST ${url} (${outcome}, back to the inbox)`,
          url,
          status: res.status,
          ok: res.status === 303 && res.headers.get('location') === '/interviews/speakapp' && read,
        });
      }
    }
  } finally {
    globalThis.fetch = realFetch;
    clearSpeakAppSession();
  }
  return rows;
}

/**
 * The Flightpath's addresses (ADR 1054): `/` is Today with a recommended step,
 * an old Overview link still lands, the five areas are drawn, and opening
 * Today, Progress or the SpeakApp inbox makes no outward request.
 */
async function shellChecks(): Promise<{ route: string; url: string; status: number; ok: boolean }[]> {
  const rows: { route: string; url: string; status: number; ok: boolean }[] = [];
  const realFetch = globalThis.fetch;
  let outward = 0;
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    outward += 1;
    return realFetch(...args);
  }) as typeof fetch;
  try {
    for (const url of ['/', '/today', '/interviews/speakapp', '/settings/speakapp']) {
      const res = await app.request(url, { headers: ORIGIN });
      const html = res.status === 200 ? await res.text() : '';
      rows.push({
        route: `GET ${url} (the five areas, nothing outward)`,
        url,
        status: res.status,
        ok: res.status === 200 && outward === 0 && ['href="/jobs"', 'href="/career"', 'href="/interviews"', 'href="/progress"'].every((h) => html.includes(h)),
      });
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  const home = await app.request('/', { headers: ORIGIN });
  rows.push({ route: 'GET / (one recommended step)', url: '/', status: home.status, ok: (await home.text()).includes('id="today-next"') });
  // Employer mode is on in this run (fixtures): Screening must be one link from Manage.
  const manage = await app.request('/manage', { headers: ORIGIN });
  rows.push({ route: 'GET /manage (Screening reachable in employer mode, Companies not here)', url: '/manage', status: manage.status, ok: manage.status === 200 && (await manage.text()).includes('href="/screen"') && !(await (await app.request('/manage', { headers: ORIGIN })).text()).includes('href="/companies"') });
  const screen = await app.request('/screen', { headers: ORIGIN });
  const screenHtml = await screen.text();
  rows.push({ route: 'GET /screen (under the Manage strip)', url: '/screen', status: screen.status, ok: screen.status === 200 && screenHtml.includes('data-ui="area-nav"') && screenHtml.includes('href="/approvals"') });
  const old = await app.request('/?range=7d&stack=node.js', { headers: ORIGIN });
  rows.push({
    route: 'GET /?range=7d (an old Overview link, 302 to Progress)',
    url: '/?range=7d&stack=node.js',
    status: old.status,
    ok: old.status === 302 && old.headers.get('location') === '/progress?range=7d&stack=node.js',
  });
  return rows;
}

const IMPORT_CSV = [
  'Position,Organisation,Job link,Where,About the role,Recruiter email',
  'Backend Developer,Smoke Imports,https://rows.example/jobs/1,Remote,"Owns the ledger service, end to end.",someone@rows.example',
  'Mobile Developer,Smoke Imports,https://rows.example/jobs/2,Lisbon,Owns the offline queue.,someone@rows.example',
  'QA Engineer,Other Smoke,https://rows.example/jobs/3,Porto,Tests both.,other@rows.example',
  ',Other Smoke,https://rows.example/jobs/4,Porto,A row with no title.,other@rows.example',
].join('\r\n');
const IMPORT_MAPPING = { title: 'Position', employer: 'Organisation', url: 'Job link', location: 'Where', description: 'About the role' };

type Check = { route: string; url: string; status: number; ok: boolean };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * ADR 1009: a card on a step before applying moves forward as it is, a move
 * to an interview step marks the job applied (with the day and the ledger
 * row), and an applied job does not go back to a step before applying.
 */
async function pipelineChecks(): Promise<Check[]> {
  const job = await createManualJob(
    { companyName: 'Pipeline Co', title: 'Platform Engineer', url: '', location: 'Remote', description: POSTING },
    { classify: false },
  );
  const id = job.job.id;
  const move = async (toStage: string): Promise<Response> => app.request(`/jobs/${id}/stage`, form({ toStage }));
  const read = () => prisma.job.findUniqueOrThrow({ where: { id }, select: { status: true, pipelineStage: true, appliedAt: true } });
  const out: Check[] = [];
  const check = (route: string, res: Response, ok: boolean): void => {
    out.push({ route, url: `/jobs/${id}/stage`, status: res.status, ok });
  };

  let res = await move('shortlisted');
  let row = await read();
  check('POST /jobs/:id/stage shortlisted (a step before applying: the status stays)', res, res.status === 303 && row.pipelineStage === 'shortlisted' && row.status !== 'APPLIED' && row.appliedAt === null);

  res = await move('interviewing');
  row = await read();
  const ledger = await prisma.jobStageEvent.count({ where: { jobId: id, toStage: 'interviewing' } });
  check('POST /jobs/:id/stage interviewing (marked applied, dated, in the ledger)', res, res.status === 303 && row.pipelineStage === 'interviewing' && row.status === 'APPLIED' && row.appliedAt !== null && ledger === 1);

  res = await move('ready');
  row = await read();
  check('POST /jobs/:id/stage ready after applying (refused, nothing moved)', res, res.status === 303 && flashOf(res).length > 0 && row.pipelineStage === 'interviewing');

  const board = await app.request('/applications', { headers: ORIGIN });
  const html = board.status === 200 ? await board.text() : '';
  out.push({ route: 'GET /applications (the steps before applying and Withdrawn are columns)', url: '/applications', status: board.status, ok: html.includes('stage-col-shortlisted') && html.includes('stage-col-ready') && html.includes('Withdrawn') });

  // ADR 1010: a follow-up set on the job's rail, listed on Today, marked done; a bad day stores nothing.
  const today = new Date().toISOString().slice(0, 10);
  res = await app.request('/tasks', form({ title: 'Write to the recruiter', dueOn: today, jobId: String(id), from: 'job', tab: 'posting' }));
  const task = await prisma.task.findFirst({ where: { jobId: id } });
  out.push({ route: 'POST /tasks (a follow-up on the job, back to its page)', url: '/tasks', status: res.status, ok: res.status === 303 && res.headers.get('location') === `/jobs/${id}` && task !== null });
  const tasksBefore = await prisma.task.count();
  const bad = await app.request('/tasks', form({ title: 'x', dueOn: '2026-02-30' }));
  out.push({ route: 'POST /tasks with no real day (refused, nothing stored)', url: '/tasks', status: bad.status, ok: bad.status === 303 && (await prisma.task.count()) === tasksBefore });
  const todayPage = await app.request('/today', { headers: ORIGIN });
  const todayHtml = todayPage.status === 200 ? await todayPage.text() : '';
  out.push({ route: 'GET /today (the follow-up is listed)', url: '/today', status: todayPage.status, ok: todayHtml.includes('Write to the recruiter') });
  res = task ? await app.request(`/tasks/${task.id}/done`, form({})) : new Response(null, { status: 404 });
  const done = task ? await prisma.task.findUnique({ where: { id: task.id } }) : null;
  out.push({ route: 'POST /tasks/:id/done (marked, back to Today)', url: '/tasks/:id/done', status: res.status, ok: res.status === 303 && res.headers.get('location') === '/today' && done?.doneAt !== null });
  const timeline = await app.request('/applications/timeline', { headers: ORIGIN });
  const timelineHtml = timeline.status === 200 ? await timeline.text() : '';
  out.push({ route: 'GET /applications/timeline (the moves, newest first)', url: '/applications/timeline', status: timeline.status, ok: timelineHtml.includes('Platform Engineer') });
  return out;
}

/**
 * ADR 1055 stage 2: ticked rows → one action. Two boards of its own (one on,
 * one a pasted page), so nothing else the smoke checks is moved: "off" turns
 * the board off and refuses the pasted page; "on" puts the board back; the
 * page draws the bulk form and each row's Details drawer, and never a bulk delete.
 */
async function bulkChecks(): Promise<Check[]> {
  const out: Check[] = [];
  const board = await prisma.company.create({ data: { name: 'Bulk Board Co', atsType: 'GREENHOUSE', atsToken: 'bulk-board-smoke', active: true, watched: true } });
  const page = await prisma.company.create({ data: { name: 'Bulk Pasted Co', atsType: 'BROWSER_PAGE', atsToken: 'https://bulk.example/careers', active: false, watched: true } });
  const back = '/companies?view=watched';
  const post = (fields: Record<string, string>, ids: number[]) => {
    const body = new URLSearchParams(fields);
    for (const id of ids) body.append('ids', String(id));
    return app.request('/companies/bulk', { method: 'POST', headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
  };
  const active = async () => (await prisma.company.findUniqueOrThrow({ where: { id: board.id }, select: { active: true } })).active;

  let res = await post({ do: 'off', back }, [board.id, page.id]);
  out.push({
    route: 'POST /companies/bulk off (the board off, the pasted page refused)',
    url: '/companies/bulk',
    status: res.status,
    ok: res.status === 303 && res.headers.get('location') === back && !(await active()) && /Changed: 1\. Already so: 0\. Not possible for this action: 1\./.test(flashOf(res)),
  });
  res = await post({ do: 'interval', checkEvery: 'week', back }, [board.id]);
  const paced = await prisma.company.findUniqueOrThrow({ where: { id: board.id }, select: { checkEvery: true } });
  out.push({ route: 'POST /companies/bulk interval (how often, for a watched row)', url: '/companies/bulk', status: res.status, ok: res.status === 303 && paced.checkEvery === 'week' });
  res = await post({ do: 'delete', back }, [board.id]);
  out.push({
    route: 'POST /companies/bulk delete (refused: there is no bulk delete)',
    url: '/companies/bulk',
    status: res.status,
    ok: res.status === 303 && (await prisma.company.count({ where: { id: board.id } })) === 1,
  });
  res = await post({ do: 'on', back }, []);
  out.push({ route: 'POST /companies/bulk with nothing ticked (refused, nothing changed)', url: '/companies/bulk', status: res.status, ok: res.status === 303 && !(await active()) });
  res = await post({ do: 'on', back }, [board.id]);
  out.push({ route: 'POST /companies/bulk on', url: '/companies/bulk', status: res.status, ok: res.status === 303 && (await active()) });

  const list = await app.request('/companies?view=watched', { headers: ORIGIN });
  const html = list.status === 200 ? await list.text() : '';
  out.push({
    route: 'GET /companies?view=watched (the bulk form, a tick a row, the Details drawer)',
    url: '/companies?view=watched',
    status: list.status,
    ok:
      html.includes('action="/companies/bulk"') &&
      html.includes(`value="${board.id}" form="bulk-watched"`) &&
      html.includes('Latest checks') &&
      html.includes('/targets/new?company=Bulk%20Board%20Co') &&
      !/action="\/companies\/bulk"[^>]*>[\s\S]*?value="delete"/.test(html),
  });
  out.push({
    route: 'GET /companies?view=watched (a drawer shows the trend)',
    url: '/companies?view=watched',
    status: list.status,
    ok: html.includes('Trend'),
  });

  // Stage 3: "since your last visit". A GET writes nothing; "Mark as seen" stamps the moment the page was drawn.
  const seenBefore = await getMonitorSeenAt();
  const overview = await app.request('/companies', { headers: ORIGIN });
  const overviewHtml = overview.status === 200 ? await overview.text() : '';
  const drawn = overviewHtml.match(/action="\/companies\/seen"[\s\S]*?name="at" value="([^"]+)"/)?.[1] ?? '';
  out.push({
    route: 'GET /companies (the since card, and no stamp written by a GET)',
    url: '/companies',
    status: overview.status,
    ok: overviewHtml.includes('action="/companies/seen"') && drawn !== '' && (await getMonitorSeenAt())?.getTime() === seenBefore?.getTime(),
  });
  const seen = await app.request('/companies/seen', {
    method: 'POST',
    headers: { ...ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ at: drawn }).toString(),
  });
  const stamped = await getMonitorSeenAt();
  out.push({
    route: 'POST /companies/seen (stamps the moment the page was drawn)',
    url: '/companies/seen',
    status: seen.status,
    ok: seen.status === 303 && stamped !== null && stamped.toISOString() === drawn,
  });
  const after = await app.request('/companies', { headers: ORIGIN });
  out.push({
    route: 'GET /companies after Mark as seen (counts since the visit)',
    url: '/companies',
    status: after.status,
    ok: after.status === 200 && (await after.text()).includes('Since your last visit'),
  });

  // Stage 3b: employers, derived. The watched board is its own employer and covered; a pursued target with no source is worth adding.
  const aim = await prisma.targetCompany.create({ data: { employerKey: employerKey('Smoke Uncovered Aim')!, name: 'Smoke Uncovered Aim', interest: 'very_interested' } });
  const employers = await app.request('/companies?view=employers', { headers: ORIGIN });
  const employersHtml = employers.status === 200 ? await employers.text() : '';
  out.push({
    route: 'GET /companies?view=employers (its own board covers an employer; a target without one is a gap)',
    url: '/companies?view=employers',
    status: employers.status,
    ok:
      /Bulk Board Co[\s\S]*?Covered/.test(employersHtml) &&
      /Smoke Uncovered Aim[\s\S]*?No source of its own/.test(employersHtml) &&
      employersHtml.includes('href="/companies/add"'),
  });
  const worth = await app.request('/companies', { headers: ORIGIN });
  out.push({
    route: 'GET /companies (Worth adding names the uncovered target)',
    url: '/companies',
    status: worth.status,
    ok: worth.status === 200 && /Worth adding[\s\S]*?Smoke Uncovered Aim/.test(await worth.text()),
  });
  const byEmployer = await app.request(`/jobs?employer=${encodeURIComponent(employerKey('Bulk Board Co')!)}`, { headers: ORIGIN });
  out.push({
    route: 'GET /jobs?employer= (one employer, a removable chip)',
    url: '/jobs?employer=…',
    status: byEmployer.status,
    ok: byEmployer.status === 200 && (await byEmployer.text()).includes('name="employer"'),
  });
  await prisma.targetCompany.delete({ where: { id: aim.id } });
  await prisma.company.deleteMany({ where: { id: { in: [board.id, page.id] } } });
  return out;
}

/**
 * #548: what a browser that asks for gzip gets — a page and a stylesheet
 * compressed, a font left as it is (woff2 is compressed already), and a
 * client that does not ask gets the plain bytes.
 */
async function compressionChecks(): Promise<Check[]> {
  const gzip = { headers: { ...ORIGIN, 'accept-encoding': 'gzip' } };
  const checks: { route: string; url: string; init: RequestInit; expect: (res: Response) => Promise<boolean> }[] = [
    {
      route: 'GET /companies asking for gzip (compressed, and whole)',
      url: '/companies',
      init: gzip,
      expect: async (res) =>
        res.headers.get('content-encoding') === 'gzip' && res.body !== null && (await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text()).includes('</html>'),
    },
    {
      route: 'GET /static/tailwind.css asking for gzip (compressed)',
      url: '/static/tailwind.css',
      init: gzip,
      expect: async (res) => res.headers.get('content-encoding') === 'gzip',
    },
    {
      route: 'GET a bundled font asking for gzip (left as it is)',
      url: '/static/fonts/inter-latin.woff2',
      init: gzip,
      expect: async (res) => !res.headers.has('content-encoding'),
    },
    {
      route: 'GET /companies not asking for gzip (plain)',
      url: '/companies',
      init: { headers: ORIGIN },
      expect: async (res) => !res.headers.has('content-encoding') && (await res.text()).includes('</html>'),
    },
  ];
  const out: Check[] = [];
  for (const c of checks) {
    const res = await app.request(c.url, c.init);
    out.push({ route: c.route, url: c.url, status: res.status, ok: res.status === 200 && (await c.expect(res)) });
  }
  return out;
}

/**
 * #413: an engine whose last calls all failed says so on AI usage and on its
 * card, whatever the probe finds installed. Calls that found no server are
 * written for the engine this run asks first; both pages are then read.
 *
 * A whole read window of them, on purpose. The `local-start` job runs the
 * launcher's worker against the same database while this smoke reads it, and a
 * CLI engine whose binary is missing — CI sets `CLAUDE_CODE_BIN` to a name
 * that does not exist — records its attempts as `error`, not `unreachable`
 * (ai-provider.ts). A handful of rows here let those concurrent worker rows
 * outnumber ours and flip `engineTroubles`' kind off `unreachable`, so the
 * unreachable advice stopped rendering and both reads failed. `RECENT_WINDOW`
 * of them are the entire window `loadRecentAttempts` keeps per engine, so the
 * worker's older rows fall outside it and the unreachable trouble is what the
 * pages show. Isolating the fixture, never weakening the assertion.
 */
async function engineTroubleChecks(): Promise<Check[]> {
  for (let i = 0; i < RECENT_WINDOW; i++) {
    await recordAiCall({ at: new Date(), durationMs: 1, feature: 'classifier', viaFallback: false, engine: 'claude_code', model: '', outcome: 'unreachable', billing: 'plan', spend: null });
  }
  const usage = await app.request('/ai', { headers: ORIGIN });
  const tab = await app.request('/settings?tab=ai', { headers: ORIGIN });
  const usageHtml = usage.status === 200 ? await usage.text() : '';
  const tabHtml = tab.status === 200 ? await tab.text() : '';
  return [
    { route: 'GET /ai with an engine whose last calls all failed (said first, no all-clear)', url: '/ai', status: usage.status, ok: usageHtml.includes('found no server answering') && !usageHtml.includes('Nothing was billed') },
    { route: 'GET /settings?tab=ai with that engine (its card says calls failing)', url: '/settings?tab=ai', status: tab.status, ok: tabHtml.includes('calls failing') && tabHtml.includes('found no server answering') },
  ];
}

/** An engine's whole window of recent attempts, as `ai-ledger.ts:loadRecentAttempts` reads it. */
const RECENT_WINDOW = 20;

/**
 * The ledger's two updates on a real database (#463, #483): scoring calls
 * written before their posting had a row are named on the fixture job, and
 * replies the caller could not read turn `unparsed` — a window of them, so
 * the engine's trouble on AI usage is that, whatever the run before wrote.
 */
async function ledgerUpdateCheck(jobId: number): Promise<Check> {
  const ids: number[] = [];
  for (let i = 0; i < RECENT_WINDOW; i++) {
    const id = await recordAiCall({ at: new Date(), durationMs: 1, feature: 'classifier', viaFallback: false, engine: 'claude_code', model: '', outcome: 'ok', billing: 'plan', spend: null });
    if (id !== null) ids.push(id);
  }
  await attributeCalls(ids, jobId);
  for (const id of ids) await markUnparsed(id);
  const rows = await prisma.aiCall.findMany({ where: { id: { in: ids } }, select: { jobId: true, outcome: true } });
  const usage = await app.request('/ai', { headers: ORIGIN });
  const html = usage.status === 200 ? await usage.text() : '';
  return {
    route: 'GET /ai after scoring replies named on their posting and marked unparsed (try another model)',
    url: '/ai',
    status: usage.status,
    ok:
      rows.length === RECENT_WINDOW &&
      rows.every((r) => r.jobId === jobId && r.outcome === 'unparsed') &&
      html.includes('Renaski could not read') &&
      html.includes(`${RECENT_WINDOW} answered, but could not be read`),
  };
}

/**
 * #483: the run page states this install's own time for a step once ten
 * calls answered on the engine and model that will take it. The run is
 * claimed and never started, so it waits on its first step while the page
 * is read.
 */
async function recordedBandCheck(): Promise<Check> {
  const runtime = await getAiRuntime();
  const engine = runtime.chainFor('resume-read')[0];
  for (let i = 0; engine && i < TIMED_FROM; i++) {
    await recordAiCall({ at: new Date(), durationMs: 12_000, feature: 'resume-scan', viaFallback: false, engine, model: runtime.modelFor(engine, 'resume'), outcome: 'ok', billing: 'plan', spend: null });
  }
  const { run } = claimRun('smoke:recorded-band', { steps: ['scan'], jobTitle: 'Smoke band', resumeName: 'Smoke band' });
  const res = await app.request(`/target/runs/${run.id}`, { headers: ORIGIN });
  const html = res.status === 200 ? await res.text() : '';
  return {
    route: 'GET /target/runs/:id with ten answered scans on record (their own time, not the generic words)',
    url: '/target/runs/:id',
    status: res.status,
    ok: html.includes('about 12.0s on') && html.includes('going by your last 10 calls'),
  };
}

/**
 * #387: Cancel takes a pack out while it waits in the queue. The row is put
 * back afterwards, queued, as the checks after this one found it.
 */
async function packCancelCheck(jobId: number): Promise<Check> {
  const url = `/jobs/${jobId}/pack/cancel`;
  const res = await app.request(url, form({}));
  // Under `npm start` the worker may have taken the pack first: then it is no longer queued, which is all Cancel promises.
  const left = await prisma.applicationPack.findUnique({ where: { jobId }, select: { status: true } });
  if (!left) await prisma.applicationPack.create({ data: { jobId, trigger: 'manual' } });
  return { route: 'POST /jobs/:id/pack/cancel (a pack in the queue is taken out)', url, status: res.status, ok: res.status === 303 && left?.status !== 'queued' };
}

/**
 * #382: "Prepare again" pressed on a pack the tick queued. The new preparing
 * is the person's: it takes no slot of the day's limit, and once it has
 * finished no message is owed for it. The pack is left queued, as it was.
 */
async function packAgainCheck(jobId: number): Promise<Check> {
  const url = `/jobs/${jobId}/pack`;
  const yesterday = new Date(Date.now() - DAY_MS);
  // As the worker leaves a pack it queued on its own: finished, and carried by a message.
  await prisma.applicationPack.update({ where: { jobId }, data: { trigger: 'auto', status: 'stopped', queuedAt: yesterday, finishedAt: yesterday, notifiedAt: yesterday } });
  const res = await app.request(url, form({}));
  // Only the trigger is asked: under `npm start` the worker may have taken the pack already.
  const again = await prisma.applicationPack.findUnique({ where: { jobId }, select: { trigger: true } });
  const counted = await autoPacksToday(new Date());
  await prisma.applicationPack.update({ where: { jobId }, data: { status: 'stopped' } });
  const owed = (await listUnnotifiedPacks()).length;
  await prisma.applicationPack.update({ where: { jobId }, data: { status: 'queued' } });
  return {
    route: "POST /jobs/:id/pack on a pack the tick queued (the person's now: no slot of today's limit, no message)",
    url,
    status: res.status,
    ok: res.status === 303 && again?.trigger === 'manual' && counted === 0 && owed === 0,
  };
}

/**
 * ADR 0062: a file of rows through its preview and its import, with fetching
 * paused so no engine is asked. While a fetch holds the lock the first press
 * stores nothing and keeps the rows; the second stores them unscored under an
 * inactive IMPORT source; the same file again adds nothing; deleting the
 * source takes its jobs.
 */
async function importChecks(): Promise<Check[]> {
  const out: Check[] = [];
  const check = (route: string, url: string, res: Response, ok: boolean): void => {
    out.push({ route, url, status: res.status, ok });
  };
  const wasFetching = (await getSettings()).fetchingEnabled;
  await setFetchingEnabled(false);
  // A migrated database with nothing seeded has no search, and an import with none running stores nothing.
  if ((await listActiveProfiles()).length === 0) {
    await prisma.profile.create({ data: { ...blankProfileInput(), name: 'Smoke search', active: true } });
  }
  const upload = (): Promise<Response> => {
    const body = new FormData();
    body.set('sourceName', 'Smoke export');
    body.set('file', new File([IMPORT_CSV], 'smoke.csv', { type: 'text/csv' }));
    return Promise.resolve(app.request('/jobs/import', { method: 'POST', headers: ORIGIN, body }));
  };
  const imported = (): Promise<number> => prisma.job.count({ where: { company: { atsType: 'IMPORT' } } });
  const pressImport = async (preview: string): Promise<{ res: Response; run: ReturnType<typeof getRun> }> => {
    const res = await app.request(preview, form(IMPORT_MAPPING));
    return { res, run: await settled(() => getRun((res.headers.get('location') ?? '').split('/').pop() ?? '')) };
  };

  const first = await upload();
  const preview = first.headers.get('location') ?? '';
  check('POST /jobs/import (a .csv upload)', '/jobs/import', first, first.status === 303 && /^\/jobs\/import\/[0-9a-f-]{36}$/.test(preview));
  const page = await app.request(preview, { headers: ORIGIN });
  const html = page.status === 200 ? await page.text() : '';
  check(
    'GET /jobs/import/:token (the mapping, three rows, the counts; no column about a person)',
    preview,
    page,
    html.includes('Which column is which') && html.includes('3 of them jobs') && !html.includes('Recruiter email') && !html.includes('someone@rows.example'),
  );
  // A hand-made POST naming the column the page never offers: refused, and nothing is written.
  const crafted = await app.request(preview, form({ ...IMPORT_MAPPING, employer: 'Recruiter email' }));
  check(
    'POST /jobs/import/:token mapping a column about a person (refused)',
    preview,
    crafted,
    crafted.status === 303 && crafted.headers.get('location') === preview && (await prisma.company.count({ where: { atsType: 'IMPORT' } })) === 0,
  );
  // Import pressed with a select changed since the preview: back to the preview with the new columns kept,
  // and nothing written — the rows are stored only as three of them were shown (#404).
  const unseen = await app.request(preview, form({ ...IMPORT_MAPPING, description: 'Where' }));
  const redrawn = unseen.status === 303 ? await (await app.request(preview, { headers: ORIGIN })).text() : '';
  const descriptionSelect = /<select[^>]*name="description"[\s\S]*?<\/select>/.exec(redrawn)?.[0] ?? '';
  check(
    'POST /jobs/import/:token with a column changed since the preview (shown first, nothing written)',
    preview,
    unseen,
    unseen.status === 303 &&
      unseen.headers.get('location') === preview &&
      (unseen.headers.get('set-cookie') ?? '').includes('flash=') &&
      /<option[^>]*value="Where"[^>]*selected/.test(descriptionSelect) &&
      (await prisma.company.count({ where: { atsType: 'IMPORT' } })) === 0,
  );
  const mapped = await app.request(`${preview}/mapping`, form(IMPORT_MAPPING));
  check('POST /jobs/import/:token/mapping', `${preview}/mapping`, mapped, mapped.status === 303 && mapped.headers.get('location') === preview);
  const foreign = await app.request(preview, {
    method: 'POST',
    headers: { origin: 'http://evil.example', host: 'localhost', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(IMPORT_MAPPING).toString(),
  });
  check('POST /jobs/import/:token from another origin (refused)', preview, foreign, foreign.status === 403);

  const held = await tryFetchLock();
  if (!held) throw new Error('route smoke: the fetch lock is already taken');
  try {
    const { res, run } = await pressImport(preview);
    check(
      'POST /jobs/import/:token while a fetch holds the lock (nothing stored, the rows kept)',
      preview,
      res,
      res.status === 303 && run?.stage === 'done' && run.flashKind === 'warn' && run.resultUrl === preview && (await imported()) === 0,
    );
  } finally {
    await held.release();
  }

  const { res: stored, run } = await pressImport(preview);
  const source = await prisma.company.findFirst({ where: { atsType: 'IMPORT' }, include: { jobs: { select: { fitScore: true, employer: true } } } });
  check(
    'POST /jobs/import/:token while paused (stored unscored under an inactive source)',
    preview,
    stored,
    stored.status === 303 &&
      run?.stage === 'done' &&
      run.resultUrl === '/jobs' &&
      source?.active === false &&
      source.sourceConfig !== null &&
      source.jobs.length === 3 &&
      source.jobs.every((j) => j.fitScore === null && j.employer !== null),
  );

  // The same file again holds nothing new: its preview offers no Import, and the form posted anyway is refused
  // for that reason before anything is written (#364) — back to the preview, with the sentence.
  const again = await upload();
  const againPreview = again.headers.get('location') ?? '';
  const second = await pressImport(againPreview);
  check(
    'POST /jobs/import/:token with the same file again (refused: nothing new, no run, nothing written)',
    '/jobs/import',
    second.res,
    second.res.status === 303 && second.res.headers.get('location') === againPreview && (second.res.headers.get('set-cookie') ?? '').includes('flash=') && (await imported()) === 3,
  );
  const list = await app.request('/jobs/import', { headers: ORIGIN });
  check('GET /jobs/import with a source imported', '/jobs/import', list, list.status === 200 && (await list.text()).includes('Smoke export'));
  const removed = await app.request(`/jobs/import/sources/${source?.id ?? 0}/delete`, form({}));
  check('POST /jobs/import/sources/:id/delete (the source and its jobs)', '/jobs/import/sources/:id/delete', removed, removed.status === 303 && (await imported()) === 0);

  await setFetchingEnabled(wasFetching);
  return out;
}

/**
 * ADR 0062: a folder a tool writes into, from Check to the ledger. The folder
 * is this run's own, under the one root route-smoke-env.ts names; fetching is
 * paused, so no engine is asked. Check stores nothing; Add stores the row
 * switched off; the first check reads the file and stores its rows; the
 * second reads nothing; a path outside the root is refused.
 */
async function folderChecks(): Promise<Check[]> {
  const out: Check[] = [];
  const check = (route: string, url: string, res: Response, ok: boolean): void => {
    out.push({ route, url, status: res.status, ok });
  };
  const inbox = SMOKE_INBOX;
  const file = path.join(inbox, 'run-1.json');
  await fs.writeFile(
    file,
    JSON.stringify([
      { id: 'f1', title: 'Backend Developer', company: 'Smoke Folder Co', url: 'https://rows.example/f/1', location: 'Remote' },
      { id: 'f2', title: 'Mobile Developer', company: 'Smoke Folder Co', url: 'https://rows.example/f/2', location: 'Lisbon' },
    ]),
  );
  // Written a minute ago, as far as the look can tell: a file changed this second waits.
  const settledAt = new Date(Date.now() - 60_000);
  await fs.utimes(file, settledAt, settledAt);
  const wasFetching = (await getSettings()).fetchingEnabled;
  await setFetchingEnabled(false);
  const mapping = { title: 'title', employer: 'company', url: 'url', location: 'location', id: 'id' };
  const stored = (): Promise<number> => prisma.job.count({ where: { company: { atsType: 'FOLDER' } } });
  const checkNow = async (id: number): Promise<Response> => {
    const res = await app.request(`/companies/${id}/check-now`, form({}));
    await settled(() => getFetchRun((res.headers.get('location') ?? '').split('/').pop() ?? ''));
    return res;
  };

  try {
    const outside = await app.request('/companies/folder/check', form({ path: path.dirname(inbox) }));
    check('POST /companies/folder/check outside the named root (refused)', '/companies/folder/check', outside, outside.status === 303 && outside.headers.get('location') === '/companies/add#folder');
    const preview = await app.request('/companies/folder/check', form({ path: inbox, name: 'Smoke folder' }));
    const html = preview.status === 200 ? await preview.text() : '';
    check(
      'POST /companies/folder/check (what is in it, the mapping, the next check)',
      '/companies/folder/check',
      preview,
      html.includes('1 file of rows') && html.includes('Which column is which') && html.includes('2 rows of the files it reads are jobs') && (await prisma.company.count({ where: { atsType: 'FOLDER' } })) === 0,
    );
    const added = await app.request('/companies/folder', form({ path: inbox, name: 'Smoke folder', include: '', ...mapping }));
    const folder = await prisma.company.findFirst({ where: { atsType: 'FOLDER' } });
    check('POST /companies/folder (added, switched off)', '/companies/folder', added, added.status === 303 && folder?.active === false && folder.sourceConfig !== null);
    if (!folder) return out;
    // #405: the folder's own card carries the switch, and says when its last check failed.
    await prisma.company.update({ where: { id: folder.id }, data: { lastFetchStatus: 'slug_gone', consecutiveFailures: 2 } });
    const offPage = await app.request('/companies?view=sources', { headers: ORIGIN });
    const card = /<section[^>]*id="folders"[\s\S]*?<\/section>/.exec(offPage.status === 200 ? await offPage.text() : '')?.[0] ?? '';
    check(
      'GET /companies with a folder that is off and failing (its card: the switch, the failure)',
      '/companies',
      offPage,
      card.includes(`/companies/${folder.id}/toggle-active`) && card.includes('Folder not found') && card.includes('2 ticks in a row') && card.includes(`/companies/${folder.id}/files#moved`),
    );
    await prisma.company.update({ where: { id: folder.id }, data: { lastFetchStatus: null, consecutiveFailures: 0 } });

    const off = await app.request(`/companies/${folder.id}/check-now`, form({}));
    check('POST /companies/:id/check-now on a folder that is off (refused)', `/companies/${folder.id}/check-now`, off, off.status === 303 && off.headers.get('location') === '/companies');
    await app.request(`/companies/${folder.id}/toggle-active`, form({}));
    const first = await checkNow(folder.id);
    const ledger = await prisma.sourceFile.findMany({ where: { companyId: folder.id } });
    check(
      'POST /companies/:id/check-now on a folder (the file read once, its rows stored unscored)',
      `/companies/${folder.id}/check-now`,
      first,
      first.status === 303 && (await stored()) === 2 && ledger.length === 1 && ledger[0]?.status === 'done' && ledger[0].jobCount === 2 && ledger[0].sha256 !== null,
    );
    const second = await checkNow(folder.id);
    const after = await prisma.company.findUnique({ where: { id: folder.id }, select: { lastFetchStatus: true } });
    check('POST /companies/:id/check-now again (nothing read, nothing new)', `/companies/${folder.id}/check-now`, second, second.status === 303 && (await stored()) === 2 && after?.lastFetchStatus === 'empty');
    out.push(...(await movedFolderChecks(folder.id, inbox, checkNow, stored)));
    const files = await app.request(`/companies/${folder.id}/files`, { headers: ORIGIN });
    check('GET /companies/:id/files (the per-file list)', `/companies/${folder.id}/files`, files, files.status === 200 && (await files.text()).includes('2 rows read as jobs'));
    const list = await app.request('/companies?view=sources', { headers: ORIGIN });
    check('GET /companies?view=sources with a folder among the sources', '/companies?view=sources', list, list.status === 200 && (await list.text()).includes('1 file · 0 new at the last check'));
    // #396: "Read every file again" puts the read file back to waiting; the next check reads it from its first row and stores nothing twice.
    const reread = await app.request(`/companies/${folder.id}/files/reread`, form({}));
    const waiting = await prisma.sourceFile.findFirst({ where: { companyId: folder.id } });
    check(
      'POST /companies/:id/files/reread (the read file waits again, nothing in the folder touched)',
      `/companies/${folder.id}/files/reread`,
      reread,
      reread.status === 303 && reread.headers.get('location') === `/companies/${folder.id}/files` && waiting?.status === 'waiting' && waiting.sha256 === null && waiting.rowsRead === 0,
    );
    const third = await checkNow(folder.id);
    const again = await prisma.sourceFile.findFirst({ where: { companyId: folder.id } });
    check('POST /companies/:id/check-now after it (read again, its rows already stored)', `/companies/${folder.id}/check-now`, third, third.status === 303 && (await stored()) === 2 && again?.status === 'done' && again.rowsRead === 2);
    const removed = await app.request(`/companies/${folder.id}/delete`, form({}));
    check('POST /companies/:id/delete on a folder (its jobs and its ledger go, its files stay)', `/companies/${folder.id}/delete`, removed, removed.status === 303 && (await stored()) === 0 && (await prisma.sourceFile.count()) === 0 && (await fs.readdir(inbox)).length === 1);
    out.push(...(await savedPostingChecks(path.join(inbox, 'saved'), checkNow, stored)));
  } finally {
    await setFetchingEnabled(wasFetching);
    await fs.rm(inbox, { recursive: true, force: true });
  }
  return out;
}

/**
 * #478: "The folder moved". A path outside the root is refused; a folder of
 * its own inside it is taken, the source keeping its jobs; the check there
 * marks the file it does not list gone; moved back, the file is seen again
 * and not read twice.
 */
async function movedFolderChecks(id: number, inbox: string, checkNow: (id: number) => Promise<Response>, stored: () => Promise<number>): Promise<Check[]> {
  const out: Check[] = [];
  const check = (route: string, res: Response, ok: boolean): void => {
    out.push({ route, url: `/companies/${id}/folder/move`, status: res.status, ok });
  };
  const elsewhere = path.join(inbox, 'elsewhere');
  await fs.mkdir(elsewhere);
  // A source keeps the folder's real path: the temp directory is a link on some systems.
  const token = async (): Promise<string | undefined> => (await prisma.company.findUnique({ where: { id }, select: { atsToken: true } }))?.atsToken;
  try {
    const refused = await app.request(`/companies/${id}/folder/move`, form({ path: path.dirname(inbox) }));
    check('POST /companies/:id/folder/move outside the named root (refused)', refused, refused.status === 303 && (await token()) === (await fs.realpath(inbox)));
    const moved = await app.request(`/companies/${id}/folder/move`, form({ path: elsewhere }));
    check('POST /companies/:id/folder/move (the source reads the new folder, its jobs stay)', moved, moved.status === 303 && (await token()) === (await fs.realpath(elsewhere)) && (await stored()) === 2);
    await checkNow(id);
    const gone = await prisma.sourceFile.findFirst({ where: { companyId: id } });
    const page = await app.request(`/companies/${id}/files`, { headers: ORIGIN });
    check('GET /companies/:id/files after the move (the file the folder no longer holds is gone, kept with its jobs)', page, page.status === 200 && gone?.goneAt !== null && (await page.text()).includes('The last check did not find it'));
    const back = await app.request(`/companies/${id}/folder/move`, form({ path: inbox }));
    await checkNow(id);
    const found = await prisma.sourceFile.findFirst({ where: { companyId: id } });
    check('POST /companies/:id/folder/move back (the file is seen again, not read twice)', back, back.status === 303 && found?.goneAt === null && found.status === 'done' && (await stored()) === 2);
  } finally {
    await fs.rm(elsewhere, { recursive: true, force: true });
  }
  return out;
}

/**
 * Every page once more, in the pseudo-language (ADR 0061): what went through
 * the catalog or the format module comes back in brackets, so the words left
 * outside them are English still written into the code. Since every page was
 * translated the count is a gate, not a meter (#356): one run on any page
 * fails the smoke, as a page that fails in a language other than English
 * does. Data the
 * fixtures put in (a company's name, a posting) counts until its markup says
 * `translate="no"`; that is the same work.
 */
async function pseudoPass(urls: string[]): Promise<{ rows: { route: string; url: string; status: number; ok: boolean }[]; report: string }> {
  const before = await prisma.appSettings.findUnique({ where: { id: SETTINGS_ID }, select: { locale: true } });
  await setLocale(PSEUDO_LOCALE);
  const rows: { route: string; url: string; status: number; ok: boolean }[] = [];
  const perPage: { url: string; runs: string[] }[] = [];
  try {
    for (const url of urls) {
      const res = await app.request(url, { headers: ORIGIN });
      if (res.status >= 500) rows.push({ route: `GET ${url} in the pseudo-language`, url, status: res.status, ok: false });
      if (res.status !== 200 || !(res.headers.get('content-type') ?? '').includes('text/html')) continue;
      const runs = hardcodedText(await res.text())
        .map((run) => run.replace(NOT_INTERFACE, '').trim())
        .filter((run) => /[A-Za-z]{2,}/.test(run));
      perPage.push({ url, runs });
      // The gate (#356): a page holds no English outside the catalog. A word that is data says so in its markup
      // (`translate="no"`, or `lang="en"` for a model's words) and is not counted.
      if (runs.length > 0) {
        const shown = runs.slice(0, PSEUDO_SHOWN).map((run) => JSON.stringify(run.slice(0, PSEUDO_RUN_CHARS))).join(', ');
        rows.push({ route: `GET ${url} in the pseudo-language: ${runs.length} run(s) of English outside the catalog — ${shown}`, url, status: res.status, ok: false });
      }
    }
  } finally {
    await prisma.appSettings.update({ where: { id: SETTINGS_ID }, data: { locale: before?.locale ?? null } });
  }
  const all = perPage.flatMap((p) => p.runs);
  const distinct = new Set(all);
  const listAt = process.argv.indexOf('--pseudo-list');
  const listFile = listAt >= 0 ? process.argv[listAt + 1] : undefined;
  if (listFile) writeFileSync(listFile, perPage.map((p) => `## ${p.url} (${p.runs.length})\n${p.runs.join('\n')}`).join('\n\n') + '\n');
  const top = [...perPage].sort((a, b) => b.runs.length - a.runs.length).slice(0, PSEUDO_TOP);
  const report = [
    `\npseudo-language pass: ${perPage.length} pages, ${all.length} runs of English outside the catalog (${distinct.size} distinct)`,
    ...top.map((p) => `  ${String(p.runs.length).padStart(5)}  ${p.url}`),
    listFile ? `  every run: ${listFile}` : '  (--pseudo-list <file> writes every run)',
  ].join('\n');
  rows.push({ route: `the pseudo-language pass (${perPage.length} pages drawn)`, url: '', status: 200, ok: perPage.length > 0 });
  return { rows, report };
}

const SAVED_BODY = 'Own the PHP billing services, their APIs and their queues, with two other engineers, remotely across the EU. '.repeat(3);

/**
 * ADR 0062, saved postings, with fetching paused so no engine is asked: a
 * page that states its title and company is stored unscored as a job of the
 * folder, a text file that would need a model to read them waits, and the
 * job page names the file it came from.
 */
async function savedPostingChecks(dir: string, checkNow: (id: number) => Promise<Response>, stored: () => Promise<number>): Promise<Check[]> {
  const out: Check[] = [];
  const check = (route: string, url: string, res: Response, ok: boolean): void => {
    out.push({ route, url, status: res.status, ok });
  };
  await fs.mkdir(dir, { recursive: true });
  const block = { '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Senior PHP Developer', hiringOrganization: { name: 'Smoke Saved Co' }, description: SAVED_BODY };
  await fs.writeFile(path.join(dir, 'page.html'), `<html><head><link rel="canonical" href="https://saved.example/jobs/1"><script type="application/ld+json">${JSON.stringify(block)}</script></head><body><main>${SAVED_BODY}</main></body></html>`);
  await fs.writeFile(path.join(dir, 'note.txt'), `Backend Engineer\n\n${SAVED_BODY}`);
  const settledAt = new Date(Date.now() - 60_000);
  for (const name of ['page.html', 'note.txt']) await fs.utimes(path.join(dir, name), settledAt, settledAt);

  const preview = await app.request('/companies/folder/check', form({ path: dir, name: 'Smoke saved' }));
  const html = preview.status === 200 ? await preview.text() : '';
  check('POST /companies/folder/check on saved postings (read as postings, the newest without AI)', '/companies/folder/check', preview, html.includes('2 saved postings') && html.includes('Senior PHP Developer') && html.includes('https://saved.example/jobs/1'));
  const added = await app.request('/companies/folder', form({ path: dir, name: 'Smoke saved', include: '', holds: 'postings', alerts: 'off' }));
  const folder = await prisma.company.findFirst({ where: { atsType: 'FOLDER', name: 'Smoke saved' } });
  check('POST /companies/folder (saved postings added, no mapping)', '/companies/folder', added, added.status === 303 && folder?.active === false);
  if (!folder) return out;
  await app.request(`/companies/${folder.id}/toggle-active`, form({}));
  const looked = await checkNow(folder.id);
  const job = await prisma.job.findFirst({ where: { companyId: folder.id } });
  const note = await prisma.sourceFile.findFirst({ where: { companyId: folder.id, relPath: 'note.txt' } });
  check(
    'POST /companies/:id/check-now on saved postings while paused (the page stored unscored, the text waits for a model)',
    `/companies/${folder.id}/check-now`,
    looked,
    (await stored()) === 1 && job?.sourceFile === 'page.html' && job.fitScore === null && job.employer === 'Smoke Saved Co' && job.url === 'https://saved.example/jobs/1' && note?.status === 'waiting',
  );
  if (job) {
    const page = await app.request(`/jobs/${job.id}`, { headers: ORIGIN });
    check('GET /jobs/:id for a saved posting (names its folder and file)', `/jobs/${job.id}`, page, page.status === 200 && (await page.text()).includes('page.html'));
  }
  const removed = await app.request(`/companies/${folder.id}/delete`, form({}));
  check('POST /companies/:id/delete on saved postings (its job goes, its files stay)', `/companies/${folder.id}/delete`, removed, removed.status === 303 && (await stored()) === 0 && (await fs.readdir(dir)).length === 2);
  return out;
}

/** A run once it has finished, or null if it never does within the wait. */
async function settled<T extends { stage: string } | null>(read: () => T, waitMs = 10_000): Promise<T | null> {
  const until = Date.now() + waitMs;
  for (;;) {
    const run = read();
    if (run && (run.stage === 'done' || run.stage === 'error')) return run;
    if (Date.now() > until) return null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
