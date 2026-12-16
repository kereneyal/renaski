import { z } from 'zod';

/*
 * What Apple's tools print, read strictly (ADR 1064, P3-M1b2a). Pure. A reply
 * that is not exactly the shape it should be is "invalid", never a pass: notarytool
 * must say JSON with an id and a known status, stapler must say its worked-line,
 * and Gatekeeper must say accepted AND name the source "Notarized Developer ID"
 * (an image that is merely signed is accepted by a looser rule, and is not what a
 * release needs). The tests read recorded outputs; no tool is run here.
 */

const Status = z.enum(['Accepted', 'Invalid', 'Rejected', 'In Progress']);
const NotaryJson = z.object({ id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i), status: Status, message: z.string().optional(), name: z.string().optional(), path: z.string().optional() }).passthrough();

export type NotaryOutcome = { kind: 'accepted'; id: string } | { kind: 'rejected'; id: string; status: string } | { kind: 'in-progress'; id: string } | { kind: 'invalid-response'; why: string };

/** notarytool's `submit --wait --output-format json` result. Anything but a well-formed "Accepted" is not acceptance. */
export function parseNotaryResult(stdout: string, status: number): NotaryOutcome {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return { kind: 'invalid-response', why: `the reply is not JSON (exit ${status})` };
  }
  const p = NotaryJson.safeParse(json);
  if (!p.success) return { kind: 'invalid-response', why: 'the reply lacks a submission id or a known status' };
  if (p.data.status === 'Accepted') return status === 0 ? { kind: 'accepted', id: p.data.id } : { kind: 'invalid-response', why: `the status says Accepted but the tool exited ${status}` };
  if (p.data.status === 'In Progress') return { kind: 'in-progress', id: p.data.id };
  return { kind: 'rejected', id: p.data.id, status: p.data.status };
}

export interface ToolVerdict {
  ok: boolean;
  why?: string;
}

export function parseStapleResult(output: string, status: number): ToolVerdict {
  return status === 0 && /The staple and validate action worked!/.test(output) ? { ok: true } : { ok: false, why: firstLine(output) || `exit ${status}` };
}

export function parseStaplerValidate(output: string, status: number): ToolVerdict {
  return status === 0 && /The validate action worked!/.test(output) && !/failed/i.test(output) ? { ok: true } : { ok: false, why: firstLine(output) || `exit ${status}` };
}

/** Gatekeeper's assessment: accepted, and from a notarized Developer ID. */
export function parseSpctl(output: string, status: number): ToolVerdict {
  if (status !== 0 || !/: accepted\b/.test(output)) return { ok: false, why: firstLine(output) || `exit ${status}` };
  if (!/^source=Notarized Developer ID\s*$/m.test(output)) return { ok: false, why: 'accepted, but not as a notarized Developer ID' };
  return { ok: true };
}

function firstLine(text: string): string {
  return text.split('\n').map((l) => l.trim()).find((l) => l.length > 0)?.slice(0, 160) ?? '';
}
