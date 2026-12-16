import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDirFor, localPaths } from '../local/data-dir';
import { parseDbState } from '../local/db-state';
import { SECRET_STORE_ENV, type SecretStoreKind } from '../secrets/store';

/*
 * Isolated Tutorial Studio guardrails.
 *
 * Guarantees that Tutorial Studio never reads from or writes to the production
 * Renaski database, data directory, Keychain, or the QA environment (port 3001).
 * Every check fails closed with `TutorialStudioIsolationError`.
 */

export const TUTORIAL_STUDIO_PORT = 3002;
export const PRODUCTION_WEB_PORT = 4747;
export const QA_WEB_PORT = 3001;
export const DEFAULT_POSTGRES_PORT = 5432;
export const STUDIO_MARKER_FILENAME = 'tutorial-studio.marker.json';
export const STUDIO_ENVIRONMENT_ID = 'renaski-tutorial-studio';
export const STUDIO_SYNTHETIC_MARKER = '[tutorial-studio-synthetic]';
export const DEFAULT_STUDIO_DATA_DIR = '/tmp/renaski-tutorial-studio';

export class TutorialStudioIsolationError extends Error {
  constructor(message: string) {
    super(`Tutorial Studio isolation failed: ${message}`);
    this.name = 'TutorialStudioIsolationError';
  }
}

export interface StudioMarker {
  environment: typeof STUDIO_ENVIRONMENT_ID;
  isolated: true;
  createdAt: string;
  webPort: number;
}

export interface StudioIsolationConfig {
  studioDataDir: string;
  webPort: number;
  webHost?: string;
  secretStoreKind: SecretStoreKind;
  databaseUrl?: string;
  platform?: NodeJS.Platform;
  homedir?: string;
  repoRoot?: string;
}

export interface StudioIsolationReport {
  isolated: true;
  studioDataDir: string;
  productionDataDir: string;
  webPort: number;
  webHost: string;
  secretStoreKind: 'file' | 'memory';
  secretFilePath: string;
  databasePort: number | null;
  markerVerified: boolean;
}

