import type { AiTask } from '../ai-tasks';
import { AI_TASKS } from '../ai-tasks';
import { cloudCandidate, estimateCallMicroUsd, LOCAL_CATALOG, localCandidate, type Candidate, type CloudEngine, type QualityAxes } from './catalog';
import { modelMemoryBudgetGb, type HardwareProfile } from './hardware';
import { admits, type CostPolicy, type PolicyRefusal } from './policy';
import { needsFor, type TaskLanguage, type TaskNeeds } from './tasks';

/*
 * Which model takes a task here (ADR 1060). Pure.
 *
 * Two steps. Hard limits first, each with its reason: the model must fit
 * this machine's memory, hold the prompt in its window, search the web when
 * the task does, be strong enough for the task in its language, and be
 * allowed by the cost mode. Then an ORDER: free before paid (local, then
 * plan-covered, then billed), and inside each the higher fit score first —
 * language quality, JSON reliability, reasoning for the task's complexity
 * and speed. The first candidate is tried first; the quality gates
 * (`quality-gate.ts`) decide whether its answer stands or the next one is
 * asked. So a cheap model goes first only when it is plausibly good enough,
 * and a poor answer from it costs a fallback, never a bad result.
 */

export type Exclusion = 'unmeasured' | 'too-large' | 'context' | 'no-web' | 'too-weak' | PolicyRefusal;

export interface RoutedCandidate extends Candidate {
  score: number;
  estimateMicroUsd: number | null;
}

export interface Route {
  task: AiTask;
  language: TaskLanguage;
  plan: RoutedCandidate[];
  excluded: { provider: string; model: string; reason: Exclusion }[];
}

export interface RouteInput {
  task: AiTask;
  language: TaskLanguage;
  profile: HardwareProfile;
  /** Models the local server has pulled. */
  installedLocal: readonly string[];
  /** Engines the person enabled in Settings, with their model for this task. */
  cloud: readonly CloudEngine[];
  policy: CostPolicy;
  /** Quality measured on this machine (benchmark.ts), which replaces the seed. */
  measured?: Readonly<Record<string, QualityAxes>>;
  /**
   * The context window the local engine is set to (`AppSettings.localContextTokens`,
   * ADR 0057; 16k by default). A local model holds no more than this, whatever it could.
   */
  localWindowTokens?: number;
}

const DEFAULT_LOCAL_WINDOW_TOKENS = 16_384;

/** The weakest reasoning a task's complexity accepts, and the weakest language quality. */
const MIN_REASONING: Record<TaskNeeds['complexity'], number> = { 1: 2, 2: 3, 3: 4 };
const MIN_LANGUAGE: Record<TaskNeeds['complexity'], number> = { 1: 2, 2: 3, 3: 4 };
const BILLING_RANK = { local: 0, plan: 1, billed: 2 } as const;
/** Output tokens a second at which speed stops mattering for a person waiting. */
const FAST_ENOUGH_TPS = 30;

function languageQuality(q: QualityAxes, language: TaskLanguage): number {
  return language === 'he' ? q.he : q.en;
}

export function fitScore(c: Candidate, needs: TaskNeeds, language: TaskLanguage): number {
  const lang = languageQuality(c.quality, language) / 5;
  const json = (needs.json ? c.quality.json : languageQuality(c.quality, language)) / 5;
  const reasoning = c.quality.reasoning / 5;
  const speed = Math.min(1, c.tokensPerSec / FAST_ENOUGH_TPS);
  const weights = needs.complexity === 1 ? { lang: 0.25, json: 0.35, reasoning: 0.15, speed: 0.25 } : { lang: 0.35, json: 0.2, reasoning: 0.35, speed: 0.1 };
  return Math.round((lang * weights.lang + json * weights.json + reasoning * weights.reasoning + speed * weights.speed) * 1000) / 1000;
}

