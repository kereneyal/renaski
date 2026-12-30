/*
 * The activity log's rows, built and scrubbed (ADR 1003). Pure — the store
 * writes what this returns and nothing else.
 *
 * A row says who did what to which row, never the content: an id, a hash or
 * a version goes in `beforeRef` / `afterRef`, and `details` is a handful of
 * short scalars. Anything that looks like a secret or a body of text is
 * dropped here, so a careless call site cannot put a key or a resume in the
 * log (spec §6.12: "no secrets or full sensitive content in logs").
 */

const EVENT_ACTORS = ['user', 'worker', 'system', 'ai'] as const;
export type EventActor = (typeof EVENT_ACTORS)[number];

/** Every action the log knows. A new one is added here, so a typo does not compile. */
const EVENT_ACTIONS = [
  'approval.requested',
  'approval.decided',
  'approval.executed',
  'approval.failed',
  'approval.voided',
  'secret.set',
  'secret.removed',
  'secrets.moved',
  'notify.target.added',
  'notify.target.removed',
  'notify.target.token_replaced',
  'job.stage.changed',
  'job.status.changed',
  'job.noResponse.snoozed',
  'job.noResponse.muted',
  'job.description.edited',
  'job.details.edited',
  'job.details.restored',
  'claim.created',
  'claim.edited',
  'claim.status.changed',
  'document.kept',
  'document.claims.changed',
  'document.status.changed',
  'document.deleted',
  'interview.saved',
  'interview.deleted',
  'interview.prep.generated',
  'interview.prep.edited',
  'interview.prep.deleted',
  'interview.rehearsal.reviewed',
  'interview.rehearsal.deleted',
  'story.saved',
  'story.deleted',
  'story.state.changed',
  'story.drafted',
  'interview.storypack.generated',
  'interview.hiringbrief.generated',
  'interview.storypack.edited',
  'interview.storypack.deleted',
  'interview.practice.started',
  'interview.practice.finished',
  'interview.practice.deleted',
  'offer.saved',
  'offer.deleted',
  'contact.created',
  'contact.edited',
  'contact.deleted',
  'interaction.recorded',
  'outreach.drafted',
  'outreach.edited',
  'outreach.status.changed',
  'research.created',
  'research.edited',
  'research.status.changed',
  'answer.created',
  'answer.edited',
  'answer.status.changed',
  'backup.created',
  'backup.code.shown',
  'backup.restored',
  'backup.restore.staged',
  'backup.restore.cancelled',
  'backup.restore.kept',
  'backup.restore.undone',
  'claims.reviewed',
  'data.exported',
  'data.erased',
  'retention.changed',
  'scoring.weights.changed',
  'notice.prefs.changed',
  'mail.imported',
  'mailbox.connect',
  'mailbox.read',
  'gmail.import.consent',
  'gmail.import.allowlist',
  'gmail.import.revoke',
  'gmail.import.undo',
  'gmail.import.preview',
  'gmail.import.approve',
  'speakapp.connect',
  'speakapp.read',
  'speakapp.disconnect',
  'levels.read',
  'speakapp.inbox.dismissed',
  'speakapp.inbox.restored',
  'speakapp.inbox.linked',
  'duplicate.confirmed',
  'duplicate.rejected',
  'duplicate.undone',
  'saved-search.created',
  'saved-search.edited',
  'saved-search.deleted',
  'target.created',
  'target.edited',
  'target.deleted',
  'career.source.imported',
  'career.source.reprocessed',
  'career.source.readiness',
  'career.item.added',
  'career.item.confirmed',
  'career.item.rejected',
  'career.item.edited',
  'career.item.deleted',
  'comp.settings.updated',
  'ai.adaptive.updated',
  'comp.benchmarks.saved',
  'comp.benchmark.created',
  'comp.benchmark.deleted',
  'linkedin.scan.created',
  'linkedin.scan.deleted',
  'linkedin.draft.generated',
  'discover.profile.created',
  'discover.profile.updated',
  'discover.profile.deleted',
  'discover.titles.approved',
  'discover.run.completed',
  'discover.run.recovered',
  'discover.comeet.toggled',
  'discover.schedule.updated',
  'discover.digest.created',
  'discover.suggestion.decided',
  'assisted_apply.prepared',
  'assisted_apply.approved',
  'assisted_apply.cancelled',
  'discover.result.dismissed',
  'discover.result.restored',
  'discover.listing.saved',
  'discover.deep_eval.completed',
  'discover.deep_eval.failed',
] as const;
export type EventAction = (typeof EVENT_ACTIONS)[number];

