/** @jsxImportSource hono/jsx */
import type { FC, PropsWithChildren } from 'hono/jsx';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUIDES } from '../web/help/guides';
import { buildTutorialScript, formatWebVtt } from '../web/help/tutorial-pipeline';
import { withLocale } from '../i18n/locale';
import { Layout } from '../web/layout';
import { Badge, Button, Card, PageHeader } from '../web/ui';
import { Icon } from '../web/icons';
import { synthesizeSpeech } from '../tutorial-studio/voice-synth';

const PUBLIC_DIR = join(process.cwd(), 'src/web/public');
const HELP_DIR = join(PUBLIC_DIR, 'help');
const TMP_DIR = '/tmp/renaski-help-media';
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

mkdirSync(HELP_DIR, { recursive: true });
mkdirSync(TMP_DIR, { recursive: true });

const tailwindCss = readFileSync(join(PUBLIC_DIR, 'tailwind.css'), 'utf8');
const logoBase64 = readFileSync(join(PUBLIC_DIR, 'renaski-mark.png')).toString('base64');
const logoDataUri = `data:image/png;base64,${logoBase64}`;

/**
 * Wraps the active UI region on a tutorial screenshot with a crisp plum
 * highlight ring and callout badge in normal document flow so it never
 * overlaps or obscures text.
 */
const FocusRegion: FC<PropsWithChildren<{ step: string; label: string }>> = ({
  step,
  label,
  children,
}) => (
  <div
    style="border:3px solid #8A1C6A;border-radius:14px;padding:16px;background:rgba(138,28,106,0.03);box-shadow:0 0 0 5px rgba(138,28,106,0.12);"
    class="mb-5"
  >
    <div
      style="display:inline-flex;align-items:center;gap:8px;background:#8A1C6A;color:#FFFFFF;padding:5px 14px;border-radius:9999px;font-size:13px;font-weight:700;margin-bottom:12px;"
    >
      <span style="background:#FFFFFF;color:#8A1C6A;border-radius:9999px;padding:1px 8px;font-size:11px;font-weight:800;">
        {step}
      </span>
      <span>{label}</span>
    </div>
    {children}
  </div>
);

interface ScreenRenderSpec {
  filename: string;
  zoom?: number;
  body: unknown;
}

function wrapStandaloneHtml(rawHtml: string, _spec: ScreenRenderSpec): string {
  return rawHtml
    .replace(/href="\/static\/tailwind\.css[^"]*"/g, '')
    .replace(/src="\/static\/renaski-mark\.png[^"]*"/g, `src="${logoDataUri}"`)
    .replace(
      '</head>',
      `<style>${tailwindCss}
      html { font-size: 17.5px; }
      html, body { width: 100%; height: 100%; overflow: hidden; }
      </style></head>`,
    );
}

function captureHtmlToPng(html: string, outPath: string): void {
  const tmpHtml = join(TMP_DIR, `page-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  const profileDir = join(TMP_DIR, 'chrome-profile');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(tmpHtml, html, 'utf8');

  execFileSync(
    CHROME_BIN,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      `--user-data-dir=${profileDir}`,
      '--window-size=1920,1080',
      `--screenshot=${outPath}`,
      `file://${tmpHtml}`,
    ],
    {
      env: { ...process.env, HOME: '/tmp', TMPDIR: '/tmp' },
      stdio: 'pipe',
    },
  );
  rmSync(tmpHtml, { force: true });
}

