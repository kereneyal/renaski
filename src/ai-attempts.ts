import { AsyncLocalStorage } from 'node:async_hooks';
import type { AiProviderId } from './ai-engine';
import { healthOfOutcome, type EngineHealthStatus } from './ai-provider-health';

/*
 * The engines a piece of work asked, told to the work (a run on the progress
 * page) the way window-refusal.ts tells it of a refused prompt: ambient,
 * because the calls happen several layers down and only the run knows the
 * page. Each attempt is the engine and how it ended — never a prompt, a reply
 * or a provider's own sentence.
 */

export interface ChainAttempt {
  engine: AiProviderId;
  outcome: string;
}

const listener = new AsyncLocalStorage<(attempt: ChainAttempt) => void>();

/** Runs `work`, calling `heard` for every engine attempt made inside it. */
export function onEngineAttempt<T>(heard: (attempt: ChainAttempt) => void, work: () => Promise<T>): Promise<T> {
  return listener.run(heard, work);
}

/** One attempt ended; nobody listening, nothing happens. */
export function engineAttempted(attempt: ChainAttempt): void {
  listener.getStore()?.(attempt);
}

/** An engine that failed in a run, and what its failure says about it. */
export interface EngineSetback {
  engine: AiProviderId;
  status: EngineHealthStatus;
}

export interface RunEngines {
  /** Engines that failed for a reason about the provider, each once, the latest reason kept. */
  setbacks: EngineSetback[];
  /** The engine that answered last, when one did. */
  servedBy: AiProviderId | null;
}

/** What a run's attempts say: who failed and why, and who answered in the end. */
export function summarizeAttempts(attempts: readonly ChainAttempt[]): RunEngines {
  const setbacks = new Map<AiProviderId, EngineHealthStatus>();
  let servedBy: AiProviderId | null = null;
  for (const a of attempts) {
    if (a.outcome === 'ok') {
      servedBy = a.engine;
      setbacks.delete(a.engine);
      continue;
    }
    const status = healthOfOutcome(a.outcome);
    if (status) setbacks.set(a.engine, status);
  }
  return { setbacks: [...setbacks].map(([engine, status]) => ({ engine, status })), servedBy };
}

/**
 * Remembers which setbacks were already told, so the same unresolved problem
 * is said once and not on every run (the card on Settings keeps saying it).
 * An engine that answers again is forgotten, so its next failure is news.
 */
export function createSetbackMemory(): {
  fresh(setbacks: readonly EngineSetback[]): EngineSetback[];
  answered(engine: AiProviderId): void;
} {
  const told = new Map<AiProviderId, EngineHealthStatus>();
  return {
    fresh(setbacks) {
      const news = setbacks.filter((s) => told.get(s.engine) !== s.status);
      for (const s of setbacks) told.set(s.engine, s.status);
      return news;
    },
    answered(engine) {
      told.delete(engine);
    },
  };
}
