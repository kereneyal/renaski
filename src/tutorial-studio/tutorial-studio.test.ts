import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { PrismaClient } from '../generated/prisma/client';
import { draftItemsFromText, isAchievedResult } from '../career/model';
import { guideById } from '../web/help/guides';
import { SECRET_STORE_ENV } from '../secrets/store';
import { findLocalServers, setLocalServerDiscovery } from '../server-models';
import {
  CaptureValidationError,
  createStudioBrowserSession,
} from './browser-capture';
import {
  STUDIO_SCENARIO_IDS,
  SYNTHETIC_CAREER_RESUME_TEXT,
  SYNTHETIC_STUDIO_API_KEY,
  assertDatabaseIsStudioSafe,
  isStudioScenarioId,
  resetStudioScenario,
  seedOnboardingSearchAndMatches,
} from './fixtures';
import {
  DEFAULT_POSTGRES_PORT,
  DEFAULT_STUDIO_DATA_DIR,
  PRODUCTION_WEB_PORT,
  QA_WEB_PORT,
  STUDIO_ENVIRONMENT_ID,
  STUDIO_MARKER_FILENAME,
  STUDIO_SYNTHETIC_MARKER,
  TUTORIAL_STUDIO_PORT,
  TutorialStudioIsolationError,
  buildStudioEnv,
  readStudioMarker,
  studioMarkerPath,
  verifyStudioIsolation,
  writeStudioMarker,
} from './isolation';
import { startTutorialStudio } from './launcher';
import { runCareerMasterTutorialCapture } from './career-master-capture';
import { runOnboardingTutorialCapture } from './onboarding-capture';
import {
  DEFAULT_ENGLISH_VOICE,
  DEFAULT_ENGLISH_RATE,
  DEFAULT_HEBREW_VOICE,
  DEFAULT_HEBREW_RATE,
  DEFAULT_TUTORIAL_VOICE,
  DEFAULT_TUTORIAL_VOICE_RATE,
  detectLanguage,
  applyPronunciationOverrides,
  resolveEdgeTtsCommand,
  resolvePiperCommand,
  EdgeTtsProvider,
  PiperTtsProvider,
  SilentFallbackProvider,
  TtsSynthesisError,
  synthesizeSpeech,
  writeSilentWavBuffer,
  probeWavDurationSeconds,
} from './voice-synth';

function makeTempStudioDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-tutorial-studio-test-'));
}

