/*
 * The AI settings of a route smoke run (pure; the I/O is route-smoke-env.ts). Its purpose is that the route checks are
 * deterministic: the same run on any developer's machine reaches the same engine state as CI's, and no real AI engine
 * is called. It is a property of the smoke only, never a choice of provider for the product: nothing outside
 * route-smoke-env.ts reads these settings, and production defaults, runtime config and .env are untouched.
 *
 * The values are the ones CI already uses. `test.yml` sets AI_PROVIDER=claude_code for the route smoke, and the
 * local-start job sets CLAUDE_CODE_BIN to a name no binary has, so a CLI engine fails fast with no call out.
 */
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { AI_KEY_ENV_VARS } from '../ai-keys';

/** The provider CI's route smoke runs with (`.github/workflows/test.yml`, job `test`). */
export const SMOKE_PROVIDER = 'claude_code';

/** The missing-binary name CI's local-start job uses (`.github/workflows/test.yml`). No binary has this name. */
export const SMOKE_MISSING_CLI = 'applypack-ci-no-such-binary';

/** Set to `1` to let the smoke run a real CLI. Nothing in CI sets it. */
export const LIVE_CLI_OPT_IN = 'RENASKI_SMOKE_LIVE_CLI';

export type SmokeEnv = Record<string, string | undefined>;

export interface SmokeAi {
  /** The provider the run uses: the caller's explicit value, else CI's. */
  AI_PROVIDER: string;
  /** The binary the CLI engine runs: CI's missing name, unless the live opt-in was given. */
  CLAUDE_CODE_BIN: string;
  /** Whether a real CLI may run (only with the explicit opt-in). */
  live: boolean;
  /** API key variables to remove from the smoke's environment (no key may reach a provider). Empty when live. */
  dropKeys: string[];
}

function present(value: string | undefined): string | undefined {
  return value !== undefined && value.trim() !== '' ? value : undefined;
}

/**
 * The settings for this run. `executable(name)` says whether a command of that name is found and runnable; it is asked
 * for the missing name, which must answer no. A caller's explicit AI_PROVIDER is kept as given. A caller's
 * CLAUDE_CODE_BIN is replaced by the missing name unless the live opt-in is given, so the smoke never runs a real CLI
 * just because one is on the PATH.
 */
export function smokeAiSettings(env: SmokeEnv, executable: (name: string) => boolean): SmokeAi {
  const provider = present(env.AI_PROVIDER) ?? SMOKE_PROVIDER;
  if (env[LIVE_CLI_OPT_IN] === '1') {
    return { AI_PROVIDER: provider, CLAUDE_CODE_BIN: present(env.CLAUDE_CODE_BIN) ?? 'claude', live: true, dropKeys: [] };
  }
  if (executable(SMOKE_MISSING_CLI)) throw new Error(`the route smoke expects no binary named ${SMOKE_MISSING_CLI}, and one runs`);
  return {
    AI_PROVIDER: provider,
    CLAUDE_CODE_BIN: SMOKE_MISSING_CLI,
    live: false,
    dropKeys: Object.values(AI_KEY_ENV_VARS),
  };
}

/** Whether a command of this name is found on the PATH and runnable. Reads the PATH only; nothing is run. */
export function executableOnPath(name: string, pathValue: string | undefined = process.env.PATH): boolean {
  for (const dir of (pathValue ?? '').split(':')) {
    if (dir === '') continue;
    try {
      accessSync(path.join(dir, name), constants.X_OK);
      return true;
    } catch {
      // not in this folder
    }
  }
  return false;
}
