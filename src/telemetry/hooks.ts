import { taskOf } from '../ai-tasks';
import type { SourceStat } from '../jobs/cron-run';
import type { AiOutcome } from '../ai-usage';
import {
  emitTelemetry,
  getLastConsentChangeMs,
  resolveTelemetryAiContext,
  type TelemetryAiMode,
} from './runtime';
import type { InstallCohort, TelemetryEventName } from './registry';

/**
 * Domain-to-telemetry mapping helpers (ADR 1075 Phase 2A).
 * All helpers bucket values to coarse enums, strip PII/URLs/prompts, and never throw.
 */

export type ProviderFamily = 'anthropic' | 'openai' | 'gemini' | 'local' | 'cli' | 'other';
export type ModelFamily =
  | 'claude-opus' | 'claude-sonnet' | 'claude-haiku'
  | 'gpt-4o' | 'gpt-5' | 'o-series'
  | 'gemini-pro' | 'gemini-flash'
  | 'llama' | 'qwen' | 'mistral' | 'gemma' | 'deepseek' | 'phi'
  | 'local-other' | 'unknown';

function mapProviderFamily(engine: string): ProviderFamily {
  if (engine === 'anthropic_api') return 'anthropic';
  if (engine === 'openai_api') return 'openai';
  if (engine === 'local_api') return 'local';
  if (engine === 'claude_code' || engine === 'gemini_cli' || engine === 'codex_cli' || engine === 'agy_cli') {
    return 'cli';
  }
  return 'other';
}

function mapModelFamily(model: string | null | undefined, engine: string): ModelFamily {
  const m = (model ?? '').toLowerCase();
  if (m.includes('opus')) return 'claude-opus';
  if (m.includes('sonnet')) return 'claude-sonnet';
  if (m.includes('haiku')) return 'claude-haiku';
  if (m.includes('gpt-5')) return 'gpt-5';
  if (m.includes('gpt-4')) return 'gpt-4o';
  if (/^o[134](-|$)/.test(m)) return 'o-series';
  if (m.includes('gemini') && m.includes('pro')) return 'gemini-pro';
  if (m.includes('gemini') && m.includes('flash')) return 'gemini-flash';
  if (m.includes('llama')) return 'llama';
  if (m.includes('qwen')) return 'qwen';
  if (m.includes('mistral')) return 'mistral';
  if (m.includes('gemma')) return 'gemma';
  if (m.includes('deepseek')) return 'deepseek';
  if (m.includes('phi')) return 'phi';
  if (engine === 'local_api') return 'local-other';
  return 'unknown';
}

function latencyBucket(ms: number): '<2s' | '2-5s' | '5-15s' | '15-45s' | '>45s' {
  if (ms < 2_000) return '<2s';
  if (ms < 5_000) return '2-5s';
  if (ms < 15_000) return '5-15s';
  if (ms < 45_000) return '15-45s';
  return '>45s';
}

function costBucket(billing: string, microUsd: number | null | undefined): 'free' | '<1c' | '1-5c' | '5-20c' | '>20c' {
  if (billing !== 'billed' || !microUsd || microUsd <= 0) return 'free';
  const cents = microUsd / 10_000;
  if (cents < 1) return '<1c';
  if (cents < 5) return '1-5c';
  if (cents < 20) return '5-20c';
  return '>20c';
}

function smallCountBucket(n: number): '0' | '1-5' | '6-15' | '16+' {
  if (n <= 0) return '0';
  if (n <= 5) return '1-5';
  if (n <= 15) return '6-15';
  return '16+';
}

function sourceCountBucket(n: number): '1-5' | '6-15' | '16-50' | '51+' {
  if (n <= 5) return '1-5';
  if (n <= 15) return '6-15';
  if (n <= 50) return '16-50';
  return '51+';
}

function searchDurationBucket(ms: number): '<15s' | '15-45s' | '45-90s' | '>90s' {
  if (ms < 15_000) return '<15s';
  if (ms < 45_000) return '15-45s';
  if (ms < 90_000) return '45-90s';
  return '>90s';
}

export async function emitAiTaskTelemetry(params: {
  feature: Parameters<typeof taskOf>[0];
  engine: string;
  model: string | null | undefined;
  outcome: AiOutcome;
  durationMs: number;
  billing: string;
  costMicroUsd: number | null | undefined;
  viaFallback?: boolean;
}): Promise<void> {
  const task = taskOf(params.feature);
  if (!task) return;
  const mappedOutcome =
    params.outcome === 'ok'
      ? 'ok'
      : params.outcome === 'rate_limited' || params.outcome === 'quota_exceeded'
        ? 'rate_limited'
        : params.outcome === 'no_credits'
          ? 'credit_exhausted'
          : params.outcome === 'unauthorized' || params.outcome === 'refused'
            ? 'auth_error'
            : params.outcome === 'timeout'
              ? 'timeout'
              : params.outcome === 'unparsed'
                ? 'unparsed'
                : 'error';
  await emitTelemetry('ai.task_completed', {
    task,
    provider_family: mapProviderFamily(params.engine),
    model_family: mapModelFamily(params.model, params.engine),
    prompt_version: 'v1',
    outcome: mappedOutcome,
    latency_bucket: latencyBucket(params.durationMs),
    cost_bucket: costBucket(params.billing, params.costMicroUsd),
    via_fallback: Boolean(params.viaFallback),
  });
}

