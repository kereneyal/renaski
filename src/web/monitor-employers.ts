import { companyKeyOf, monitorHref, type Monitoring, type MonitorRow } from './company-monitoring';
import { employerKey } from '../employer';

/*
 * Employers on Company monitoring (ADR 1055, stage 3b): who hires, kept apart
 * from the sources that carry their postings. An employer is derived, never
 * stored — the key every posting already carries (`Job.employerKey`, ADR 0056),
 * a source that IS that employer (`companyKeyOf`), a target the person set
 * (ADR 1037) and a mute. So nothing new is written to know one, and the
 * coverage advice is arithmetic on those four: an employer whose postings
 * arrive only through aggregators, or a target with no source of its own, is
 * worth a careers page of its own. Nothing here reads or adds a source.
 */

/** The window an employer's postings are counted in: a dismissed posting is deleted after thirty days (cleanup-job.ts). */
export const EMPLOYER_DAYS = 30;
/** Postings in the window from which an employer with no source of its own is worth one. */
export const GAP_MIN_POSTINGS = 3;
/** How many employers the list draws; the rest are counted, never drawn. */
export const EMPLOYER_LIST_MAX = 200;
/** How many the Overview's "Worth adding" card names. */
export const WORTH_ADDING_ROWS = 5;

/** One group of the last EMPLOYER_DAYS' postings: an employer through one source. */
export interface EmployerPostings {
  key: string;
  companyId: number;
  postings: number;
  /** The name the postings gave the employer, when an aggregator named one. */
  employer: string | null;
}

export interface EmployerTargetInput {
  id: number;
  employerKey: string;
  name: string;
  /** Paused and not-interested targets are listed, but nothing is owed on them (targets/model.ts). */
  pursued: boolean;
}

/**
 * covered: a source of its own is on · paused: one exists and is off ·
 * gap: none, and it is a pursued target or posts often · muted: the person
 * said no · quiet: nothing to suggest.
 */
const COVERAGES = ['gap', 'paused', 'covered', 'quiet', 'muted'] as const;
export type Coverage = (typeof COVERAGES)[number];

export interface EmployerSourceRef {
  id: number;
  name: string;
  monitoring: Monitoring;
  /** Off because its whole family is switched off on Settings → Sources, which its own toggle cannot undo. */
  familyPaused: boolean;
}

export interface EmployerRow {
  key: string;
  name: string;
  /** Postings kept from it in the last EMPLOYER_DAYS, every source together. */
  postings: number;
  /** The monitored sources those postings came through, most first; a pasted or imported row is counted, not listed. */
  via: (EmployerSourceRef & { postings: number })[];
  /** Sources that are this employer: its board, its careers page. */
  own: EmployerSourceRef[];
  target: { id: number; pursued: boolean } | null;
  muted: boolean;
  coverage: Coverage;
}

export interface EmployerInputs {
  postings: readonly EmployerPostings[];
  rows: readonly MonitorRow[];
  /** Names of the rows a posting came through that are no monitored source (a paste, an import). */
  otherNames: ReadonlyMap<number, string>;
  targets: readonly EmployerTargetInput[];
  muted: ReadonlySet<string>;
}

function coverageOf(e: Omit<EmployerRow, 'coverage'>): Coverage {
  if (e.muted) return 'muted';
  // A page the person pastes is watched by hand: theirs to read, nothing to add.
  if (e.own.some((s) => s.monitoring !== 'paused')) return 'covered';
  if (e.own.length > 0) return 'paused';
  // A paused or not-interested target owes nothing (targets/model.ts:isPursued), however often it posts.
  if (e.target !== null && !e.target.pursued) return 'quiet';
  if (e.target?.pursued || e.postings >= GAP_MIN_POSTINGS) return 'gap';
  return 'quiet';
}

const COVERAGE_RANK: Record<Coverage, number> = { gap: 0, paused: 1, covered: 2, quiet: 3, muted: 4 };

/** Targets first, then what is owed, then the busiest, then the name. */
function byEmployerOrder(a: EmployerRow, b: EmployerRow): number {
  return (
    Number(b.target?.pursued ?? false) - Number(a.target?.pursued ?? false) ||
    COVERAGE_RANK[a.coverage] - COVERAGE_RANK[b.coverage] ||
    b.postings - a.postings ||
    a.name.localeCompare(b.name)
  );
}