const SCREENS: ScreenRenderSpec[] = [
  {
    filename: 'getting-started.png',
    zoom: 1.12,
    body: (
      <Layout title="Help" active="help">
        <PageHeader title="Help">
          Guides, 1080p walkthrough videos and a setup checklist — learn Renaski without leaving your workspace.
        </PageHeader>
        <FocusRegion step="GETTING STARTED" label="Complete the 5-step setup checklist to calibrate your search & AI engine">
          <Card>
            <div class="mb-3 flex items-center justify-between">
              <h2 class="text-section text-ink">Getting started</h2>
              <span class="text-note font-semibold text-ok">4 of 5 done (80%)</span>
            </div>
            <div class="mb-4 h-2 w-full overflow-hidden rounded-full bg-surface-overlay">
              <div class="h-full rounded-full bg-ok" style="width:80%" />
            </div>
            <ul class="space-y-2.5 text-sm">
              <li class="flex items-center gap-3 text-ink-muted line-through">
                <Icon name="circle-check" size={18} class="text-ok" />
                <span>1. Choose an AI engine (Claude Code local CLI connected)</span>
              </li>
              <li class="flex items-center gap-3 text-ink-muted line-through">
                <Icon name="circle-check" size={18} class="text-ok" />
                <span>2. Set up your search profile (Staff Product Engineer · TypeScript, Go, Postgres)</span>
              </li>
              <li class="flex items-center gap-3 text-ink-muted line-through">
                <Icon name="circle-check" size={18} class="text-ok" />
                <span>3. Set where you look (Remote US/EU · Minimum fit 75%)</span>
              </li>
              <li class="flex items-center gap-3 text-ink-muted line-through">
                <Icon name="circle-check" size={18} class="text-ok" />
                <span>4. Fetch your first jobs (28 postings fetched across 6 company boards)</span>
              </li>
              <li class="flex items-center justify-between gap-3 font-medium text-ink">
                <span class="flex items-center gap-3">
                  <Icon name="circle" size={18} class="text-accent-strong" />
                  <span>5. Review your top scored matches and shortlist 2 roles to your board</span>
                </span>
                <Button href="/jobs" size="sm">Review matches →</Button>
              </li>
            </ul>
          </Card>
        </FocusRegion>
        <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Card>
            <div class="flex items-center gap-2 font-semibold text-ink">
              <Icon name="target" size={16} class="text-accent-strong" />
              <span>Tailor a resume & cover letter</span>
            </div>
            <p class="mt-1 text-note text-ink-muted">Complete workflow · 8 min · 1080p Video</p>
          </Card>
          <Card>
            <div class="flex items-center gap-2 font-semibold text-ink">
              <Icon name="file-text" size={16} class="text-accent-strong" />
              <span>Career Master & Verified Claims</span>
            </div>
            <p class="mt-1 text-note text-ink-muted">Feature tutorial · 5 min · Evidence boundary</p>
          </Card>
          <Card>
            <div class="flex items-center gap-2 font-semibold text-ink">
              <Icon name="calendar" size={16} class="text-accent-strong" />
              <span>Interview Prep & SpeakApp Inbox</span>
            </div>
            <p class="mt-1 text-note text-ink-muted">Complete workflow · 7 min · 1080p Video</p>
          </Card>
        </div>
      </Layout>
    ),
  },
  {
    filename: 'plan-day.png',
    zoom: 1.12,
    body: (
      <Layout title="Today" active="today">
        <PageHeader title="Today" help="getting-started">
          Your single recommended next action, active priorities, waiting opportunities, and upcoming interviews.
        </PageHeader>
        <FocusRegion step="TODAY FOCUS" label="One clear recommended next action + active priorities & upcoming interviews">
          <Card class="border-accent-strong/40">
            <div class="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div class="text-meta font-semibold uppercase tracking-wider text-accent-strong">Recommended next step</div>
                <h2 class="mt-1 text-section text-ink">Tailor resume for Staff Product Engineer at Acme Cloud</h2>
                <p class="mt-1 text-sm text-ink-muted">
                  91% fit match · 5 of 6 core stack requirements verified in Career Master. One Kafka metric ready to cite.
                </p>
              </div>
              <Button href="/target" size="sm">Open Tailoring Studio →</Button>
            </div>
          </Card>
        </FocusRegion>
        <div class="grid gap-4 lg:grid-cols-2">
          <Card>
            <div class="mb-3 flex items-center justify-between">
              <h3 class="text-section text-ink">Top priorities today</h3>
              <Badge tone="info">3 actionable</Badge>
            </div>
            <ul class="divide-y divide-line text-sm">
              <li class="flex items-center justify-between py-2.5">
                <div>
                  <span class="font-medium text-ink">Prep Hiring Manager Story Pack — Linear</span>
                  <div class="text-note text-ink-muted">Interview tomorrow at 14:00 · 5 STAR stories pinned</div>
                </div>
                <Badge tone="ok">Prep ready</Badge>
              </li>
              <li class="flex items-center justify-between py-2.5">
                <div>
                  <span class="font-medium text-ink">Follow up on Principal Engineer — Vercel</span>
                  <div class="text-note text-ink-muted">Applied 7 days ago using Resume v4 (Tailored)</div>
                </div>
                <Badge tone="warn">Due today</Badge>
              </li>
              <li class="flex items-center justify-between py-2.5">
                <div>
                  <span class="font-medium text-ink">Review 1 pending follow-up draft in Approvals</span>
                  <div class="text-note text-ink-muted">Post-screen thank-you note staged for human approval</div>
                </div>
                <Badge tone="violet">1 approval waiting</Badge>
              </li>
            </ul>
          </Card>
          <div class="space-y-4">
            <Card>
              <div class="flex items-center justify-between">
                <h3 class="text-section text-ink">Upcoming interviews</h3>
                <Badge tone="ok">Tomorrow · 14:00</Badge>
              </div>
              <div class="mt-2 rounded-md border border-line bg-surface-overlay p-3">
                <div class="font-semibold text-ink">Linear · Hiring Manager Deep Dive</div>
                <div class="mt-1 text-note text-ink-muted">45 min · System Architecture & Cross-Team Leadership · 5 STAR stories pinned</div>
              </div>
            </Card>
            <Card>
              <h3 class="text-section text-ink">Waiting opportunities & momentum</h3>
              <p class="mt-1 text-sm text-ink-muted">
                4 active applications in flight · 12 high-fit matches reviewed · 4 tailored resume packs created this week.
              </p>
            </Card>
          </div>
        </div>
      </Layout>
    ),
  },
  {
    filename: 'tour.png',
    zoom: 1.12,
    body: (
      <Layout title="Progress" active="progress">
        <PageHeader title="Progress" help="fetch-and-review" actions={<Button href="/progress" size="sm">Fetch now</Button>}>
          Search conversion health, weekly pipeline velocity, and source ingestion funnel across the 5 Career Flightpath modes.
        </PageHeader>
        <FocusRegion step="5 FLIGHTPATH MODES" label="Today · Opportunities · My Career · Interviews · Progress (+ Secondary Manage)">
          <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Card>
              <div class="text-meta uppercase text-ink-muted">Fetched & Filtered (7d)</div>
              <div class="mt-1 text-title text-ink">142 → 19</div>
              <div class="mt-1 text-note text-ink-muted">19 scored matches ≥75% across 9 boards</div>
            </Card>
            <Card>
              <div class="text-meta uppercase text-ink-muted">Tailored & Applied</div>
              <div class="mt-1 text-title text-ok">6</div>
              <div class="mt-1 text-note text-ink-muted">100% grounded in Verified Claims</div>
            </Card>
            <Card>
              <div class="text-meta uppercase text-ink-muted">Active Interview Loops</div>
              <div class="mt-1 text-title text-accent-strong">3</div>
              <div class="mt-1 text-note text-ink-muted">50% application-to-screen conversion</div>
            </Card>
          </div>
        </FocusRegion>
        <Card>
          <h2 class="text-section text-ink mb-3">Pipeline conversion & recent fetch runs</h2>
          <div class="space-y-3 text-sm">
            <div class="flex items-center justify-between rounded border border-line bg-surface-overlay p-3">
              <div>
                <span class="font-semibold text-ink">Morning ATS Sync (Greenhouse, Ashby, Lever)</span>
                <span class="ms-3 text-note text-ink-muted">48 fetched → 39 filtered (location/title) → 9 scored matches</span>
              </div>
              <Badge tone="ok">Completed in 4.2s</Badge>
            </div>
            <div class="flex items-center justify-between rounded border border-line bg-surface-overlay p-3">
              <div>
                <span class="font-semibold text-ink">Evidence & Tailoring Coverage</span>
                <span class="ms-3 text-note text-ink-muted">14 Verified Claims active · 11 STAR stories ready across 3 rounds</span>
              </div>
              <Badge tone="info">All guardrails active</Badge>
            </div>
          </div>
        </Card>
      </Layout>
    ),
  },
  {
    filename: 'add-job.png',
    zoom: 1.12,
    body: (
      <Layout title="Jobs" active="jobs">
        <PageHeader
          title="Jobs"
          help="add-track-job"
          meta="19 scored matches"
          actions={<Button href="/jobs/new" size="sm">+ Paste a job</Button>}
        >
          Every posting your search found or you pasted manually, scored transparently against your profile and resume.
        </PageHeader>
        <FocusRegion step="OPPORTUNITIES" label="Explainable fit scores, matched stack chips & one-click resume tailoring">
          <div class="space-y-3">
            <Card>
              <div class="flex flex-wrap items-start justify-between gap-4">
                <div class="space-y-1">
                  <div class="flex items-center gap-2.5">
                    <Badge tone="ok">91% Strong Fit</Badge>
                    <span class="text-entity text-ink">Staff Product Engineer — Distributed Systems</span>
                    <span class="text-note text-ink-muted">· Acme Cloud Systems · Remote (US/EU) · $195k–$225k</span>
                  </div>
                  <p class="text-note text-ink-muted">
                    Matched core stack: TypeScript, Go, PostgreSQL, Kafka, Observability · 4 Verified Claims ready to cite
                  </p>
                </div>
                <div class="flex items-center gap-2">
                  <Badge tone="info">Saved</Badge>
                  <Button href="/target" size="sm">Tailor Resume →</Button>
                </div>
              </div>
            </Card>
            <Card>
              <div class="flex flex-wrap items-start justify-between gap-4">
                <div class="space-y-1">
                  <div class="flex items-center gap-2.5">
                    <Badge tone="ok">88% Strong Fit</Badge>
                    <span class="text-entity text-ink">Principal Backend Engineer — Core Platform</span>
                    <span class="text-note text-ink-muted">· Linear · Remote · $200k–$235k</span>
                  </div>
                  <p class="text-note text-ink-muted">
                    Matched core stack: TypeScript, Node.js, GraphQL, Sync Engine · Round 2 Hiring Manager interview scheduled
                  </p>
                </div>
                <div class="flex items-center gap-2">
                  <Badge tone="ok">Interviewing</Badge>
                  <Button href="/interviews" variant="secondary" size="sm">Open Prep Pack</Button>
                </div>
              </div>
            </Card>
          </div>
        </FocusRegion>
      </Layout>
    ),
  },
  {
    filename: 'add-job-paste.png',
    zoom: 1.12,
    body: (
      <Layout title="Paste a job" active="jobs">
        <PageHeader title="Paste a job" back={{ href: '/jobs', label: 'All jobs' }} help="add-track-job">
          For postings from referrals, recruiter messages, or niche boards — scored immediately against your profile and Career Master.
        </PageHeader>
        <FocusRegion step="PASTE A JOB" label="Paste full job description verbatim for instant requirement extraction & fit scoring">
          <Card>
            <div class="grid gap-4 lg:grid-cols-2 mb-4">
              <div>
                <div class="text-label text-ink mb-1">Company</div>
                <div class="rounded-md border border-line-strong bg-surface-raised px-3 py-2 text-sm text-ink">Acme Cloud Systems</div>
              </div>
              <div>
                <div class="text-label text-ink mb-1">Job title</div>
                <div class="rounded-md border border-line-strong bg-surface-raised px-3 py-2 text-sm text-ink">Staff Product Engineer — Distributed Systems</div>
              </div>
              <div>
                <div class="text-label text-ink mb-1">Posting URL</div>
                <div class="rounded-md border border-line-strong bg-surface-raised px-3 py-2 text-sm text-ink">https://boards.greenhouse.io/acmecloud/jobs/4819204</div>
              </div>
              <div>
                <div class="text-label text-ink mb-1">Location & work arrangement</div>
                <div class="rounded-md border border-line-strong bg-surface-raised px-3 py-2 text-sm text-ink">Remote (US / EU time zones) · $195,000–$225,000</div>
              </div>
            </div>
            <div class="mb-4">
              <div class="text-label text-ink mb-1">Job description (verbatim)</div>
              <div class="rounded-md border border-line-strong bg-surface-raised p-3 text-sm text-ink leading-6">
                We are looking for a Staff Product Engineer to lead our multi-region event pipeline and customer-facing telemetry platform.
                Requirements: 7+ years building production distributed systems in TypeScript and Go; deep operational experience with PostgreSQL and Kafka at 10M+ daily events; proven track record reducing p95 API latency and mentoring senior engineers.
              </div>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-note text-ok font-medium">✓ Extracted 6 must-have requirements · Estimated fit: 91%</span>
              <Button size="sm">Save & score job →</Button>
            </div>
          </Card>
        </FocusRegion>
      </Layout>
    ),
  },
  {
    filename: 'career-master.png',
    zoom: 1.12,
    body: (
      <Layout title="Career Master" active="career">
        <PageHeader
          title="Career Master & Verified Claims"
          help="career-master-claims"
          meta="14 verified claims · 0 unverified promotions"
          actions={<Button href="/claims/new" variant="secondary" size="sm">+ Add Verified Claim</Button>}
        >
          Your longitudinal career record. Career Master and Verified Claims stay adjacent and strictly separated — no AI output is ever auto-promoted.
        </PageHeader>
        <FocusRegion step="EVIDENCE VAULT" label="Strict boundary: only Confirmed/Verified facts can be cited in tailored resumes">
          <div class="grid gap-4 lg:grid-cols-2">
            <Card>
              <div class="mb-3 flex items-center justify-between">
                <h2 class="text-section text-ink">Career Master items (/career)</h2>
                <Badge tone="ok">Confirmed facts</Badge>
              </div>
              <div class="space-y-2.5 text-sm">
                <div class="rounded border border-line bg-surface-overlay p-3">
                  <div class="flex items-center justify-between">
                    <span class="font-semibold text-ink">Staff Software Engineer · Nimbus Data (2023–Present)</span>
                    <Badge tone="ok">Verified</Badge>
                  </div>
                  <p class="mt-1 text-note text-ink-muted">
                    Architected multi-region Kafka + PostgreSQL ingestion service handling 14M daily requests; led 8-engineer squad.
                  </p>
                </div>
                <div class="rounded border border-line bg-surface-overlay p-3">
                  <div class="flex items-center justify-between">
                    <span class="font-semibold text-ink">Senior Backend Engineer · PulseFin (2020–2023)</span>
                    <Badge tone="info">User confirmed</Badge>
                  </div>
                  <p class="mt-1 text-note text-ink-muted">
                    Led zero-downtime migration from monolith to TypeScript/Go services; cut CI build time from 28 min to 9 min.
                  </p>
                </div>
                <div class="rounded border border-line bg-surface-overlay p-2.5">
                  <div class="flex items-center justify-between">
                    <span class="font-semibold text-ink">Rust Kernel eBPF Tracing (Learning goal)</span>
                    <Badge tone="neutral">Gap (Never cited as past fact)</Badge>
                  </div>
                </div>
              </div>
            </Card>
            <Card>
              <div class="mb-3 flex items-center justify-between">
                <h2 class="text-section text-ink">Verified Claims Ledger (/claims)</h2>
                <Badge tone="ok">Audited proof</Badge>
              </div>
              <div class="space-y-3 text-sm">
                <div class="rounded border border-ok/30 bg-ok/5 p-3">
                  <div class="font-semibold text-ink">Claim #104 · Checkout & Telemetry Latency</div>
                  <p class="mt-1 text-note text-ink">
                    “Reduced p95 API latency by 38% (420ms → 260ms) across 14M daily requests via Kafka batching and Postgres index tuning.”
                  </p>
                  <div class="mt-1 text-meta text-ok font-medium">Evidence: Q3 Datadog SLO Review · Usable in Resume & Cover Letter</div>
                </div>
                <div class="rounded border border-ok/30 bg-ok/5 p-3">
                  <div class="font-semibold text-ink">Claim #108 · CI/CD & Developer Velocity</div>
                  <p class="mt-1 text-note text-ink">
                    “Cut monorepo CI pipeline duration from 28 minutes to 9 minutes (-68%) for 65 product engineers.”
                  </p>
                  <div class="mt-1 text-meta text-ok font-medium">Evidence: Engineering Platform Retro · Usable in Resume & STAR Stories</div>
                </div>
              </div>
            </Card>
          </div>
        </FocusRegion>
      </Layout>
    ),
  },
  {
    filename: 'tailor-resume.png',
    zoom: 1.12,
    body: (
      <Layout title="Tailor Resume" active="target">
        <PageHeader
          title="Tailor Resume — Staff Product Engineer @ Acme Cloud"
          help="tailor-resume"
          meta="Coverage: 78% → 94% (+16%)"
          actions={<Button size="sm">Export Tailored .DOCX / .PDF</Button>}
        >
          Every suggested edit maps directly to your baseline resume, Career Master, and Verified Claims. Unverified gaps are never fabricated.
        </PageHeader>
        <FocusRegion step="BENCHMARK WORKFLOW" label="Evidence-backed tailoring lifts fit from 78% → 94% with zero fabricated claims">
          <div class="grid gap-4 lg:grid-cols-2">
            <div class="space-y-3">
              <Card>
                <div class="mb-2 flex items-center justify-between">
                  <span class="text-section text-ink">Line-by-Line Evidence Diff (Nimbus Data)</span>
                  <Badge tone="ok">Cited from Verified Claim #104</Badge>
                </div>
                <div class="space-y-2 text-sm">
                  <div class="rounded border border-line bg-surface-overlay p-2 text-ink-muted line-through">
                    Before: Worked on backend API performance and Kafka event pipelines for the platform team.
                  </div>
                  <div class="rounded border border-ok/30 bg-ok/5 p-2 font-medium text-ink">
                    After: Architected multi-region Kafka and PostgreSQL event pipeline handling 14M daily requests, reducing p95 API latency by 38% (420ms → 260ms).
                  </div>
                </div>
              </Card>
              <Card>
                <div class="mb-1.5 flex items-center justify-between">
                  <span class="text-section text-ink">Grounded Cover Letter Preview (/letter)</span>
                  <Badge tone="info">Anchored in Claims #104 & #108</Badge>
                </div>
                <p class="text-note leading-5 text-ink">
                  “At Nimbus Data, I led the multi-region Kafka and PostgreSQL telemetry architecture serving 14M daily events—cutting p95 latency by 38% while improving deployment reliability across 8 engineers…”
                </p>
              </Card>
            </div>
            <div class="space-y-3">
              <Card>
                <h3 class="text-section text-ink mb-2">Requirement-to-Claim Coverage</h3>
                <ul class="space-y-2 text-note">
                  <li class="flex items-center justify-between"><span class="text-ink">✓ TypeScript & Go Distributed Services</span><Badge tone="ok">Verified</Badge></li>
                  <li class="flex items-center justify-between"><span class="text-ink">✓ Kafka Event Streaming (10M+/day)</span><Badge tone="ok">Claim #104</Badge></li>
                  <li class="flex items-center justify-between"><span class="text-ink">✓ PostgreSQL p95 Latency Tuning</span><Badge tone="ok">Claim #104</Badge></li>
                  <li class="flex items-center justify-between"><span class="text-ink">✓ Staff Mentoring & CI/CD Velocity</span><Badge tone="ok">Claim #108</Badge></li>
                  <li class="flex items-center justify-between"><span class="text-ink-muted">! FedRAMP GovCloud Authorization</span><Badge tone="warn">Honest Gap</Badge></li>
                </ul>
              </Card>
              <Card>
                <h3 class="text-section text-ink mb-1">Manual Application Pack Boundary</h3>
                <p class="text-note text-ink-muted">
                  Export your tailored .DOCX/.PDF, submit manually on Acme Cloud’s Greenhouse portal, and log the package in /applications.
                </p>
              </Card>
            </div>
          </div>
        </FocusRegion>
      </Layout>
    ),
  },
  {
    filename: 'storytelling-star.png',
    zoom: 1.12,
    body: (
      <Layout title="Story Bank" active="stories">
        <PageHeader
          title="STAR Story Bank"
          help="storytelling-star"
          meta="11 stories · 9 grounded in Verified Claims"
          actions={<Button size="sm">+ Generate from Career Master</Button>}
        >
          Structured Situation–Task–Action–Result stories linked to your real roles and metrics, ready to pin into per-round Story Packs.
        </PageHeader>
        <FocusRegion step="STAR STORY BANK" label="Situation–Task–Action–Result stories grounded in Verified Claims">
          <div class="grid gap-4 lg:grid-cols-2">
            <Card>
              <div class="mb-2 flex items-center justify-between">
                <span class="text-entity text-ink">Zero-Downtime Kafka & Postgres Telemetry Migration</span>
                <Badge tone="ok">Evidence: Claim #104</Badge>
              </div>
              <div class="space-y-2 text-note leading-5">
                <div><strong class="text-ink">Situation (15s):</strong> <span class="text-ink-muted">Checkout telemetry spikes caused p95 latency to breach 420ms SLO during peak traffic.</span></div>
                <div><strong class="text-ink">Task (15s):</strong> <span class="text-ink-muted">Lead the 8-engineer platform squad to redesign ingestion without dropping a single billing event.</span></div>
                <div><strong class="text-ink">Action (40s):</strong> <span class="text-ink-muted">I designed a dual-write Kafka consumer batcher, partitioned hot Postgres tables, and ran shadow traffic for 72 hours.</span></div>
                <div><strong class="text-ok">Result (20s):</strong> <span class="text-ink">Cut p95 latency by 38% (420ms → 260ms) across 14M daily requests with zero downtime.</span></div>
              </div>
            </Card>
            <Card>
              <div class="mb-2 flex items-center justify-between">
                <span class="text-entity text-ink">Resolving Cross-Team Architecture Deadlock (CI/CD Overhaul)</span>
                <Badge tone="ok">Evidence: Claim #108</Badge>
              </div>
              <div class="space-y-2 text-note leading-5">
                <div><strong class="text-ink">Situation (15s):</strong> <span class="text-ink-muted">28-minute monorepo builds blocked 65 engineers and caused daily release train rollbacks.</span></div>
                <div><strong class="text-ink">Task (15s):</strong> <span class="text-ink-muted">Align 4 product leads on incremental remote caching and affected-target test graphs.</span></div>
                <div><strong class="text-ink">Action (40s):</strong> <span class="text-ink-muted">I benchmarked 3 caching strategies, built a prototype on our largest service, and co-authored the migration RFC.</span></div>
                <div><strong class="text-ok">Result (20s):</strong> <span class="text-ink">Reduced CI build time from 28 min to 9 min (-68%) and doubled daily deploy frequency.</span></div>
              </div>
            </Card>
          </div>
        </FocusRegion>
      </Layout>
    ),
  },
  {
    filename: 'interview-practice.png',
    zoom: 1.12,
    body: (
      <Layout title="Interviews" active="interviews">
        <PageHeader
          title="Interviews — Prep Packs, Practice & SpeakApp Debriefs"
          help="interview-practice"
          meta="2 upcoming rounds · 1 SpeakApp recording ready for review"
          actions={<Button href="/interviews/speakapp" variant="secondary" size="sm">Open SpeakApp Inbox (1)</Button>}
        >
          Prepare with round-specific Prep Packs, rehearse against a STAR rubric, and manually review call recordings in the SpeakApp Inbox.
        </PageHeader>
        <FocusRegion step="INTERVIEW WORKFLOW" label="Round Prep Pack + Timed STAR Rehearsal + User-Controlled SpeakApp Inbox">
          <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Card>
              <div class="mb-2 flex items-center justify-between">
                <h2 class="text-section text-ink">1. Round Prep Pack</h2>
                <Badge tone="ok">Tomorrow 14:00</Badge>
              </div>
              <div class="text-entity text-ink">Linear · Hiring Manager Round</div>
              <ul class="mt-2 space-y-2 text-note text-ink-muted">
                <li>• Likely probe: Multi-region sync & conflict resolution trade-offs</li>
                <li>• Gap defense: Frame GraphQL federation experience via Nimbus gateway</li>
                <li>• Ask HM: “What is the hardest scaling bottleneck for the next 6 months?”</li>
              </ul>
            </Card>
            <Card>
              <div class="mb-2 flex items-center justify-between">
                <h2 class="text-section text-ink">2. Timed Practice Rubric</h2>
                <Badge tone="info">Score: 92 / 100</Badge>
              </div>
              <div class="text-entity text-ink">Prompt: Architecture Disagreement</div>
              <ul class="mt-2 space-y-2 text-note text-ink-muted">
                <li class="text-ok">✓ Crisp 1-sentence headline hook (12s)</li>
                <li class="text-ok">✓ Clear “I” ownership vs “we” (Action section)</li>
                <li class="text-ok">✓ Quantified metric cited (28 min → 9 min CI)</li>
                <li>• Tip: Pause 2s after stating the 68% improvement</li>
              </ul>
            </Card>
            <Card>
              <div class="mb-2 flex items-center justify-between">
                <h2 class="text-section text-ink">3. SpeakApp Inbox</h2>
                <Badge tone="warn">Manual review</Badge>
              </div>
              <div class="text-entity text-ink">/interviews/speakapp</div>
              <p class="mt-1 text-note text-ink-muted">
                Never auto-fetches on page load. Click “Refresh now” to inspect call recordings, confirm the round link manually, and log your debrief.
              </p>
              <div class="mt-3">
                <Button href="/interviews/speakapp" size="sm">Refresh & Review Recording →</Button>
              </div>
            </Card>
          </div>
        </FocusRegion>
      </Layout>
    ),
  },
  {
    filename: 'manage-sources.png',
    zoom: 1.12,
    body: (
      <Layout title="Manage" active="manage">
        <PageHeader title="Manage" help="manage-sources-ai">
          Administrative controls, Source Hub health, human-in-the-loop Approvals, AI token usage, and local-first privacy settings.
        </PageHeader>
        <FocusRegion step="MANAGE & PRIVACY" label="Control job sources, human-in-the-loop Approvals & AI token budgets">
          <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Card>
              <div class="mb-2 flex items-center justify-between">
                <span class="text-entity text-ink">Source Hub (/sources)</span>
                <Badge tone="ok">9 active boards</Badge>
              </div>
              <p class="text-note text-ink-muted">
                Greenhouse (4), Ashby (3), Lever (2) · Last sync: 18 min ago · 0 failing connectors. Read-only public board fetching.
              </p>
            </Card>
            <Card>
              <div class="mb-2 flex items-center justify-between">
                <span class="text-entity text-ink">Approvals Queue (/approvals)</span>
                <Badge tone="warn">1 pending review</Badge>
              </div>
              <p class="text-note text-ink-muted">
                Every outbound follow-up or sensitive action waits here for your explicit human approval. Zero automatic sends.
              </p>
            </Card>
            <Card>
              <div class="mb-2 flex items-center justify-between">
                <span class="text-entity text-ink">AI Usage & Budgets (/ai)</span>
                <Badge tone="info">$1.42 / $15.00 mo</Badge>
              </div>
              <p class="text-note text-ink-muted">
                Full audit log of every model call, latency, and token count across Resume Tailoring, Job Scoring, and Interview Prep.
              </p>
            </Card>
          </div>
        </FocusRegion>
      </Layout>
    ),
  },
];

