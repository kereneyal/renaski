import type { IconName } from '../icons';

/*
 * The Help Center 2.0 content. Pure data + lookups, no I/O — unit-tested in
 * guides.test.ts. Guide prose is English and rendered as data (`lang="en"
 * translate="no" dir="ltr"`), like the model's own output: it is not
 * translated, so it stays out of the message catalogs. Only the Help shell is
 * catalog-keyed.
 *
 * Each guide maps to a real screen; media are 1080p real-UI tutorial assets
 * under `src/web/public/help/` served at `/static/help/`.
 */

export type GuideCategory = 'start' | 'jobs' | 'resume' | 'interviews' | 'manage';

export type GuideKind = 'quick-tip' | 'feature-tutorial' | 'complete-workflow';

export interface GuideStep {
  /** Short action title for the step. */
  title: string;
  /** Primary instruction, in plain English. */
  text: string;
  /** Deeper operational explanation of what happens in the UI and why. */
  detail: string;
  /** Breadcrumb path in the real UI so users can locate the control immediately. */
  uiPath: string;
  /** An in-app link the step points at (a real route), with its own label. */
  href?: string;
  hrefLabel?: string;
  /** Optional inline step screenshot under /static/help/. */
  image?: string;
  imageCaption?: string;
  /** Callout highlight region label. */
  highlight?: string;
}

export interface GuideExample {
  title: string;
  scenario: string;
  input: string;
  outcome: string;
}

export interface GuideTroubleshooting {
  mistake: string;
  fix: string;
}

export interface GuideVideoChapter {
  time: string;
  seconds: number;
  label: string;
}

export interface GuideVideo {
  src: string;
  poster: string;
  captions: string;
  durationSeconds: number;
  chapters: GuideVideoChapter[];
}

export interface Guide {
  id: string;
  category: GuideCategory;
  kind: GuideKind;
  durationMinutes: number;
  icon: IconName;
  title: string;
  /** One line shown in the list and at the head of the guide. */
  summary: string;
  /** The screen this guide is about: the "Open the screen" button, and the contextual-help target. */
  screen?: string;
  /** Clear learning objectives shown at the top of the guide. */
  objectives: string[];
  /** Prerequisites before starting the walkthrough. */
  prerequisites: string[];
  /** A 1080p tutorial clip under /static/help, with poster image, WebVTT captions, and chapters. */
  video?: GuideVideo;
  /** A primary still shown inside the guide (under /static/help). */
  image?: string;
  steps: GuideStep[];
  example: GuideExample;
  expectedResults: string[];
  troubleshooting: GuideTroubleshooting[];
  tips: string[];
  relatedIds: string[];
}

export const GUIDE_CATEGORIES: readonly GuideCategory[] = [
  'start',
  'jobs',
  'resume',
  'interviews',
  'manage',
];

