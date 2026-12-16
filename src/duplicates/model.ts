import { fromDbBigInt, hamming64, MAX_HAMMING_DISTANCE, titlesAgree, titleWords } from '../fingerprint';

/*
 * Duplicate review (ADR 1034). Pure. The tick links a cross-listing on its
 * own (ADR 0018: another company, the same role, a near fingerprint); this
 * module finds what it leaves for the person — a repost on the same board,
 * an import or a saved page of a posting already stored, a copy whose
 * fingerprint is missing — and says why each pair looks alike. It decides
 * nothing: a pair becomes one posting, or two, only when the person says so.
 *
 * The guard against a wrong "same": two titles that name different roles are
 * never offered, nor two employers both named and different, nor the same
 * role in two places (Square's "Field Sales – Houston" and "– Los Angeles"),
 * unless both rows lead to the same address.
 */

/** A fingerprint this close, with the titles agreeing, is all but the same text. */
const NEAR_DISTANCE = 3;
/** Bands of the 64-bit fingerprint: two within MAX_HAMMING_DISTANCE (7) share at least one of 8. */
const BANDS = 8;
const BAND_BITS = 64 / BANDS;
/** Rows one key may hold before it says nothing (a feed's shared address, a common employer key). */
const MAX_BLOCK = 200;
export const MAX_GROUPS = 50;
/** Decisions a share is worked out from; under it the calibration says nothing. */
export const RATE_FLOOR = 5;

export type Confidence = 'high' | 'medium' | 'low';
export const CONFIDENCES: readonly Confidence[] = ['high', 'medium', 'low'];

export interface DupJob {
  id: number;
  title: string;
  companyId: number;
  source: string;
  employerKey: string | null;
  url: string;
  workplace: string;
  countries: readonly string[];
  simhash: bigint | null;
  crossListedOfJobId: number | null;
  status: string;
  fetchedAt: Date;
}

export interface Signals {
  /** Bits apart, or null when either row has no fingerprint (a short body). */
  distance: number | null;
  title: 'same' | 'agree' | 'differ';
  employer: 'same' | 'differ' | 'unknown';
  place: 'same' | 'differ' | 'unknown';
  sameLink: boolean;
  sameSource: boolean;
}