/** Every employer this install knows of: posting in the window, a source of its own, or a target. */
export function employerRows(input: EmployerInputs): EmployerRow[] {
  const byId = new Map(input.rows.map((r) => [r.id, r]));
  const acc = new Map<string, { name: string | null; postings: number; via: Map<number, number>; own: EmployerSourceRef[]; target: EmployerRow['target'] }>();
  const entry = (key: string) => {
    let e = acc.get(key);
    if (e === undefined) {
      e = { name: null, postings: 0, via: new Map(), own: [], target: null };
      acc.set(key, e);
    }
    return e;
  };
  // A name from the employer's own source or target outranks one an aggregator wrote.
  for (const r of input.rows) {
    const key = companyKeyOf(r);
    if (key === null) continue;
    const e = entry(key);
    e.own.push({ id: r.id, name: r.name, monitoring: r.monitoring, familyPaused: r.familyPaused });
    e.name ??= r.name;
  }
  for (const t of input.targets) {
    const e = entry(t.employerKey);
    e.target = { id: t.id, pursued: t.pursued };
    e.name ??= t.name;
  }
  for (const p of input.postings) {
    if (p.key === '' || p.postings <= 0) continue;
    // A feed that names no employer files its postings under its own name (employer.ts:hiringKey); that name is no employer.
    const via = byId.get(p.companyId);
    if (via !== undefined && via.atsType === 'FEED' && p.key === employerKey(via.name)) continue;
    const e = entry(p.key);
    e.postings += p.postings;
    e.via.set(p.companyId, (e.via.get(p.companyId) ?? 0) + p.postings);
    // A direct board names nobody: its postings' employer is the source itself.
    e.name ??= p.employer ?? byId.get(p.companyId)?.name ?? input.otherNames.get(p.companyId) ?? null;
  }
  const out: EmployerRow[] = [];
  for (const [key, e] of acc) {
    const via = [...e.via]
      .flatMap(([id, postings]) => {
        const r = byId.get(id);
        return r === undefined ? [] : [{ id, name: r.name, monitoring: r.monitoring, familyPaused: r.familyPaused, postings }];
      })
      .sort((a, b) => b.postings - a.postings || a.name.localeCompare(b.name));
    const row = { key, name: e.name ?? key, postings: e.postings, via, own: e.own, target: e.target, muted: input.muted.has(key) };
    out.push({ ...row, coverage: coverageOf(row) });
  }
  return out.sort(byEmployerOrder);
}

// --- the view's query ----------------------------------------------------------

export const EMPLOYER_FILTERS = ['gaps', 'targets', 'covered', 'muted'] as const;
export type EmployerFilter = (typeof EMPLOYER_FILTERS)[number];

export interface EmployersQuery {
  q: string;
  filter: EmployerFilter | null;
}

const MAX_QUERY = 100;

export function parseEmployersQuery(get: (key: string) => string | undefined): EmployersQuery {
  const raw = get('filter') ?? '';
  return {
    q: (get('q') ?? '').trim().slice(0, MAX_QUERY),
    filter: (EMPLOYER_FILTERS as readonly string[]).includes(raw) ? (raw as EmployerFilter) : null,
  };
}

/** What is worth doing: no source of its own, or one that is off. */
export function isOwed(e: EmployerRow): boolean {
  return e.coverage === 'gap' || e.coverage === 'paused';
}

function passes(e: EmployerRow, f: EmployerFilter | null): boolean {
  switch (f) {
    case null:
      return true;
    case 'gaps':
      return isOwed(e);
    case 'targets':
      return e.target !== null;
    case 'covered':
      return e.coverage === 'covered';
    case 'muted':
      return e.muted;
  }
}

export interface EmployerList {
  rows: EmployerRow[];
  /** How many matched before the list was cut at EMPLOYER_LIST_MAX. */
  matched: number;
}

export function filterEmployers(rows: readonly EmployerRow[], query: EmployersQuery): EmployerList {
  const needle = query.q.toLocaleLowerCase();
  const matched = rows.filter((e) => passes(e, query.filter) && (needle === '' || e.name.toLocaleLowerCase().includes(needle) || e.key.includes(needle)));
  return { rows: matched.slice(0, EMPLOYER_LIST_MAX), matched: matched.length };
}

/** The Overview's card: what to add or switch on, targets first. */
export function worthAdding(rows: readonly EmployerRow[]): EmployerRow[] {
  return rows.filter(isOwed).slice(0, WORTH_ADDING_ROWS);
}

export function employersHref(query: EmployersQuery, patch: Partial<EmployersQuery> = {}): string {
  const next = { ...query, ...patch };
  return monitorHref('employers', { q: next.q, filter: next.filter });
}

/** Its postings on /jobs; a muted employer's are hidden there unless asked for. */
export function employerJobsHref(e: Pick<EmployerRow, 'key' | 'muted'>): string {
  const qs = new URLSearchParams({ employer: e.key });
  if (e.muted) qs.set('muted', '1');
  return `/jobs?${qs.toString()}`;
}

/** The target that holds it, or a new one with the name filled in. */
export function employerTargetHref(e: Pick<EmployerRow, 'name' | 'target'>): string {
  return e.target === null ? `/targets/new?company=${encodeURIComponent(e.name)}` : `/targets/${e.target.id}`;
}

/** Where its own source is: the Sources view at its row, the Watched view for a page pasted by hand, Settings for a family switched off. */
export function ownSourceHref(s: EmployerSourceRef): string {
  if (s.familyPaused) return '/settings?tab=sources';
  return monitorHref(s.monitoring === 'manual' ? 'watched' : 'sources', { q: s.name }, `row-${s.id}`);
}
