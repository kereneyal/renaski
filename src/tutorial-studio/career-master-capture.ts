import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guideById } from '../web/help/guides';
import { formatWebVtt } from '../web/help/tutorial-pipeline';
import type { CaptureValidationResult } from './browser-capture';
import { startTutorialStudio, type TutorialStudioOptions } from './launcher';
import { synthesizeSpeech } from './voice-synth';

interface SubtitleCue {
  index: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface CareerMasterCaptureOptions extends TutorialStudioOptions {
  outputDir?: string;
  renderVideo?: boolean;
}

export interface CareerMasterCaptureReport {
  baseUrl: string;
  studioDataDir: string;
  databasePort: number | null;
  captures: CaptureValidationResult[];
  videoPath: string | null;
  vttPath: string | null;
}

const CAREER_MASTER_SCENE_COACHING: readonly (readonly string[])[] = [
  // Scene 1: Starting in Career Master with clean slate
  [
    "Welcome to Career Master. Think of this as your complete professional record—not just the one or two pages that fit onto a resume, but every project, achievement, and metric you've ever delivered.",
    "When you first open Career Master, you start with a clean slate. You can import an existing document or simply paste your background notes right into this form.",
    "In this walkthrough, we'll organize our experience with explicit evidence levels—distinguishing proven accomplishments from active skills or future learning goals.",
    "Pro tip: keep your source notes as detailed as you like. Career Master is your private truth store, so nothing here is sent anywhere without your approval.",
  ],
  // Scene 2: Importing source and confirming achievements
  [
    "Once you paste your source text, Renaski reads your background into structured accomplishment items. Notice how each entry is tagged with an evidence level, like Verified or User-Confirmed.",
    "To make an accomplishment available for resume tailoring, simply click Confirm. Items marked as confirmed become active building blocks for tailored applications.",
    "Notice the blue 'Usable in Tailor resume' badge that appears on confirmed achievements. Target goals or strategy proposals stay clearly marked so they never get cited as past facts.",
    "If you ever need to refine wording or update dates, you can click Edit right on the item card. Every change is tracked locally with full version history.",
  ],
  // Scene 3: Switching to Verified Claims
  [
    "Next, let's explore Verified Claims. While Career Master holds your narrative work history, Verified Claims is your audited ledger of specific, proof-backed metrics.",
    "Notice that Career Master and Verified Claims are intentionally separate. Nothing is automatically synced across them unless you explicitly choose to verify it.",
    "This strict separation guarantees that no unverified draft ever leaks into an application or cover letter without your deliberate sign-off.",
    "From here, you can break an existing resume into claim drafts with one click, or record a new quantified metric directly by clicking Add a Claim.",
  ],
  // Scene 4: Creating and verifying claims
  [
    "Let's record a high-impact achievement. In the claim editor, write out the exact accomplishment, specifying your role, employer, and project context.",
    "Add concrete numbers and telemetry proof in the evidence notes—such as benchmark results, architecture reviews, or performance deltas.",
    "Once saved, review the claim and click Verify. The claim immediately transitions into your audited ledger with a green Verified badge.",
    "Pro tip: verifying your top ten to fifteen career metrics once makes future tailoring runs and interview prep packs virtually effortless.",
  ],
  // Scene 5: Baseline resume audit & integrity boundary
  [
    "Finally, head over to Resumes to inspect your baseline document and verify system-wide evidence integrity.",
    "Here you'll see your default resume, extracted core stack, and the confirmed facts ledger that powers honest gap detection during tailoring.",
    "When tailoring a resume against a job posting, Renaski highlights your verified achievements prominently while treating unproven skills honestly as learning gaps.",
    "With Career Master and Verified Claims in place, you have an unshakeable factual foundation for your entire job search.",
  ],
];

function buildSceneCoachingParts(stepIndex: number): string[] {
  const parts = CAREER_MASTER_SCENE_COACHING[stepIndex];
  if (parts) return [...parts];
  const guide = guideById('career-master-claims');
  const step = guide?.steps[stepIndex];
  return [step?.title ?? 'Career Master', step?.text ?? '', step?.detail ?? '', 'Verify every field before moving to the next step.'];
}

function renderCareerMasterVideoAndVtt(
  captures: readonly CaptureValidationResult[],
  helpDir: string,
): { videoPath: string; vttPath: string } {
  const guide = guideById('career-master-claims');
  if (!guide || !guide.video) throw new Error('career-master-claims video spec missing');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-career-master-video-'));
  try {
    const totalDuration = guide.video.durationSeconds;
    const sceneCount = captures.length;
    const perScene = Math.floor(totalDuration / sceneCount);
    const clipFiles: string[] = [];
    const normalizedCues: SubtitleCue[] = [];
    let currentSec = 0;

    for (let i = 0; i < sceneCount; i++) {
      const cap = captures[i]!;
      const duration = i === sceneCount - 1 ? totalDuration - perScene * (sceneCount - 1) : perScene;
      const parts = buildSceneCoachingParts(i);
      const narrationText = parts.join(' ');

      const partCount = parts.length;
      const basePartDur = Math.floor(duration / partCount);
      for (let p = 0; p < partCount; p++) {
        const startSec = currentSec + p * basePartDur;
        const endSec = p === partCount - 1 ? currentSec + duration : currentSec + (p + 1) * basePartDur;
        normalizedCues.push({
          index: normalizedCues.length + 1,
          startSeconds: startSec,
          endSeconds: endSec,
          text: parts[p]!,
        });
      }
      currentSec += duration;

      const wavPath = path.join(tmpDir, `scene-${i}.wav`);
      const clipPath = path.join(tmpDir, `scene-${i}.webm`);

      synthesizeSpeech({
        narrationText,
        outputWavPath: wavPath,
        durationSeconds: duration,
      });

      const fps = 12;
      const totalFrames = duration * fps;
      const [fx, fy] = cap.focusBox;
      const vf = `scale=2304:1296,zoompan=z='if(lte(on,18),1+0.08*(on/18),if(lte(on,${totalFrames - 18}),1.08,1.08-0.08*((on-${totalFrames - 18})/18)))':x='(iw-iw/zoom)*${fx}':y='(ih-ih/zoom)*${fy}':d=1:s=1920x1080:fps=${fps}`;

      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-loop',
          '1',
          '-framerate',
          String(fps),
          '-i',
          cap.outputPaths[0]!,
          '-i',
          wavPath,
          '-t',
          String(duration),
          '-vf',
          vf,
          '-c:v',
          'libvpx',
          '-b:v',
          '1800k',
          '-crf',
          '18',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'libvorbis',
          '-q:a',
          '4',
          '-shortest',
          clipPath,
        ],
        { stdio: 'ignore' },
      );

      clipFiles.push(clipPath);
    }