function renderAllScreens(): void {
  console.log('1. Rendering 1080p (1920x1080) real-UI tutorial screenshots...');
  for (const spec of SCREENS) {
    const rawHtml = withLocale('en', () => '<!DOCTYPE html>' + String(spec.body));
    const fullHtml = wrapStandaloneHtml(rawHtml, spec);
    const outPath = join(HELP_DIR, spec.filename);
    captureHtmlToPng(fullHtml, outPath);
    console.log(`   ✓ ${spec.filename}`);
  }
}

function probeDurationSeconds(filePath: string): number {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
    { encoding: 'utf8' },
  ).trim();
  const parsed = Number.parseFloat(out);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
}

function synthesizeCueWav(text: string, _rate: number, outWav: string): number {
  const result = synthesizeSpeech({
    narrationText: text,
    outputWavPath: outWav,
  });
  return result.durationSeconds || probeDurationSeconds(outWav);
}

function buildSceneAudioAndCues(
  cuesText: string[],
  targetSceneSeconds: number,
  rate: number,
  sceneStartSeconds: number,
  startingCueIndex: number,
  outWav: string,
): { cues: { index: number; startSeconds: number; endSeconds: number; text: string }[] } {
  const partWavs: string[] = [];
  const rawDurations: number[] = [];

  cuesText.forEach((txt, i) => {
    const partWav = `${outWav}.part${i}.wav`;
    const dur = synthesizeCueWav(txt, rate, partWav);
    partWavs.push(partWav);
    rawDurations.push(dur);
  });

  const totalSpeech = rawDurations.reduce((a, b) => a + b, 0);
  const scale = totalSpeech > targetSceneSeconds - 1 ? (targetSceneSeconds - 1) / totalSpeech : 1;
  const scaledDurations = rawDurations.map((d) => Math.max(1.5, d * scale));
  const scaledTotal = scaledDurations.reduce((a, b) => a + b, 0);
  const gapCount = Math.max(1, cuesText.length);
  const remaining = Math.max(0, targetSceneSeconds - scaledTotal);
  const pausePerPart = remaining / gapCount;

  const paddedWavs: string[] = [];
  const cues: { index: number; startSeconds: number; endSeconds: number; text: string }[] = [];
  let cursor = sceneStartSeconds;
  const sceneEndSeconds = sceneStartSeconds + targetSceneSeconds;

  cuesText.forEach((txt, i) => {
    const isLast = i === cuesText.length - 1;
    const targetPartDur = isLast
      ? Math.max(1, sceneEndSeconds - cursor)
      : Math.min(sceneEndSeconds - cursor - (cuesText.length - 1 - i), Math.round((scaledDurations[i]! + pausePerPart) * 10) / 10);
    const padWav = `${outWav}.pad${i}.wav`;
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        partWavs[i]!,
        '-af',
        `apad=whole_dur=${targetPartDur.toFixed(2)}`,
        '-t',
        targetPartDur.toFixed(2),
        '-ar',
        '22050',
        '-ac',
        '1',
        padWav,
      ],
      { stdio: 'pipe' },
    );
    rmSync(partWavs[i]!, { force: true });
    paddedWavs.push(padWav);

    const startSec = Math.floor(cursor);
    const endSec = isLast
      ? sceneStartSeconds + targetSceneSeconds
      : Math.min(sceneStartSeconds + targetSceneSeconds, Math.floor(cursor + targetPartDur));
    cues.push({
      index: startingCueIndex + i,
      startSeconds: startSec,
      endSeconds: Math.max(startSec + 1, endSec),
      text: txt,
    });
    cursor += targetPartDur;
  });

  const listFile = `${outWav}.concat.txt`;
  writeFileSync(listFile, paddedWavs.map((f) => `file '${f}'`).join('\n'), 'utf8');
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listFile,
      '-af',
      `apad=whole_dur=${targetSceneSeconds}`,
      '-t',
      String(targetSceneSeconds),
      '-ar',
      '22050',
      '-ac',
      '1',
      outWav,
    ],
    { stdio: 'pipe' },
  );
  for (const pw of paddedWavs) rmSync(pw, { force: true });
  rmSync(listFile, { force: true });

  return { cues };
}

