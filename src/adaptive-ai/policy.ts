import type { AiProviderId } from '../ai-engine';
import type { Candidate } from './catalog';

/*
 * Cost modes (ADR 1060). Pure. What a mode allows is a rule in code, read
 * before every attempt, never a prompt:
 *
 * - `local-only`: no text leaves this machine. Only local engines.
 * - `free-first` (the default): no call that is billed per token. Local
 *   engines, and the subscription engines the person already enabled
 *   (plan-covered: no money per call, but the text does go to the vendor,
 *   which the person approved when they enabled it).
 * - `balanced`: free first, then a billed engine the person enabled, only
 *   while the month's spend plus this call's estimate stays inside the
 *   budget the person set. A budget of 0 means no billed call at all.
 *
 * In every mode an engine the person did not enable is never used: the POC
 * never sends text to a service on its own initiative.
 */

export const COST_MODES = ['free-first', 'local-only', 'balanced'] as const;
export type CostMode = (typeof COST_MODES)[number];

export interface CostPolicy {
  mode: CostMode;
  /** The approved monthly ceiling for billed calls, in micro-dollars. */
  monthlyBudgetMicroUsd: number;
  /** What billed calls have spent this month (the ledger's total, ADR 0055). */
  spentThisMonthMicroUsd: number;
  /** Engines the person enabled — the only cloud engines that may receive text. */
  approvedEngines: readonly AiProviderId[];
}

export const DEFAULT_POLICY: CostPolicy = { mode: 'free-first', monthlyBudgetMicroUsd: 0, spentThisMonthMicroUsd: 0, approvedEngines: [] };

export type PolicyRefusal = 'not-local' | 'billed' | 'not-approved' | 'no-budget' | 'over-budget' | 'unpriced';

export type PolicyVerdict = { ok: true } | { ok: false; reason: PolicyRefusal };

export function admits(c: Pick<Candidate, 'local' | 'provider' | 'billing'>, estimateMicroUsd: number | null, policy: CostPolicy): PolicyVerdict {
  if (c.local) return { ok: true };
  if (policy.mode === 'local-only') return { ok: false, reason: 'not-local' };
  if (!policy.approvedEngines.includes(c.provider)) return { ok: false, reason: 'not-approved' };
  if (c.billing !== 'billed') return { ok: true };
  if (policy.mode === 'free-first') return { ok: false, reason: 'billed' };
  if (policy.monthlyBudgetMicroUsd <= 0) return { ok: false, reason: 'no-budget' };
  if (estimateMicroUsd === null) return { ok: false, reason: 'unpriced' };
  if (policy.spentThisMonthMicroUsd + estimateMicroUsd > policy.monthlyBudgetMicroUsd) return { ok: false, reason: 'over-budget' };
  return { ok: true };
}

/** The policy after a call spent this much: the runner re-reads the budget before the next attempt. */
export function afterSpend(policy: CostPolicy, spentMicroUsd: number): CostPolicy {
  return { ...policy, spentThisMonthMicroUsd: policy.spentThisMonthMicroUsd + Math.max(0, spentMicroUsd) };
}
