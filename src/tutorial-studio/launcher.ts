import { execSync } from 'node:child_process';
import path from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import type { PrismaClient } from '../generated/prisma/client';
import type { Hono } from 'hono';
import type { Config } from '../config';
import { portIsFree, startLocalDatabase, type LocalDatabase } from '../local/postgres';
import { PRISMA_CLI_ENV } from '../prisma-env';
import { fileStore, useSecretStore } from '../secrets/store';
import { setLocalServerDiscovery } from '../server-models';
import {
  DEFAULT_STUDIO_DATA_DIR,
  TUTORIAL_STUDIO_PORT,
  TutorialStudioIsolationError,
  buildStudioEnv,
  verifyStudioIsolation,
  writeStudioMarker,
  type StudioIsolationReport,
} from './isolation';
import type { StudioScenarioId } from './fixtures';

export interface TutorialStudioOptions {
  studioDataDir?: string;
  webPort?: number;
  initialScenario?: StudioScenarioId;
  allowFallbackPort?: boolean;
}

export interface TutorialStudioInstance {
  baseUrl: string;
  webPort: number;
  studioDataDir: string;
  databaseUrl: string;
  isolation: StudioIsolationReport;
  prisma: PrismaClient;
  resetScenario(scenario: StudioScenarioId): Promise<{ scenario: StudioScenarioId; profileId: number; jobIds: number[] }>;
  stop(): Promise<void>;
}

/**
 * Starts an isolated Tutorial Studio environment with its own embedded
 * PostgreSQL 16 cluster, data folder, file-based secret store, and HTTP server.
 * Fails closed if any isolation check does not pass.
 */
export async function startTutorialStudio(options: TutorialStudioOptions = {}): Promise<TutorialStudioInstance> {
  const studioDataDir = path.resolve(options.studioDataDir ?? DEFAULT_STUDIO_DATA_DIR);
  let webPort = options.webPort ?? TUTORIAL_STUDIO_PORT;

  // 1. Pre-flight isolation check before touching disk or starting Postgres.
  verifyStudioIsolation({
    studioDataDir,
    webPort,
    webHost: '127.0.0.1',
    secretStoreKind: 'file',
  });
  writeStudioMarker(studioDataDir, webPort);

  if (!(await portIsFree(webPort, '127.0.0.1'))) {
    if (options.allowFallbackPort) {
      webPort = TUTORIAL_STUDIO_PORT + 10;
      while (!(await portIsFree(webPort, '127.0.0.1'))) {
        webPort++;
      }
      verifyStudioIsolation({
        studioDataDir,
        webPort,
        webHost: '127.0.0.1',
        secretStoreKind: 'file',
      });
    } else {
      throw new TutorialStudioIsolationError(`Tutorial Studio port ${webPort} is already in use on 127.0.0.1`);
    }
  }

  // 2. Start isolated embedded PostgreSQL 16 inside studioDataDir.
  const database: LocalDatabase = await startLocalDatabase(studioDataDir);

  try {
    // 3. Verify isolation again including the live databaseUrl and db.json.
    const isolation = verifyStudioIsolation({
      studioDataDir,
      webPort,
      webHost: '127.0.0.1',
      secretStoreKind: 'file',
      databaseUrl: database.url,
    });

    const studioEnv = buildStudioEnv(studioDataDir, webPort, database.url);
    for (const [k, v] of Object.entries(studioEnv)) {
      if (v !== undefined) process.env[k] = v;
    }
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.DISCORD_WEBHOOK_URL;

    // 4. Migrate the isolated Tutorial Studio database.
    execSync('npx prisma migrate deploy', {
      env: { ...studioEnv, ...PRISMA_CLI_ENV, DATABASE_URL: database.url },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // 5. Bind the isolated file secret store inside studioDataDir and disable host model probing.
    useSecretStore(fileStore(isolation.secretFilePath));
    setLocalServerDiscovery(false);

    // 6. Load config, db, and web app after environment variables are set, and
    // pin studio config overrides so host CLIs or Ollama are never probed.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { config } = require('../config') as { config: Config };
    const mutableConfig = config as unknown as Record<string, unknown>;
    const savedConfig = {
      DATABASE_URL: config.DATABASE_URL,
      WEB_PORT: config.WEB_PORT,
      WEB_HOST: config.WEB_HOST,
      AI_PROVIDER: config.AI_PROVIDER,
      CLAUDE_CODE_BIN: config.CLAUDE_CODE_BIN,
      GEMINI_CLI_BIN: config.GEMINI_CLI_BIN,
      AGY_CLI_BIN: config.AGY_CLI_BIN,
      CODEX_CLI_BIN: config.CODEX_CLI_BIN,
      OLLAMA_URL: config.OLLAMA_URL,
      OPENAI_BASE_URL: config.OPENAI_BASE_URL,
    };
    Object.assign(mutableConfig, {
      DATABASE_URL: database.url,
      WEB_PORT: webPort,
      WEB_HOST: '127.0.0.1',
      AI_PROVIDER: 'anthropic_api',
      CLAUDE_CODE_BIN: 'tutorial-studio-disabled-cli',
      GEMINI_CLI_BIN: 'tutorial-studio-disabled-cli',
      AGY_CLI_BIN: 'tutorial-studio-disabled-cli',
      CODEX_CLI_BIN: 'tutorial-studio-disabled-cli',
      OLLAMA_URL: 'http://127.0.0.1:1',
      OPENAI_BASE_URL: 'http://127.0.0.1:1/v1',
    });

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { prisma } = require('../db') as { prisma: PrismaClient };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { app } = require('../web/app') as { app: Hono };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { resetStudioScenario } = require('./fixtures') as typeof import('./fixtures');

    // 7. Reset & seed initial synthetic scenario.
    const scenario = options.initialScenario ?? 'new_user';
    await resetStudioScenario(prisma, studioDataDir, scenario, webPort);

    // 8. Start the HTTP server on 127.0.0.1:webPort.
    let server: ServerType | null = null;
    await new Promise<void>((resolve, reject) => {
      try {
        server = serve(
          {
            fetch: app.fetch,
            port: webPort,
            hostname: '127.0.0.1',
          },
          () => resolve(),
        );
      } catch (err) {
        reject(err);
      }
    });

    const baseUrl = `http://127.0.0.1:${webPort}`;
    let stopped = false;

    return {
      baseUrl,
      webPort,
      studioDataDir,
      databaseUrl: database.url,
      isolation,
      prisma,
      resetScenario: (nextScenario: StudioScenarioId) =>
        resetStudioScenario(prisma, studioDataDir, nextScenario, webPort),
      stop: async () => {
        if (stopped) return;
        stopped = true;
        await new Promise<void>((resolve) => {
          if (!server) return resolve();
          server.close(() => resolve());
        });
        Object.assign(mutableConfig, savedConfig);
        setLocalServerDiscovery(true);
        useSecretStore(null);
        await prisma.$disconnect().catch(() => undefined);
        await database.stop();
      },
    };
  } catch (err) {
    setLocalServerDiscovery(true);
    await database.stop().catch(() => undefined);
    throw err;
  }
}
