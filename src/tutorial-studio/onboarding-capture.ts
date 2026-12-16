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

export interface OnboardingCaptureOptions extends TutorialStudioOptions {
  outputDir?: string;
  renderVideo?: boolean;
}

export interface OnboardingCaptureReport {
  baseUrl: string;
  studioDataDir: string;
  databasePort: number | null;
  captures: CaptureValidationResult[];
  videoPath: string | null;
  vttPath: string | null;
}

const ONBOARDING_SCENE_COACHING: readonly (readonly string[])[] = [
  // Scene 1: Connect an AI Engine
  [
    "Welcome to Renaski. Let's walk through setting up your personalized career navigation system from start to finish.",
    "The first step is connecting an AI provider. Renaski supports Anthropic Claude, OpenAI, and local models via Ollama. Select your engine and save your key.",
    "All your credentials stay encrypted right here on your machine. Renaski never transmits your keys or profile to third-party tracking services.",
    "Once your engine connects, click Continue to define your target roles and technical background.",
  ],
  // Scene 2: Profile & Core Stack
  [
    "Now, tell Renaski about the roles you're targeting and the core technologies you work with.",
    "Specify your required stack, like TypeScript, Node.js, PostgreSQL, and AWS, along with your target seniority levels.",
    "You can also list nice-to-have technologies as well as skip keywords to automatically filter out irrelevant openings.",
    "A focused profile helps Renaski score matches accurately so you only spend time on roles that genuinely fit.",
  ],
  // Scene 3: Residence, Remote & Salary Floor
  [
    "Next, let's set your location and work terms. Choose your country of residence and whether you're open to remote or hybrid positions.",
    "Set your minimum base salary floor and currency so low-compensation postings are filtered out before they reach your inbox.",
    "You can also record non-negotiable deal-breakers—such as unpaid take-home assignments or round-the-clock on-call rotations.",
    "These rules act as automated guardrails, keeping your job hunt aligned with your professional standards.",
  ],
  // Scene 4: Career Master & Quantified Achievements
  [
    "In step four, build your career foundation by importing your past experience into Career Master.",
    "Renaski extracts your key accomplishments and tags them with evidence levels, making them ready to cite as verified facts.",
    "Confirm your top achievements so our tailoring engine can seamlessly draw on real evidence when tailoring your resumes.",
    "Take a moment to review each item. Having three to five verified accomplishments gives you an immediate head start.",
  ],
  // Scene 5: Initial Search & Scored Matches
  [
    "Now that your profile and career evidence are set, Renaski runs an initial search across job boards and hiring channels.",
    "Each discovered position is evaluated against your required stack, seniority, compensation floor, and deal-breakers.",
    "Top matching roles receive a clear fit score from zero to one hundred, complete with matched skills and identified gaps.",
    "This lets you instantly spot your highest-probability opportunities without sifting through hundreds of postings manually.",
  ],
  // Scene 6: Daily Routine & Landing on Today
  [
    "Finally, configure your background watch routine to stay ahead of new postings without living in job boards.",
    "Set an hourly fetching window during your work week and choose whether you'd like a morning digest or instant alerts.",
    "Click Finish Setup to activate your routine and land directly on your daily Today workspace.",
    "From here, Renaski gives you one recommended next action every morning. You're now fully set up to navigate your career with confidence.",
  ],
];

function buildSceneCoachingParts(stepIndex: number): string[] {
  const parts = ONBOARDING_SCENE_COACHING[stepIndex];
  if (parts) return [...parts];
  const guide = guideById('getting-started');
  const step = guide?.steps[stepIndex];
  return [step?.title ?? 'Getting Started', step?.text ?? '', step?.detail ?? '', 'Verify every field before moving to the next step.'];
}

