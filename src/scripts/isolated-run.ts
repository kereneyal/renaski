import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IsolatedRunFacts } from './smoke-guard';

/*
 * Reads the facts of an isolated run from its environment, with real paths,
 * for the pure verdict in smoke-guard.ts. It reads names of variables that
 * hold credentials, never their values.
 */

/** Variables that hold a credential or select an external provider. Any one that is set refuses an isolated run. */
const CREDENTIAL_NAME = /^(GOOGLE|GMAIL|ANTHROPIC|OPENAI|GEMINI|MISTRAL|COHERE|OLLAMA|TELEGRAM|WHATSAPP)_|REFRESH_TOKEN|CLIENT_SECRET/i;

function realPath(p: string | undefined): string | undefined {
  const trimmed = p?.trim();
  if (!trimmed) return undefined;
  try {
    return fs.realpathSync(trimmed);
  } catch {
    return path.resolve(trimmed);
  }
}

export interface IsolatedRunOptions {
  /**
   * Whether the operator set DATABASE_URL. Callers that import config pass
   * config's value: its fallback writes the built-in URL into the environment.
   * Defaults to the environment, which is right where config is not loaded.
   */
  explicitDatabaseUrl?: boolean;
  realHome?: string;
}

export function isolatedRunFacts(env: NodeJS.ProcessEnv = process.env, options: IsolatedRunOptions = {}): IsolatedRunFacts {
  const realHome = options.realHome ?? os.userInfo().homedir;
  const roots = [env.RUNNER_TEMP, os.tmpdir()].map(realPath).filter((root): root is string => root !== undefined);
  const credentialVariables = Object.keys(env).filter((name) => CREDENTIAL_NAME.test(name) && (env[name] ?? '').trim() !== '').sort();
  return {
    runRoot: realPath(env.APPLYPACK_ISOLATED_RUN),
    temporaryRoots: roots,
    dataDir: realPath(env.APPLYPACK_DATA_DIR),
    home: realPath(env.HOME),
    tmpDir: realPath(env.TMPDIR),
    realHome: realPath(realHome) ?? realHome,
    secretStore: env.APPLYPACK_SECRET_STORE?.trim() || undefined,
    explicitDatabaseUrl: options.explicitDatabaseUrl ?? Boolean(env.DATABASE_URL?.trim()),
    credentialVariables,
  };
}
