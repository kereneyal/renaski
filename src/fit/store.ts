import { prisma } from '../db';
import { requestApproval } from '../approvals/store';
import { recordEvent } from '../audit/store';
import { getFitWeights, setFitWeights } from '../settings';
import { FIT_DIMENSIONS, FitWeightsSchema, weightsVersion, type FitWeights } from './weighted';
import type { LinkableClaim } from './claim-links';

/*
 * Changing the fit weights (ADR 1012). Spec §8 puts it behind the person's
 * yes, so the settings form only asks: `requestWeightsChange` writes an
 * approval with the old and new weights in full, and the approval screen
 * runs `applyApprovedWeights` once, after the yes.
 */

const PAYLOAD_MARK = '--- weights (applied as written) ---';

interface WeightsPayload {
  from: string;
  to: FitWeights;
}

/** The approval's readable part: one line per dimension, before → after. */
function describeWeightsChange(from: FitWeights, to: FitWeights): string {
  return FIT_DIMENSIONS.map((d) => `${d}: ${from[d]} → ${to[d]}${from[d] === to[d] ? '' : '  (changed)'}`).join('\n');
}

export type WeightsRequest = { kind: 'unchanged' } | { kind: 'asked'; approvalId: number };

export async function requestWeightsChange(to: FitWeights): Promise<WeightsRequest> {
  const from = await getFitWeights();
  if (weightsVersion(from) === weightsVersion(to)) return { kind: 'unchanged' };
  const payload: WeightsPayload = { from: weightsVersion(from), to };
  const approval = await requestApproval({
    action: 'scoring.weights.change',
    target: `fit weights ${weightsVersion(from)}`,
    title: `Change the fit weights to ${weightsVersion(to)}`,
    content: `${describeWeightsChange(from, to)}\n\nApplies to postings scored from now on; stored scores keep the weights they were scored with.\n\n${PAYLOAD_MARK}\n${JSON.stringify(payload)}`,
    reversible: true,
    idempotencyKey: `scoring.weights.change:${weightsVersion(from)}:${weightsVersion(to)}`,
    requestedBy: 'user',
  });
  return { kind: 'asked', approvalId: approval.id };
}

/** The executor of an approved scoring.weights.change (src/approvals/executors.ts). Refuses when the weights moved on since the ask. */
export async function applyApprovedWeights(approval: { content: string }, approvalId: number): Promise<string> {
  const at = approval.content.lastIndexOf(PAYLOAD_MARK);
  if (at < 0) throw new Error('the approval carries no weights');
  const payload = JSON.parse(approval.content.slice(at + PAYLOAD_MARK.length)) as WeightsPayload;
  const to = FitWeightsSchema.parse(payload.to);
  const current = weightsVersion(await getFitWeights());
  if (current !== payload.from) throw new Error(`the weights changed since this was asked (${payload.from} → ${current}); nothing applied`);
  await setFitWeights(to);
  await recordEvent({ actor: 'user', action: 'scoring.weights.changed', entityType: 'settings', beforeRef: payload.from, afterRef: weightsVersion(to), details: { approval: approvalId } });
  return `fit weights are now ${weightsVersion(to)}`;
}

/**
 * The verified claims a fit score links (ADR 1021), read once per scoring
 * run. Here rather than in `claims/store.ts`, which reads the resume module:
 * the worker scores, and the worker does not import it (ADR 0008).
 */
export async function loadLinkableClaims(): Promise<LinkableClaim[]> {
  return prisma.claim.findMany({
    where: { verificationStatus: 'verified' },
    select: { id: true, type: true, canonicalText: true, skills: true, role: true, employer: true },
    orderBy: { id: 'asc' },
  });
}

/** A linked claim as the job page names it: its words, and whether it is still verified. */
export interface LinkedClaim {
  id: number;
  text: string;
  verified: boolean;
}

/** The claims a set of fit breakdowns links, by id; a claim deleted since is simply absent. */
export async function linkedClaims(ids: readonly number[]): Promise<Map<number, LinkedClaim>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.claim.findMany({ where: { id: { in: [...ids] } }, select: { id: true, canonicalText: true, verificationStatus: true } });
  return new Map(rows.map((r) => [r.id, { id: r.id, text: r.canonicalText, verified: r.verificationStatus === 'verified' }]));
}