function renderOnboardingVideoAndVtt(
  captures: readonly CaptureValidationResult[],
  helpDir: string,
): { videoPath: string; vttPath: string } {
  const guide = guideById('getting-started');
  if (!guide || !guide.video) throw new Error('getting-started video spec missing');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-onboarding-video-'));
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

    const videoPath = path.join(helpDir, 'plan-day.webm');
    const vttPath = path.join(helpDir, 'plan-day.vtt');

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
 * Executes the complete First-Time User / Getting Started flow in an isolated
 * Tutorial Studio instance using headless Chrome, validating every route, DB
 * state, and visible DOM assertion before capturing screenshots and rendering
 * the synchronized 1080p tutorial video.
 */
export async function runOnboardingTutorialCapture(
  options: OnboardingCaptureOptions = {},
): Promise<OnboardingCaptureReport> {
  const helpDir = path.resolve(options.outputDir ?? path.join(process.cwd(), 'src/web/public/help'));
  fs.mkdirSync(helpDir, { recursive: true });

  const studio = await startTutorialStudio({
    ...options,
    initialScenario: 'new_user',
    allowFallbackPort: options.allowFallbackPort ?? true,
  });

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createStudioBrowserSession } = require('./browser-capture') as typeof import('./browser-capture');
  const {
    SYNTHETIC_CAREER_RESUME_TEXT,
    SYNTHETIC_STUDIO_API_KEY,
    seedOnboardingSearchAndMatches,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
  } = require('./fixtures') as typeof import('./fixtures');

  const browser = await createStudioBrowserSession(studio.baseUrl);
  const captures: CaptureValidationResult[] = [];

  try {
    // 1. Start at `/` as a brand-new user -> verify redirect to `/welcome` (0 of 8 steps done),
    // then connect the AI engine via `POST /welcome/ai/key` and capture Step 1 (1 of 8 steps done).
    await browser.goto('/');
    await browser.fillAndSubmit('form[action="/welcome/ai/key"]', {
      provider: 'anthropic_api',
      key: SYNTHETIC_STUDIO_API_KEY,
    });

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-1-connect-ai',
        expectedRoute: '/welcome?step=ai',
        expectedUserState: {
          aiReady: true,
          profileReady: false,
          placeSet: false,
          confirmedAchievements: 0,
          jobCount: 0,
          scoredCount: 0,
          routineSet: false,
          setupCompleted: false,
          doneStepCount: 2,
        },
        expectedVisibleTexts: [
          'Welcome to Renaski - Career Navigation System',
          '2 of 8 steps done',
          'Step 1 — Connect an AI',
          'done',
          'Anthropic API',
          'Anthropic API key saved.',
        ],
        highlight: {
          selector: '#main section, #main .rounded-lg',
          textContains: 'Step 1 — Connect an AI',
          stepBadge: 'Step 1',
          label: 'Connected AI engine & Continue',
        },
        outputPaths: [
          path.join(helpDir, 'getting-started-step-1.png'),
          path.join(helpDir, 'getting-started.png'),
        ],
      }),
    );

    // 2. Advance to Step 2 (`POST /welcome/ai/continue` -> `/welcome?step=profile`),
    // submit target stack, role types, and seniority (`POST /welcome/profile`),
    // and open `/welcome?step=profile` to verify and capture Step 2 (3 of 8 steps done).
    await browser.clickAndNavigate('form[action="/welcome/ai/continue"] button');
    await browser.fillAndSubmit('form[action="/welcome/profile"]', {
      stackRequired: 'TypeScript, Node.js, PostgreSQL, AWS',
      roleTypes: 'Backend Engineer, Platform Engineer',
      seniority: ['senior', 'staff'],
    });
    await browser.goto('/welcome?step=profile');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-2-profile-stack',
        expectedRoute: '/welcome?step=profile',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: false,
          confirmedAchievements: 0,
          jobCount: 0,
          scoredCount: 0,
          routineSet: false,
          setupCompleted: false,
          doneStepCount: 3,
        },
        expectedVisibleTexts: [
          '3 of 8 steps done',
          'Step 2 — Tell us about you',
          'done',
          'Backend Engineer / Platform Engineer',
          'TypeScript, Node.js, PostgreSQL, AWS',
        ],
        highlight: {
          selector: '#main section, #main .rounded-lg',
          textContains: 'Step 2 — Tell us about you',
          stepBadge: 'Step 2',
          label: 'Configured search profile & required stack',
        },
        outputPaths: [path.join(helpDir, 'getting-started-step-2.png')],
      }),
    );

    // 3. Navigate to Step 3 (`/welcome?step=place`), fill residence, workplace, salary floor,
    // and deal-breakers (`POST /welcome/place`), then inspect `/welcome?step=place` (4 of 8 steps done).
    await browser.goto('/welcome?step=place');
    await browser.fillAndSubmit('form[action="/welcome/place"]', {
      residence: 'US',
      relocation: 'no',
      countries: 'United States',
      workplace: ['REMOTE', 'HYBRID'],
      minSalaryAmount: '165000',
      minSalaryCurrency: 'USD',
      minSalaryPeriod: 'year',
      dealBreakers: 'unpaid take-home\n24/7 on-call',
    });
    await browser.goto('/welcome?step=place');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-3-place-and-salary',
        expectedRoute: '/welcome?step=place',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          confirmedAchievements: 0,
          jobCount: 0,
          scoredCount: 0,
          routineSet: false,
          setupCompleted: false,
          doneStepCount: 4,
        },
        expectedVisibleTexts: [
          '4 of 8 steps done',
          'Step 3 — Where and on what terms',
          'done',
          'United States',
          'Remote',
          'Hybrid',
        ],
        highlight: {
          selector: '#main section, #main .rounded-lg',
          textContains: 'Step 3 — Where and on what terms',
          stepBadge: 'Step 3',
          label: 'Residence, Remote/Hybrid & $165k salary floor',
        },
        outputPaths: [path.join(helpDir, 'getting-started-step-3.png')],
      }),
    );

    // 4. Navigate to Step 4 (`/welcome?step=career`), paste synthetic resume text into Career Master
    // (`POST /welcome/career/paste`), and confirm 3 quantified achievements in the browser (5 of 8 steps done).
    await browser.goto('/welcome?step=career');
    await browser.fillAndSubmit('form[action="/welcome/career/paste"]', {
      text: SYNTHETIC_CAREER_RESUME_TEXT,
    });
    for (let c = 0; c < 3; c++) {
      await browser.clickAndNavigate('form[action*="/welcome/career/items/"][action$="/confirm"] button');
    }

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-4-career-master',
        expectedRoute: '/welcome?step=career',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          confirmedAchievements: 3,
          jobCount: 0,
          scoredCount: 0,
          routineSet: false,
          setupCompleted: false,
          doneStepCount: 5,
        },
        expectedVisibleTexts: [
          '5 of 8 steps done',
          'Step 4 — Your proven achievements',
          'done',
          '3 of 3',
          'achievements confirmed.',
        ],
        highlight: {
          selector: '#main section, #main .rounded-lg',
          textContains: 'Step 4 — Your proven achievements',
          stepBadge: 'Step 4',
          label: '3 of 3 Career Master achievements confirmed',
        },
        outputPaths: [path.join(helpDir, 'getting-started-step-4.png')],
      }),
    );

    // 5. Complete Steps 5–7 by seeding the deterministic test-search and match-scoring results
    // and navigating to `/welcome?step=matches` (7 of 8 steps done).
    await seedOnboardingSearchAndMatches(studio.prisma, { scoreMatches: true });
    await browser.goto('/welcome?step=matches');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-5-scored-matches',
        expectedRoute: '/welcome?step=matches',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          confirmedAchievements: 3,
          jobCount: 6,
          scoredCount: 6,
          routineSet: false,
          setupCompleted: false,
          doneStepCount: 7,
        },
        expectedVisibleTexts: [
          '7 of 8 steps done',
          'Step 7 — See your first matches',
          'done',
          '4 of 6',
          'Staff Backend Engineer — Distributed Storage',
          'Acme Cloud',
          '92',
          'Northwind Payments',
          '88',
        ],
        highlight: {
          selector: '#main section, #main .rounded-lg',
          textContains: 'Step 7 — See your first matches',
          stepBadge: 'Step 5',
          label: 'Ranked matches (92, 88, 84, 79 fit)',
        },
        outputPaths: [path.join(helpDir, 'getting-started-step-5.png')],
      }),
    );

    // 6. Complete Step 8 (`POST /welcome/routine`) -> lands on `/welcome` Ready screen (8 of 8 done),
    // then click "Start the hourly watch" (`POST /welcome/finish`) -> lands on `/` (`TodayPage`)!
    await browser.goto('/welcome?step=routine');
    await browser.fillAndSubmit('form[action="/welcome/routine"]', {
      timezone: 'America/New_York',
      fetchEvery: 'hour',
      fetchFrom: '8',
      fetchTo: '20',
      alertMode: 'digest',
      digestAt: '9',
    });
    await browser.clickAndNavigate('form[action="/welcome/finish"] button');

    captures.push(
      await browser.assertAndCaptureFrame({
        stepId: 'step-6-finish-and-today',
        expectedRoute: '/',
        expectedUserState: {
          aiReady: true,
          profileReady: true,
          placeSet: true,
          confirmedAchievements: 3,
          jobCount: 6,
          scoredCount: 6,
          routineSet: true,
          setupCompleted: true,
          doneStepCount: 8,
        },
        expectedVisibleTexts: [
          'Today',
          'Setup complete — the hourly watch is on.',
          'Staff Backend Engineer — Distributed Storage',
          'Acme Cloud',
        ],
        highlight: {
          selector: '#main section, #main .rounded-lg',
          textContains: 'Recommended next',
          stepBadge: 'Step 6',
          label: 'Live Today workspace & recommended next step',
        },
        outputPaths: [
          path.join(helpDir, 'getting-started-step-6.png'),
          path.join(helpDir, 'plan-day.png'),
        ],
      }),
    );

    let videoPath: string | null = null;
    let vttPath: string | null = null;
    if (options.renderVideo !== false) {
      const rendered = renderOnboardingVideoAndVtt(captures, helpDir);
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
    try {
      await browser.close();
    } finally {
      await studio.stop();
    }
  }
}
