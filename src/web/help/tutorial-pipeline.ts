import type { Guide, GuideCategory, GuideKind } from './guides';

export interface DiscoveredFeature {
  id: string;
  area: 'today' | 'opportunities' | 'career' | 'interviews' | 'progress' | 'manage';
  category: GuideCategory;
  name: string;
  primaryRoutes: string[];
  uiControls: string[];
  guardrails: string[];
}

export interface WorkflowScenario {
  guideId: string;
  featureId: string;
  kind: GuideKind;
  persona: string;
  demoGoal: string;
  routeSequence: string[];
  safeDemoData: Record<string, string>;
}

export interface VideoCaptionCue {
  index: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
  chapterLabel?: string;
}

export interface VideoSceneSpec {
  sceneIndex: number;
  title: string;
  route: string;
  durationSeconds: number;
  narration: string;
  screenshotFile: string;
  zoomRegion: {
    xPct: number;
    yPct: number;
    widthPct: number;
    heightPct: number;
    focusLabel: string;
  };
}

export interface TutorialScript {
  guideId: string;
  title: string;
  kind: GuideKind;
  totalDurationSeconds: number;
  targetResolution: { width: 1920; height: 1080 };
  minUiFrameOccupancyPct: number;
  scenes: VideoSceneSpec[];
  cues: VideoCaptionCue[];
}

export interface GuideQualityReport {
  guideId: string;
  valid: boolean;
  issues: string[];
}

const DURATION_BOUNDS_MINUTES: Record<GuideKind, { min: number; max: number }> = {
  'quick-tip': { min: 1, max: 2 },
  'feature-tutorial': { min: 3, max: 6 },
  'complete-workflow': { min: 6, max: 12 },
};

const VIDEO_DURATION_BOUNDS_SECONDS: Record<GuideKind, { min: number; max: number }> = {
  'quick-tip': { min: 60, max: 120 },
  'feature-tutorial': { min: 180, max: 360 },
  'complete-workflow': { min: 360, max: 720 },
};

/**
 * Stage 1: Feature discovery across Renaski's 5 primary Flightpath modes + Manage.
 */
export function discoverProductFeatures(): DiscoveredFeature[] {
  return [
    {
      id: 'flightpath-today',
      area: 'today',
      category: 'start',
      name: 'Today Command Center & Getting Started Checklist',
      primaryRoutes: ['/today', '/welcome', '/help'],
      uiControls: ['Today Hero Action', 'Getting Started Checklist', 'Top Priorities', 'Upcoming Interviews'],
      guardrails: ['Local-first storage', 'No automatic external actions on page load'],
    },
    {
      id: 'flightpath-navigation',
      area: 'today',
      category: 'start',
      name: 'Career Flightpath 5-Mode Shell & Progress Overview',
      primaryRoutes: ['/today', '/jobs', '/resumes', '/interviews', '/progress', '/manage'],
      uiControls: ['Primary Flightpath Navigation', 'Paste a Job (/jobs/new)', 'Language Switcher', 'Contextual ? Help'],
      guardrails: ['Preserves all legacy routes and bookmarks', 'Single primary navigation landmark'],
    },
    {
      id: 'search-preferences-sources',
      area: 'opportunities',
      category: 'jobs',
      name: 'Search Preferences, Role Families & Company Sources',
      primaryRoutes: ['/settings?tab=profile', '/companies', '/sources'],
      uiControls: ['Target Titles & Core Skills', 'Work Arrangement & Locations', 'Company Careers Page Discovery', 'Fetch Now'],
      guardrails: ['Read-only board fetching', 'Never submits applications automatically'],
    },
    {
      id: 'opportunities-workspace',
      area: 'opportunities',
      category: 'jobs',
      name: 'Opportunities List, Pipeline Board & Manual Role Capture',
      primaryRoutes: ['/jobs', '/jobs/new', '/board', '/applications'],
      uiControls: ['Paste a Job Form', 'Match Score Breakdown', 'Pipeline Stage Columns', 'Next Follow-up Date'],
      guardrails: ['Manual stage transitions', 'Every outbound follow-up requires human approval'],
    },
    {
      id: 'career-master-verified-claims',
      area: 'career',
      category: 'resume',
      name: 'Career Master Vault & Verified Claims Evidence Boundary',
      primaryRoutes: ['/career', '/claims', '/resumes'],
      uiControls: ['Career Master Experience Editor', 'Verified Claims Ledger', 'Resume Health Scan', 'LinkedIn CSV Profile Check'],
      guardrails: ['Strict separation between Career Master and Verified Claims', 'No unverified AI metric invention'],
    },
    {
      id: 'evidence-backed-tailoring',
      area: 'career',
      category: 'resume',
      name: 'End-to-End Resume Tailoring, Cover Letter & Manual Application Pack',
      primaryRoutes: ['/resumes', '/target', '/letter', '/applications'],
      uiControls: ['Target Resume Generator', 'Requirement-to-Claim Diff', 'Cover Letter Studio', 'Manual Application Pack'],
      guardrails: ['Only cites evidence from Career Master and Verified Claims', 'User always submits application manually'],
    },
    {
      id: 'storytelling-star-bank',
      area: 'interviews',
      category: 'interviews',
      name: 'STAR Story Bank, AI Story Drafting & Per-Round Story Packs',
      primaryRoutes: ['/interviews/stories', '/interviews'],
      uiControls: ['STAR Story Editor', 'Generate Story from Career Master', 'Competency Tags', 'Round Story Pack Builder'],
      guardrails: ['Grounds stories in real roles and verified outcomes', 'Editable before interview use'],
    },
    {
      id: 'interview-prep-rehearsal-speakapp',
      area: 'interviews',
      category: 'interviews',
      name: 'Interview Prep Packs, Timed Practice Sessions & Interview Inbox Debriefs',
      primaryRoutes: ['/interviews', '/interviews/speakapp', '/settings/speakapp'],
      uiControls: ['Round Prep Pack', 'Timed Practice Prompt & Rubric', 'Interview Inbox', 'Post-Interview Debrief & Follow-up'],
      guardrails: ['Explicit user-triggered recording refresh in /interviews/speakapp', '/settings/speakapp is OAuth connection only'],
    },
    {
      id: 'manage-governance-ai',
      area: 'manage',
      category: 'manage',
      name: 'Manage Hub: Source Health, Approvals Queue & AI Cost/Privacy Controls',
      primaryRoutes: ['/manage', '/sources', '/approvals', '/ai', '/settings'],
      uiControls: ['Source Hub Monitor', 'Pending Approvals Queue', 'AI Provider & Token Ledger', 'Settings & Privacy'],
      guardrails: ['Zero unapproved outbound messages', 'Transparent per-run AI token and cost tracking'],
    },
  ];
}