function readCountBucket(n: number): '0' | '1-50' | '51-200' | '201-1000' | '1000+' {
  if (n <= 0) return '0';
  if (n <= 50) return '1-50';
  if (n <= 200) return '51-200';
  if (n <= 1000) return '201-1000';
  return '1000+';
}

export async function emitFetchTelemetry(params: {
  manual: boolean;
  trigger?: 'onboarding' | 'manual';
  sources: number;
  sourcesFailed: number;
  /** Postings the sources returned, before any filter. */
  read?: number;
  stored?: number;
  matched: number;
  /** Whether AI scoring ran on this search (ADR 1079: off on a new install). */
  scored?: boolean;
  durationMs: number;
  aborted?: boolean;
  bySource: SourceStat[];
}): Promise<void> {
  // Exclude scheduled background cron ticks from product search telemetry.
  if (!params.manual) return;

  // Distinguish stored jobs from raw fetched postings; do not require AI scoring
  // (`matched`) when jobs were deterministically filtered and stored (`stored`).
  const effectiveRelevant = (params.stored ?? 0) > 0 ? (params.stored as number) : params.matched;

  const outcome = params.aborted
    ? 'cancelled'
    : params.sources === 0
      ? 'no_sources'
      : params.sourcesFailed >= params.sources
        ? 'failed'
        : params.sourcesFailed > 0
          ? 'partial_failure'
          : effectiveRelevant > 0
            ? 'jobs'
            : 'zero_matches';

  const failedBucket =
    params.sourcesFailed <= 0 ? '0' : params.sourcesFailed <= 2 ? '1-2' : '3+';

  await emitTelemetry('search.completed', {
    trigger: params.trigger ?? 'manual',
    outcome,
    sources_bucket: sourceCountBucket(Math.max(1, params.sources)),
    failed_sources_bucket: failedBucket,
    relevant_bucket: smallCountBucket(effectiveRelevant),
    duration_bucket: searchDurationBucket(params.durationMs),
    ...(params.read !== undefined && { read_bucket: readCountBucket(params.read) }),
    stored_bucket: smallCountBucket(params.stored ?? 0),
    ...(params.scored !== undefined && {
      scoring: params.scored ? ('ran' as const) : ('not_run' as const),
      ...(params.scored && { matched_bucket: smallCountBucket(params.matched) }),
    }),
  });

  // Consolidate source health by coarse category (never individual company names/URLs).
  let ok = 0;
  let empty = 0;
  let failed = 0;
  for (const s of params.bySource) {
    if (s.status === 'ok' || s.status === 'not_modified') ok += 1;
    else if (s.status === 'empty') empty += 1;
    else failed += 1;
  }
  if (params.bySource.length > 0) {
    await emitTelemetry('source.reliability_summary', {
      source_category: 'ats_board',
      ats_family: 'other',
      ok_bucket: smallCountBucket(ok),
      empty_bucket: smallCountBucket(empty),
      failed_bucket: smallCountBucket(failed),
    });
  }
}

export async function emitDiscoveryTelemetry(params: {
  trigger: 'manual' | 'scheduled';
  status: string;
  sourcesTotal: number;
  sourcesSucceeded: number;
  sourcesFailed: number;
  jobsMatched: number;
  durationMs: number;
}): Promise<void> {
  if (params.trigger === 'manual') {
    const outcome =
      params.sourcesTotal === 0
        ? 'no_sources'
        : params.status === 'INTERRUPTED'
          ? 'cancelled'
          : params.status === 'FAILED' || (params.sourcesFailed > 0 && params.sourcesSucceeded === 0)
            ? 'failed'
            : params.sourcesFailed > 0
              ? 'partial_failure'
              : params.jobsMatched > 0
                ? 'jobs'
                : 'zero_matches';

    await emitTelemetry('search.completed', {
      trigger: 'manual',
      outcome,
      sources_bucket: sourceCountBucket(Math.max(1, params.sourcesTotal)),
      failed_sources_bucket:
        params.sourcesFailed === 0 ? '0' : params.sourcesFailed <= 2 ? '1-2' : '3+',
      relevant_bucket: smallCountBucket(params.jobsMatched),
      duration_bucket: searchDurationBucket(params.durationMs),
    });
  }

  if (params.sourcesTotal > 0) {
    const okCount = params.sourcesSucceeded;
    const failedCount = params.sourcesFailed;
    const emptyCount = Math.max(0, params.sourcesTotal - okCount - failedCount);
    await emitTelemetry('source.reliability_summary', {
      source_category: 'ats_board',
      ats_family: 'other',
      ok_bucket: smallCountBucket(okCount),
      empty_bucket: smallCountBucket(emptyCount),
      failed_bucket: smallCountBucket(failedCount),
    });
  }
}

