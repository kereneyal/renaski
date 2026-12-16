import { applyApprovedClaimChange } from '../claims/store';
import { applyApprovedWeights } from '../fit/store';
import type { ActionKind } from './policy';

/*
 * What runs an approved action that stays on this machine (ADR 1004). The
 * approval screen runs it right after the yes, through `runApproved`, so it
 * runs once. An action with no executor here (anything that would leave the
 * machine) is never run by the dashboard: its feature runs it, or the person
 * does it themselves.
 */

type Executor = (row: { content: string }, approvalId: number) => Promise<string>;

const EXECUTORS: Partial<Record<ActionKind, Executor>> = {
  'claim.change': applyApprovedClaimChange,
  'scoring.weights.change': applyApprovedWeights,
};

export function executorFor(action: string): Executor | undefined {
  return Object.prototype.hasOwnProperty.call(EXECUTORS, action) ? EXECUTORS[action as ActionKind] : undefined;
}