test('verifyStudioIsolation accepts an isolated tutorial-studio directory, port 3002, and file secret store', () => {
  const dir = makeTempStudioDir();
  try {
    const marker = writeStudioMarker(dir, TUTORIAL_STUDIO_PORT);
    assert.equal(marker.environment, STUDIO_ENVIRONMENT_ID);
    assert.equal(marker.isolated, true);
    assert.equal(marker.webPort, TUTORIAL_STUDIO_PORT);
    assert.ok(fs.existsSync(studioMarkerPath(dir)));
    assert.deepEqual(readStudioMarker(dir), marker);

    const dbPort = 55432;
    const dbPassword = 'studio-test-password-123456';
    fs.writeFileSync(
      path.join(dir, 'db.json'),
      JSON.stringify({ port: dbPort, user: 'applypack', password: dbPassword }),
      'utf8',
    );

    const report = verifyStudioIsolation({
      studioDataDir: dir,
      webPort: TUTORIAL_STUDIO_PORT,
      webHost: '127.0.0.1',
      secretStoreKind: 'file',
      databaseUrl: `postgresql://applypack:${dbPassword}@127.0.0.1:${dbPort}/postgres`,
    });

    assert.equal(report.isolated, true);
    assert.equal(report.webPort, TUTORIAL_STUDIO_PORT);
    assert.equal(report.secretStoreKind, 'file');
    assert.equal(report.databasePort, dbPort);
    assert.equal(report.markerVerified, true);
    assert.ok(DEFAULT_STUDIO_DATA_DIR.includes('tutorial-studio'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyStudioIsolation fails closed on production data dir, repo root, QA dir, and unmarked non-empty dirs', () => {
  const fakeHome = '/Users/testuser';
  const prodDir = '/Users/testuser/Library/Application Support/Renaski';

  // 1. Relative path
  assert.throws(
    () =>
      verifyStudioIsolation({
        studioDataDir: 'relative/tutorial-studio',
        webPort: TUTORIAL_STUDIO_PORT,
        secretStoreKind: 'file',
      }),
    TutorialStudioIsolationError,
  );

  // 2. Missing tutorial-studio marker in path name
  assert.throws(
    () =>
      verifyStudioIsolation({
        studioDataDir: '/tmp/renaski-other-folder',
        webPort: TUTORIAL_STUDIO_PORT,
        secretStoreKind: 'file',
      }),
    TutorialStudioIsolationError,
  );

  // 3. Overlaps production data directory
  assert.throws(
    () =>
      verifyStudioIsolation({
        studioDataDir: path.join(prodDir, 'tutorial-studio'),
        webPort: TUTORIAL_STUDIO_PORT,
        secretStoreKind: 'file',
        platform: 'darwin',
        homedir: fakeHome,
      }),
    TutorialStudioIsolationError,
  );

  // 4. Inside repository root
  assert.throws(
    () =>
      verifyStudioIsolation({
        studioDataDir: path.join(process.cwd(), 'tutorial-studio-local'),
        webPort: TUTORIAL_STUDIO_PORT,
        secretStoreKind: 'file',
      }),
    TutorialStudioIsolationError,
  );

  // 5. Overlaps QA environment path
  assert.throws(
    () =>
      verifyStudioIsolation({
        studioDataDir: '/tmp/renaski-qa-tutorial-studio',
        webPort: TUTORIAL_STUDIO_PORT,
        secretStoreKind: 'file',
      }),
    TutorialStudioIsolationError,
  );

  // 6. Non-empty directory without tutorial-studio.marker.json
  const unmarkedDir = makeTempStudioDir();
  try {
    fs.writeFileSync(path.join(unmarkedDir, 'some-existing-file.txt'), 'not studio', 'utf8');
    assert.throws(
      () =>
        verifyStudioIsolation({
          studioDataDir: unmarkedDir,
          webPort: TUTORIAL_STUDIO_PORT,
          secretStoreKind: 'file',
        }),
      TutorialStudioIsolationError,
    );
    assert.throws(() => writeStudioMarker(unmarkedDir), TutorialStudioIsolationError);
  } finally {
    fs.rmSync(unmarkedDir, { recursive: true, force: true });
  }
});

test('verifyStudioIsolation fails closed on production/QA ports, non-loopback host, Keychain, and unsafe DB URLs', () => {
  const dir = makeTempStudioDir();
  try {
    writeStudioMarker(dir, TUTORIAL_STUDIO_PORT);

    // Production port 4747
    assert.throws(
      () =>
        verifyStudioIsolation({
          studioDataDir: dir,
          webPort: PRODUCTION_WEB_PORT,
          secretStoreKind: 'file',
        }),
      TutorialStudioIsolationError,
    );

    // QA port 3001
    assert.throws(
      () =>
        verifyStudioIsolation({
          studioDataDir: dir,
          webPort: QA_WEB_PORT,
          secretStoreKind: 'file',
        }),
      TutorialStudioIsolationError,
    );

    // Non-loopback host
    assert.throws(
      () =>
        verifyStudioIsolation({
          studioDataDir: dir,
          webPort: TUTORIAL_STUDIO_PORT,
          webHost: '0.0.0.0',
          secretStoreKind: 'file',
        }),
      TutorialStudioIsolationError,
    );

    // Keychain secret store
    assert.throws(
      () =>
        verifyStudioIsolation({
          studioDataDir: dir,
          webPort: TUTORIAL_STUDIO_PORT,
          secretStoreKind: 'keychain',
        }),
      TutorialStudioIsolationError,
    );

    // Default PostgreSQL port 5432
    assert.throws(
      () =>
        verifyStudioIsolation({
          studioDataDir: dir,
          webPort: TUTORIAL_STUDIO_PORT,
          secretStoreKind: 'file',
          databaseUrl: `postgresql://postgres:pw@127.0.0.1:${DEFAULT_POSTGRES_PORT}/applypack`,
        }),
      TutorialStudioIsolationError,
    );

    // Mismatched db.json port
    fs.writeFileSync(
      path.join(dir, 'db.json'),
      JSON.stringify({ port: 55111, password: 'secret-a' }),
      'utf8',
    );
    assert.throws(
      () =>
        verifyStudioIsolation({
          studioDataDir: dir,
          webPort: TUTORIAL_STUDIO_PORT,
          secretStoreKind: 'file',
          databaseUrl: 'postgresql://postgres:secret-a@127.0.0.1:55222/applypack',
        }),
      TutorialStudioIsolationError,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildStudioEnv strips host credentials and sets isolated studio overrides', () => {
  const dir = makeTempStudioDir();
  try {
    writeStudioMarker(dir, TUTORIAL_STUDIO_PORT);
    const dbPort = 56789;
    const dbPassword = 'studio-test-password-123456';
    fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify({ port: dbPort, user: 'applypack', password: dbPassword }), 'utf8');
    const dbUrl = `postgresql://applypack:${dbPassword}@127.0.0.1:${dbPort}/postgres`;

    const env = buildStudioEnv(dir, TUTORIAL_STUDIO_PORT, dbUrl);

    assert.equal(env.DATABASE_URL, dbUrl);
    assert.equal(env.WEB_PORT, String(TUTORIAL_STUDIO_PORT));
    assert.equal(env[SECRET_STORE_ENV], 'file');
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.TELEGRAM_BOT_TOKEN, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('synthetic fixtures and assertDatabaseIsStudioSafe reject non-studio data', async () => {
  assert.equal(STUDIO_SCENARIO_IDS.length, 6);
  for (const id of STUDIO_SCENARIO_IDS) {
    assert.equal(isStudioScenarioId(id), true);
  }
  assert.equal(isStudioScenarioId('production'), false);
  assert.ok(SYNTHETIC_STUDIO_API_KEY.startsWith('sk-ant-studio-synthetic-'));
  assert.ok(STUDIO_MARKER_FILENAME.endsWith('.json'));

  const parsedItems = draftItemsFromText(SYNTHETIC_CAREER_RESUME_TEXT);
  const achieved = parsedItems.filter((item) => item.kind === 'achievement' && isAchievedResult(item.evidenceLevel));
  assert.equal(achieved.length, 4);

  const dir = makeTempStudioDir();
  try {
    writeStudioMarker(dir, TUTORIAL_STUDIO_PORT);
    const safePrisma = {
      job: {
        count: async () => 0,
      },
    } as unknown as PrismaClient;
    await assertDatabaseIsStudioSafe(safePrisma, dir, TUTORIAL_STUDIO_PORT);

    const foreignPrisma = {
      job: {
        count: async () => 2,
      },
    } as unknown as PrismaClient;
    await assert.rejects(
      () => assertDatabaseIsStudioSafe(foreignPrisma, dir, TUTORIAL_STUDIO_PORT),
      TutorialStudioIsolationError,
    );
    assert.ok(STUDIO_SYNTHETIC_MARKER.includes('tutorial-studio-synthetic'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setLocalServerDiscovery suppresses host Ollama/LM Studio probing and CaptureValidationError formats step context', async () => {
  setLocalServerDiscovery(false);
  try {
    const servers = await findLocalServers();
    assert.deepEqual(servers, []);
  } finally {
    setLocalServerDiscovery(true);
  }

  const err = new CaptureValidationError('step-1-connect-ai', 'expected route /welcome');
  assert.equal(err.stepId, 'step-1-connect-ai');
  assert.match(err.message, /step-1-connect-ai/);
  assert.equal(typeof createStudioBrowserSession, 'function');
  assert.equal(typeof startTutorialStudio, 'function');
  assert.equal(typeof resetStudioScenario, 'function');
  assert.equal(typeof seedOnboardingSearchAndMatches, 'function');
  assert.equal(typeof runOnboardingTutorialCapture, 'function');
  assert.equal(typeof runCareerMasterTutorialCapture, 'function');
});

test('guideById for career-master-claims has complete 1080p video, 5 chapters, and step images', () => {
  const guide = guideById('career-master-claims');
  assert.ok(guide);
  assert.equal(guide.kind, 'feature-tutorial');
  assert.equal(guide.durationMinutes, 5);
  assert.ok(guide.video);
  assert.equal(guide.video.durationSeconds, 300);
  assert.equal(guide.video.chapters.length, 5);
  assert.equal(guide.steps.length, 5);
  for (let i = 0; i < guide.steps.length; i++) {
    const step = guide.steps[i]!;
    assert.ok(step.image, `step ${i + 1} missing image`);
    assert.match(step.image, /career-master-step-/);
  }
});

test('voice-synth module exports approved neural instructor voices (Ava & Hila) and settings', () => {
  assert.equal(DEFAULT_ENGLISH_VOICE, 'en-US-AvaNeural');
  assert.equal(DEFAULT_ENGLISH_RATE, '-2%');
  assert.equal(DEFAULT_HEBREW_VOICE, 'he-IL-HilaNeural');
  assert.equal(DEFAULT_HEBREW_RATE, '-4%');
  assert.equal(DEFAULT_TUTORIAL_VOICE, 'en-US-AvaNeural');
  assert.equal(DEFAULT_TUTORIAL_VOICE_RATE, '-2%');
  assert.equal(typeof synthesizeSpeech, 'function');
  assert.equal(typeof writeSilentWavBuffer, 'function');
});

test('detectLanguage classifies English and Hebrew text accurately', () => {
  assert.equal(detectLanguage('Welcome to the tutorial for Renaski.'), 'en');
  assert.equal(detectLanguage('ברוכים הבאים לרנאסקי.'), 'he');
  // Mixed text with Hebrew characters is detected as Hebrew
  assert.equal(detectLanguage('ברוכים הבאים ל-Career Master ב-Renaski.'), 'he');
});

test('applyPronunciationOverrides maps brand and feature terms with Hebrew prefixes', () => {
  const hebrewSample = 'ברוכים הבאים ל-Renaski! היכנסו ל-Career Master, עברו ל-Interview Prep ותרגלו בשיטת STAR.';
  const transformed = applyPronunciationOverrides(hebrewSample, 'he');

  assert.ok(transformed.includes('לרנאסקי'), `Expected לרנאסקי in "${transformed}"`);
  assert.ok(transformed.includes('לקרייר מאסטר'), `Expected לקרייר מאסטר in "${transformed}"`);
  assert.ok(transformed.includes('לאינטרוויו פרפ'), `Expected לאינטרוויו פרפ in "${transformed}"`);
  assert.ok(transformed.includes('סטאר'), `Expected סטאר in "${transformed}"`);

  // English text is untouched
  const englishSample = 'Welcome to Renaski! Open Career Master and use Interview Prep with STAR.';
  assert.equal(applyPronunciationOverrides(englishSample, 'en'), englishSample);
});

test('synthesizeSpeech fails explicitly with TtsSynthesisError without silent fallback', () => {
  const dir = makeTempStudioDir();
  try {
    const testWav = path.join(dir, 'test-failing-synthesis.wav');
    assert.throws(
      () => {
        synthesizeSpeech({
          narrationText: 'This should fail explicitly.',
          outputWavPath: testWav,
          preferredEngine: 'silent' as unknown as 'edge-tts', // invalid/unsupported preferred
          allowFallbackToPiper: false,
          allowSilentFallback: false,
          voice: 'invalid-voice-triggering-failure',
        });
      },
      (err: unknown) => {
        return err instanceof TtsSynthesisError;
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('synthesizeSpeech and writeSilentWavBuffer operate cleanly when explicit fallback enabled', () => {
  const dir = makeTempStudioDir();
  try {
    const testWav = path.join(dir, 'test-silent-fallback.wav');
    const res = synthesizeSpeech({
      narrationText: 'Testing speech synthesis fallback in unit test.',
      outputWavPath: testWav,
      durationSeconds: 1,
      allowSilentFallback: true,
      preferredEngine: 'piper',
      allowFallbackToPiper: false,
    });
    assert.ok(fs.existsSync(testWav));
    assert.equal(res.engine, 'silent');
    assert.ok(fs.statSync(testWav).size > 0);

    const testDirectSilentWav = path.join(dir, 'test-direct-silent.wav');
    writeSilentWavBuffer(testDirectSilentWav, 0.5);
    assert.ok(fs.existsSync(testDirectSilentWav));
    // 44-byte header + 0.5s * 44100 * 2 = 44100 bytes = 44144 bytes total
    assert.equal(fs.statSync(testDirectSilentWav).size, 44144);

    const duration = probeWavDurationSeconds(testDirectSilentWav);
    assert.equal(duration, 0.5);

    // Verify resolveEdgeTtsCommand returns spec or null without throwing
    const edgeCmd = resolveEdgeTtsCommand();
    assert.ok(edgeCmd === null || typeof edgeCmd.command === 'string');

    // Verify resolvePiperCommand returns spec or null without throwing
    const piperCmd = resolvePiperCommand('he');
    assert.ok(piperCmd === null || (typeof piperCmd.command === 'string' && typeof piperCmd.modelSpec.modelPath === 'string'));

    // Verify provider interface implementations
    const edgeProvider = new EdgeTtsProvider();
    assert.equal(edgeProvider.name, 'edge-tts');
    assert.equal(typeof edgeProvider.isAvailable, 'function');

    const piperProvider = new PiperTtsProvider();
    assert.equal(piperProvider.name, 'piper');
    assert.equal(typeof piperProvider.isAvailable, 'function');

    const silentProvider = new SilentFallbackProvider();
    assert.equal(silentProvider.name, 'silent');
    assert.equal(silentProvider.isAvailable(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