function buildSceneVideoSegment(
  imagePath: string,
  audioPath: string,
  durationSeconds: number,
  outSegmentWebm: string,
): void {
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-loop',
      '1',
      '-framerate',
      '2',
      '-t',
      String(durationSeconds),
      '-i',
      imagePath,
      '-i',
      audioPath,
      '-vf',
      'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2',
      '-c:v',
      'libvpx',
      '-b:v',
      '900k',
      '-crf',
      '22',
      '-g',
      '20',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-c:a',
      'libvorbis',
      '-b:a',
      '128k',
      '-shortest',
      outSegmentWebm,
    ],
    { stdio: 'pipe' },
  );
}

const FALLBACK_SCENE_IMAGES: Record<string, string[]> = {
  'getting-started': [
    'getting-started.png',
    'tailor-resume.png',
    'getting-started.png',
    'add-job-paste.png',
    'plan-day.png',
  ],
  tour: [
    'plan-day.png',
    'add-job.png',
    'career-master.png',
    'interview-practice.png',
    'tour.png',
  ],
  'add-track-job': [
    'add-job-paste.png',
    'add-job.png',
    'add-job-paste.png',
    'plan-day.png',
    'tour.png',
  ],
  'tailor-resume': [
    'getting-started.png',
    'add-job.png',
    'career-master.png',
    'tailor-resume.png',
    'storytelling-star.png',
    'plan-day.png',
  ],
  'interview-practice': [
    'interview-practice.png',
    'plan-day.png',
    'storytelling-star.png',
    'interview-practice.png',
    'manage-sources.png',
  ],
};

