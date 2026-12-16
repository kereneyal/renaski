/*
 * SpeakApp → interview round matching (ADR, builds on 1044–1046). A pure,
 * deterministic, explainable suggestion of the one interview round a recording
 * most likely belongs to. It reads only recording metadata (title, date) and
 * Renaski data (round name, job title, company, scheduled time) that is
 * already on this machine. No AI, ever. It never links anything — it only
 * suggests, with a confidence and reasons — and it FAILS CLOSED: on a tie, a
 * thin margin, or weak evidence it returns null, so a wrong guess is never put
 * in front of the person as a likely match.
 */

/** A recording's metadata, as the matcher reads it. The caller parses `date` from the feed string; null when it could not. */
export interface RecordingMeta {
  title: string;
  date: Date | null;
}

/** One interview round the recording might belong to. Labels come from Renaski data, never a model. */
export interface RoundCandidate {
  id: number;
  name: string;
  jobTitle: string;
  companyName: string | null;
  scheduledAt: Date | null;
}

export type MatchReason = 'sameDay' | 'within24h' | 'companyMatch' | 'jobTitleTokens' | 'roundNameTokens';

export interface RoundSuggestion {
  roundId: number;
  confidence: 'high' | 'medium' | 'low';
  reasons: MatchReason[];
  score: number;
}

// Scores are small whole numbers so the arithmetic stays legible in a reason list.
const WEIGHT = { companyMatch: 3, sameDay: 3, within24h: 2, token: 1 } as const;
const TOKEN_CAP = 2; // at most this many shared tokens count, per label
const FLOOR = 3; // a suggestion needs at least this score
const MARGIN = 2; // and must beat the runner-up by at least this much
const DAY_MS = 24 * 60 * 60 * 1000;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'interview', 'interviews', 'call', 'calls',
  'meeting', 'meetings', 'round', 'rounds', 'screen', 'screening', 'chat', 'sync', 'intro',
  'recording', 'session', 'zoom', 'google', 'meet', 'teams', 'phone', 'video', 'final', 'first',
  'second', 'third', 'tech', 'technical', 'hr', 'onsite', 'remote', 'inc', 'ltd', 'llc', 'gmbh',
]);

/** Lowercase alphanumeric tokens of length ≥ 3 that are not stopwords, de-duplicated. */
export function tokensOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (raw.length >= 3 && !STOPWORDS.has(raw)) out.add(raw);
  }
  return out;
}

const sharedCount = (a: Set<string>, b: Set<string>): number => {
  let n = 0;
  for (const token of a) if (b.has(token)) n += 1;
  return n;
};

/** UTC calendar day, so two timestamps on the same date compare equal regardless of time. */
const utcDay = (d: Date): number => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

function scoreRound(titleTokens: Set<string>, recDate: Date | null, round: RoundCandidate): { score: number; reasons: MatchReason[] } {
  const reasons: MatchReason[] = [];
  let score = 0;

  const companyTokens = round.companyName ? tokensOf(round.companyName) : new Set<string>();
  if (sharedCount(companyTokens, titleTokens) > 0) {
    score += WEIGHT.companyMatch;
    reasons.push('companyMatch');
  }

  if (recDate && round.scheduledAt) {
    if (utcDay(recDate) === utcDay(round.scheduledAt)) {
      score += WEIGHT.sameDay;
      reasons.push('sameDay');
    } else if (Math.abs(recDate.getTime() - round.scheduledAt.getTime()) <= DAY_MS) {
      score += WEIGHT.within24h;
      reasons.push('within24h');
    }
  }

  const jobTitleShared = Math.min(sharedCount(tokensOf(round.jobTitle), titleTokens), TOKEN_CAP);
  if (jobTitleShared > 0) {
    score += jobTitleShared * WEIGHT.token;
    reasons.push('jobTitleTokens');
  }

  const roundNameShared = Math.min(sharedCount(tokensOf(round.name), titleTokens), TOKEN_CAP);
  if (roundNameShared > 0) {
    score += roundNameShared * WEIGHT.token;
    reasons.push('roundNameTokens');
  }

  return { score, reasons };
}

const CONTENT_REASONS: readonly MatchReason[] = ['companyMatch', 'jobTitleTokens', 'roundNameTokens'];

/**
 * Suggest at most one round. Returns null when nothing is a confident match:
 * no round clears the floor, two rounds tie or sit within the margin, or the
 * winner rests on date proximity alone with no content (company/title) signal.
 */
export function suggestRound(recording: RecordingMeta, rounds: readonly RoundCandidate[], now: Date = new Date()): RoundSuggestion | null {
  void now; // reserved for future freshness weighting; kept so callers pass a clock explicitly
  if (rounds.length === 0) return null;
  const titleTokens = tokensOf(recording.title);
  const scored = rounds
    .map((round) => ({ round, ...scoreRound(titleTokens, recording.date, round) }))
    .sort((a, b) => b.score - a.score || a.round.id - b.round.id);

  const best = scored[0]!;
  if (best.score < FLOOR) return null;
  const runnerUp = scored[1];
  if (runnerUp && best.score - runnerUp.score < MARGIN) return null; // tie or thin margin → fail closed
  if (!best.reasons.some((r) => CONTENT_REASONS.includes(r))) return null; // date alone is not enough

  const confidence: RoundSuggestion['confidence'] = best.score >= 6 ? 'high' : best.score >= 4 ? 'medium' : 'low';
  return { roundId: best.round.id, confidence, reasons: best.reasons, score: best.score };
}