/**
 * Stage 2: Workflow mapping for a given guide with safe demo data.
 */
export function mapWorkflowScenario(guide: Guide): WorkflowScenario {
  const routeSequence = Array.from(
    new Set(
      guide.steps
        .map((s) => s.href)
        .filter((href): href is string => Boolean(href && href.startsWith('/'))),
    ),
  );
  return {
    guideId: guide.id,
    featureId: guide.category,
    kind: guide.kind,
    persona: 'Senior Product / Engineering Candidate managing an active search',
    demoGoal: guide.objectives[0] ?? guide.summary,
    routeSequence: routeSequence.length > 0 ? routeSequence : ['/today'],
    safeDemoData: {
      candidateName: 'Alex Morgan',
      targetRole: 'Staff Product Engineer',
      demoCompany: 'Acme Cloud Systems',
      verifiedMetric: 'Reduced p95 checkout latency by 38% across 14M daily requests',
      interviewRound: 'Hiring Manager & System Architecture Deep Dive',
    },
  };
}

/**
 * Stage 3: Detailed script, scene breakdown, and synchronized caption cues.
 */
export function buildTutorialScript(guide: Guide): TutorialScript {
  const totalSeconds = guide.video?.durationSeconds ?? guide.durationMinutes * 60;
  const stepCount = Math.max(1, guide.steps.length);
  const perStepSeconds = Math.floor(totalSeconds / stepCount);

  const scenes: VideoSceneSpec[] = guide.steps.map((step, idx) => {
    const isLast = idx === stepCount - 1;
    const durationSeconds = isLast
      ? totalSeconds - perStepSeconds * (stepCount - 1)
      : perStepSeconds;
    return {
      sceneIndex: idx + 1,
      title: step.title,
      route: step.href ?? guide.screen ?? '/today',
      durationSeconds,
      narration: `${step.title}. ${step.text} ${step.detail}`,
      screenshotFile: step.image ?? guide.video?.poster ?? guide.image ?? '/static/help/getting-started.png',
      zoomRegion: {
        xPct: 4,
        yPct: 6,
        widthPct: 92,
        heightPct: 88,
        focusLabel: step.highlight ?? step.uiPath ?? step.title,
      },
    };
  });

  const cues: VideoCaptionCue[] = [];
  let cursor = 0;
  scenes.forEach((scene, idx) => {
    const sentences = [
      `${scene.title}: ${guide.steps[idx]?.text ?? ''}`.trim(),
      (guide.steps[idx]?.detail ?? '').trim(),
      guide.steps[idx]?.highlight ? `Focus area: ${guide.steps[idx]?.highlight}` : '',
    ].filter(Boolean);

    const sliceSeconds = Math.max(4, Math.floor(scene.durationSeconds / sentences.length));
    sentences.forEach((sentence, sIdx) => {
      const startSeconds = cursor + sIdx * sliceSeconds;
      const endSeconds =
        sIdx === sentences.length - 1
          ? cursor + scene.durationSeconds
          : startSeconds + sliceSeconds;
      cues.push({
        index: cues.length + 1,
        startSeconds,
        endSeconds,
        text: sentence,
        chapterLabel: sIdx === 0 ? scene.title : undefined,
      });
    });
    cursor += scene.durationSeconds;
  });

  return {
    guideId: guide.id,
    title: guide.title,
    kind: guide.kind,
    totalDurationSeconds: totalSeconds,
    targetResolution: { width: 1920, height: 1080 },
    minUiFrameOccupancyPct: 90,
    scenes,
    cues,
  };
}