export const GUIDES: readonly Guide[] = [
  {
    id: 'getting-started',
    category: 'start',
    kind: 'feature-tutorial',
    durationMinutes: 5,
    icon: 'circle-check',
    title: 'Getting started with Renaski',
    summary: 'Walk through the complete 8-step first-run onboarding wizard from an empty account to scored matches and your live Today workspace.',
    screen: '/welcome',
    video: {
      src: '/static/help/plan-day.webm',
      poster: '/static/help/getting-started.png',
      captions: '/static/help/plan-day.vtt',
      durationSeconds: 300,
      chapters: [
        { time: '0:00', seconds: 0, label: '1. Empty account & Step 1: Connect an AI engine' },
        { time: '0:50', seconds: 50, label: '2. Step 2: Define your target role, stack & seniority' },
        { time: '1:40', seconds: 100, label: '3. Step 3: Set residence, remote rules & salary floor' },
        { time: '2:30', seconds: 150, label: '4. Step 4: Import & confirm proven achievements' },
        { time: '3:20', seconds: 200, label: '5. Steps 5–7: Run test search & score top matches' },
        { time: '4:10', seconds: 250, label: '6. Step 8: Save routine, start watch & land on Today' },
      ],
    },
    image: '/static/help/getting-started.png',
    objectives: [
      'Complete the 8-step first-run onboarding wizard (/welcome) from a brand-new install without leaving your local workspace.',
      'Configure your AI engine, target role and stack, location and salary floor, Career Master achievements, scored matches, and daily routine.',
    ],
    prerequisites: [
      'Your current resume file or markdown text with quantified achievements from recent roles.',
      '2–3 target role titles, core technical skills, and location or remote work preferences.',
    ],
    steps: [
      {
        title: 'Connect your AI engine on Step 1 of /welcome',
        text: 'Open Renaski on a fresh install to enter the 8-step setup wizard (/welcome) and connect a local CLI or API engine.',
        detail: 'Step 1 (Connect an AI) detects local CLIs or lets you save an API key in the isolated secret store. Once saved, Step 1 displays a green done badge and advances setup progress to 2 of 8 steps done.',
        uiPath: 'First-Run Wizard → Step 1 — Connect an AI (/welcome?step=ai)',
        href: '/welcome?step=ai',
        hrefLabel: 'Open Step 1 (AI)',
        image: '/static/help/getting-started-step-1.png',
        imageCaption: 'Step 1 verifies your connected AI engine and updates onboarding progress to 2 of 8 steps done.',
        highlight: 'Step 1 connected engine status & Continue button',
      },
      {
        title: 'Define what you do: core stack, role types, and seniority',
        text: 'In Step 2 (Tell us about you), upload a resume to draft your search profile or enter your required technologies, role types, and seniority levels.',
        detail: 'Entering TypeScript, Node.js, PostgreSQL, and AWS with Senior and Staff seniority tells Renaski which postings match your real stack and caps off-stack roles automatically.',
        uiPath: 'First-Run Wizard → Step 2 — Tell us about you (/welcome?step=profile)',
        href: '/welcome?step=profile',
        hrefLabel: 'Open Step 2 (Profile)',
        image: '/static/help/getting-started-step-2.png',
        imageCaption: 'Step 2 confirms your active search profile, required stack, and target seniority levels (3 of 8 steps done).',
        highlight: 'Step 2 completed search profile summary',
      },
      {
        title: 'Set where you live, remote rules, and minimum salary floor',
        text: 'In Step 3 (Where and on what terms), select your country of residence, relocation preference, accepted workplace arrangements, salary floor, and deal-breakers.',
        detail: 'Setting United States residence, Remote and Hybrid arrangements, a $165,000 USD annual floor, and deal-breaker phrases filters out mismatched postings before AI scoring.',
        uiPath: 'First-Run Wizard → Step 3 — Where and on what terms (/welcome?step=place)',
        href: '/welcome?step=place',
        hrefLabel: 'Open Step 3 (Location)',
        image: '/static/help/getting-started-step-3.png',
        imageCaption: 'Step 3 stores your residence, Remote/Hybrid rules, $165,000 salary floor, and deal-breaker phrases (4 of 8 steps done).',
        highlight: 'Step 3 residence, workplace pills & salary floor inputs',
      },
      {
        title: 'Import your resume into Career Master and confirm 3 achievements',
        text: 'In Step 4 (Your proven achievements), import or paste your career document and explicitly confirm at least 3 quantified achieved results.',
        detail: 'Every extracted bullet starts as a draft in Career Master. Only items you explicitly confirm with Yes, I did this—such as reducing p99 payment latency by 42%—can be cited when tailoring resumes or drafting cover letters.',
        uiPath: 'First-Run Wizard → Step 4 — Your proven achievements (/welcome?step=career)',
        href: '/welcome?step=career',
        hrefLabel: 'Open Step 4 (Career Master)',
        image: '/static/help/getting-started-step-4.png',
        imageCaption: 'Step 4 tracks your confirmed Career Master achievements (3 of 3 achievements confirmed) with Verified and User-confirmed evidence badges (5 of 8 steps done).',
        highlight: 'Step 4 Career Master confirmation list (3 of 3 confirmed)',
      },
      {
        title: 'Run your first test search and score the highest-fit matches',
        text: 'Complete Steps 5–7 by running a test search across job boards and scoring the discovered postings against your profile.',
        detail: 'Step 7 (See your first matches) ranks matching roles by fit score—such as Staff Backend Engineer at Acme Cloud (92) and Senior Platform Engineer at Northwind Payments (88)—so you can inspect evidence immediately.',
        uiPath: 'First-Run Wizard → Step 7 — See your first matches (/welcome?step=matches)',
        href: '/welcome?step=matches',
        hrefLabel: 'Open Step 7 (Matches)',
        image: '/static/help/getting-started-step-5.png',
        imageCaption: 'Step 7 displays your top-ranked matches with fit badges (92, 88, 84, 79) after scoring fetched postings (7 of 8 steps done).',
        highlight: 'Step 7 ranked match results (92, 88, 84, 79 fit)',
      },
      {
        title: 'Save your schedule, start the hourly watch, and land on Today',
        text: 'In Step 8 (Your routine), save your fetch cadence and daily recap hour, then click Start the hourly watch to open Today.',
        detail: 'Finishing the wizard activates background monitoring and redirects to Today (/), where your #1 recommended next step, waiting opportunities, and weekly momentum are ready for action.',
        uiPath: 'First-Run Wizard → Finish Setup → Today (/today)',
        href: '/today',
        hrefLabel: 'Open Today',
        image: '/static/help/getting-started-step-6.png',
        imageCaption: 'Completing Step 8 launches the hourly watch and opens Today with your single recommended next step.',
        highlight: 'Today setup-complete banner & recommended next action',
      },
    ],
    example: {
      title: 'First-time onboarding from an empty account to scored matches',
      scenario: 'Alex Rivera launches Renaski for the first time and wants remote or hybrid Senior/Staff Backend roles in the United States paying at least $165,000.',
      input: 'Saves an Anthropic API key in Step 1, configures "TypeScript, Node.js, PostgreSQL, AWS" + "Backend Engineer, Platform Engineer" in Step 2, sets US Remote/Hybrid + $165k floor in Step 3, confirms 3 quantified Nimbus Ledger achievements in Step 4, scores 6 fetched postings in Steps 5–7, and saves a daily 09:00 recap in Step 8.',
      outcome: 'All 8 onboarding steps complete, 4 high-fit matches (led by Acme Cloud at 92 fit) are ranked, the hourly watch starts, and Today highlights Acme Cloud as the single recommended next step.',
    },
    expectedResults: [
      'All 8 steps in the /welcome setup wizard are marked done and setupCompletedAt is recorded.',
      'At least 3 quantified achievements are confirmed in Career Master for evidence-backed tailoring.',
      'Today (/today) opens with the "Setup complete — the hourly watch is on. New matches land here." confirmation and one recommended next step.',
    ],
    troubleshooting: [
      {
        mistake: 'Matches show low or blank fit scores after fetching jobs.',
        fix: 'Verify that Step 2 (Tell us about you) lists your required technologies and role types, then click Score the best matches on /welcome?step=matches.',
      },
      {
        mistake: 'Step 4 (Your proven achievements) stays incomplete after pasting a career document.',
        fix: 'Imported Career Master bullets always start as drafts—click Yes, I did this on at least 3 Verified or User-confirmed rows to complete Step 4.',
      },
    ],
    tips: [
      'Start with 3–5 core technologies in Step 2 so your initial match scores have crisp signal.',
      'Only confirm achievements in Step 4 that you can defend in an interview—Renaski treats confirmed items as ground-truth evidence.',
    ],
    relatedIds: ['tour', 'set-up-search', 'career-master-claims'],
  },
  {
    id: 'tour',
    category: 'start',
    kind: 'feature-tutorial',
    durationMinutes: 3,
    icon: 'layout-dashboard',
    title: 'A tour of the five areas',
    summary: 'Today, Opportunities, My Career, Interviews and Progress — how the Career Flightpath shell is organized.',
    screen: '/today',
    video: {
      src: '/static/help/tour.webm',
      poster: '/static/help/tour.png',
      captions: '/static/help/tour.vtt',
      durationSeconds: 185,
      chapters: [
        { time: '0:00', seconds: 0, label: '1. Today: One recommended next step & active priorities' },
        { time: '0:37', seconds: 37, label: '2. Opportunities: Jobs, Board, Applications & Companies' },
        { time: '1:14', seconds: 74, label: '3. My Career: Resumes, Career Master & Verified Claims' },
        { time: '1:51', seconds: 111, label: '4. Interviews: Prep Packs, Story Bank & Interview Inbox' },
        { time: '2:28', seconds: 148, label: '5. Progress analytics & secondary Manage hub' },
      ],
    },
    image: '/static/help/tour.png',
    objectives: [
      'Navigate the five primary Career Flightpath modes (Today, Opportunities, My Career, Interviews, Progress) and secondary Manage hub.',
      'Know exactly where daily decisions, pipeline tracking, factual career evidence, interview rehearsal, and search analytics live.',
    ],
    prerequisites: [
      'Renaski open on desktop or mobile (375px+ viewport).',
    ],
    steps: [
      {
        title: 'Today (/today): Your daily command center',
        text: 'Today shows the one recommended next step and anything waiting on you.',
        detail: 'Instead of overwhelming you with KPI widgets, Today surfaces one hero recommended action, top priority opportunities, applications waiting for follow-up, upcoming interviews, and your momentum.',
        uiPath: 'Primary Nav → Today (/today)',
        href: '/today',
        hrefLabel: 'Open Today',
        image: '/static/help/plan-day.png',
        imageCaption: 'Today focuses on one primary recommended action and time-sensitive priorities.',
        highlight: 'Today hero card & waiting follow-ups section',
      },
      {
        title: 'Opportunities (/jobs, /board, /applications, /companies): Role pipeline',
        text: 'Opportunities is every job, the board, applications, target companies and contacts.',
        detail: 'Use Opportunities to review scored postings (/jobs), paste a role manually (/jobs/new), drag cards across stages on the Kanban board (/board), track submitted packages (/applications), and monitor target employers (/companies).',
        uiPath: 'Primary Nav → Opportunities (/jobs)',
        href: '/jobs',
        hrefLabel: 'Open Opportunities',
        image: '/static/help/add-job.png',
        imageCaption: 'Opportunities unifies Jobs, Board, Applications, and Target Companies.',
        highlight: 'Opportunities section tabs & scored role rows',
      },
      {
        title: 'My Career (/resumes, /career, /claims): Evidence-backed career vault',
        text: 'My Career holds your resumes, Career Master history, Verified Claims, tailoring and cover letters.',
        detail: 'Career Master (/career) and Verified Claims (/claims) sit side-by-side under My Career with a strict evidence boundary: no AI draft or external transcript is ever auto-promoted into your verified facts.',
        uiPath: 'Primary Nav → My Career (/resumes, /career, /claims)',
        href: '/resumes',
        hrefLabel: 'Open My Career',
        image: '/static/help/career-master.png',
        imageCaption: 'My Career keeps Resumes, Career Master, and Verified Claims adjacent and distinct.',
        highlight: 'My Career tabs (Resumes, Career Master, Verified Claims)',
      },
      {
        title: 'Interviews (/interviews, /interviews/stories, /interviews/speakapp): Prep & debriefs',
        text: 'Interviews tracks rounds, prep packs, STAR stories, practice sessions, and the Interview Inbox.',
        detail: 'Prepare for each round with tailored Prep Packs (/interviews), curate STAR stories (/interviews/stories), rehearse under timed conditions, and manually review call recordings in the Interview Inbox (/interviews/speakapp).',
        uiPath: 'Primary Nav → Interviews (/interviews)',
        href: '/interviews',
        hrefLabel: 'Open Interviews',
        image: '/static/help/interview-practice.png',
        imageCaption: 'Interviews brings together upcoming rounds, STAR stories, rehearsal, and interview debriefs.',
        highlight: 'Interviews navigation & Interview Inbox tab',
      },
      {
        title: 'Progress (/progress) & Manage (/manage): Analytics and system controls',
        text: 'Progress shows how your search is going; Manage keeps sources, approvals, AI usage and Settings a step away from daily work.',
        detail: 'Funnel conversion charts and search velocity live in Progress (/progress). Administrative controls—Source Hub (/sources), Approvals (/approvals), AI Usage (/ai), and Settings (/settings)—live inside Manage (/manage).',
        uiPath: 'Primary Nav → Progress (/progress) & Secondary Nav → Manage (/manage)',
        href: '/progress',
        hrefLabel: 'Open Progress',
        image: '/static/help/tour.png',
        imageCaption: 'Progress tracks search conversion health while Manage houses system and privacy controls.',
        highlight: 'Progress funnel overview & Manage link',
      },
    ],
    example: {
      title: 'Running a focused 15-minute daily search routine',
      scenario: 'A candidate opens Renaski before work to check what needs attention today.',
      input: 'Starts on /today, clicks the hero action to follow up on an application in /applications, checks 3 new matches in /jobs, and reviews tomorrow’s round prep pack in /interviews.',
      outcome: 'Completes the highest-value search actions in 15 minutes without hunting through menus or settings.',
    },
    expectedResults: [
      'Clear mental model of the 5 primary areas plus secondary Manage.',
      'Fast keyboard and touch navigation (44px targets on 375px mobile screens) across all workspaces.',
      'All existing bookmarks and deep links resolve cleanly.',
    ],
    troubleshooting: [
      {
        mistake: 'Looking for funnel charts or fetch logs on Today (/today).',
        fix: 'Search analytics and fetch funnels live in Progress (/progress) so Today remains calm and action-oriented.',
      },
      {
        mistake: 'Looking for Approvals or Source Hub in the primary 5-item navigation bar.',
        fix: 'Open Manage (/manage) in the secondary navigation area to access Approvals (/approvals), Sources (/sources), AI Usage (/ai), and Settings (/settings).',
      },
    ],
    tips: [
      'Always start your session on Today (/today) — it prioritizes time-sensitive interview prep and overdue follow-ups automatically.',
      'On mobile phones, use the Manage screen (/manage) to switch UI languages or inspect app diagnostics.',
    ],
    relatedIds: ['getting-started', 'career-master-claims', 'manage-sources-ai'],
  },
  {
    id: 'add-track-job',
    category: 'jobs',
    kind: 'feature-tutorial',
    durationMinutes: 3,
    icon: 'briefcase',
    title: 'Add a job and track it',
    summary: 'Paste a job you found, score its fit against your resume, and move it through your pipeline on the board.',
    screen: '/jobs',
    video: {
      src: '/static/help/add-job.webm',
      poster: '/static/help/add-job.png',
      captions: '/static/help/add-job.vtt',
      durationSeconds: 185,
      chapters: [
        { time: '0:00', seconds: 0, label: '1. Open + Paste a job from Opportunities' },
        { time: '0:37', seconds: 37, label: '2. Inspect saved job posting, match & letter tabs' },
        { time: '1:14', seconds: 74, label: '3. Triage freshly fetched postings under Unreviewed' },
        { time: '1:51', seconds: 111, label: '4. Move cards across stages on the Kanban Board' },
        { time: '2:28', seconds: 148, label: '5. Track packages & follow-ups in Applications' },
      ],
    },
    image: '/static/help/add-job-paste.png',
    objectives: [
      'Capture any job posting manually via "+ Paste a job" (/jobs/new) with full requirement extraction.',
      'Move opportunities cleanly from Saved through Applied, Interviewing, and Offer across /jobs, /board, and /applications.',
    ],
    prerequisites: [
      'A job posting URL or copied description text from a company career page, recruiter message, or referral.',
    ],
    steps: [
      {
        title: 'Choose "+ Paste a job" in Opportunities',
        text: 'On Jobs, choose "+ Paste a job" and paste the title, company and description.',
        detail: 'Open /jobs/new directly or click "+ Paste a job" on /jobs. Include the full responsibilities and requirements text so Renaski can extract must-have skills, seniority cues, and compensation details.',
        uiPath: 'Opportunities → Jobs → + Paste a job (/jobs/new)',
        href: '/jobs/new',
        hrefLabel: 'Paste a job',
        image: '/static/help/add-job-paste.png',
        imageCaption: 'Paste the title, company, URL, and full posting text to create and score a job immediately.',
        highlight: 'Title, Company, URL, and Posting text fields',
      },
      {
        title: 'Inspect the saved job’s posting, match, and letter tabs',
        text: 'A pasted job is saved and opens its own page with the posting, match and letter tabs.',
        detail: 'On the job detail workspace, review why the role matched your profile, which skills from your resume aligned, and any gaps or red flags detected in the posting.',
        uiPath: 'Opportunities → Job Detail → Posting / Match / Letter tabs',
        href: '/jobs',
        hrefLabel: 'Open Jobs',
        image: '/static/help/add-job.png',
        imageCaption: 'Each saved job provides dedicated tabs for requirements, resume match, and cover letter drafting.',
        highlight: 'Fit score badge & match breakdown panel',
      },
      {
        title: 'Triage freshly fetched postings under Unreviewed',
        text: 'Freshly fetched jobs that are not scored or triaged yet live under the Unreviewed tab on Jobs.',
        detail: 'Opening /jobs?view=unreviewed lets you rapidly scan newly discovered postings, promote promising ones to Saved, or dismiss irrelevant roles.',
        uiPath: 'Opportunities → Jobs → Unreviewed tab (/jobs?view=unreviewed)',
        href: '/jobs?view=unreviewed',
        hrefLabel: 'Unreviewed jobs',
        highlight: 'Unreviewed view filter & quick triage actions',
      },
      {
        title: 'Move cards across stages on the Kanban Board (/board)',
        text: 'Drag a card between columns on the board to track it from saved to applied and interviewing.',
        detail: 'Open Opportunities → Board (/board) to visualize your active pipeline by stage. Updating a card’s column reflects real-world progress you have made—Renaski never submits applications automatically.',
        uiPath: 'Opportunities → Board (/board)',
        href: '/board',
        hrefLabel: 'Open the board',
        highlight: 'Saved, Applied, Interviewing, and Offer columns',
      },
      {
        title: 'Record application details and follow-ups in Applications (/applications)',
        text: 'Open Opportunities → Applications (/applications) to track applied dates, resume versions used, and next follow-ups.',
        detail: 'Linking the exact tailored resume and cover letter you submitted ensures you have full context when the recruiter replies and surfaces timely follow-up reminders on Today (/today).',
        uiPath: 'Opportunities → Applications (/applications)',
        href: '/applications',
        hrefLabel: 'Open Applications',
        highlight: 'Active applications table & follow-up reminders',
      },
    ],
    example: {
      title: 'Saving a referral posting and tracking it to Applied',
      scenario: 'A former teammate sends a link to a Staff Platform Engineer opening at Acme Cloud.',
      input: 'Opens /jobs/new, pastes the title, company, URL, and full description, reviews the 86% fit score, tailors a resume, submits via the referral link, and moves the card to Applied on /board.',
      outcome: 'The role is tracked in /board and /applications with the exact resume snapshot and a 7-day follow-up reminder on /today.',
    },
    expectedResults: [
      'Pasted jobs are immediately parsed, scored, and accessible from /jobs and /board.',
      'Stage changes on /board synchronize with /applications, /today, and /progress.',
    ],
    troubleshooting: [
      {
        mistake: 'A pasted job shows very few extracted requirements.',
        fix: 'Make sure you pasted the complete requirements section into /jobs/new rather than just the short role summary.',
      },
      {
        mistake: 'Looking for closed or rejected roles on the main active board.',
        fix: 'Check the closed/terminal stages section in /applications or adjust the status filter on /jobs.',
      },
    ],
    tips: [
      'Paste the full job description text right when you find a role—employers frequently take down public job URLs while interviews are still underway.',
      'Record the referrer or recruiter contact on the job page so follow-up drafts have the right context.',
    ],
    relatedIds: ['fetch-and-review', 'tailor-resume', 'interview-practice'],
  },
  {
    id: 'fetch-and-review',
    category: 'jobs',
    kind: 'feature-tutorial',
    durationMinutes: 4,
    icon: 'search',
    title: 'Fetch jobs and review matches',
    summary: 'Add company career pages and job sources, pull fresh postings on demand, and evaluate scored matches.',
    screen: '/progress',
    image: '/static/help/add-job.png',
    objectives: [
      'Connect target company career boards and starter sources in /companies and /sources.',
      'Run on-demand job fetches in /progress and evaluate fit scores, match explanations, and legitimacy signals in /jobs.',
    ],
    prerequisites: [
      'Search profile configured in /settings?tab=profile.',
    ],
    steps: [
      {
        title: 'Add a company career page or source pack',
        text: 'Add a source first — paste a careers page, add a starter pack, or a folder on your computer.',
        detail: 'Open Opportunities → Companies → Add (/companies/add) or Manage → Sources (/sources). Renaski automatically detects Greenhouse, Lever, Ashby, Workday, and SmartRecruiters career boards.',
        uiPath: 'Opportunities → Companies → Add (/companies/add)',
        href: '/companies/add',
        hrefLabel: 'Add a source',
        image: '/static/help/manage-sources.png',
        imageCaption: 'Add company career pages or curated source packs to monitor new openings.',
        highlight: 'Add company / career page discovery form',
      },
      {
        title: 'Press "Fetch now" to pull jobs on demand',
        text: 'Press "Fetch now" to pull jobs right away; it works even while the hourly search is paused.',
        detail: 'On Progress (/progress) or Source Hub (/sources), trigger a manual fetch. Renaski pulls new listings, deduplicates them against existing jobs, and filters them against your profile rules.',
        uiPath: 'Primary Nav → Progress → Fetch now (/progress)',
        href: '/progress',
        hrefLabel: 'Fetch now',
        image: '/static/help/tour.png',
        imageCaption: 'Trigger an immediate fetch and inspect the ingestion funnel on Progress.',
        highlight: 'Fetch now button & run funnel metrics',
      },
      {
        title: 'Inspect the ingestion funnel to see how postings were filtered',
        text: 'Scored matches appear on Jobs; the funnel on Progress shows where the rest went.',
        detail: 'The run funnel breaks down how many postings were fetched, how many were skipped as duplicates or location/title mismatches, and how many passed into your scored list.',
        uiPath: 'Primary Nav → Progress (/progress)',
        href: '/progress',
        hrefLabel: 'Inspect funnel',
        highlight: 'Fetched → Filtered → Scored conversion bars',
      },
      {
        title: 'Filter and sort scored matches on Opportunities → Jobs',
        text: 'Open Jobs (/jobs) to sort matches by fit score, recency, or work arrangement.',
        detail: 'Focus first on roles scoring above your minimum fit threshold. Each row summarizes matched core skills, compensation clues, and location fit.',
        uiPath: 'Primary Nav → Opportunities → Jobs (/jobs)',
        href: '/jobs',
        hrefLabel: 'Open Jobs',
        image: '/static/help/add-job.png',
        imageCaption: 'Review scored matches sorted by fit score and core stack alignment.',
        highlight: 'Scored job list & filter controls',
      },
      {
        title: 'Open a job to verify fit details and shortlist to Saved',
        text: 'Open a job to see its fit score, why it matched, and whether it looks real.',
        detail: 'Inspect the matched vs. missing skill chips and ghost-job/legitimacy indicators. Save strong matches to your board so you can tailor your resume and apply deliberately.',
        uiPath: 'Opportunities → Jobs → Select Job → Match Breakdown',
        href: '/jobs',
        hrefLabel: 'Review a match',
        highlight: 'Why it matched panel & Save to board button',
      },
    ],
    example: {
      title: 'Adding 5 target engineering boards and triaging 12 new matches',
      scenario: 'Maya adds 5 Ashby and Greenhouse company career URLs and runs a manual fetch.',
      input: 'Pastes 5 career URLs in /companies/add, clicks "Fetch now" on /progress, sees 64 raw postings narrowed to 12 scored matches in /jobs, and saves the top 3.',
      outcome: '52 irrelevant or out-of-region roles are filtered out automatically, leaving 3 high-fit roles ready for tailoring.',
    },
    expectedResults: [
      'Active sources in /companies and /sources pull fresh postings without duplicates.',
      'The funnel on /progress explains exactly why postings were kept or filtered.',
      'High-fit roles are shortlisted in /jobs and /board.',
    ],
    troubleshooting: [
      {
        mistake: 'A fetch run completes with 0 new scored matches even though postings were fetched.',
        fix: 'Check the funnel on /progress—if most jobs were dropped at the title or location filter, broaden your target role synonyms or location settings in /settings?tab=profile.',
      },
      {
        mistake: 'Background fetching says "Paused" in Source Hub.',
        fix: 'You can always click "Fetch now" manually, or enable scheduled fetching in /settings?tab=profile.',
      },
    ],
    tips: [
      'Direct company ATS boards (Greenhouse, Lever, Ashby) provide cleaner descriptions and faster updates than third-party aggregators.',
      'Check /companies weekly to see which target employers just opened new roles in your function.',
    ],
    relatedIds: ['set-up-search', 'add-track-job', 'manage-sources-ai'],
  },
  {
    id: 'set-up-search',
    category: 'jobs',
    kind: 'feature-tutorial',
    durationMinutes: 4,
    icon: 'settings',
    title: 'Set up your search',
    summary: 'Tell Renaski the role titles, core stack, location rules, minimum salary, and skip words it should hunt for.',
    screen: '/settings?tab=profile',
    image: '/static/help/getting-started.png',
    objectives: [
      'Configure target roles, core skills, and title skip-words in Settings → Job search (/settings?tab=profile).',
      'Calibrate location rules, work arrangement filters, and minimum salary floors so match scores reflect your real criteria.',
    ],
    prerequisites: [
      'A clear idea of your target role titles, must-have skills, and location/compensation boundaries.',
    ],
    steps: [
      {
        title: 'Open Settings → Job search',
        text: 'Open Settings → Job search and edit your search profile.',
        detail: 'Navigate to /settings?tab=profile. Your search profile governs both how incoming postings are filtered during fetches and how fit scores (0–100) are calculated.',
        uiPath: 'Manage → Settings → Job search (/settings?tab=profile)',
        href: '/settings?tab=profile',
        hrefLabel: 'Edit search',
        image: '/static/help/getting-started.png',
        imageCaption: 'Configure your target roles, core stack, locations, and salary floor in Settings → Job search.',
        highlight: 'Job search profile tab in Settings',
      },
      {
        title: 'Set target roles and core skills',
        text: 'Set the target role and core skills — matches are capped when the core stack is missing.',
        detail: 'Enter your primary role title and close synonyms (e.g., "Staff Frontend Engineer, Principal UI Engineer") along with the 4–8 core skills that define your stack. Postings missing your core stack receive a capped score.',
        uiPath: 'Settings → Job search → Target Roles & Core Skills',
        href: '/settings?tab=profile',
        hrefLabel: 'Configure roles & stack',
        highlight: 'Target Roles & Core Skills inputs',
      },
      {
        title: 'Pick countries, regions, work arrangement, and minimum fit score',
        text: 'Pick the countries, regions and work arrangement you are open to, and a minimum fit score.',
        detail: 'Specify whether you accept Remote, Hybrid, or On-site work, list your eligible countries/cities, and set the minimum fit score threshold for your main Jobs view.',
        uiPath: 'Settings → Job search → Locations & Work Arrangement',
        href: '/settings?tab=profile',
        hrefLabel: 'Set location rules',
        highlight: 'Countries, Remote/Hybrid toggles & Min Fit Score',
      },
      {
        title: 'Set minimum salary and title words to skip',
        text: 'Optionally set a minimum salary and title words to skip, then Save & re-classify.',
        detail: 'Add negative title keywords (such as "Intern, Junior, Sales, Unpaid") to immediately exclude mismatched seniority or functions. Clicking Save & re-classify re-scores your existing jobs against the updated rules.',
        uiPath: 'Settings → Job search → Salary Floor & Skip Words',
        href: '/settings?tab=profile',
        hrefLabel: 'Save & re-classify',
        highlight: 'Minimum salary input, Skip words & Save & re-classify button',
      },
      {
        title: 'Verify re-classified scores on Opportunities → Jobs',
        text: 'Open Jobs (/jobs) to confirm your top matches align with your updated profile.',
        detail: 'Inspect the top 5–10 jobs in /jobs. If a great role is scored too low, check whether one of your Core Skills is phrased too narrowly.',
        uiPath: 'Primary Nav → Opportunities → Jobs (/jobs)',
        href: '/jobs',
        hrefLabel: 'Verify on Jobs',
        image: '/static/help/add-job.png',
        imageCaption: 'Confirm that re-classified fit scores rank your ideal roles at the top of Jobs.',
        highlight: 'Re-scored match list on Jobs',
      },
    ],
    example: {
      title: 'Filtering out junior and wrong-stack roles with Core Skills & Skip Words',
      scenario: 'Alex keeps seeing Python/Django and Junior roles when searching for Senior TypeScript/Node backend positions.',
      input: 'In /settings?tab=profile, sets Core Skills to "TypeScript, Node.js, PostgreSQL", adds skip words "Junior, Intern, Grad, PHP, Ruby", sets minimum salary, and clicks Save & re-classify.',
      outcome: 'Existing postings re-classify in seconds: wrong-stack roles drop below threshold and true Senior TypeScript roles rise to 85%+.',
    },
    expectedResults: [
      'Search profile rules are saved and applied to both new fetches and existing jobs.',
      'Postings missing your core stack or matching skip words no longer clutter your top matches.',
    ],
    troubleshooting: [
      {
        mistake: 'Every job score is capped around 50–60% after editing Core Skills.',
        fix: 'Only put true must-have skills in Core Skills (3–6 items). Put secondary or nice-to-have tools in your general skills list so missing one niche tool does not cap the score.',
      },
      {
        mistake: 'Updated settings did not change scores on already-fetched jobs.',
        fix: 'Use the "Save & re-classify" action on /settings?tab=profile so existing jobs in your database are re-evaluated.',
      },
    ],
    tips: [
      'Include common title variations (for example, both "Product Manager" and "Product Lead") so you do not miss differently titled roles.',
      'Revisit your skip words whenever you notice a recurring category of irrelevant postings.',
    ],
    relatedIds: ['getting-started', 'fetch-and-review', 'manage-sources-ai'],
  },
  {
    id: 'career-master-claims',
    category: 'resume',
    kind: 'feature-tutorial',
    durationMinutes: 5,
    icon: 'file-text',
    title: 'Career Master & Verified Claims',
    summary: 'Structure your complete work history in Career Master and curate proof-backed metrics in Verified Claims without hallucinated facts.',
    screen: '/career',
    image: '/static/help/career-master.png',
    video: {
      src: '/static/help/career-master.webm',
      poster: '/static/help/career-master.png',
      captions: '/static/help/career-master.vtt',
      durationSeconds: 300,
      chapters: [
        { time: '0:00', seconds: 0, label: '1. Open Career Master (/career) with empty career record' },
        { time: '1:00', seconds: 60, label: '2. Paste source text & confirm achieved accomplishments' },
        { time: '2:00', seconds: 120, label: '3. Navigate to Verified Claims (/claims) truth store' },
        { time: '3:00', seconds: 180, label: '4. Create proof-backed metric claim & verify in ledger' },
        { time: '4:00', seconds: 240, label: '5. Audit baseline resume & evidence boundary in /resumes' },
      ],
    },
    objectives: [
      'Understand the evidence boundary between Career Master (/career) and Verified Claims (/claims).',
      'Curate verified, quantified achievements so resume tailoring, cover letters, and STAR stories stay 100% factual.',
    ],
    prerequisites: [
      'At least one base resume uploaded in /resumes.',
    ],
    steps: [
      {
        title: 'Open My Career → Career Master (/career)',
        text: 'Open Career Master (/career) to inspect and enrich your longitudinal work history, roles, projects, and achievements.',
        detail: 'While a resume is a compressed 1–2 page slice, Career Master stores your full career record—every role, project, achievement, and evidence level (`verified`, `user_confirmed`, `target_kpi`, `strategy_proposal`, `gap`).',
        uiPath: 'Primary Nav → My Career → Career Master (/career)',
        href: '/career',
        hrefLabel: 'Open Career Master',
        image: '/static/help/career-master-step-1.png',
        imageCaption: 'Career Master organizes your roles, achievements, and projects with explicit evidence levels.',
        highlight: 'Career Master item list & evidence level badges',
      },
      {
        title: 'Import or add source material and confirm achieved results',
        text: 'Add career sources or individual items in /career and mark real accomplishments as Confirmed or Verified.',
        detail: 'Only items marked as achieved and confirmed (`verified` or `user_confirmed`) are eligible to be cited as resume facts. Aspirational targets (`target_kpi`) or gaps are never treated as past accomplishments.',
        uiPath: 'My Career → Career Master → Source Form & Item Editor',
        href: '/career',
        hrefLabel: 'Add career evidence',
        image: '/static/help/career-master-step-2.png',
        imageCaption: 'Confirm achieved results so items are marked as usable facts for resume tailoring.',
        highlight: 'Source import form & Evidence Level selector',
      },
      {
        title: 'Switch to My Career → Verified Claims (/claims)',
        text: 'Open Verified Claims (/claims) to manage your audited ledger of specific, proof-backed claims.',
        detail: 'Career Master and Verified Claims sit adjacent under My Career but are strictly separate: nothing is automatically synced or promoted without your explicit action.',
        uiPath: 'Primary Nav → My Career → Verified Claims (/claims)',
        href: '/claims',
        hrefLabel: 'Open Verified Claims',
        image: '/static/help/career-master-step-3.png',
        imageCaption: 'Verified Claims holds your audited metrics and proof-backed statements for tailoring.',
        highlight: 'Verified Claims table & Add Claim button',
      },
      {
        title: 'Import candidate claims from a resume or create a claim directly',
        text: 'Use the import control on /claims or click "+ Add claim" (/claims/new) to record quantified achievements.',
        detail: 'Review draft claims and verify the exact numbers, dates, and context. Verified claims become the primary building blocks for targeted resumes (/target) and cover letters (/letter).',
        uiPath: 'My Career → Verified Claims → Add / Verify (/claims/new)',
        href: '/claims/new',
        hrefLabel: 'Add a verified claim',
        image: '/static/help/career-master-step-4.png',
        imageCaption: 'Add verified, proof-backed metrics with concrete evidence notes in Verified Claims.',
        highlight: 'Claim editor & verification status toggle',
      },
      {
        title: 'Audit your baseline Resume & LinkedIn CSV health in /resumes',
        text: 'Open My Career → Resumes (/resumes) to inspect your Resume Health Score or run a private LinkedIn Profile CSV check.',
        detail: 'In /resumes, you can also upload a LinkedIn `Profile.csv` export for an instant, in-memory health score check—Renaski analyzes completeness in memory and never stores or persists your private CSV data.',
        uiPath: 'Primary Nav → My Career → Resumes (/resumes)',
        href: '/resumes',
        hrefLabel: 'Open Resumes',
        image: '/static/help/career-master-step-5.png',
        imageCaption: 'Inspect Resume Health Scores and run privacy-preserving LinkedIn CSV checks in Resumes.',
        highlight: 'Resume Health Score & LinkedIn Profile CSV check',
      },
    ],
    example: {
      title: 'Separating verified achievements from unverified gaps',
      scenario: 'Alex has led Kubernetes migrations in production (`verified`) and is currently learning Rust (`gap`).',
      input: 'Marks the Kubernetes migration metric ("Cut deployment rollback rate by 42% across 18 services") as `verified` in /career and /claims, while keeping Rust tagged as `gap`.',
      outcome: 'When tailoring a resume in /target, Renaski highlights the 42% Kubernetes metric prominently and flags Rust honestly as a gap rather than claiming production Rust experience.',
    },
    expectedResults: [
      'Complete work history in /career categorized by evidence level.',
      'Audited, high-trust achievements verified in /claims.',
      'Strict factual guardrail: zero unverified facts leak into tailored resumes or cover letters.',
    ],
    troubleshooting: [
      {
        mistake: 'A career item in /career is not being used during resume tailoring.',
        fix: 'Check the item’s Evidence Level and Status in /career—only confirmed, achieved items (`verified` or `user_confirmed`) are usable as resume facts.',
      },
      {
        mistake: 'Expecting Career Master edits to auto-overwrite Verified Claims.',
        fix: 'Career Master (/career) and Verified Claims (/claims) are intentionally separate so you retain explicit human control over every verified claim.',
      },
    ],
    tips: [
      'Verify your top 10–15 career metrics once in /claims—every subsequent tailoring run and interview prep pack will reuse them effortlessly.',
      'Include concrete scale indicators (requests/sec, team size, ARR impact, latency delta) in each verified claim.',
    ],
    relatedIds: ['tailor-resume', 'storytelling-star', 'getting-started'],
  },
  {
    id: 'tailor-resume',
    category: 'resume',
    kind: 'complete-workflow',
    durationMinutes: 6,
    icon: 'target',
    title: 'Tailor a resume to a job',
    summary: 'Complete workflow: upload your baseline resume, compare against a target posting, generate an evidence-backed tailored resume and cover letter, inspect diffs, and log your manual application.',
    screen: '/resumes',
    video: {
      src: '/static/help/tailor-resume.webm',
      poster: '/static/help/tailor-resume.png',
      captions: '/static/help/tailor-resume.vtt',
      durationSeconds: 366,
      chapters: [
        { time: '0:00', seconds: 0, label: '1. Upload & scan baseline resume in My Career → Resumes' },
        { time: '1:01', seconds: 61, label: '2. Compare resume against a target job posting' },
        { time: '2:02', seconds: 122, label: '3. Launch evidence-backed Tailoring Run (/target)' },
        { time: '3:03', seconds: 183, label: '4. Review line-by-line suggestions & live score' },
        { time: '4:04', seconds: 244, label: '5. Draft a grounded Cover Letter (/letter)' },
        { time: '5:05', seconds: 305, label: '6. Export DOCX/PDF & log manual application in /applications' },
      ],
    },
    image: '/static/help/tailor-resume.png',
    objectives: [
      'Execute a complete, evidence-backed tailoring workflow from baseline resume scan to final DOCX/PDF export and cover letter.',
      'Verify requirement-by-requirement coverage and line-by-line diffs while preserving Renaski’s zero-hallucination and manual-application guardrails.',
    ],
    prerequisites: [
      'A baseline resume uploaded in My Career → Resumes (/resumes) and confirmed achievements in /career or /claims.',
      'A target job saved in Opportunities (/jobs).',
    ],
    steps: [
      {
        title: 'Upload and scan your baseline resume in My Career → Resumes',
        text: 'Upload a resume on My Career → Resumes; it is scanned into skills, sections, and a baseline health score.',
        detail: 'Open /resumes and upload your primary resume file (PDF, DOCX, TXT, or Markdown). Set it as your default baseline and review the extracted skills, experience bullets, and formatting diagnostics.',
        uiPath: 'Primary Nav → My Career → Resumes (/resumes)',
        href: '/resumes',
        hrefLabel: 'Open Resumes',
        image: '/static/help/tailor-resume.png',
        imageCaption: 'Upload your baseline resume and inspect extracted skills and health diagnostics.',
        highlight: 'Default resume badge, parsed sections & health score',
      },
      {
        title: 'Compare your resume against a target job posting',
        text: 'On a job, open the Resume match tab and press Compare to score it against the posting.',
        detail: 'Open your target role in /jobs, switch to its match/tailoring view, and inspect which must-have keywords, domain concepts, and seniority signals are already covered vs. missing.',
        uiPath: 'Opportunities → Jobs → Select Job → Resume Match',
        href: '/jobs',
        hrefLabel: 'Open a job',
        image: '/static/help/add-job.png',
        imageCaption: 'Compare your baseline resume against the exact requirements of a target job.',
        highlight: 'Requirement coverage breakdown & missing keyword chips',
      },
      {
        title: 'Launch an evidence-backed Tailoring Run (/target)',
        text: 'Open the Resume Tailoring workspace (/target) to generate a targeted draft grounded in your Career Master and Verified Claims.',
        detail: 'Select your baseline resume and target job in /target. Renaski maps the employer’s requirements to your verified facts in /career and /claims, proposing sharper bullet phrasing and keyword alignment without inventing experience.',
        uiPath: 'My Career → Tailor Resume (/target)',
        href: '/target',
        hrefLabel: 'Open Tailor Resume',
        image: '/static/help/career-master.png',
        imageCaption: 'Tailoring maps job requirements strictly to your confirmed Career Master and Verified Claims.',
        highlight: 'Job & Resume selectors and Generate Targeted Resume button',
      },
      {
        title: 'Review line-by-line suggestions, apply edits, and check the live score',
        text: 'Open the targeted view to apply suggestions, add missing keywords you genuinely possess, and see the live score.',
        detail: 'Inspect each before/after bullet diff. Accept or edit changes that accurately reflect your work, reject any phrasing you dislike, and watch the requirement coverage score update in real time.',
        uiPath: 'Tailor Resume → Targeted Run Review → Diff & Score Panel',
        href: '/target',
        hrefLabel: 'Review targeted runs',
        highlight: 'Side-by-side bullet diffs & live match score',
      },
      {
        title: 'Draft a grounded Cover Letter (/letter)',
        text: 'Open the Cover Letter studio (/letter) to generate a concise letter anchored in your top verified claims for this role.',
        detail: 'In /letter, choose the same job and resume. Renaski drafts a tight, non-generic letter connecting your verified achievements to the company’s stated challenges.',
        uiPath: 'My Career → Cover Letter (/letter)',
        href: '/letter',
        hrefLabel: 'Open Cover Letter studio',
        highlight: 'Grounded cover letter editor & angle selector',
      },
      {
        title: 'Export your tailored DOCX/PDF and log your manual application',
        text: 'Save as a new version, download the tailored .docx / .pdf, submit manually on the employer’s site, and log it in /applications.',
        detail: 'Renaski never auto-applies on your behalf. After you submit your tailored resume and cover letter on the employer’s portal, move the role to Applied in /applications so the exact tailored snapshot and follow-up date are recorded.',
        uiPath: 'Opportunities → Applications (/applications)',
        href: '/applications',
        hrefLabel: 'Log in Applications',
        image: '/static/help/plan-day.png',
        imageCaption: 'Record your submitted application package so Today tracks your follow-up.',
        highlight: 'Export DOCX/PDF controls & Applications stage tracker',
      },
    ],
    example: {
      title: 'End-to-end tailoring for a Staff Distributed Systems Engineer role',
      scenario: 'Alex targets a Staff Distributed Systems role at Acme Cloud that emphasizes event-driven architecture, Go, and SLO ownership.',
      input: 'Selects default resume in /resumes, runs /target against the Acme Cloud posting, accepts 4 bullet refinements backed by Verified Claims (lifting match score from 76% to 92%), generates a 3-paragraph cover letter in /letter, downloads the DOCX, and submits on Acme’s portal.',
      outcome: 'Alex submits a tailored, 100% factual application package and records it in /applications with a follow-up scheduled for next week.',
    },
    expectedResults: [
      'A saved tailored resume version with measurably higher requirement coverage.',
      'Zero fabricated skills or unverified metrics—every claim traces back to /resumes, /career, or /claims.',
      'Exported `.docx` / `.pdf` files, a matching cover letter, and a tracked entry in /applications.',
    ],
    troubleshooting: [
      {
        mistake: 'A required skill from the job posting is still marked as missing after tailoring.',
        fix: 'Renaski will never fabricate a skill that is absent from your baseline resume, Career Master (/career), and Verified Claims (/claims). If you have that skill, add it to /career or /claims first and re-run.',
      },
      {
        mistake: 'Downloaded resume formatting looks crowded on page 1.',
        fix: 'Trim 1–2 older bullets in the targeted editor before exporting so your summary and most recent two roles have clean breathing room.',
      },
    ],
    tips: [
      'Focus 80% of your tailoring review on the Executive Summary and your most recent two roles.',
      'Save the tailored run before marking the job Applied so you can pull up that exact version when invited to interview.',
    ],
    relatedIds: ['career-master-claims', 'add-track-job', 'storytelling-star'],
  },
  {
    id: 'storytelling-star',
    category: 'interviews',
    kind: 'feature-tutorial',
    durationMinutes: 5,
    icon: 'message-square',
    title: 'STAR Story Bank & Story Packs',
    summary: 'Turn your Career Master achievements and Verified Claims into structured Situation–Task–Action–Result stories and round Story Packs.',
    screen: '/interviews/stories',
    image: '/static/help/storytelling-star.png',
    objectives: [
      'Build a reusable STAR Story Bank (/interviews/stories) grounded in your confirmed Career Master and Verified Claims.',
      'Assemble targeted Story Packs for specific interview rounds so you always have crisp, metric-backed answers ready.',
    ],
    prerequisites: [
      'Confirmed achievements in Career Master (/career) or Verified Claims (/claims).',
    ],
    steps: [
      {
        title: 'Open Interviews → Story Bank (/interviews/stories)',
        text: 'Open Interviews → Story Bank (/interviews/stories) to view and filter your structured career stories.',
        detail: 'Your Story Bank organizes behavioral and technical stories using the Situation–Task–Action–Result (STAR) framework, linked directly to the real roles and claims in your vault.',
        uiPath: 'Primary Nav → Interviews → Story Bank (/interviews/stories)',
        href: '/interviews/stories',
        hrefLabel: 'Open Story Bank',
        image: '/static/help/storytelling-star.png',
        imageCaption: 'Manage structured STAR stories grounded in your Career Master and Verified Claims.',
        highlight: 'Story Bank list, filters & Generate stories card',
      },
      {
        title: 'Generate or draft STAR stories from confirmed career evidence',
        text: 'Use "Generate stories" or create a new story manually from your confirmed Career Master items.',
        detail: 'When confirmed items exist in /career, Renaski can draft initial STAR outlines directly from your verified work history, ensuring every story starts from real projects and real numbers.',
        uiPath: 'Interviews → Story Bank → Generate / New Story (/interviews/stories)',
        href: '/interviews/stories',
        hrefLabel: 'Draft STAR stories',
        highlight: 'Generate stories button & STAR section editors',
      },
      {
        title: 'Sharpen Situation, Task, Action, and Result sections',
        text: 'Edit each story so Situation and Task set brief context while Action and Result highlight your personal impact.',
        detail: 'Ensure the Action section specifies what you personally drove ("I architected", "I aligned") and the Result section cites the exact verified metric from /claims.',
        uiPath: 'Story Bank → Edit Story → S / T / A / R fields',
        href: '/interviews/stories',
        hrefLabel: 'Refine story structure',
        highlight: 'Action ownership bullets & quantified Result field',
      },
      {
        title: 'Curate a Round Story Pack for an upcoming interview',
        text: 'Open an interview round in /interviews and open its Story Pack (/interviews/:id/stories) to rank and pin your best stories.',
        detail: 'Renaski ranks your stories against the round’s focus and role requirements so you can pin 4–6 primary and backup stories for that specific conversation.',
        uiPath: 'Interviews → Round → Story Pack (/interviews)',
        href: '/interviews',
        hrefLabel: 'Open Interviews',
        image: '/static/help/interview-practice.png',
        imageCaption: 'Rank and pin the best STAR stories for each specific interview round.',
        highlight: 'Round Story Pack ranking & evidence score',
      },
      {
        title: 'Transition from Story Pack into timed Practice',
        text: 'Click into the round’s Practice workspace (/interviews/:id/practice) to rehearse delivering your pinned stories out loud.',
        detail: 'Practicing with your pinned Story Pack ensures you can deliver each story in 90–120 seconds without rambling or omitting the outcome.',
        uiPath: 'Interviews → Round → Story Pack → Practice',
        href: '/interviews',
        hrefLabel: 'Practice stories',
        highlight: 'Practice session launcher & rubric feedback',
      },
    ],
    example: {
      title: 'Creating a 5-story pack for a Staff System Design & Leadership round',
      scenario: 'Alex has an upcoming 60-minute Hiring Manager interview at Acme Cloud.',
      input: 'Opens /interviews/stories, generates 3 new STAR drafts from confirmed Career Master items, refines the Action and Result sections, and pins 5 stories into the Acme Cloud round Story Pack.',
      outcome: 'Alex has a focused 5-story playbook covering architecture trade-offs, incident recovery, mentorship, and cross-team alignment.',
    },
    expectedResults: [
      'A structured bank of 8–12 STAR stories in /interviews/stories backed by confirmed evidence.',
      'Curated, round-specific Story Packs attached to your scheduled interviews.',
    ],
    troubleshooting: [
      {
        mistake: ' Story Bank says no confirmed career items are available to generate stories.',
        fix: 'Open My Career → Career Master (/career) and add or mark at least one role/achievement as Confirmed or Verified.',
      },
      {
        mistake: 'A story ranks low in a round’s Story Pack.',
        fix: 'Link the story to the relevant Verified Claim and ensure its skills/tags overlap with the target job’s core requirements.',
      },
    ],
    tips: [
      'Keep Situation + Task under 30 seconds when speaking out loud so the interviewer hears your Actions and Results while fully engaged.',
      'Always prepare one "what I learned / what I would change" takeaway at the end of every Result section.',
    ],
    relatedIds: ['interview-practice', 'career-master-claims', 'tailor-resume'],
  },
  {
    id: 'interview-practice',
    category: 'interviews',
    kind: 'complete-workflow',
    durationMinutes: 6,
    icon: 'calendar',
    title: 'Interview prep, practice & debriefs',
    summary: 'Complete interview workflow: log upcoming rounds, generate Prep Packs, rehearse answers with rubric feedback, and review interview recordings in a user-controlled inbox.',
    screen: '/interviews',
    video: {
      src: '/static/help/interview-practice.webm',
      poster: '/static/help/interview-practice.png',
      captions: '/static/help/interview-practice.vtt',
      durationSeconds: 365,
      chapters: [
        { time: '0:00', seconds: 0, label: '1. Log upcoming round in Interviews (/interviews)' },
        { time: '1:13', seconds: 73, label: '2. Generate & review the Round Prep Pack' },
        { time: '2:26', seconds: 146, label: '3. Rehearse in Timed Practice Session with STAR rubric' },
        { time: '3:39', seconds: 219, label: '4. Refresh & review recordings in the Interview Inbox' },
        { time: '4:52', seconds: 292, label: '5. Confirm round link, debrief & queue follow-up' },
      ],
    },
    image: '/static/help/interview-practice.png',
    objectives: [
      'Prepare systematically for every interview round using tailored Prep Packs, Story Packs, and Practice Sessions.',
      'Use the Interview Inbox (/interviews/speakapp) to manually refresh, review, and link call recordings while preserving strict privacy boundaries.',
    ],
    prerequisites: [
      'An active opportunity in /jobs or /board and at least one scheduled interview round in /interviews.',
    ],
    steps: [
      {
        title: 'Add and manage upcoming interview rounds in Interviews (/interviews)',
        text: 'Open Interviews (/interviews) to log your scheduled round, round type, date, and interviewer context.',
        detail: 'Recording each round (Recruiter Screen, Hiring Manager, Technical Deep Dive, Executive Loop) lets Today (/today) surface timely prep reminders before the call and debrief prompts afterward.',
        uiPath: 'Primary Nav → Interviews (/interviews)',
        href: '/interviews',
        hrefLabel: 'Open Interviews',
        image: '/static/help/interview-practice.png',
        imageCaption: 'Track every interview round, prep pack, rehearsal session, and outcome in Interviews.',
        highlight: 'Upcoming interview table & Add round form',
      },
      {
        title: 'Generate the round’s Interview Prep Pack',
        text: 'Open the interview round to generate and review its tailored Prep Pack.',
        detail: 'The Prep Pack analyzes the job posting, your resume match gaps, and the round format to surface likely questions, strategies for defending skill gaps honestly, and sharp questions to ask the interviewer.',
        uiPath: 'Interviews → Select Round → Prep Pack',
        href: '/interviews',
        hrefLabel: 'Review Prep Pack',
        highlight: 'Likely questions, Gap defense plan & Questions to ask',
      },
      {
        title: 'Run a Practice Session (/interviews/:id/practice) with rubric feedback',
        text: 'Open the round’s Story Pack and launch a Practice Session to rehearse answers and receive structured rubric feedback.',
        detail: 'Draft or speak your response to realistic round prompts. The practice feedback view evaluates STAR structure, evidence grounding, clarity, and conciseness so you can tighten weak spots before the live call.',
        uiPath: 'Interviews → Round → Story Pack → Practice',
        href: '/interviews/stories',
        hrefLabel: 'Open Story Bank & Practice',
        image: '/static/help/storytelling-star.png',
        imageCaption: 'Rehearse round prompts and inspect structured rubric feedback.',
        highlight: 'Practice prompt, response editor & FeedbackView rubric',
      },
      {
        title: 'Refresh and review call recordings in the Interview Inbox (/interviews/speakapp)',
        text: 'After your call, open Interviews → Interview Inbox (/interviews/speakapp) and click "Refresh now" to pull recent recordings.',
        detail: 'Renaski enforces strict local-first guardrails: /settings/speakapp is OAuth connection/disconnection only, and no recordings are ever fetched or linked automatically on page load. You explicitly click "Refresh now" or "Load earlier recordings" inside /interviews/speakapp.',
        uiPath: 'Primary Nav → Interviews → Interview Inbox (/interviews/speakapp)',
        href: '/interviews/speakapp',
        hrefLabel: 'Open the Interview Inbox',
        highlight: 'Refresh now button, recording inbox states & suggested round confirmation',
      },
      {
        title: 'Confirm the round link, review the debrief, and queue follow-up',
        text: 'Confirm which interview round a recording belongs to, inspect the structured debrief, and review any follow-up draft in Approvals.',
        detail: 'You always confirm the round link manually. Any post-interview follow-up note or action is staged safely for human review rather than sent automatically.',
        uiPath: 'Interview Inbox → Review Recording → Confirm Link & Debrief',
        href: '/interviews/speakapp',
        hrefLabel: 'Review in the Interview Inbox',
        highlight: 'Confirm round link form & post-call debrief summary',
      },
    ],
    example: {
      title: 'Full cycle from Hiring Manager prep to interview debrief',
      scenario: 'Alex has a 45-minute Hiring Manager call for Acme Cloud on Wednesday.',
      input: 'Generates the Prep Pack in /interviews, rehearses 2 stories in the Practice view, completes the call, opens /interviews/speakapp, clicks "Refresh now", confirms the link to the Acme Cloud round, and reviews the debrief.',
      outcome: 'Alex captures exact interviewer questions, sharpens one story before the panel loop, and queues a personalized thank-you note.',
    },
    expectedResults: [
      'Tailored Prep Pack and rehearsed STAR stories completed before the interview.',
      'User-controlled recording sync and explicit round linking in /interviews/speakapp.',
      'Structured post-interview debrief saved on the round.',
    ],
    troubleshooting: [
      {
        mistake: 'Looking for call recordings or transcripts inside Settings (/settings/speakapp).',
        fix: '/settings/speakapp is strictly for connecting or disconnecting OAuth. Open Interviews → Interview Inbox (/interviews/speakapp) to refresh and review call recordings.',
      },
      {
        mistake: 'Recordings do not appear automatically when opening /interviews/speakapp.',
        fix: 'By design, Renaski never makes external API calls on page load. Click the "Refresh now" button in /interviews/speakapp to fetch new recordings.',
      },
    ],
    tips: [
      'Rehearse your opening 90-second "Tell me about yourself" and top 2 STAR stories out loud at least once before every round.',
      'Review your interview debrief within 24 hours of the call to turn tough interviewer questions into new Story Bank entries.',
    ],
    relatedIds: ['storytelling-star', 'add-track-job', 'manage-sources-ai'],
  },
  {
    id: 'manage-sources-ai',
    category: 'manage',
    kind: 'feature-tutorial',
    durationMinutes: 4,
    icon: 'radar',
    title: 'Manage sources, approvals & AI',
    summary: 'Use the Manage hub to oversee Source Hub, human-in-the-loop Approvals, AI engine spend, and local-first settings.',
    screen: '/manage',
    image: '/static/help/manage-sources.png',
    objectives: [
      'Navigate the Manage hub (/manage) to control job sources (/sources), pending approvals (/approvals), AI usage (/ai), and settings (/settings).',
      'Audit AI token usage, budget caps, and human-in-the-loop approval gates.',
    ],
    prerequisites: [
      'Basic familiarity with Renaski’s five primary workspaces.',
    ],
    steps: [
      {
        title: 'Open the Manage Hub (/manage)',
        text: 'Open Manage (/manage) from the secondary navigation area to see all administrative and governance tools in one place.',
        detail: 'Placing Sources, Runs, Approvals, AI Usage, and Settings inside Manage keeps your daily workspaces calm while giving you immediate access to every system control.',
        uiPath: 'Secondary Nav → Manage (/manage)',
        href: '/manage',
        hrefLabel: 'Open Manage',
        image: '/static/help/manage-sources.png',
        imageCaption: 'Manage centralizes Source Hub, Approvals, AI Usage, and Settings.',
        highlight: 'Manage directory cards',
      },
      {
        title: 'Monitor and curate connectors in Source Hub (/sources)',
        text: 'Open Manage → Sources (/sources) to inspect enabled job boards, market coverage, and fetch health.',
        detail: 'Source Hub shows which sources are active, paused, or failing, and lets you add catalog packs or custom company boards.',
        uiPath: 'Manage → Sources (/sources)',
        href: '/sources',
        hrefLabel: 'Open Source Hub',
        highlight: 'Source health table & catalog offers',
      },
      {
        title: 'Review queued actions in Approvals (/approvals)',
        text: 'Open Manage → Approvals (/approvals) to approve or reject any pending human-in-the-loop item.',
        detail: 'Renaski never sends outbound communications or executes sensitive external actions without your approval. Today (/today) may link to actionable approvals when items are waiting, and /approvals shows both pending items and full decision history.',
        uiPath: 'Manage → Approvals (/approvals)',
        href: '/approvals',
        hrefLabel: 'Open Approvals',
        highlight: 'Pending approvals table & decision history',
      },
      {
        title: 'Audit model runs, tokens, and budgets in AI Usage (/ai)',
        text: 'Open Manage → AI (/ai) to see which model ran which task, how many tokens it used, and how your budget is tracking.',
        detail: 'Filter by 7d, 30d, or all-time periods to inspect spend by feature pack (resume tailoring, job scoring, story generation, interview prep) and by model.',
        uiPath: 'Manage → AI Usage (/ai)',
        href: '/ai',
        hrefLabel: 'Open AI Usage',
        highlight: 'Period tabs, feature spend breakdown & model table',
      },
      {
        title: 'Adjust AI engines, language, and OAuth connections in Settings (/settings)',
        text: 'Open Manage → Settings (/settings) to configure AI engines, search profile rules, UI language, and SpeakApp OAuth.',
        detail: 'Switch between English, Hebrew (RTL), Spanish, French, and Ukrainian, adjust AI engine fallback order, or manage your SpeakApp connection in /settings/speakapp.',
        uiPath: 'Manage → Settings (/settings)',
        href: '/settings',
        hrefLabel: 'Open Settings',
        highlight: 'Settings tabs (Profile, AI engines, Preferences)',
      },
    ],
    example: {
      title: 'Auditing weekly AI usage and clearing pending approvals',
      scenario: 'On Friday afternoon, Alex wants to review queued actions and check weekly AI token consumption.',
      input: 'Opens /manage, clicks into /approvals to review 2 pending items, opens /ai to check 7-day token usage across Claude Code and Gemini, and disables 1 noisy feed in /sources.',
      outcome: 'All pending approvals are resolved, noisy feeds are pruned, and AI usage stays well within budget.',
    },
    expectedResults: [
      'Full visibility into active job connectors and fetch health in /sources.',
      '100% human-approved decisions in /approvals with an auditable history.',
      'Transparent per-feature and per-model AI usage tracking in /ai.',
    ],
    troubleshooting: [
      {
        mistake: 'Source Hub shows a warning banner that automatic fetching is paused.',
        fix: 'Click the link in the banner to open /settings?tab=profile and resume scheduled fetching, or trigger manual fetches anytime on /progress.',
      },
      {
        mistake: 'An AI task falls back to a secondary model or stops at a budget limit.',
        fix: 'Open /ai and /settings?tab=ai to inspect your configured budget ceiling and engine priority order.',
      },
    ],
    tips: [
      'Check /sources after your first week to mute boards that produce low match rates.',
      'Use local CLI engines in /settings?tab=ai when you want zero marginal API token cost.',
    ],
    relatedIds: ['tour', 'set-up-search', 'interview-practice'],
  },
];

export function guideById(id: string): Guide | undefined {
  return GUIDES.find((g) => g.id === id);
}

export const findGuide = guideById;

export function guidesInCategory(category: GuideCategory): Guide[] {
  return GUIDES.filter((g) => g.category === category);
}
