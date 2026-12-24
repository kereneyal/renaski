import { createHash } from 'node:crypto';
import { prisma } from '../db';
import { GMAIL_IMPORT_POLICY_VERSION, RELEVANCE_POLICY, type Allowlist, type RunLimits } from './gmail-import-policy';
import { SOURCE_PARSER_VERSION } from './gmail-import-sources';

/*
 * The preview acknowledgement. A person looks at a preview and acknowledges it;
 * a scheduled import may run only while that acknowledgement matches the
 * settings it was given for. The match is a fingerprint of the settings that
 * change what would be written, so a change to any of them makes the old
 * acknowledgement stop counting, with no separate revoke step.
 */

export interface AckInput {
  /** The saved Gmail query, as the import uses it. Only its hash is kept. */
  query: string;
  allowlist: Allowlist;
  limits: RunLimits;
}

/** A stable fingerprint of the settings that decide what a run writes. */
export function importFingerprint(
  input: AckInput,
  versions: { policy: string; parser: string; relevance: string } = { policy: GMAIL_IMPORT_POLICY_VERSION, parser: SOURCE_PARSER_VERSION, relevance: RELEVANCE_POLICY },
): string {
  const canonical = JSON.stringify({
    policy: versions.policy,
    parser: versions.parser,
    relevance: versions.relevance,
    query: input.query.trim(),
    senders: [...input.allowlist.senders].map((s) => s.trim().toLowerCase()).sort(),
    domains: [...input.allowlist.domains].map((d) => d.trim().toLowerCase()).sort(),
    limits: [input.limits.maxMessages, input.limits.maxCandidates, input.limits.maxImported],
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Records the acknowledgement of the preview the person saw. The fingerprint
 * they saw must equal the current one: a preview shown before a change cannot
 * be acknowledged after it. Stores the fingerprint and a time only.
 */
export async function recordPreviewAcknowledgement(input: AckInput & { shownFingerprint: string; now: Date }): Promise<{ ok: true; fingerprint: string } | { ok: false; reason: 'stale-preview' }> {
  const current = importFingerprint(input);
  if (current !== input.shownFingerprint) return { ok: false, reason: 'stale-preview' };
  await prisma.gmailImportAck.create({ data: { fingerprint: current, acknowledgedAt: input.now } });
  return { ok: true, fingerprint: current };
}

/** True when an acknowledgement exists for exactly these settings. Older ones with other settings do not count. */
export async function hasValidAcknowledgement(input: AckInput): Promise<boolean> {
  const found = await prisma.gmailImportAck.findFirst({ where: { fingerprint: importFingerprint(input) }, select: { id: true } });
  return found !== null;
}
