import fs from 'node:fs';
import path from 'node:path';
import { AtsType, CronRunStatus, JobStatus, Prisma, type PrismaClient } from '../generated/prisma/client';
import { fileStore, useSecretStore } from '../secrets/store';
import {
  STUDIO_SYNTHETIC_MARKER,
  TUTORIAL_STUDIO_PORT,
  TutorialStudioIsolationError,
  verifyStudioIsolation,
  writeStudioMarker,
} from './isolation';

const STUDIO_SETTINGS_ID = 1;

function loadStores() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const aiRuntime = require('../ai-runtime') as typeof import('../ai-runtime');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const careerStore = require('../career/store') as typeof import('../career/store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const claimsStore = require('../claims/store') as typeof import('../claims/store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const interviewsStore = require('../interviews/store') as typeof import('../interviews/store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const manualJob = require('../jobs/manual-job') as typeof import('../jobs/manual-job');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const profiles = require('../profiles') as typeof import('../profiles');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const resumeStore = require('../resume/store') as typeof import('../resume/store');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const settings = require('../settings') as typeof import('../settings');
  return {
    ...aiRuntime,
    ...careerStore,
    ...claimsStore,
    ...interviewsStore,
    ...manualJob,
    ...profiles,
    ...resumeStore,
    ...settings,
  };
}

export const STUDIO_SCENARIO_IDS = [
  'new_user',
  'partially_onboarded',
  'active_user',
  'feature_career_master',
  'feature_tailor_resume',
  'feature_interview_practice',
] as const;

export type StudioScenarioId = (typeof STUDIO_SCENARIO_IDS)[number];

export function isStudioScenarioId(value: unknown): value is StudioScenarioId {
  return typeof value === 'string' && (STUDIO_SCENARIO_IDS as readonly string[]).includes(value);
}

export const SYNTHETIC_STUDIO_API_KEY = 'sk-ant-studio-synthetic-demo-0000'; // secret-scan: allow

export const SYNTHETIC_CAREER_RESUME_TEXT = `## ALEX RIVERA
# Career Master
Document field | Value
Version | 1.0
Primary use | Source material for resumes

## SECTION 4
## Detailed Role Records
## Nimbus Ledger | Staff Backend Engineer
2022-2026 - Remote, United States
Scope Led payment ledger and PostgreSQL platform architecture in TypeScript, Node.js, and AWS
Outcomes and proof Reduced p99 payment checkout latency by 42% across 18M daily transactions
Verified | Latest resume; metrics confirmed
## Lantern Cloud | Senior Software Engineer
2019-2022 - New York, United States
Scope Built multi-tenant event delivery and provisioning infrastructure in TypeScript, Go, and Redis
Outcomes and proof Improved webhook delivery throughput by 3.2x across 1,200 enterprise accounts
Verified | Latest resume; metrics confirmed

## SECTION 5
## Achievement Evidence Bank
## A01 | Reduced p99 payment checkout latency by 42% across 18M daily transactions
Company Nimbus Ledger
Result Cut p99 checkout latency by 42% by redesigning PostgreSQL connection pooling in TypeScript and Node.js
Verified | Evidence strength: High
## A02 | Architected multi-region PostgreSQL settlement ledger processing $1.4B annual volume
Company Nimbus Ledger
Result Processed $1.4B annual volume with 99.99% availability on AWS ECS
Verified | Evidence strength: High
## A03 | Cut CI/CD build and integration test execution time by 58% across 24 engineering services
Company Nimbus Ledger
Result Reduced build time by 58% by introducing isolated container test runners
User-confirmed | Direct engineering metric
## A04 | Improved webhook delivery throughput by 3.2x and reduced dead-letter retries by 35%
Company Lantern Cloud
Result Increased throughput by 3.2x using Redis streams and idempotent consumers across 1,200 enterprise accounts
User-confirmed | Direct engineering metric
## A05 | Target FY27 latency goal of sub-25ms global settlement
Company Nimbus Ledger
Result Target KPI for next-year multi-region replication roadmap
Target | Annual OKR target, not yet achieved
`;

interface SyntheticJobSpec {
  company: string;
  title: string;
  location: string;
  fit: number;
  status: JobStatus;
  salary?: [number, number, string];
  tech: string[];
  agoDays: number;
  summary: string;
  description: string;
}

const SYNTHETIC_JOBS: readonly SyntheticJobSpec[] = [
  {
    company: 'Acme Cloud',
    title: 'Staff Backend Engineer — Distributed Storage',
    location: 'Remote (United States)',
    fit: 92,
    status: JobStatus.ALERTED,
    salary: [185000, 215000, 'USD'],
    tech: ['typescript', 'nodejs', 'postgres', 'aws'],
    agoDays: 0.2,
    summary:
      'Strong match: Staff-level TypeScript and Node.js services over PostgreSQL on AWS with distributed ledger and high-throughput API ownership.',
    description: `${STUDIO_SYNTHETIC_MARKER} Acme Cloud builds multi-region cloud storage and settlement APIs.\n\nRole: Staff Backend Engineer owning TypeScript, Node.js, PostgreSQL, and AWS ECS services.`,
  },
  {
    company: 'Northwind Payments',
    title: 'Senior Platform Engineer (TypeScript / PostgreSQL)',
    location: 'New York, NY (Hybrid)',
    fit: 88,
    status: JobStatus.SAVED,
    salary: [175000, 198000, 'USD'],
    tech: ['typescript', 'nodejs', 'postgres', 'docker'],
    agoDays: 0.6,
    summary:
      'High overlap on TypeScript, Node.js, PostgreSQL, and payment settlement reliability; hybrid in New York matches search preferences.',
    description: `${STUDIO_SYNTHETIC_MARKER} Northwind Payments processes B2B invoices and real-time merchant payouts.\n\nRequirements: 6+ years with TypeScript, Node.js, PostgreSQL query tuning, Docker, and AWS.`,
  },
  {
    company: 'Helios Security',
    title: 'Distributed Systems Engineer — Identity Platform',
    location: 'Remote (United States)',
    fit: 84,
    status: JobStatus.APPLIED,
    salary: [170000, 195000, 'USD'],
    tech: ['typescript', 'nodejs', 'postgres', 'redis'],
    agoDays: 1.4,
    summary:
      'Matches distributed backend architecture in TypeScript, Node.js, PostgreSQL, and Redis; remote US role above salary floor.',
    description: `${STUDIO_SYNTHETIC_MARKER} Helios Security provides zero-trust identity and audit telemetry for cloud teams.\n\nStack: TypeScript, Node.js, PostgreSQL, Redis, Kubernetes.`,
  },
  {
    company: 'Orbital Data',
    title: 'Senior TypeScript Backend Engineer',
    location: 'Remote (United States)',
    fit: 79,
    status: JobStatus.NEW,
    salary: [165000, 185000, 'USD'],
    tech: ['typescript', 'nodejs', 'graphql', 'postgres'],
    agoDays: 1.8,
    summary:
      'Good fit on TypeScript, Node.js, GraphQL, and PostgreSQL; fully remote in the US.',
    description: `${STUDIO_SYNTHETIC_MARKER} Orbital Data indexes geospatial telemetry for climate and insurance analytics.\n\nStack: TypeScript, Node.js, PostgreSQL, GraphQL, AWS.`,
  },
  {
    company: 'Vanguard Telemetry',
    title: 'Senior Backend Engineer, Ingestion Pipeline',
    location: 'Remote (United States)',
    fit: 68,
    status: JobStatus.NEW,
    salary: [155000, 172000, 'USD'],
    tech: ['nodejs', 'postgres'],
    agoDays: 2.1,
    summary: 'Partial match: Node.js and PostgreSQL overlap, but sits slightly below target fit threshold.',
    description: `${STUDIO_SYNTHETIC_MARKER} Vanguard Telemetry builds metrics pipelines for SaaS teams.`,
  },
  {
    company: 'Bluefin Analytics',
    title: 'Software Engineer II (Node.js)',
    location: 'Remote (United States)',
    fit: 61,
    status: JobStatus.DISMISSED,
    salary: [130000, 145000, 'USD'],
    tech: ['nodejs', 'typescript'],
    agoDays: 2.5,
    summary: 'Stack matches, but Engineer II level and compensation sit below senior threshold.',
    description: `${STUDIO_SYNTHETIC_MARKER} Bluefin Analytics builds e-commerce reporting dashboards.`,
  },
];

/**
 * Verifies that the database connected to `prisma` is an isolated Tutorial Studio
 * database and holds zero non-synthetic production jobs. Fails closed if violated.
 */
export async function assertDatabaseIsStudioSafe(
  prisma: PrismaClient,
  studioDataDir: string,
  webPort = TUTORIAL_STUDIO_PORT,
): Promise<void> {
  verifyStudioIsolation({
    studioDataDir,
    webPort,
    webHost: '127.0.0.1',
    secretStoreKind: 'file',
  });

  const foreignJobs = await prisma.job.count({
    where: {
      NOT: {
        description: { contains: STUDIO_SYNTHETIC_MARKER },
      },
    },
  });

  if (foreignJobs > 0) {
    throw new TutorialStudioIsolationError(
      `refusing to reset database: found ${foreignJobs} job row(s) without ${STUDIO_SYNTHETIC_MARKER}`,
    );
  }
}

async function clearStudioTables(prisma: PrismaClient, studioDataDir: string): Promise<void> {
  const { forgetAiProbe } = loadStores();
  const secretFile = path.join(path.resolve(studioDataDir), 'secrets.json');
  useSecretStore(fileStore(secretFile));
  fs.rmSync(secretFile, { force: true });
  forgetAiProbe();

  await prisma.task.deleteMany();
  await prisma.interviewPrep.deleteMany();
  await prisma.interviewRehearsal.deleteMany();
  await prisma.interviewRound.deleteMany();
  await prisma.starStory.deleteMany();
  await prisma.offer.deleteMany();
  await prisma.contact.deleteMany();
  await prisma.resumeMatch.deleteMany();
  await prisma.coverLetter.deleteMany();
  await prisma.resumeReview.deleteMany();
  await prisma.candidateFact.deleteMany();
  await prisma.claimVersion.deleteMany();
  await prisma.claim.deleteMany();
  await prisma.careerItem.deleteMany();
  await prisma.careerSource.deleteMany();
  await prisma.jobScore.deleteMany();
  await prisma.jobStageEvent.deleteMany();
  await prisma.job.deleteMany();
  await prisma.company.deleteMany({ where: { atsType: AtsType.MANUAL } });
  await prisma.company.updateMany({ data: { active: false } });
  await prisma.cronRun.deleteMany();
  await prisma.aiCall.deleteMany();
  await prisma.profile.deleteMany();
  await prisma.resume.deleteMany();

  await prisma.appSettings.upsert({
    where: { id: STUDIO_SETTINGS_ID },
    update: {
      activeProfileId: null,
      setupCompletedAt: null,
      fetchingEnabled: false,
      telegramEnabled: false,
      schedule: Prisma.DbNull,
      welcomeSkipped: [],
      aiEngine: Prisma.DbNull,
      openAiBaseUrl: null,
      localAiUrl: null,
    },
    create: { id: STUDIO_SETTINGS_ID },
  });
}

async function seedBlankStarterProfile(): Promise<number> {
  const { blankProfileInput, createProfile, setActiveProfile } = loadStores();
  const profile = await createProfile({
    ...blankProfileInput(),
    name: 'My profile',
    stackExclude: ['junior', 'intern', 'internship', 'entry-level', 'entry level', 'apprentice'],
    workplace: ['REMOTE'],
    minFitScore: 70,
  });
  await setActiveProfile(profile.id);
  return profile.id;
}

/**
 * Seeds the deterministic test-search and match-scoring results used by the
 * Getting Started onboarding progression (Steps 5–7) without external network
 * or live AI calls.
 */
export async function seedOnboardingSearchAndMatches(
  prisma: PrismaClient,
  options: { scoreMatches?: boolean } = {},
): Promise<{ jobIds: number[]; matchCount: number }> {
  const { createManualJob, listProfiles } = loadStores();
  const scoreMatches = options.scoreMatches ?? true;
  const profiles = await listProfiles();
  const activeProfile = profiles.find((p) => p.active) ?? profiles[0];
  if (!activeProfile) {
    throw new Error('Tutorial Studio: cannot seed jobs without an active profile');
  }

  const aggregators: [AtsType, string, string, string][] = [
    [AtsType.REMOTEOK, 'remoteok', 'RemoteOK', 'https://remoteok.example.com'],
    [AtsType.REMOTIVE, 'remotive', 'Remotive', 'https://remotive.example.com'],
    [AtsType.JOBICY, 'jobicy', 'Jobicy', 'https://jobicy.example.com'],
    [AtsType.HIMALAYAS, 'himalayas', 'Himalayas', 'https://himalayas.example.com'],
  ];
  for (const [atsType, atsToken, name, careerUrl] of aggregators) {
    await prisma.company.upsert({
      where: { atsType_atsToken: { atsType, atsToken } },
      update: { active: true, name, careerUrl },
      create: { atsType, atsToken, name, careerUrl, active: true },
    });
  }

  const now = Date.now();
  const DAY = 86_400_000;
  const jobIds: number[] = [];
  let matchCount = 0;

  for (const spec of SYNTHETIC_JOBS) {
    const slug = spec.company.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const created = await createManualJob(
      {
        companyName: spec.company,
        title: spec.title,
        url: `https://jobs.example.com/${slug}/${jobIds.length + 1}`,
        location: spec.location,
        description: spec.description,
      },
      { classify: false },
    );
    const fetchedAt = new Date(now - spec.agoDays * DAY);
    const fitScore = scoreMatches ? spec.fit : null;
    if (scoreMatches && spec.fit >= activeProfile.minFitScore && spec.status !== JobStatus.DISMISSED) {
      matchCount++;
    }
    await prisma.job.update({
      where: { id: created.job.id },
      data: {
        fitScore,
        techMatch: scoreMatches ? spec.tech : [],
        redFlags: [],
        summary: scoreMatches ? spec.summary : null,
        status: scoreMatches ? spec.status : JobStatus.NEW,
        alertedAt: scoreMatches && spec.status === JobStatus.ALERTED ? fetchedAt : null,
        appliedAt: scoreMatches && spec.status === JobStatus.APPLIED ? fetchedAt : null,
        pipelineStage: scoreMatches && spec.status === JobStatus.APPLIED ? 'applied' : null,
        salaryMin: spec.salary?.[0] ?? null,
        salaryMax: spec.salary?.[1] ?? null,
        salaryCurrency: spec.salary?.[2] ?? null,
        salaryPeriod: spec.salary ? 'year' : null,
        countries: ['US'],
        workplace: spec.location.includes('Hybrid') ? 'HYBRID' : 'REMOTE',
        postedAt: new Date(now - (spec.agoDays + 0.3) * DAY),
        fetchedAt,
      },
    });
    if (scoreMatches) {
      await prisma.jobScore.create({
        data: {
          jobId: created.job.id,
          profileId: activeProfile.id,
          fitScore: spec.fit,
          locationMatch: true,
          techMatch: spec.tech,
          redFlags: [],
          summary: spec.summary,
          scoredAt: fetchedAt,
        },
      });
    }
    jobIds.push(created.job.id);
  }

  await prisma.cronRun.create({
    data: {
      name: 'fetch-now',
      status: CronRunStatus.OK,
      startedAt: new Date(now - 120_000),
      finishedAt: new Date(now - 116_800),
      stats: {
        fetched: 48,
        sources: 4,
        sourcesFailed: 0,
        persisted: SYNTHETIC_JOBS.length,
        durationMs: 3200,
      },
    },
  });

  return { jobIds, matchCount };
}

/**
 * Resets the isolated Tutorial Studio database and secret store to a deterministic
 * synthetic scenario (`new_user`, `partially_onboarded`, `active_user`, or feature-specific).
 */
export async function resetStudioScenario(
  prisma: PrismaClient,
  studioDataDir: string,
  scenario: StudioScenarioId,
  webPort = TUTORIAL_STUDIO_PORT,
): Promise<{ scenario: StudioScenarioId; profileId: number; jobIds: number[] }> {
  const {
    blankProfileInput,
    confirmItem,
    createClaim,
    createResume,
    createRound,
    createSource,
    deleteProfile,
    forgetAiProbe,
    listItems,
    listProfiles,
    saveStory,
    setAiEngineConfig,
    setAiKey,
    setDiscoveryEnabled,
    setFetchingEnabled,
    setHnParserEnabled,
    setSchedule,
    setSetupCompleted,
    updateProfile,
  } = loadStores();

  writeStudioMarker(studioDataDir, webPort);
  await assertDatabaseIsStudioSafe(prisma, studioDataDir, webPort);
  await clearStudioTables(prisma, studioDataDir);

  await setDiscoveryEnabled(false);
  await setHnParserEnabled(false);

  const starterProfileId = await seedBlankStarterProfile();

  if (scenario === 'new_user') {
    return { scenario, profileId: starterProfileId, jobIds: [] };
  }

  await setAiKey('anthropic_api', SYNTHETIC_STUDIO_API_KEY);
  await setAiEngineConfig({ order: ['anthropic_api'], models: {}, tasks: {} });
  forgetAiProbe();

  await updateProfile(starterProfileId, {
    ...blankProfileInput(),
    name: 'Senior Backend & Platform Engineer',
    stackRequired: ['TypeScript', 'Node.js', 'PostgreSQL', 'AWS'],
    roleTypes: ['Backend Engineer', 'Platform Engineer'],
    stackNiceToHave: ['Docker', 'Kubernetes', 'Redis', 'GraphQL'],
    stackExclude: ['junior', 'intern'],
    seniority: ['senior', 'staff'],
    residence: 'US',
    relocation: 'no',
    countries: ['US'],
    workplace: ['REMOTE', 'HYBRID'],
    minSalaryAmount: 165000,
    minSalaryCurrency: 'USD',
    minSalaryPeriod: 'year',
    minSalaryUsd: 165000,
    minFitScore: 70,
    dealBreakers: ['unpaid take-home', '24/7 on-call'],
  });

  if (scenario === 'feature_career_master') {
    // Career Master scenario starts with a genuinely empty Career Master and Verified Claims
    // (0 career sources, 0 career items, 0 claims) so all experience and proof are added via real UI actions.
    // Seed baseline resume in /resumes to satisfy guide prerequisites and step 5 baseline audit.
    const resume = await createResume({
      name: 'Alex Rivera — Senior Backend Engineer',
      sourceFilename: 'Alex-Rivera-Resume.md',
      mimeType: 'text/markdown',
      original: Buffer.from(SYNTHETIC_CAREER_RESUME_TEXT, 'utf8'),
      text: SYNTHETIC_CAREER_RESUME_TEXT,
    });
    await prisma.resume.update({
      where: { id: resume.id },
      data: {
        scannedAt: new Date(),
        title: 'Senior Backend & Platform Engineer',
        seniority: 'senior',
        primarySkills: ['TypeScript', 'Node.js', 'PostgreSQL', 'AWS'],
        skills: ['TypeScript', 'Node.js', 'PostgreSQL', 'AWS', 'Docker', 'Kubernetes', 'Redis', 'GraphQL'],
        roleTypes: ['Backend Engineer', 'Platform Engineer'],
      },
    });

    const { jobIds } = await seedOnboardingSearchAndMatches(prisma, { scoreMatches: true });

    await setSchedule({
      timezone: 'America/New_York',
      fetch: { every: 'hour', from: 8, to: 20, days: [1, 2, 3, 4, 5] },
      alerts: { mode: 'digest', from: 9, to: 19, days: [1, 2, 3, 4, 5], digestAt: [9] },
    });
    await setFetchingEnabled(true);
    await setSetupCompleted('en');

    for (const p of await listProfiles()) {
      if (p.id !== starterProfileId) await deleteProfile(p.id);
    }

    return { scenario, profileId: starterProfileId, jobIds };
  }

  const { source } = await createSource(SYNTHETIC_CAREER_RESUME_TEXT, 'Alex-Rivera-Resume.md');
  const items = await listItems(source.id);
  for (const item of items.slice(0, 3)) {
    await confirmItem(item.id, item.version);
  }

  if (scenario === 'partially_onboarded') {
    const { jobIds } = await seedOnboardingSearchAndMatches(prisma, { scoreMatches: false });
    return { scenario, profileId: starterProfileId, jobIds };
  }

  const resume = await createResume({
    name: 'Alex Rivera — Senior Backend Engineer',
    sourceFilename: 'Alex-Rivera-Resume.md',
    mimeType: 'text/markdown',
    original: Buffer.from(SYNTHETIC_CAREER_RESUME_TEXT, 'utf8'),
    text: SYNTHETIC_CAREER_RESUME_TEXT,
  });
  await prisma.resume.update({
    where: { id: resume.id },
    data: {
      scannedAt: new Date(),
      title: 'Senior Backend & Platform Engineer',
      seniority: 'senior',
      primarySkills: ['TypeScript', 'Node.js', 'PostgreSQL', 'AWS'],
      skills: ['TypeScript', 'Node.js', 'PostgreSQL', 'AWS', 'Docker', 'Kubernetes', 'Redis', 'GraphQL'],
      roleTypes: ['Backend Engineer', 'Platform Engineer'],
    },
  });

  const { jobIds } = await seedOnboardingSearchAndMatches(prisma, { scoreMatches: true });

  await setSchedule({
    timezone: 'America/New_York',
    fetch: { every: 'hour', from: 8, to: 20, days: [1, 2, 3, 4, 5] },
    alerts: { mode: 'digest', from: 9, to: 19, days: [1, 2, 3, 4, 5], digestAt: [9] },
  });
  await setFetchingEnabled(true);
  await setSetupCompleted('en');

  await createClaim(
    {
      type: 'achievement',
      canonicalText:
        'Reduced p99 payment checkout latency by 42% across 18M daily transactions by redesigning PostgreSQL connection pooling in TypeScript.',
      employer: 'Nimbus Ledger',
      role: 'Staff Backend Engineer',
      project: 'Checkout Settlement Engine',
      startDate: '2022-01',
      endDate: '2026-03',
      metrics: [{ value: 42, unit: '%', text: '42% p99 latency reduction' }],
      skills: ['TypeScript', 'Node.js', 'PostgreSQL'],
      evidence: [{ kind: 'document', source: 'Nimbus Ledger Q3 architecture review', quote: `${STUDIO_SYNTHETIC_MARKER} Verified benchmark telemetry` }],
      approvedVariants: [],
      sensitivity: 'normal',
      externalUseAllowed: true,
    },
    'user',
  );

  if (scenario === 'feature_interview_practice' || scenario === 'active_user') {
    await saveStory(null, {
      title: 'Payment Checkout p99 Latency Redesign',
      competencies: ['system_design', 'ownership'],
      situation: 'Checkout p99 latency spiked above 900ms during peak European and US merchant settlement windows.',
      task: 'Redesign the PostgreSQL transaction and connection pooling layer without downtime across 18M daily transactions.',
      action: 'Replaced ad-hoc poolers with bounded transaction-scoped queues in TypeScript and eliminated lock-heavy queries.',
      result: 'Cut p99 latency by 42% and maintained 99.99% availability across $1.4B in annual settlement volume.',
      claimIds: [],
    });
    if (jobIds[0]) {
      await createRound(
        jobIds[0],
        {
          name: 'System Architecture Deep Dive',
          kind: 'technical',
          scheduledAt: new Date(Date.now() + 2 * 86_400_000),
          interviewers: 'Jordan Vance (Principal Engineer, Acme Cloud)',
          prep: null,
          questionsAsked: null,
          feedback: `${STUDIO_SYNTHETIC_MARKER} Focus on multi-region PostgreSQL replication and backpressure.`,
          followUps: null,
          outcome: 'pending',
        },
        { task: true, zone: 'America/New_York' },
      );
    }
  }

  for (const p of await listProfiles()) {
    if (p.id !== starterProfileId) await deleteProfile(p.id);
  }

  return { scenario, profileId: starterProfileId, jobIds };
}