function normalizePath(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isSameOrSubpath(candidate: string, base: string): boolean {
  const rel = path.relative(base, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function studioMarkerPath(studioDataDir: string): string {
  return path.join(path.resolve(studioDataDir), STUDIO_MARKER_FILENAME);
}

export function readStudioMarker(studioDataDir: string): StudioMarker | null {
  try {
    const raw = fs.readFileSync(studioMarkerPath(studioDataDir), 'utf8');
    const parsed = JSON.parse(raw) as Partial<StudioMarker>;
    if (
      parsed &&
      parsed.environment === STUDIO_ENVIRONMENT_ID &&
      parsed.isolated === true &&
      typeof parsed.createdAt === 'string' &&
      typeof parsed.webPort === 'number'
    ) {
      return parsed as StudioMarker;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeStudioMarker(studioDataDir: string, webPort = TUTORIAL_STUDIO_PORT): StudioMarker {
  const resolved = path.resolve(studioDataDir);
  if (fs.existsSync(resolved)) {
    const entries = fs.readdirSync(resolved).filter((name) => name !== '.DS_Store');
    const existing = readStudioMarker(resolved);
    if (entries.length > 0 && !existing) {
      throw new TutorialStudioIsolationError(
        `refusing to write marker into non-empty directory "${resolved}" that lacks ${STUDIO_MARKER_FILENAME}`,
      );
    }
  } else {
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  }
  const marker: StudioMarker = {
    environment: STUDIO_ENVIRONMENT_ID,
    isolated: true,
    createdAt: new Date().toISOString(),
    webPort,
  };
  fs.writeFileSync(studioMarkerPath(resolved), `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 });
  return marker;
}

/**
 * Verifies every isolation invariant before Tutorial Studio starts, resets,
 * seeds, or captures. Throws `TutorialStudioIsolationError` on any violation.
 */
export function verifyStudioIsolation(cfg: StudioIsolationConfig): StudioIsolationReport {
  const platform = cfg.platform ?? process.platform;
  const homedir = cfg.homedir ?? os.homedir();
  const repoRoot = normalizePath(cfg.repoRoot ?? path.resolve(__dirname, '..', '..'));

  if (!cfg.studioDataDir || !path.isAbsolute(cfg.studioDataDir)) {
    throw new TutorialStudioIsolationError(`studioDataDir must be an absolute path (got "${cfg.studioDataDir}")`);
  }

  const studioDir = normalizePath(cfg.studioDataDir);
  const productionDir = normalizePath(dataDirFor(platform, {}, homedir));

  if (!/tutorial-studio/i.test(path.basename(studioDir)) && !/\/tutorial-studio(\/|$)/i.test(studioDir)) {
    throw new TutorialStudioIsolationError(
      `studioDataDir "${studioDir}" must contain "tutorial-studio" in its path to prevent accidental collisions`,
    );
  }

  if (isSameOrSubpath(studioDir, productionDir) || isSameOrSubpath(productionDir, studioDir)) {
    throw new TutorialStudioIsolationError(
      `studioDataDir "${studioDir}" overlaps with production data directory "${productionDir}"`,
    );
  }

  if (isSameOrSubpath(studioDir, repoRoot)) {
    throw new TutorialStudioIsolationError(
      `studioDataDir "${studioDir}" must live outside the repository checkout "${repoRoot}"`,
    );
  }

  if (/(^|\/)(renaski-qa|qa-output|qa-data)(\/|-|_|$)/i.test(studioDir)) {
    throw new TutorialStudioIsolationError(
      `studioDataDir "${studioDir}" overlaps with a QA environment directory`,
    );
  }

  // If the directory already exists and has files, it MUST carry our Tutorial Studio marker.
  let markerVerified = false;
  if (fs.existsSync(studioDir)) {
    const entries = fs.readdirSync(studioDir).filter((name) => name !== '.DS_Store');
    if (entries.length > 0) {
      const marker = readStudioMarker(studioDir);
      if (!marker) {
        throw new TutorialStudioIsolationError(
          `existing directory "${studioDir}" is non-empty and missing valid ${STUDIO_MARKER_FILENAME}`,
        );
      }
      markerVerified = true;
    }
  }

  const webHost = (cfg.webHost ?? '127.0.0.1').trim();
  if (webHost !== '127.0.0.1' && webHost !== 'localhost') {
    throw new TutorialStudioIsolationError(`webHost must be loopback (127.0.0.1 or localhost), got "${webHost}"`);
  }

  if (!Number.isInteger(cfg.webPort) || cfg.webPort < 1024 || cfg.webPort > 65535) {
    throw new TutorialStudioIsolationError(`webPort must be an unprivileged port (1024-65535), got ${cfg.webPort}`);
  }
  if (cfg.webPort === PRODUCTION_WEB_PORT) {
    throw new TutorialStudioIsolationError(`webPort ${cfg.webPort} conflicts with production port ${PRODUCTION_WEB_PORT}`);
  }
  if (cfg.webPort === QA_WEB_PORT) {
    throw new TutorialStudioIsolationError(`webPort ${cfg.webPort} conflicts with QA port ${QA_WEB_PORT}`);
  }

  if (cfg.secretStoreKind !== 'file' && cfg.secretStoreKind !== 'memory') {
    throw new TutorialStudioIsolationError(
      `secretStoreKind must be "file" or "memory" (never "keychain"), got "${cfg.secretStoreKind}"`,
    );
  }

  const secretFilePath = path.join(studioDir, 'secrets.json');
  let databasePort: number | null = null;

  if (cfg.databaseUrl !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(cfg.databaseUrl);
    } catch {
      throw new TutorialStudioIsolationError(`malformed databaseUrl "${cfg.databaseUrl}"`);
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new TutorialStudioIsolationError(
        `databaseUrl must point to loopback (127.0.0.1 or localhost), got host "${parsed.hostname}"`,
      );
    }
    const port = Number(parsed.port) || DEFAULT_POSTGRES_PORT;
    if (port === DEFAULT_POSTGRES_PORT) {
      throw new TutorialStudioIsolationError(
        `databaseUrl port ${port} conflicts with standard Postgres port ${DEFAULT_POSTGRES_PORT}; Tutorial Studio requires its own embedded Postgres cluster`,
      );
    }
    databasePort = port;

    const dbStatePath = localPaths(studioDir).state;
    if (fs.existsSync(dbStatePath)) {
      const state = parseDbState(fs.readFileSync(dbStatePath, 'utf8'));
      if (!state) {
        throw new TutorialStudioIsolationError(`studio db.json at "${dbStatePath}" is unreadable or invalid`);
      }
      if (state.port !== port || decodeURIComponent(parsed.password) !== state.password) {
        throw new TutorialStudioIsolationError(
          `databaseUrl does not match Tutorial Studio's embedded cluster state in "${dbStatePath}"`,
        );
      }
    }
  }

  return {
    isolated: true,
    studioDataDir: studioDir,
    productionDataDir: productionDir,
    webPort: cfg.webPort,
    webHost,
    secretStoreKind: cfg.secretStoreKind,
    secretFilePath,
    databasePort,
    markerVerified,
  };
}

/**
 * Builds a sanitized child environment for Tutorial Studio processes, stripping
 * all host API keys, notification tokens, and external database URLs.
 */
export function buildStudioEnv(
  studioDataDir: string,
  webPort = TUTORIAL_STUDIO_PORT,
  databaseUrl?: string,
): NodeJS.ProcessEnv {
  verifyStudioIsolation({
    studioDataDir,
    webPort,
    webHost: '127.0.0.1',
    secretStoreKind: 'file',
    databaseUrl,
  });

  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    APPLYPACK_DATA_DIR: path.resolve(studioDataDir),
    [SECRET_STORE_ENV]: 'file',
    APPLYPACK_NO_OPEN: '1',
    WEB_PORT: String(webPort),
    WEB_HOST: '127.0.0.1',
    AI_PROVIDER: 'anthropic_api',
    CLAUDE_CODE_BIN: 'tutorial-studio-disabled-cli',
    GEMINI_CLI_BIN: 'tutorial-studio-disabled-cli',
    AGY_CLI_BIN: 'tutorial-studio-disabled-cli',
    CODEX_CLI_BIN: 'tutorial-studio-disabled-cli',
    OLLAMA_URL: 'http://127.0.0.1:1',
    OPENAI_BASE_URL: 'http://127.0.0.1:1/v1',
    TZ: 'America/New_York',
    NODE_ENV: 'development',
    LOG_LEVEL: 'warn',
    ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
  };
}
