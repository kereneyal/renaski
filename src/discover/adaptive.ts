/*
 * Pure, transparent, deterministic adaptive-learning rules for Job Discovery (Phase C).
 *
 * Guarantees:
 * - Zero LLM calls, zero opaque ranking models, zero protected/demographic attributes.
 * - Uses ONLY explicit user decisions (SAVED, DISMISSED + dismissReason) for ONE profile.
 * - Suggestion-only: never modifies DiscoverProfile directly.
 */

import type { WorkplaceCode } from '../location';

const DISCOVER_ADAPTIVE_RULE_VERSION = 'c1-v1';
const MIN_EVIDENCE_THRESHOLD = 3;
const RECENT_DAYS = 14;
const WINDOW_DAYS = 60;

export interface AdaptiveBehaviorSample {
  resultId: number;
  state: 'SAVED' | 'DISMISSED';
  dismissReason: string | null;
  title: string;
  normalizedTitle: string;
  employerName: string;
  seniority: string | null;
  workplace: WorkplaceCode;
  actionAt: Date;
}

export interface AdaptiveProfileSnapshot {
  id: number;
  includedTitles: string[];
  excludedTerms: string[];
  seniority: string[];
  workplace: WorkplaceCode[];
}

export type SuggestionKind =
  | 'add_title'
  | 'remove_title'
  | 'add_exclusion'
  | 'adjust_seniority'
  | 'adjust_workplace'
  | 'suppress_pattern';

export interface SuggestionPayload {
  field: 'includedTitles' | 'excludedTerms' | 'seniority' | 'workplace';
  action: 'add' | 'remove';
  value: string;
}

export interface SuggestionEvidenceItem {
  resultId: number;
  title: string;
  employerName: string;
  state: 'SAVED' | 'DISMISSED';
  dismissReason: string | null;
  at: string;
}

export interface ProposedProfileSuggestion {
  ruleVersion: string;
  suggestionKey: string;
  kind: SuggestionKind;
  payload: SuggestionPayload;
  confidence: 'high' | 'medium';
  expectedEffect: string;
  evidence: SuggestionEvidenceItem[];
}

function recencyWeight(actionAt: Date, now: Date): number {
  const ageDays = Math.max(0, (now.getTime() - actionAt.getTime()) / (24 * 60 * 60_000));
  if (ageDays > WINDOW_DAYS) return 0;
  return ageDays <= RECENT_DAYS ? 2 : 1;
}

function toEvidence(items: readonly AdaptiveBehaviorSample[]): SuggestionEvidenceItem[] {
  return items.slice(0, 5).map((i) => ({
    resultId: i.resultId,
    title: i.title,
    employerName: i.employerName,
    state: i.state,
    dismissReason: i.dismissReason,
    at: i.actionAt.toISOString(),
  }));
}

