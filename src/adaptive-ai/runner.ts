import { admits, afterSpend, type CostPolicy, type PolicyRefusal } from './policy';
import { gateReply, type GateFailure, type GateSpec } from './quality-gate';
import type { RoutedCandidate, Route } from './select';

/*
 * One task through its route (ADR 1060): try each candidate in order, hold
 * its answer to the gates, and move on only when it failed them. The call
 * itself is injected — in the POC it is a test double or a dry run; wired
 * into the product it would be one `ai-runtime.ts` call pinned to one engine
 * (`AiCallRequest.engine`, as the engine trial already does), so the active
 * engine chain is never changed by this module.
 *
 * The cost policy is read again before EVERY attempt with what has been
 * spent so far, so a run of fallbacks cannot spend past the budget.
 */

export interface CallResult {
  text: string;
  /** What the attempt cost (the ledger's figure); null when the vendor did not say. */
  costMicroUsd: number | null;
  ms: number;
}

export type CallFn = (c: RoutedCandidate) => Promise<CallResult | null>;

export interface Attempt {
  provider: string;
  model: string;
  outcome: 'passed' | 'rejected' | 'no-answer' | 'refused';
  failures: GateFailure[];
  refusal?: PolicyRefusal;
  costMicroUsd: number;
}

export interface RunResult {
  ok: boolean;
  text: string | null;
  answeredBy: RoutedCandidate | null;
  attempts: Attempt[];
  spentMicroUsd: number;
}

export async function runAdaptive(route: Route, gate: GateSpec, policy: CostPolicy, call: CallFn): Promise<RunResult> {
  const attempts: Attempt[] = [];
  let current = policy;
  let spent = 0;
  for (const c of route.plan) {
    const verdict = admits(c, c.estimateMicroUsd, current);
    if (!verdict.ok) {
      attempts.push({ provider: c.provider, model: c.model, outcome: 'refused', failures: [], refusal: verdict.reason, costMicroUsd: 0 });
      continue;
    }
    const out = await call(c);
    if (out === null) {
      attempts.push({ provider: c.provider, model: c.model, outcome: 'no-answer', failures: [], costMicroUsd: 0 });
      continue;
    }
    // An unknown cost on a billed call is charged at its estimate, never at zero.
    const cost = c.billing === 'billed' ? (out.costMicroUsd ?? c.estimateMicroUsd ?? 0) : 0;
    spent += cost;
    current = afterSpend(current, cost);
    const result = gateReply(out.text, gate);
    if (result.pass) {
      attempts.push({ provider: c.provider, model: c.model, outcome: 'passed', failures: [], costMicroUsd: cost });
      return { ok: true, text: out.text, answeredBy: c, attempts, spentMicroUsd: spent };
    }
    attempts.push({ provider: c.provider, model: c.model, outcome: 'rejected', failures: result.failures, costMicroUsd: cost });
  }
  return { ok: false, text: null, answeredBy: null, attempts, spentMicroUsd: spent };
}

/**
 * Tasks in flight, so an update never swaps a model under one (ADR 1060):
 * `updates.ts` activates only when this reads zero.
 */
export interface ActivityTracker {
  begin(): () => void;
  active(): number;
}

export function createActivityTracker(): ActivityTracker {
  let n = 0;
  return {
    begin() {
      n++;
      let done = false;
      return () => {
        if (!done) {
          done = true;
          n--;
        }
      };
    },
    active: () => n,
  };
}

/** `runAdaptive` with the task counted while it runs. */
export async function trackedRun(tracker: ActivityTracker, ...args: Parameters<typeof runAdaptive>): Promise<RunResult> {
  const end = tracker.begin();
  try {
    return await runAdaptive(...args);
  } finally {
    end();
  }
}