export interface EventInput {
  actor: EventActor;
  action: EventAction;
  entityType?: string;
  entityId?: string | number;
  beforeRef?: string;
  afterRef?: string;
  correlationId?: string;
  model?: string;
  promptVersion?: number;
  details?: Record<string, unknown>;
}

export interface EventRow {
  actor: EventActor;
  action: EventAction;
  entityType: string | null;
  entityId: string | null;
  beforeRef: string | null;
  afterRef: string | null;
  correlationId: string | null;
  model: string | null;
  promptVersion: number | null;
  details: Record<string, string | number | boolean | null> | null;
}

/** A detail key that names a secret or a body of text is dropped whatever it holds. */
const BLOCKED_KEY = /(key|token|secret|password|passphrase|webhook|authorization|cookie|text|content|body|resume|letter|prompt)/i;
/** A detail value this long is a body of text, not a detail. */
const MAX_DETAIL_CHARS = 120;
export const MAX_DETAILS = 12;
const MAX_REF_CHARS = 200;

/** A value shaped like a credential, whatever its key says: a long unbroken run of key characters, or a bearer header. */
export function looksLikeSecret(value: string): boolean {
  if (/^bearer\s/i.test(value)) return true;
  if (/https?:\/\/[^\s]*discord(app)?\.com\/api\/webhooks\//i.test(value)) return true;
  if (/\b\d{6,}:[A-Za-z0-9_-]{30,}\b/.test(value)) return true; // a Telegram bot token
  return /[A-Za-z0-9_\-+/=]{32,}/.test(value) && !/^[a-f0-9]{64}$/.test(value); // a sha256 is a reference, not a secret
}

function cleanRef(value: string | undefined): string | null {
  if (value === undefined || value === '') return null;
  if (looksLikeSecret(value) && !/^[a-f0-9]{64}$/.test(value)) return '[redacted]';
  return value.length > MAX_REF_CHARS ? value.slice(0, MAX_REF_CHARS) : value;
}

/** The details kept: short scalars under harmless keys, at most MAX_DETAILS of them. */
export function scrubDetails(details: Record<string, unknown> | undefined): EventRow['details'] {
  if (!details) return null;
  const kept: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(details)) {
    if (Object.keys(kept).length >= MAX_DETAILS) break;
    if (BLOCKED_KEY.test(key)) continue;
    if (value === null || typeof value === 'boolean') kept[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) kept[key] = value;
    else if (typeof value === 'string') {
      if (value.length > MAX_DETAIL_CHARS || looksLikeSecret(value)) continue;
      kept[key] = value;
    }
  }
  return Object.keys(kept).length > 0 ? kept : null;
}

/** The row for an event, scrubbed. */
export function buildEvent(input: EventInput): EventRow {
  return {
    actor: input.actor,
    action: input.action,
    entityType: input.entityType ?? null,
    entityId: input.entityId === undefined ? null : String(input.entityId),
    beforeRef: cleanRef(input.beforeRef),
    afterRef: cleanRef(input.afterRef),
    correlationId: input.correlationId ?? null,
    model: input.model ?? null,
    promptVersion: input.promptVersion ?? null,
    details: scrubDetails(input.details),
  };
}
