/*
 * The launcher's rules for the two processes it runs, no I/O (ADR 0054).
 */

import { NO_ANSWER, type ProcessLookup } from './postgres-setup';

/** A process that keeps crashing is a bug to report, not a thing to retry forever. */
export const MAX_RESTARTS = 5;
export const RESTART_WINDOW_MS = 120_000;
const FIRST_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

/** Messages between `npm start` and the worker and dashboard it runs. */
export type LauncherMessage =
  | { type: 'ready'; /** The port the dashboard bound, in desktop mode (it binds whatever port is free). */ port?: number }
  | { type: 'shutdown' }
  /** Launcher → dashboard, in desktop mode: this launch's access token (ADR 1064, P1-2). Never argv or env. */
  | { type: 'desktop-auth'; token: string }
  /** Launcher → the app that started it, in desktop mode: where the dashboard answers and the token its window sends. */
  | { type: 'desktop-ready'; url: string; token: string }
  /** Shell → launcher → what it starts, on Windows: the key the profile's secrets are sealed with (secrets/master-key.ts). Never argv or env. */
  | { type: 'secret-key'; key?: string; requestId?: string; refused?: string }
  /** What starts asks the launcher for the key once it listens for it: the request names itself, and so does the answer (secrets/master-key.ts). */
  | { type: 'secret-key-request'; requestId?: string }
  /** Launcher → the Windows app: it acts on a stop request, so its clean exit is one that was asked for. */
  | { type: 'stop-requested' }
  /** Launcher → the Windows app: another launcher holds this data, so this one ends without starting anything. */
  | { type: 'already-running' };

export function isLauncherMessage(value: unknown, type: LauncherMessage['type']): boolean {
  return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === type;
}

/** Restart a crashed process after a growing delay, unless it crashed too often lately. */
export function restartDecision(crashTimes: number[], now: number): { restart: boolean; delayMs: number } {
  const recent = crashTimes.filter((t) => now - t < RESTART_WINDOW_MS).length;
  if (recent >= MAX_RESTARTS) return { restart: false, delayMs: 0 };
  return { restart: true, delayMs: Math.min(FIRST_DELAY_MS * 2 ** recent, MAX_DELAY_MS) };
}

const forCompare = (s: string): string => s.replace(/\\/g, '/').toLowerCase();

/**
 * Whether a lock file's PID is a live launcher, judged by its command line:
 * the script path the lock recorded (ADR 1064, B5), or, for a lock written
 * before it recorded one, the launcher's own file name. A desktop app starts
 * the launcher from inside its bundle under its own executable's name, so the
 * recorded path is what proves it; the name alone is the fallback.
 */
export function isLauncherCommand(commandLine: string | null, recordedScript: string | null = null): boolean {
  if (commandLine === null) return false;
  if (recordedScript && forCompare(commandLine).includes(forCompare(recordedScript))) return true;
  return /local[\\/]launcher\.js/.test(commandLine);
}

/** What the launcher writes into its lock: its PID, then the script it was started as. */
export function lockFileText(pid: number, script: string | undefined): string {
  return script ? `${pid}\n${script}\n` : `${pid}\n`;
}

/** The script a lock recorded, or null for a lock that names a PID only. */
export function lockScript(fileText: string): string | null {
  const second = fileText.split(/\r?\n/)[1]?.trim() ?? '';
  return second.length > 0 ? second : null;
}

/**
 * Who holds the data folder's lock, from a look at the process it names:
 * `launcher` — Renaski is running; `nobody` — the process is gone or is
 * something else, so the file is what a killed run left; `unsure` — the
 * process is alive and the look got no answer in time. `unsure` is never read
 * as `nobody`: stop asks it to stop anyway (the request is a file only a
 * launcher reads), and a start does not take the lock from under it.
 */
export type LockHolder = 'launcher' | 'nobody' | 'unsure';

export function lockHolder(lookup: ProcessLookup, alive: boolean, recordedScript: string | null = null): LockHolder {
  if (lookup === NO_ANSWER) return alive ? 'unsure' : 'nobody';
  return isLauncherCommand(lookup, recordedScript) ? 'launcher' : 'nobody';
}

/**
 * The node flags a worker or the dashboard starts with: the launcher's own,
 * and Web Storage off where this Node has it. Node 25 turned it on, and the
 * `docx` library looks for `localStorage` when it loads, so every start
 * printed "ExperimentalWarning: localStorage is not available" — nothing
 * here uses it.
 */
export function childExecArgv(parent: readonly string[], allowed: ReadonlySet<string>): string[] {
  return allowed.has('--experimental-webstorage') ? [...parent, '--no-experimental-webstorage'] : [...parent];
}
