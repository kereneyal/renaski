import os from 'node:os';
import dotenv from 'dotenv';
import { testIsolationActive } from '../test-isolation';
import { assertIsolation, DESKTOP_ENV, DesktopConfigError, desktopMode } from './desktop-mode';

/*
 * How every Renaski process takes its configuration (ADR 1064, P1-1): a
 * `.env` for `npm start` and Docker, as always; nothing but the variables the
 * app hands it in desktop mode. Then the isolation check, before anything
 * opens a database or a secret store.
 */

export interface LoadOptions {
  /** The `.env` to read outside desktop mode; dotenv's own default (the working folder's) when absent. */
  dotenvPath?: string;
  /** The environment to read and fill: the process's own unless a test hands one in. */
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  /** Whether a launcher started this process (it is handed the launcher's database URL). */
  underLauncher?: boolean;
}

/**
 * Loads `.env` unless this is desktop mode, then refuses any configuration
 * that could reach another install's data or credentials. Returns whether
 * this is desktop mode. A `.env` can never turn desktop mode on: only the app
 * that starts the process sets it.
 */
export function loadEnvironment(opts: LoadOptions = {}): boolean {
  const env = opts.env ?? process.env;
  const desktop = desktopMode(env);
  // A test reads no `.env`: it could name a real database, token or key (src/test-isolation.ts).
  if (!desktop && !testIsolationActive(env)) {
    // Quiet: since dotenv 17 every load writes "injected env (n) from .env" to
    // the terminal — with no .env too — and in Docker that is a line of prose
    // in a stream of JSON logs.
    dotenv.config({ quiet: true, processEnv: env as Record<string, string>, ...(opts.dotenvPath && { path: opts.dotenvPath }) });
    if (env[DESKTOP_ENV]?.trim()) throw new DesktopConfigError([`${DESKTOP_ENV} came from a .env file; only the desktop app sets it`]);
  }
  assertIsolation(env, {
    platform: opts.platform ?? process.platform,
    home: opts.home ?? os.homedir(),
    underLauncher: opts.underLauncher ?? typeof process.send === 'function',
  });
  return desktop;
}