    const concatListPath = path.join(tmpDir, 'concat.txt');
    fs.writeFileSync(concatListPath, clipFiles.map((f) => `file '${f}'`).join('\n'), 'utf8');

    const videoPath = path.join(helpDir, 'career-master.webm');
    const vttPath = path.join(helpDir, 'career-master.vtt');

    execFileSync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', concatListPath, '-c', 'copy', videoPath],
      { stdio: 'ignore' },
    );
    fs.writeFileSync(vttPath, formatWebVtt(normalizedCues), 'utf8');

    return { videoPath, vttPath };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Executes the complete Career Master & Verified Claims flow in an isolated
 * Tutorial Studio instance using headless Chrome, starting with a genuinely empty
 * Career Master state, executing real UI actions (import, confirm, manual claim creation,
 * verification), and asserting every route, visible DOM text, and database transition before
 * rendering the 1080p narrated video and synchronized captions.
 */
export async function runCareerMasterTutorialCapture(
  options: CareerMasterCaptureOptions = {},
): Promise<CareerMasterCaptureReport> {
  const helpDir = path.resolve(options.outputDir ?? path.join(process.cwd(), 'src/web/public/help'));
  fs.mkdirSync(helpDir, { recursive: true });

  const studio = await startTutorialStudio({
    ...options,
    initialScenario: 'feature_career_master',
    allowFallbackPort: options.allowFallbackPort ?? true,
  });

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createStudioBrowserSession } = require('./browser-capture') as typeof import('./browser-capture');
  const {
    SYNTHETIC_CAREER_RESUME_TEXT,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
  } = require('./fixtures') as typeof import('./fixtures');

  const browser = await createStudioBrowserSession(studio.baseUrl);
  const captures: CaptureValidationResult[] = [];

  try {
    // 1. Start at `/career` with a genuinely empty Career Master.
    await browser.goto('/career');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-1-career-master-empty',
        expectedRoute: '/career',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          confirmedAchievements: 0,
          setupCompleted: true,
        },
        expectedVisibleTexts: [
          'Career Master',
          'No career source yet',
          'Import a document or paste its text to read it into structured items you can review.',
          'Or paste the text',
        ],
        highlight: {
          selector: '#main form[action="/career/paste"]',
          textContains: 'Or paste the text',
          stepBadge: 'Step 1',
          label: 'Career Master empty state & Paste source text form',
        },
        outputPaths: [
          path.join(helpDir, 'career-master-step-1.png'),
          path.join(helpDir, 'career-master.png'),
        ],
      }),
    );

    // 2. Paste career source text and confirm achieved items via the UI.
    await browser.fillAndSubmit('form[action="/career/paste"]', {
      text: SYNTHETIC_CAREER_RESUME_TEXT,
    });
    // Click confirm on the first achievement item row in Career Master.
    await browser.clickAndNavigate('[data-item-kind="achievement"] form[action*="/career/items/"][action$="/confirm"] button');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-2-confirm-achievements',
        expectedRoute: '/career',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          confirmedAchievements: 1,
          setupCompleted: true,
        },
        expectedVisibleTexts: [
          'Career Master',
          'Version 1',
          'Confirmed',
          'Usable in Tailor resume',
          'Nimbus Ledger',
        ],
        highlight: {
          selector: '[data-item-status="confirmed"], #main div[data-item-status]',
          textContains: 'Usable in Tailor resume',
          stepBadge: 'Step 2',
          label: 'Confirmed achievement with "Usable in Tailor resume" badge',
        },
        outputPaths: [path.join(helpDir, 'career-master-step-2.png')],
      }),
    );

    // 3. Navigate to Verified Claims (`/claims`) to inspect the empty truth store.
    await browser.goto('/claims');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-3-verified-claims-ledger',
        expectedRoute: '/claims',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          setupCompleted: true,
        },
        expectedVisibleTexts: [
          'Verified Claims',
          '0 verified · 0 to review',
          'Add a claim',
          'Nothing here',
          'Break a resume into claims',
        ],
        highlight: {
          selector: '#main header, #main .flex, a[href="/claims/new"]',
          textContains: 'Add a claim',
          stepBadge: 'Step 3',
          label: 'Verified Claims ledger & Add claim action',
        },
        outputPaths: [path.join(helpDir, 'career-master-step-3.png')],
      }),
    );

    // 4. Create a quantified proof-backed claim directly in `/claims/new` and verify it.
    await browser.goto('/claims/new');
    await browser.fillAndSubmit('form[action="/claims"]', {
      canonicalText:
        'Reduced p99 payment checkout latency by 42% across 18M daily transactions by redesigning PostgreSQL connection pooling in TypeScript.',
      type: 'achievement',
      role: 'Staff Backend Engineer',
      employer: 'Nimbus Ledger',
      project: 'Checkout Settlement Engine',
      startDate: '2022-01',
      endDate: '2026-03',
      skills: 'TypeScript\nNode.js\nPostgreSQL',
      approvedVariants: 'Cut checkout p99 latency 42% via PostgreSQL connection pooling.',
      evidenceNote: 'Verified benchmark telemetry and Q3 architecture review',
      externalUseAllowed: '1',
    });

    // On `/claims/:id`, verify the claim so it joins the audited ledger.
    await browser.clickAndNavigate('form[action*="/claims/"][action$="/move"] button');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-4-create-and-verify-claim',
        expectedRoute: '/claims/',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          setupCompleted: true,
        },
        expectedVisibleTexts: [
          'Verified',
          'Reduced p99 payment checkout latency by 42%',
          'Verified benchmark telemetry',
        ],
        highlight: {
          selector: '#main article, #main .rounded-lg, #main form',
          textContains: 'Verified',
          stepBadge: 'Step 4',
          label: 'Audited claim verified with benchmark telemetry evidence',
        },
        outputPaths: [path.join(helpDir, 'career-master-step-4.png')],
      }),
    );

    // 5. Navigate to `/resumes` to inspect the baseline resume and evidence boundary.
    await browser.goto('/resumes');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-5-resume-baseline-audit',
        expectedRoute: '/resumes',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          setupCompleted: true,
        },
        expectedVisibleTexts: [
          'Resumes',
          'Alex Rivera — Senior Backend Engineer',
          'Confirmed facts',
        ],
        highlight: {
          selector: '#main section, #main article, #main .rounded-lg, #main table',
          textContains: 'Alex Rivera — Senior Backend Engineer',
          stepBadge: 'Step 5',
          label: 'Baseline resume & confirmed factual background',
        },
        outputPaths: [path.join(helpDir, 'career-master-step-5.png')],
      }),
    );

    let videoPath: string | null = null;
    let vttPath: string | null = null;

    if (options.renderVideo ?? true) {
      const rendered = renderCareerMasterVideoAndVtt(captures, helpDir);
      videoPath = rendered.videoPath;
      vttPath = rendered.vttPath;
    }

    return {
      baseUrl: studio.baseUrl,
      studioDataDir: studio.studioDataDir,
      databasePort: studio.isolation.databasePort,
      captures,
      videoPath,
      vttPath,
    };
  } finally {
    await browser.close().catch(() => {});
    await studio.stop();
  }
}