/** An address as two copies of one posting write it: no query, no fragment, no trailing slash, the host's case aside. */
export function linkKey(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${path}`;
  } catch {
    return null;
  }
}

function placeOf(a: DupJob, b: DupJob): Signals['place'] {
  const known = (j: DupJob) => j.countries.length > 0 || j.workplace !== 'UNKNOWN';
  if (!known(a) || !known(b)) return 'unknown';
  const same = a.workplace === b.workplace && a.countries.length === b.countries.length && a.countries.every((c) => b.countries.includes(c));
  return same ? 'same' : 'differ';
}

export function signalsOf(a: DupJob, b: DupJob): Signals {
  const ha = fromDbBigInt(a.simhash);
  const hb = fromDbBigInt(b.simhash);
  const la = linkKey(a.url);
  return {
    distance: ha !== null && hb !== null ? hamming64(ha, hb) : null,
    title: titleWords(a.title).join(' ') === titleWords(b.title).join(' ') ? 'same' : titlesAgree(a.title, b.title) ? 'agree' : 'differ',
    employer: a.employerKey === null || b.employerKey === null ? 'unknown' : a.employerKey === b.employerKey ? 'same' : 'differ',
    place: placeOf(a, b),
    sameLink: la !== null && la === linkKey(b.url),
    sameSource: a.companyId === b.companyId,
  };
}

/** How sure the signals are that two rows are one posting; null when they are not offered at all. */
export function confidenceOf(s: Signals): Confidence | null {
  if (s.sameLink) return 'high';
  if (s.title === 'differ' || s.employer === 'differ' || s.place === 'differ') return null;
  const near = s.distance !== null && s.distance <= MAX_HAMMING_DISTANCE;
  if (near && s.distance! <= NEAR_DISTANCE) return 'high';
  if (near) return 'medium';
  // No fingerprint to go by: the same employer, the very same title, the same place.
  if (s.distance === null && s.employer === 'same' && s.title === 'same' && s.place === 'same') return 'low';
  return null;
}

/** Each row's keys: its employer, its address, each band of its fingerprint. Two rows are compared only when they share one. */
function blockKeys(j: DupJob): string[] {
  const keys: string[] = [];
  if (j.employerKey) keys.push(`e:${j.employerKey}`);
  const link = linkKey(j.url);
  if (link) keys.push(`u:${link}`);
  const h = fromDbBigInt(j.simhash);
  if (h !== null) {
    for (let band = 0; band < BANDS; band++) keys.push(`b${band}:${(h >> BigInt(band * BAND_BITS)) & 0xffn}`);
  }
  return keys;
}

export interface DupPair {
  a: number;
  b: number;
  signals: Signals;
  confidence: Confidence;
}

export const pairKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Every pair the signals offer, the person's own "not the same" left out. */
export function candidatePairs(jobs: readonly DupJob[], different: ReadonlySet<string>): DupPair[] {
  const blocks = new Map<string, DupJob[]>();
  for (const j of jobs) {
    for (const k of blockKeys(j)) {
      const list = blocks.get(k);
      if (list) list.push(j);
      else blocks.set(k, [j]);
    }
  }
  const seen = new Set<string>();
  const pairs: DupPair[] = [];
  for (const list of blocks.values()) {
    if (list.length < 2 || list.length > MAX_BLOCK) continue;
    for (let i = 0; i < list.length; i++) {
      for (let k = i + 1; k < list.length; k++) {
        const [x, y] = list[i]!.id < list[k]!.id ? [list[i]!, list[k]!] : [list[k]!, list[i]!];
        const key = pairKey(x.id, y.id);
        if (seen.has(key)) continue;
        seen.add(key);
        if (different.has(key)) continue;
        const signals = signalsOf(x, y);
        const confidence = confidenceOf(signals);
        if (confidence) pairs.push({ a: x.id, b: y.id, signals, confidence });
      }
    }
  }
  return pairs;
}

export interface DupGroup {
  /** The first one found: the posting the others would be marked a copy of. */
  original: number;
  members: number[];
  pairs: DupPair[];
  confidence: Confidence;
  /** Every member already marked a copy of the original. */
  linked: boolean;
}

const RANK: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };

/**
 * Pairs joined into groups. A group is only as sure as its pairs, so each
 * pair stays listed with its own signals: a chain A~B~C does not say A~C.
 */
export function groupPairs(jobs: readonly DupJob[], pairs: readonly DupPair[]): DupGroup[] {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const p of pairs) {
    const ra = find(p.a);
    const rb = find(p.b);
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
  }
  const groups = new Map<number, DupPair[]>();
  for (const p of pairs) {
    const r = find(p.a);
    const list = groups.get(r);
    if (list) list.push(p);
    else groups.set(r, [p]);
  }
  const firstSeen = (id: number) => byId.get(id)?.fetchedAt.getTime() ?? 0;
  const out: DupGroup[] = [];
  for (const list of groups.values()) {
    const members = [...new Set(list.flatMap((p) => [p.a, p.b]))].sort((x, y) => firstSeen(x) - firstSeen(y) || x - y);
    const original = members[0]!;
    const confidence = list.reduce<Confidence>((best, p) => (RANK[p.confidence] < RANK[best] ? p.confidence : best), 'low');
    const linked = members.every((m) => m === original || byId.get(m)?.crossListedOfJobId === original);
    out.push({ original, members, pairs: list.sort((x, y) => RANK[x.confidence] - RANK[y.confidence] || x.a - y.a || x.b - y.b), confidence, linked });
  }
  return out.sort((x, y) => Number(x.linked) - Number(y.linked) || RANK[x.confidence] - RANK[y.confidence] || x.original - y.original);
}

export type LinkPlan = { ok: true; copy: number; original: number; already: boolean } | { ok: false; reason: 'not-offered' | 'copy-elsewhere' | 'has-copies' | 'changed' };

/**
 * What "the same posting" does to the rows, or why it is refused: the later
 * row is marked a copy of the earlier one, or of the posting that one is
 * already a copy of. Refused when the signals no longer offer the pair, when
 * the later row is already a copy of something else, when other rows are
 * copies of it (a chain), or when a link changed since the page was drawn.
 */
export function planLink(
  a: DupJob,
  b: DupJob,
  seen: { a: number | null; b: number | null },
  hasCopies: (id: number) => boolean,
): LinkPlan {
  if (a.crossListedOfJobId !== seen.a || b.crossListedOfJobId !== seen.b) return { ok: false, reason: 'changed' };
  if (confidenceOf(signalsOf(a, b)) === null) return { ok: false, reason: 'not-offered' };
  const [first, later] = a.fetchedAt.getTime() < b.fetchedAt.getTime() || (a.fetchedAt.getTime() === b.fetchedAt.getTime() && a.id < b.id) ? [a, b] : [b, a];
  const original = first.crossListedOfJobId ?? first.id;
  if (original === later.id) return { ok: true, copy: first.id, original: later.id, already: first.crossListedOfJobId === later.id };
  if (later.crossListedOfJobId === original) return { ok: true, copy: later.id, original, already: true };
  if (later.crossListedOfJobId !== null) return { ok: false, reason: 'copy-elsewhere' };
  if (hasCopies(later.id)) return { ok: false, reason: 'has-copies' };
  return { ok: true, copy: later.id, original, already: false };
}

/** Whether "not the same" also takes a link off: only a link between these two rows. */
export function unlinkOnReject(a: DupJob, b: DupJob): { copy: number; previous: number } | null {
  if (a.crossListedOfJobId === b.id) return { copy: a.id, previous: b.id };
  if (b.crossListedOfJobId === a.id) return { copy: b.id, previous: a.id };
  return null;
}

export interface Decision {
  verdict: 'same' | 'different';
  confidence: Confidence | null;
  distance: number | null;
}

export interface CalibrationRow {
  label: Confidence | 'unrated';
  same: number;
  different: number;
  /** Share the person called the same, whole percent; null under RATE_FLOOR decisions. */
  share: number | null;
}

/** How the person's decisions went per confidence: a readout to judge the rules by, never a change to them. */
export function calibrate(decisions: readonly Decision[]): CalibrationRow[] {
  const labels: (Confidence | 'unrated')[] = [...CONFIDENCES, 'unrated'];
  return labels
    .map((label) => {
      const mine = decisions.filter((d) => (d.confidence ?? 'unrated') === label);
      const same = mine.filter((d) => d.verdict === 'same').length;
      const total = mine.length;
      return { label, same, different: total - same, share: total >= RATE_FLOOR ? Math.round((same / total) * 100) : null };
    })
    .filter((r) => r.same + r.different > 0);
}
