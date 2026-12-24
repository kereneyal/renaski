import { addPullEvent, failureKind, NO_PROGRESS, percentOf, type FailureKind, type PullEvent, type PullProgress, type PullStep } from './setup';

/*
 * The one model download in flight (ADR 1072), held in this process's memory
 * as the other progress registries are (web/fetch-runs.ts): a restart forgets
 * it, and Ollama keeps what it had downloaded, so pressing the button again
 * resumes. One at a time: a second start while one runs is refused. The I/O
 * is injected, so the life of a run is tested without Ollama.
 */

export type RunPhase = 'pulling' | 'verifying' | 'ready' | 'failed' | 'cancelled';

export interface RunView {
  model: string;
  phase: RunPhase;
  step: PullStep;
  percent: number | null;
  completed: number;
  total: number;
  failure: FailureKind | null;
}

export interface RunIo {
  pull(model: string, signal: AbortSignal, onEvent: (e: PullEvent) => void): Promise<void>;
  verify(model: string, signal: AbortSignal): Promise<{ ok: true } | { ok: false; message: string }>;
  /** Puts the model to work in the local engine; called once, after it answered. */
  enable(model: string): Promise<void>;
  /** A line for the log: the model, the phase and the kind only — never a message from outside. */
  log(fields: { model: string; phase: RunPhase; failure?: FailureKind }): void;
}

interface Run {
  model: string;
  phase: RunPhase;
  progress: PullProgress;
  failure: FailureKind | null;
  abort: AbortController;
  done: Promise<void>;
}

let current: Run | null = null;

function view(run: Run): RunView {
  return {
    model: run.model,
    phase: run.phase,
    step: run.progress.step,
    percent: percentOf(run.progress),
    completed: run.progress.completed,
    total: run.progress.total,
    failure: run.failure,
  };
}

/** The run of this process — the one in flight, or the last one's end — or null. */
export function currentRun(): RunView | null {
  return current ? view(current) : null;
}

export function runActive(): boolean {
  return current !== null && (current.phase === 'pulling' || current.phase === 'verifying');
}

/** Starts a download, unless one is in flight (then false). The promise of the run is `settled()`. */
export function startRun(model: string, io: RunIo): boolean {
  if (runActive()) return false;
  const run: Run = { model, phase: 'pulling', progress: NO_PROGRESS, failure: null, abort: new AbortController(), done: Promise.resolve() };
  current = run;
  run.done = (async () => {
    const fail = (kind: FailureKind): void => {
      run.phase = 'failed';
      run.failure = kind;
      io.log({ model, phase: 'failed', failure: kind });
    };
    try {
      await io.pull(model, run.abort.signal, (e) => {
        run.progress = addPullEvent(run.progress, e);
      });
      run.phase = 'verifying';
      const answered = await io.verify(model, run.abort.signal);
      if (!answered.ok) return fail(failureKind(answered.message) === 'other' ? 'notLoaded' : failureKind(answered.message));
      await io.enable(model);
      run.phase = 'ready';
      run.progress = addPullEvent(run.progress, { status: 'success' });
      io.log({ model, phase: 'ready' });
    } catch (err) {
      if (run.abort.signal.aborted) {
        run.phase = 'cancelled';
        io.log({ model, phase: 'cancelled' });
        return;
      }
      fail(failureKind(err instanceof Error ? err.message : String(err)));
    }
  })();
  return true;
}

/** Stops the run in flight; false when there is none. */
export function cancelRun(): boolean {
  if (!current || !runActive()) return false;
  current.abort.abort();
  return true;
}

/** Forgets a finished run, so the card shows the state Ollama is in again. */
export function clearRun(): void {
  if (current && !runActive()) current = null;
}

/** The promise of the current run (tests and shutdown). */
export function settled(): Promise<void> {
  return current?.done ?? Promise.resolve();
}
