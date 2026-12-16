import { createHash } from 'node:crypto';

/*
 * An approval's life (ADR 1004). Pure.
 *
 *   pending ──approve──▶ approved ──run──▶ executed
 *      │                    │  └──run fails──▶ failed
 *      ├──reject──▶ rejected │
 *      └──expire──▶ expired  └──content changed──▶ expired
 *
 * `executed`, `failed`, `rejected` and `expired` are final. A failed run is
 * not retried on its own: an external action whose outcome is unknown must
 * not be repeated without the person (spec §9.5), so they ask again.
 */

export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'executed', 'failed', 'expired'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export type ApprovalMove = 'approve' | 'reject' | 'expire' | 'run' | 'fail';

const MOVES: Record<ApprovalMove, { from: ApprovalStatus[]; to: ApprovalStatus }> = {
  approve: { from: ['pending'], to: 'approved' },
  reject: { from: ['pending', 'approved'], to: 'rejected' },
  expire: { from: ['pending', 'approved'], to: 'expired' },
  run: { from: ['approved'], to: 'executed' },
  fail: { from: ['approved'], to: 'failed' },
};

export function isApprovalStatus(value: string): value is ApprovalStatus {
  return (APPROVAL_STATUSES as readonly string[]).includes(value);
}

/** The status after `move`, or null when the move is not allowed from `from`. */
export function nextStatus(from: ApprovalStatus, move: ApprovalMove): ApprovalStatus | null {
  const rule = MOVES[move];
  return rule.from.includes(from) ? rule.to : null;
}

export function isFinal(status: ApprovalStatus): boolean {
  return status === 'executed' || status === 'failed' || status === 'rejected' || status === 'expired';
}

/** JSON with its keys sorted at every depth, so the same content always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export interface ApprovalContent {
  action: string;
  target: string;
  recipient: string | null;
  content: string;
}

/** What an approval pins: the action, where it goes, who gets it and the exact words. */
export function contentHash(c: ApprovalContent): string {
  return createHash('sha256')
    .update(canonicalJson({ action: c.action, target: c.target, recipient: c.recipient, content: c.content }))
    .digest('hex');
}
