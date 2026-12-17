/*
 * The Windows shell's two decisions about stopping, apart from Electron so
 * they can be tested: when a stop file is a request for this run, and what a
 * launcher that ended with exit code 0 means. Pure but for the injected files.
 */

/** A file older than the shell by more than this was written for an earlier run. */
export const STALE_MARGIN_MS = 2_000;

export interface StopFiles {
  /** The file's modification time, or null when there is none. */
  mtimeMs(file: string): number | null;
  remove(file: string): void;
}

export class StopWatch {
  private requested = false;

  constructor(
    private readonly file: string,
    private readonly files: StopFiles,
    private readonly startedAt: number,
  ) {
    // Left by an earlier run (Windows ended it before it could read the file): not a request to this one.
    this.dropStale();
  }

  private dropStale(): boolean {
    const at = this.files.mtimeMs(this.file);
    if (at === null || at >= this.startedAt - STALE_MARGIN_MS) return false;
    this.files.remove(this.file);
    return true;
  }

  /** The shell asked for the stop itself (Windows ending the session). */
  markRequested(): void {
    this.requested = true;
  }

  /** Whether a stop was asked for in this run, by the file, the launcher or the shell. */
  get wasRequested(): boolean {
    return this.requested;
  }

  /** One look. True: quit now, for the request is this run's and no launcher is there to act on it. */
  poll(launcherRuns: boolean): boolean {
    if (this.files.mtimeMs(this.file) === null || this.dropStale()) return false;
    this.requested = true;
    if (launcherRuns) return false;
    this.files.remove(this.file);
    return true;
  }
}

export type WindowsExit = 'quit' | 'already-running' | 'failed';

/**
 * What the Windows shell does when its launcher ends. Only a stop that was asked
 * for closes the app without a word; a launcher that found another one running
 * says so; anything else is shown as a failure.
 */
export function windowsExitAction(code: number | null, seen: { stopRequested: boolean; alreadyRunning: boolean }): WindowsExit {
  if (code === 0 && seen.alreadyRunning) return 'already-running';
  if (code === 0 && seen.stopRequested) return 'quit';
  return 'failed';
}

export const ALREADY_RUNNING_MESSAGE =
  'Renaski is already running with this data, in another window or started from a terminal. Close that one, then start Renaski again.';