function exclusion(c: Candidate, needs: TaskNeeds, language: TaskLanguage, budgetGb: number, windowTokens: number | null): Exclusion | null {
  // A local model we have no quality basis for — not in the catalog and never
  // benchmarked here — is never trusted with real work. This also keeps an
  // embedding-only model (nomic-embed-text) out of the chain: it is unknown,
  // so it is excluded before anyone tries to chat with it.
  if (c.local && c.qualitySource === 'unknown') return 'unmeasured';
  if (c.local && c.memoryGb > budgetGb) return 'too-large';
  const holds = Math.min(c.contextK * 1000, c.local && windowTokens !== null ? windowTokens : Infinity);
  if (holds < needs.inputTokens + needs.outputTokens) return 'context';
  if (needs.web && !c.webTools) return 'no-web';
  if (c.quality.reasoning < MIN_REASONING[needs.complexity] || languageQuality(c.quality, language) < MIN_LANGUAGE[needs.complexity]) return 'too-weak';
  return null;
}

export function routeTask(input: RouteInput): Route {
  const needs = needsFor(input.task, input.language);
  const budgetGb = modelMemoryBudgetGb(input.profile);
  const candidates = [
    ...input.installedLocal.map((m) => localCandidate(m, input.profile, true, input.measured?.[m])),
    ...input.cloud.map(cloudCandidate),
  ];
  const plan: RoutedCandidate[] = [];
  const excluded: Route['excluded'] = [];
  for (const c of candidates) {
    const hard = exclusion(c, needs, input.language, budgetGb, input.localWindowTokens ?? DEFAULT_LOCAL_WINDOW_TOKENS);
    if (hard) {
      excluded.push({ provider: c.provider, model: c.model, reason: hard });
      continue;
    }
    const estimateMicroUsd = estimateCallMicroUsd(c, needs.inputTokens, needs.outputTokens);
    const verdict = admits(c, estimateMicroUsd, input.policy);
    if (!verdict.ok) {
      excluded.push({ provider: c.provider, model: c.model, reason: verdict.reason });
      continue;
    }
    plan.push({ ...c, score: fitScore(c, needs, input.language), estimateMicroUsd });
  }
  plan.sort((a, b) => BILLING_RANK[a.billing] - BILLING_RANK[b.billing] || b.score - a.score);
  return { task: input.task, language: input.language, plan, excluded };
}

/** The smallest of the local engine's window choices (16k, 32k, 64k …) that holds the task. */
function windowFor(needs: TaskNeeds): number {
  let w = DEFAULT_LOCAL_WINDOW_TOKENS;
  while (w < needs.inputTokens + needs.outputTokens) w *= 2;
  return w;
}

export interface LocalRecommendation {
  task: AiTask;
  language: TaskLanguage;
  /** The best catalog model this machine can run for the task, or null when none is strong enough. */
  model: string | null;
  installed: boolean;
  downloadGb: number | null;
  score: number | null;
  /** The local engine's context window this task needs, in tokens (more than the 16k default for a long reading). */
  windowTokens: number;
}

/**
 * The setup screen's advice: per task and language, the best local model
 * that fits this hardware — pulled or not. Advice only: nothing is pulled.
 */
export function recommendLocal(profile: HardwareProfile, installed: readonly string[], languages: readonly TaskLanguage[] = ['en', 'he']): LocalRecommendation[] {
  const budgetGb = modelMemoryBudgetGb(profile);
  const out: LocalRecommendation[] = [];
  for (const task of AI_TASKS) {
    for (const language of languages) {
      const needs = needsFor(task, language);
      let best: { model: string; score: number; downloadGb: number } | null = null;
      for (const entry of LOCAL_CATALOG) {
        const c = localCandidate(entry.model, profile, installed.includes(entry.model));
        if (exclusion(c, needs, language, budgetGb, null)) continue;
        const score = fitScore(c, needs, language);
        if (!best || score > best.score) best = { model: entry.model, score, downloadGb: entry.downloadGb };
      }
      out.push({
        task,
        language,
        model: best?.model ?? null,
        installed: best ? installed.includes(best.model) : false,
        downloadGb: best?.downloadGb ?? null,
        score: best?.score ?? null,
        windowTokens: windowFor(needs),
      });
    }
  }
  return out;
}