export async function emitErrorTelemetry(
  subsystem: 'web' | 'fetch' | 'ai' | 'db' | 'gmail' | 'update' | 'export',
  errorCode:
    | 'route_500'
    | 'db_error'
    | 'fetch_timeout'
    | 'fetch_network'
    | 'fetch_parse'
    | 'ai_timeout'
    | 'ai_auth'
    | 'ai_rate_limit'
    | 'ai_unparsed'
    | 'gmail_auth'
    | 'gmail_quota'
    | 'update_failed'
    | 'export_failed'
    | 'unknown',
): Promise<void> {
  await emitTelemetry('app.error_occurred', { subsystem, error_code: errorCode });
}

export async function emitOnboardingTelemetry<
  N extends Extract<
    TelemetryEventName,
    | 'onboarding.started'
    | 'onboarding.step_viewed'
    | 'onboarding.step_completed'
    | 'onboarding.skipped'
    | 'onboarding.completed'
    | 'onboarding.validation_failed'
    | 'onboarding.recoverable_error'
  >,
>(
  eventName: N,
  properties: Parameters<typeof emitTelemetry<N>>[1],
  installCohort: InstallCohort,
): Promise<void> {
  await emitTelemetry(eventName, properties, { installCohort });
}

const SESSION_WINDOW_MS = 30 * 60_000;
let lastSessionActivityMs = 0;
let currentSessionStartMs = 0;
const sessionFeaturesEmitted = new Set<string>();

export type RouteGroup = 'today' | 'jobs' | 'insights' | 'welcome' | 'settings' | 'other';
export type TrackedFeature =
  | 'today'
  | 'insights'
  | 'job_saved'
  | 'job_applied'
  | 'tailoring'
  | 'cover_letter'
  | 'story_bank'
  | 'interview_prep'
  | 'interview_debrief'
  | 'comp_benchmark'
  | 'pack_export';

export function mapRouteToGroup(path: string): RouteGroup {
  if (path === '/' || path === '/today' || path.startsWith('/today/')) return 'today';
  if (path === '/jobs' || path.startsWith('/jobs/')) return 'jobs';
  if (path === '/insights' || path.startsWith('/insights/')) return 'insights';
  if (path === '/welcome' || path.startsWith('/welcome/')) return 'welcome';
  if (path === '/settings' || path.startsWith('/settings/')) return 'settings';
  return 'other';
}

export function mapRouteToFeature(path: string): TrackedFeature | null {
  if (path === '/' || path === '/today') return 'today';
  if (path === '/insights') return 'insights';
  if (/^\/jobs\/[^/]+\/tailoring$/.test(path)) return 'tailoring';
  if (/^\/interviews\/[^/]+\/stories$/.test(path)) return 'story_bank';
  if (/^\/interviews\/[^/]+$/.test(path)) return 'interview_prep';
  if (path === '/compensation') return 'comp_benchmark';
  return null;
}

function isSessionWindowExpired(nowMs: number): boolean {
  return (
    currentSessionStartMs === 0 ||
    currentSessionStartMs < getLastConsentChangeMs() ||
    nowMs - lastSessionActivityMs > SESSION_WINDOW_MS
  );
}

function touchSessionWindow(nowMs: number, resetFeatures: boolean): void {
  if (resetFeatures) {
    currentSessionStartMs = nowMs;
    sessionFeaturesEmitted.clear();
  }
  lastSessionActivityMs = nowMs;
}

export async function emitSessionStartedTelemetry(
  path: string,
  aiMode?: TelemetryAiMode,
  nowMs: number = Date.now(),
  emitFn: typeof emitTelemetry = emitTelemetry,
): Promise<boolean> {
  if (!isSessionWindowExpired(nowMs)) {
    lastSessionActivityMs = nowMs;
    return false;
  }
  const resolvedAiMode = aiMode ?? (await resolveTelemetryAiContext()).aiMode;
  const outcome = await emitFn('app.session_started', {
    entry_route_group: mapRouteToGroup(path),
    ai_mode: resolvedAiMode,
  });
  if (outcome === 'queued' || outcome === 'duplicate') {
    touchSessionWindow(nowMs, true);
    return true;
  }
  return false;
}

export async function emitFeatureUsedTelemetry(
  feature: TrackedFeature,
  nowMs: number = Date.now(),
  emitFn: typeof emitTelemetry = emitTelemetry,
): Promise<boolean> {
  if (isSessionWindowExpired(nowMs)) {
    // Do not mark features as emitted in an unstarted/expired window if emit fails.
  } else if (sessionFeaturesEmitted.has(feature)) {
    return false;
  }
  const outcome = await emitFn('feature.used', { feature });
  if (outcome === 'queued' || outcome === 'duplicate') {
    touchSessionWindow(nowMs, isSessionWindowExpired(nowMs));
    sessionFeaturesEmitted.add(feature);
    return true;
  }
  return false;
}

export function resetTelemetryHookStateForTest(): void {
  lastSessionActivityMs = 0;
  currentSessionStartMs = 0;
  sessionFeaturesEmitted.clear();
}
