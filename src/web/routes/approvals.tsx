/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { z } from 'zod';
import { ApprovalError, decideApproval, getApproval, listApprovals, runApproved } from '../../approvals/store';
import { executorFor } from '../../approvals/executors';
import { listEvents } from '../../audit/store';
import { ApprovalDetailPage, ApprovalsPage } from '../pages/approvals';
import { ActivityPage } from '../pages/activity';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { idParam } from '../params';
import { t } from '../../i18n/t';

/*
 * The approval queue and the activity log on the dashboard (ADR 1003, 1004).
 * A decision is a POST that names the hash of what the page showed; the
 * store refuses a yes to anything else.
 */

export const approvalsRoute = new Hono();

approvalsRoute.get('/approvals', async (c) => {
  const rows = await listApprovals();
  return c.html(<ApprovalsPage rows={rows} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

approvalsRoute.get('/approvals/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const row = Number.isNaN(id) ? null : await getApproval(id);
  if (!row) return c.notFound();
  return c.html(<ApprovalDetailPage row={row} flash={parseFlashCookie(c.req.header('cookie'))} />, 200, { 'Set-Cookie': clearFlashCookie() });
});

const DecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  verbatim: z.literal('1').optional(),
  note: z.string().max(500).optional(),
});

const REFUSAL = {
  not_found: 'approvals.flash.notFound',
  not_allowed: 'approvals.flash.notAllowed',
  stale: 'approvals.flash.stale',
  verbatim_required: 'approvals.flash.verbatim',
  not_approved: 'approvals.flash.notAllowed',
  refused: 'approvals.flash.notAllowed',
} as const;

approvalsRoute.post('/approvals/:id/decide', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  const back = `/approvals/${id}`;
  const parsed = DecisionSchema.safeParse(await c.req.parseBody());
  if (!parsed.success) return flashRedirect(back, 'err', t('approvals.flash.invalid'));
  let decided;
  try {
    decided = await decideApproval({ id, decision: parsed.data.decision, shownHash: parsed.data.hash, verbatimConfirmed: parsed.data.verbatim === '1', note: parsed.data.note });
  } catch (err) {
    if (err instanceof ApprovalError) return flashRedirect(back, 'err', t(REFUSAL[err.code]));
    throw err;
  }
  // An action that stays on this machine runs at once, exactly once (executors.ts).
  const execute = decided.status === 'approved' ? executorFor(decided.action) : undefined;
  if (execute) {
    const outcome = await runApproved(id, (row) => execute(row, id));
    if (outcome.ran && outcome.status === 'failed') return flashRedirect(back, 'err', t('approvals.flash.failed'));
    return flashRedirect(back, 'ok', t('approvals.flash.done'));
  }
  return flashRedirect(back, 'ok', t(parsed.data.decision === 'approve' ? 'approvals.flash.approved' : 'approvals.flash.rejected'));
});

approvalsRoute.get('/activity', async (c) => {
  const correlation = c.req.query('correlation')?.slice(0, 64) || undefined;
  const rows = await listEvents({ correlationId: correlation });
  return c.html(<ActivityPage rows={rows} correlation={correlation} />);
});
