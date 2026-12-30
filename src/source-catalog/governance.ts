/*
 * Source governance (Universal Job Discovery, batch 1): whether Renaski
 * may read a source at all, kept apart from whether the source is working.
 * Pure. ADR 0005 and ADR 1056 stay in force; this adds the permission
 * question the catalog did not ask.
 *
 * Two fields, never one:
 * - `permission`: what we are allowed to do with the source. Only the three
 *   authorised states may ingest, and each needs recorded evidence (where
 *   the permission is written, what use it allows, when it was read).
 * - `operational`: whether the reader works. A healthy reader of a source
 *   we may not read stays off; a permitted source that is failing is
 *   `degraded`, not a permission question.
 *
 * Public visibility is not permission: a page anyone can open may still
 * forbid automated collection or redistribution, and an aggregator cannot
 * grant rights over content it does not own.
 */

const PERMISSION_STATES = [
  'unreviewed',
  'directory_only',
  'manual_user_access',
  'authorized_api',
  'authorized_feed',
  'licensed_integration',
  'restricted',
  'blocked',
] as const;
export type PermissionState = (typeof PERMISSION_STATES)[number];

const OPERATIONAL_STATES = ['disabled', 'experimental', 'enabled', 'degraded', 'temporarily_unavailable'] as const;
export type OperationalState = (typeof OPERATIONAL_STATES)[number];

const INGESTIBLE: ReadonlySet<PermissionState> = new Set(['authorized_api', 'authorized_feed', 'licensed_integration']);
const RUNNING: ReadonlySet<OperationalState> = new Set(['experimental', 'enabled', 'degraded']);

export type SourceKind =
  | 'ats'
  | 'employer_career_page'
  | 'job_portal'
  | 'public_sector'
  | 'community'
  | 'social_network'
  | 'aggregator'
  | 'user_import';

export interface PermissionEvidence {
  /** Where the permission is written: terms, API documentation, an agreement on file. */
  reference: string;
  /** What the permission allows, in our words: "personal job search, local storage, no redistribution". */
  allowedUse: string;
  /** `YYYY-MM-DD` the evidence was read. */
  reviewedAt: string;
}

export interface SourceGovernance {
  key: string;
  name: string;
  kind: SourceKind;
  permission: PermissionState;
  operational: OperationalState;
  evidence: PermissionEvidence | null;
  /** Why it may not be read yet, when it may not. */
  blocker: string | null;
}

export type IngestRefusal =
  | 'not-authorized'
  | 'no-evidence'
  | 'not-running'
  | 'blocked-by-policy';

/**
 * Social networks and closed communities ADR 0005 already rules out: no
 * permission state opens them. Kept by kind so a new entry cannot slip in
 * under another name.
 */
const NEVER_INGEST: ReadonlySet<SourceKind> = new Set(['social_network']);

/** Whether the tick may read this source now; the reasons when not. */
export function ingestRefusals(g: SourceGovernance): IngestRefusal[] {
  const out: IngestRefusal[] = [];
  if (NEVER_INGEST.has(g.kind) || g.permission === 'blocked' || g.permission === 'restricted') {
    out.push('blocked-by-policy');
  }
  if (!INGESTIBLE.has(g.permission)) out.push('not-authorized');
  if (!g.evidence || !g.evidence.reference.trim() || !g.evidence.allowedUse.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(g.evidence.reviewedAt)) {
    out.push('no-evidence');
  }
  if (!RUNNING.has(g.operational)) out.push('not-running');
  return out;
}

export function mayIngest(g: SourceGovernance): boolean {
  return ingestRefusals(g).length === 0;
}

/**
 * Switching a source on: the only change of `operational` a person or the
 * reconciler asks for. Refused for anything that may not be read, so a
 * restricted source cannot be turned on by a click, a pack or a backfill.
 */
export function activate(g: SourceGovernance): { ok: true; next: SourceGovernance } | { ok: false; refusals: IngestRefusal[] } {
  const next: SourceGovernance = { ...g, operational: g.operational === 'disabled' ? 'enabled' : g.operational };
  const refusals = ingestRefusals(next);
  return refusals.length === 0 ? { ok: true, next } : { ok: false, refusals };
}

/**
 * The Israeli general portals and social sources the research named, as
 * they stand: none is readable. Each line records what is missing, and
 * nothing here is a claim about the site's terms beyond "not reviewed".
 * Opening one needs its own evidence and the product owner's approval;
 * nobody was contacted.
 */
export const ISRAEL_SOURCE_REVIEW: readonly SourceGovernance[] = [
  portal('portal:drushim', 'Drushim', 'Not reviewed. No documented public API or written data-use permission is on file.'),
  portal('portal:alljobs', 'AllJobs', 'Not reviewed. No documented public API or written data-use permission is on file.'),
  portal('portal:jobmaster', 'JobMaster', 'Not reviewed. No documented public API or written data-use permission is on file.'),
  portal('portal:jobify360', 'Jobify360', 'Not reviewed.'),
  portal('portal:sababajobs', 'SababaJobs', 'Not reviewed.'),
  portal('portal:talentflow', 'TalentFlow', 'Not reviewed.'),
  portal('portal:qjob', 'QJob', 'Not reviewed.'),
  portal('portal:mivzaklive-jobs', 'jobs.mivzaklive.co.il', 'Not reviewed.'),
  {
    key: 'aggregator:hamshushlaiks-hr',
    name: 'חמשושלייקס HR',
    kind: 'aggregator',
    permission: 'restricted',
    operational: 'disabled',
    evidence: null,
    blocker:
      'An aggregator: most of its listings come from Facebook groups it does not own, so it cannot grant rights over them. Its database is not copied.',
  },
  social('social:facebook-groups', 'Facebook job groups'),
  social('social:linkedin', 'LinkedIn'),
  {
    key: 'public:israel-employment-service',
    name: 'Israel Employment Service',
    kind: 'public_sector',
    permission: 'unreviewed',
    operational: 'disabled',
    evidence: null,
    blocker: 'Not reviewed. An official feed or API, and its terms, still have to be found.',
  },
  {
    key: 'public:civil-service-commission',
    name: 'Civil Service Commission',
    kind: 'public_sector',
    permission: 'unreviewed',
    operational: 'disabled',
    evidence: null,
    blocker: 'Not reviewed. An official feed or API, and its terms, still have to be found.',
  },
];

function portal(key: string, name: string, blocker: string): SourceGovernance {
  return { key, name, kind: 'job_portal', permission: 'unreviewed', operational: 'disabled', evidence: null, blocker };
}

function social(key: string, name: string): SourceGovernance {
  return {
    key,
    name,
    kind: 'social_network',
    permission: 'blocked',
    operational: 'disabled',
    evidence: null,
    blocker: 'ADR 0005: no automation of social networks; content behind a sign-in is never collected.',
  };
}