function generateNarratedVideos(): void {
  console.log('2. Generating 1080p (1920x1080) narrated WebM walkthrough videos & synchronized WebVTT subtitles...');
  for (const guide of GUIDES) {
    if (!guide.video) continue;
    const script = buildTutorialScript(guide);
    const webmFilename = guide.video.src.replace(/^\/static\/help\//, '');
    const outWebmPath = join(HELP_DIR, webmFilename);
    const vttFilename = guide.video.captions.replace(/^\/static\/help\//, '');
    const vttPath = join(HELP_DIR, vttFilename);
    const fallbackList = FALLBACK_SCENE_IMAGES[guide.id] ?? ['getting-started.png'];
    const speechRate = guide.kind === 'quick-tip' ? 165 : guide.kind === 'feature-tutorial' ? 145 : 132;

    const segmentFiles: string[] = [];
    const allSyncedCues: { index: number; startSeconds: number; endSeconds: number; text: string }[] = [];
    let sceneStartCursor = 0;

    script.scenes.forEach((scene, idx) => {
      const step = guide.steps[idx]!;
      const chosenPng = fallbackList[idx % fallbackList.length] || 'getting-started.png';
      const imgPath = join(HELP_DIR, chosenPng);
      const wavPath = join(TMP_DIR, `${guide.id}-scene-${idx + 1}.wav`);
      const segPath = join(TMP_DIR, `${guide.id}-scene-${idx + 1}.webm`);

      const navBreadcrumbs = step.uiPath.replace(/→/g, 'then');
      const tipText = guide.tips[idx % guide.tips.length] ?? '';
      const trouble = guide.troubleshooting[idx % guide.troubleshooting.length];
      const expected = guide.expectedResults[idx % guide.expectedResults.length] ?? '';

      const cuesText =
        guide.kind === 'quick-tip'
          ? [
              `Step ${idx + 1}: ${step.title}. Open ${navBreadcrumbs}. ${step.text}`,
              `${step.detail} ${step.highlight ? `Focus on the ${step.highlight}.` : ''}`,
            ]
          : guide.kind === 'feature-tutorial'
            ? [
                `Step ${idx + 1}: ${step.title}. In Renaski, navigate to ${navBreadcrumbs}. ${step.text}`,
                `${step.detail} ${step.highlight ? `Notice the highlighted area on screen: ${step.highlight}.` : ''}`,
                `Best practice: ${tipText} Expected result: ${expected}`,
              ]
            : [
                `Step ${idx + 1} of ${script.scenes.length}: ${step.title}. Navigate to ${navBreadcrumbs}. ${step.text}`,
                `${step.detail} ${step.highlight ? `On screen, inspect the highlighted region: ${step.highlight}.` : ''}`,
                `In our practical example (${guide.example.title}), ${ idx % 2 === 0 ? guide.example.input : guide.example.outcome }`,
                trouble
                  ? `Common mistake to avoid: ${trouble.mistake} How to fix it: ${trouble.fix} Pro tip: ${tipText}`
                  : `Expected outcome: ${expected} Pro tip: ${tipText}`,
              ];

      const { cues } = buildSceneAudioAndCues(
        cuesText,
        scene.durationSeconds,
        speechRate,
        sceneStartCursor,
        allSyncedCues.length + 1,
        wavPath,
      );
      allSyncedCues.push(...cues);

      buildSceneVideoSegment(
        existsSync(imgPath) ? imgPath : join(HELP_DIR, 'getting-started.png'),
        wavPath,
        scene.durationSeconds,
        segPath,
      );
      rmSync(wavPath, { force: true });
      segmentFiles.push(segPath);
      sceneStartCursor += scene.durationSeconds;
    });

    writeFileSync(vttPath, formatWebVtt(allSyncedCues), 'utf8');

    const concatListPath = join(TMP_DIR, `${guide.id}-concat.txt`);
    writeFileSync(
      concatListPath,
      segmentFiles.map((f) => `file '${f}'`).join('\n'),
      'utf8',
    );

    execFileSync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', concatListPath, '-c', 'copy', outWebmPath],
      { stdio: 'pipe' },
    );

    for (const seg of segmentFiles) rmSync(seg, { force: true });
    rmSync(concatListPath, { force: true });

    console.log(`   ✓ ${webmFilename} (${script.totalDurationSeconds}s · 1920x1080 · ${allSyncedCues.length} synced VTT cues)`);
  }
}

export function runGenerateHelpMedia(): void {
  renderAllScreens();
  generateNarratedVideos();
  rmSync(TMP_DIR, { recursive: true, force: true });
  console.log('Done! All Help Center 2.0 1080p screenshots, subtitles, and narrated videos generated.');
}
