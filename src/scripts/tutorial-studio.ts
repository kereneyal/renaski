import {
  DEFAULT_STUDIO_DATA_DIR,
  TUTORIAL_STUDIO_PORT,
  verifyStudioIsolation,
} from '../tutorial-studio/isolation';
import type { StudioScenarioId } from '../tutorial-studio/fixtures';
import { startTutorialStudio } from '../tutorial-studio/launcher';
import { runCareerMasterTutorialCapture } from '../tutorial-studio/career-master-capture';
import { runOnboardingTutorialCapture } from '../tutorial-studio/onboarding-capture';

const STUDIO_SCENARIOS: readonly StudioScenarioId[] = [
  'new_user',
  'partially_onboarded',
  'active_user',
  'feature_career_master',
  'feature_tailor_resume',
  'feature_interview_practice',
];

function isScenario(value: unknown): value is StudioScenarioId {
  return typeof value === 'string' && (STUDIO_SCENARIOS as readonly string[]).includes(value);
}

const say = (line = '') => process.stdout.write(`${line}\n`);

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'capture-onboarding';
  const arg = process.argv[3];

  if (command === 'verify') {
    const report = verifyStudioIsolation({
      studioDataDir: DEFAULT_STUDIO_DATA_DIR,
      webPort: TUTORIAL_STUDIO_PORT,
      webHost: '127.0.0.1',
      secretStoreKind: 'file',
    });
    say(JSON.stringify(report, null, 2));
    return;
  }

  if (command === 'reset') {
    const scenario: StudioScenarioId = isScenario(arg) ? arg : 'new_user';
    const studio = await startTutorialStudio({
      studioDataDir: DEFAULT_STUDIO_DATA_DIR,
      webPort: TUTORIAL_STUDIO_PORT,
      initialScenario: scenario,
      allowFallbackPort: true,
    });
    try {
      say(`✓ Tutorial Studio reset to "${scenario}" in ${studio.studioDataDir} (DB port ${studio.isolation.databasePort})`);
    } finally {
      await studio.stop();
    }
    return;
  }

  if (command === 'start') {
    const scenario: StudioScenarioId = isScenario(arg) ? arg : 'new_user';
    const studio = await startTutorialStudio({
      studioDataDir: DEFAULT_STUDIO_DATA_DIR,
      webPort: TUTORIAL_STUDIO_PORT,
      initialScenario: scenario,
      allowFallbackPort: false,
    });
    say(`Tutorial Studio running at ${studio.baseUrl} (scenario: ${scenario})`);
    say(`Isolated data dir: ${studio.studioDataDir}`);
    say(`Isolated Postgres port: ${studio.isolation.databasePort}`);
    const shutdown = () => {
      void studio.stop().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  if (command === 'capture-onboarding') {
    say('Starting isolated Tutorial Studio onboarding capture...');
    const report = await runOnboardingTutorialCapture({
      studioDataDir: DEFAULT_STUDIO_DATA_DIR,
      webPort: TUTORIAL_STUDIO_PORT,
      allowFallbackPort: true,
      renderVideo: true,
    });
    say(`✓ Captured ${report.captures.length} validated onboarding steps from ${report.baseUrl}`);
    for (const c of report.captures) {
      say(`  - ${c.stepId}: route=${c.verifiedRoute} doneSteps=${c.verifiedUserState.doneStepCount} -> ${c.outputPaths.map((p) => p.split('/').pop()).join(', ')}`);
    }
    if (report.videoPath) say(`✓ Video rendered: ${report.videoPath}`);
    if (report.vttPath) say(`✓ Captions written: ${report.vttPath}`);
    return;
  }

  if (command === 'capture-career-master') {
    say('Starting isolated Tutorial Studio Career Master capture...');
    const report = await runCareerMasterTutorialCapture({
      studioDataDir: DEFAULT_STUDIO_DATA_DIR,
      webPort: TUTORIAL_STUDIO_PORT,
      allowFallbackPort: true,
      renderVideo: true,
    });
    say(`✓ Captured ${report.captures.length} validated Career Master steps from ${report.baseUrl}`);
    for (const c of report.captures) {
      say(`  - ${c.stepId}: route=${c.verifiedRoute} -> ${c.outputPaths.map((p) => p.split('/').pop()).join(', ')}`);
    }
    if (report.videoPath) say(`✓ Video rendered: ${report.videoPath}`);
    if (report.vttPath) say(`✓ Captions written: ${report.vttPath}`);
    return;
  }

  throw new Error(
    `Unknown command "${command}". Expected: verify | reset [${STUDIO_SCENARIOS.join('|')}] | start [scenario] | capture-onboarding | capture-career-master`,
  );
}

main().catch((err: unknown) => {
  process.stderr.write(`Tutorial Studio FAILED: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