export function generateAdaptiveSuggestionsPure(
  profile: AdaptiveProfileSnapshot,
  samples: readonly AdaptiveBehaviorSample[],
  options: { now?: Date; suppressedKeys?: ReadonlySet<string> } = {},
): ProposedProfileSuggestion[] {
  const now = options.now ?? new Date();
  const suppressed = options.suppressedKeys ?? new Set<string>();
  const includedSet = new Set(profile.includedTitles.map((s) => s.trim().toLowerCase()));
  const excludedSet = new Set(profile.excludedTerms.map((s) => s.trim().toLowerCase()));
  const senioritySet = new Set(profile.seniority.map((s) => s.trim().toLowerCase()));
  const workplaceSet = new Set(profile.workplace);

  const inWindow = samples
    .map((s) => ({ sample: s, weight: recencyWeight(s.actionAt, now) }))
    .filter((x) => x.weight > 0);

  const out: ProposedProfileSuggestion[] = [];
  const emittedKeys = new Set<string>();

  const emit = (s: ProposedProfileSuggestion) => {
    if (suppressed.has(s.suggestionKey) || emittedKeys.has(s.suggestionKey)) return;
    emittedKeys.add(s.suggestionKey);
    out.push(s);
  };

  // 1. Saved title patterns -> add_title (requires >= 3 distinct saves, net positive vs dismissals)
  const titleBuckets = new Map<
    string,
    { label: string; saved: AdaptiveBehaviorSample[]; savedW: number; dismissedW: number }
  >();
  for (const { sample, weight } of inWindow) {
    const key = sample.normalizedTitle.trim().toLowerCase();
    if (!key || key.length < 3) continue;
    const b = titleBuckets.get(key) ?? { label: sample.title.trim(), saved: [], savedW: 0, dismissedW: 0 };
    if (sample.state === 'SAVED') {
      b.saved.push(sample);
      b.savedW += weight;
    } else {
      b.dismissedW += weight;
    }
    titleBuckets.set(key, b);
  }

  for (const [normTitle, b] of titleBuckets) {
    if (b.saved.length < MIN_EVIDENCE_THRESHOLD) continue;
    if (b.savedW <= b.dismissedW * 2) continue;
    if (includedSet.has(normTitle)) continue;
    emit({
      ruleVersion: DISCOVER_ADAPTIVE_RULE_VERSION,
      suggestionKey: `add_title:${normTitle}`,
      kind: 'add_title',
      payload: { field: 'includedTitles', action: 'add', value: b.label },
      confidence: b.saved.length >= 5 ? 'high' : 'medium',
      expectedEffect: `Include "${b.label}" in future discovery searches.`,
      evidence: toEvidence(b.saved),
    });
  }

  // 2. Reason-aware dismissals: wrong_role -> add_exclusion or remove_title
  const wrongRoleTokens = new Map<string, { items: AdaptiveBehaviorSample[]; weight: number }>();
  const STOP_TOKENS = new Set(['senior', 'lead', 'staff', 'manager', 'director', 'head', 'of', 'the', 'and', 'for', 'product']);
  for (const { sample, weight } of inWindow) {
    if (sample.state !== 'DISMISSED' || sample.dismissReason !== 'wrong_role') continue;
    const tokens = sample.normalizedTitle
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 4 && !STOP_TOKENS.has(t));
    for (const tok of new Set(tokens)) {
      const b = wrongRoleTokens.get(tok) ?? { items: [], weight: 0 };
      b.items.push(sample);
      b.weight += weight;
      wrongRoleTokens.set(tok, b);
    }
  }

  for (const [tok, b] of wrongRoleTokens) {
    if (b.items.length < MIN_EVIDENCE_THRESHOLD) continue;
    if (excludedSet.has(tok)) continue;
    // Do not suggest excluding a token that the user recently saved in a title
    const contradictedBySave = inWindow.some(
      ({ sample }) => sample.state === 'SAVED' && sample.normalizedTitle.toLowerCase().includes(tok),
    );
    if (contradictedBySave) continue;
    emit({
      ruleVersion: DISCOVER_ADAPTIVE_RULE_VERSION,
      suggestionKey: `add_exclusion:${tok}`,
      kind: 'add_exclusion',
      payload: { field: 'excludedTerms', action: 'add', value: tok },
      confidence: b.items.length >= 5 ? 'high' : 'medium',
      expectedEffect: `Exclude "${tok}" roles based on repeated wrong-role dismissals.`,
      evidence: toEvidence(b.items),
    });
  }

  // 3. Reason-aware dismissals: wrong_seniority -> adjust_seniority (remove mismatched seniority if present)
  const wrongSeniority = new Map<string, AdaptiveBehaviorSample[]>();
  for (const { sample } of inWindow) {
    if (sample.state !== 'DISMISSED' || sample.dismissReason !== 'wrong_seniority') continue;
    const sen = sample.seniority?.trim().toLowerCase();
    if (!sen) continue;
    const list = wrongSeniority.get(sen) ?? [];
    list.push(sample);
    wrongSeniority.set(sen, list);
  }
  for (const [sen, items] of wrongSeniority) {
    if (items.length < MIN_EVIDENCE_THRESHOLD) continue;
    if (!senioritySet.has(sen)) continue;
    emit({
      ruleVersion: DISCOVER_ADAPTIVE_RULE_VERSION,
      suggestionKey: `remove_seniority:${sen}`,
      kind: 'adjust_seniority',
      payload: { field: 'seniority', action: 'remove', value: sen },
      confidence: items.length >= 5 ? 'high' : 'medium',
      expectedEffect: `Remove "${sen}" from target seniority levels.`,
      evidence: toEvidence(items),
    });
  }

  // 4. Reason-aware dismissals: location -> adjust_workplace (remove repeated dismissed workplace)
  const wrongWorkplace = new Map<WorkplaceCode, AdaptiveBehaviorSample[]>();
  for (const { sample } of inWindow) {
    if (sample.state !== 'DISMISSED' || sample.dismissReason !== 'location') continue;
    if (sample.workplace === 'UNKNOWN') continue;
    const list = wrongWorkplace.get(sample.workplace) ?? [];
    list.push(sample);
    wrongWorkplace.set(sample.workplace, list);
  }
  for (const [wp, items] of wrongWorkplace) {
    if (items.length < MIN_EVIDENCE_THRESHOLD) continue;
    if (!workplaceSet.has(wp) || workplaceSet.size <= 1) continue;
    emit({
      ruleVersion: DISCOVER_ADAPTIVE_RULE_VERSION,
      suggestionKey: `remove_workplace:${wp}`,
      kind: 'adjust_workplace',
      payload: { field: 'workplace', action: 'remove', value: wp },
      confidence: items.length >= 5 ? 'high' : 'medium',
      expectedEffect: `Remove ${wp} from preferred work modes.`,
      evidence: toEvidence(items),
    });
  }

  return out;
}

export function isSuggestionStillValidForProfile(
  profile: AdaptiveProfileSnapshot,
  payload: SuggestionPayload,
): boolean {
  const val = payload.value.trim().toLowerCase();
  if (payload.field === 'includedTitles') {
    const has = profile.includedTitles.some((t) => t.trim().toLowerCase() === val);
    return payload.action === 'add' ? !has : has;
  }
  if (payload.field === 'excludedTerms') {
    const has = profile.excludedTerms.some((t) => t.trim().toLowerCase() === val);
    return payload.action === 'add' ? !has : has;
  }
  if (payload.field === 'seniority') {
    const has = profile.seniority.some((t) => t.trim().toLowerCase() === val);
    return payload.action === 'add' ? !has : has;
  }
  if (payload.field === 'workplace') {
    const has = profile.workplace.includes(payload.value as WorkplaceCode);
    return payload.action === 'add' ? !has : has;
  }
  return false;
}