function formatVttTimestamp(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return `${hh}:${mm}:${ss}.000`;
}

/**
 * Stage 4: Format synchronized WebVTT subtitle file from caption cues.
 */
export function formatWebVtt(cues: VideoCaptionCue[]): string {
  const lines: string[] = ['WEBVTT', ''];
  for (const cue of cues) {
    lines.push(String(cue.index));
    lines.push(`${formatVttTimestamp(cue.startSeconds)} --> ${formatVttTimestamp(cue.endSeconds)}`);
    lines.push(cue.text);
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Stage 5: Quality validation gate ensuring tutorials and videos meet Help Center 2.0 standards.
 */
export function validateGuideQuality(guide: Guide, allGuideIds?: Set<string>): GuideQualityReport {
  const issues: string[] = [];
  const durationRange = DURATION_BOUNDS_MINUTES[guide.kind];

  if (
    guide.durationMinutes < durationRange.min ||
    guide.durationMinutes > durationRange.max
  ) {
    issues.push(
      `durationMinutes (${guide.durationMinutes}) outside ${guide.kind} range ${durationRange.min}-${durationRange.max} min`,
    );
  }

  if (guide.objectives.length < 2) {
    issues.push('Guide must define at least 2 clear learning objectives');
  }
  if (guide.prerequisites.length < 1) {
    issues.push('Guide must define at least 1 prerequisite');
  }
  if (guide.steps.length < 5) {
    issues.push(`Guide has ${guide.steps.length} steps; must include at least 5 thorough steps`);
  }

  guide.steps.forEach((step, index) => {
    if (!step.title.trim()) issues.push(`Step ${index + 1} missing title`);
    if (step.text.trim().length < 30) issues.push(`Step ${index + 1} instruction text is too shallow`);
    if (step.detail.trim().length < 40) issues.push(`Step ${index + 1} detail explanation is too shallow`);
    if (!step.uiPath.trim()) issues.push(`Step ${index + 1} missing real UI breadcrumb path (uiPath)`);
    if (step.href && !step.href.startsWith('/')) {
      issues.push(`Step ${index + 1} href "${step.href}" must be an internal route starting with /`);
    }
  });

  if (
    !guide.example.title.trim() ||
    !guide.example.scenario.trim() ||
    !guide.example.input.trim() ||
    !guide.example.outcome.trim()
  ) {
    issues.push('Guide must include a complete practical example (title, scenario, input, outcome)');
  }

  if (guide.expectedResults.length < 2) {
    issues.push('Guide must list at least 2 expected results');
  }
  if (guide.troubleshooting.length < 2) {
    issues.push('Guide must include at least 2 common mistakes & troubleshooting entries');
  }
  if (guide.tips.length < 2) {
    issues.push('Guide must include at least 2 pro tips');
  }
  if (guide.relatedIds.length < 2) {
    issues.push('Guide must link to at least 2 related guides');
  }

  if (allGuideIds) {
    for (const rel of guide.relatedIds) {
      if (rel === guide.id) issues.push(`Guide cannot reference itself in relatedIds (${rel})`);
      if (!allGuideIds.has(rel)) issues.push(`Unknown related guide ID "${rel}"`);
    }
  }

  if (guide.video) {
    const videoBounds = VIDEO_DURATION_BOUNDS_SECONDS[guide.kind];
    if (
      guide.video.durationSeconds < videoBounds.min ||
      guide.video.durationSeconds > videoBounds.max
    ) {
      issues.push(
        `Video durationSeconds (${guide.video.durationSeconds}s) outside ${guide.kind} range ${videoBounds.min}-${videoBounds.max}s`,
      );
    }
    const roundedVideoMinutes = Math.round(guide.video.durationSeconds / 60);
    if (Math.abs(guide.durationMinutes - roundedVideoMinutes) > 1) {
      issues.push(
        `durationMinutes (${guide.durationMinutes}m) does not match video.durationSeconds (${guide.video.durationSeconds}s / ~${roundedVideoMinutes}m)`,
      );
    }
    if (!guide.video.src.startsWith('/static/help/') || !guide.video.src.endsWith('.webm')) {
      issues.push(`Invalid video src "${guide.video.src}"`);
    }
    if (!guide.video.poster.startsWith('/static/help/') || !guide.video.poster.endsWith('.png')) {
      issues.push(`Invalid video poster "${guide.video.poster}"`);
    }
    if (!guide.video.captions.startsWith('/static/help/') || !guide.video.captions.endsWith('.vtt')) {
      issues.push(`Invalid video captions "${guide.video.captions}"`);
    }
    if (guide.video.chapters.length < 3) {
      issues.push('Video walkthrough must include at least 3 chapter markers');
    }
  }

  return {
    guideId: guide.id,
    valid: issues.length === 0,
    issues,
  };
}

export function validateAllGuides(guides: readonly Guide[]): GuideQualityReport[] {
  const idSet = new Set(guides.map((g) => g.id));
  return guides.map((g) => validateGuideQuality(g, idSet));
}
