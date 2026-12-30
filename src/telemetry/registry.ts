import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { looksLikeSecret } from '../audit/event';
import { isCountryCode, isRegionCode } from '../countries';
import { catalogFamilies, catalogSeniorities } from '../job-titles/catalog';
import { SECTORS } from '../sectors';
import {
  isPurposeEnabled,
  type TelemetryConsentState,
  type TelemetryPurpose,
} from './consent';

/**
 * Versioned telemetry event registry, strict Zod schemas, purpose-specific
 * envelopes, controlled-catalog/enum validation, and defense-in-depth scrubber (ADR 1075).
 */

export const TELEMETRY_SCHEMA_VERSION = 1;

const INSTALL_COHORTS = [
  'first_use',
  'resumed_onboarding',
  'existing_install',
] as const;
export type InstallCohort = (typeof INSTALL_COHORTS)[number];

const OS_VALUES = ['darwin', 'win32', 'linux', 'freebsd', 'openbsd', 'other'] as const;
const ARCH_VALUES = ['arm64', 'x64', 'ia32', 'arm', 'other'] as const;

const ERROR_CODES = [
  'route_500',
  'db_error',
  'fetch_timeout',
  'fetch_network',
  'fetch_parse',
  'ai_timeout',
  'ai_auth',
  'ai_rate_limit',
  'ai_unparsed',
  'gmail_auth',
  'gmail_quota',
  'update_failed',
  'export_failed',
  'unknown',
] as const;

const MODEL_FAMILIES = [
  'claude-opus',
  'claude-sonnet',
  'claude-haiku',
  'gpt-4o',
  'gpt-5',
  'o-series',
  'gemini-pro',
  'gemini-flash',
  'llama',
  'qwen',
  'mistral',
  'gemma',
  'deepseek',
  'phi',
  'local-other',
  'unknown',
] as const;

const SOURCE_CATEGORIES = [
  'ats_board',
  'aggregator',
  'rss',
  'folder',
  'email',
  'manual',
  'unknown',
] as const;

const ATS_FAMILIES = [
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'comeet',
  'other',
] as const;

const PROCESS_STATES = [
  'open',
  'completed_offer',
  'completed_rejected',
  'withdrawn',
  'censored_ghosted',
  'censored_ongoing',
] as const;

const ALLOWED_ROLE_FAMILIES = new Set<string>([
  ...catalogFamilies().map((f) => f.id),
  'unknown',
]);
const ALLOWED_SENIORITIES = new Set<string>([
  ...catalogSeniorities(),
  'unknown',
]);
const ALLOWED_INDUSTRIES = new Set<string>([
  ...SECTORS.map((s) => s.label),
  'unknown',
]);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,16})?$/;
const PROMPT_VERSION_RE = /^v\d+(?:\.\d+)?$/;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const URL_RE = /\bhttps?:\/\/\S+/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOCKED_KEY =
  /(key|token|secret|password|passphrase|webhook|authorization|cookie|text|content|body|resume|letter|prompt|email|employer|company|url|stack|trace|name|title|notes?)/i;

const SAFE_ALLOWLISTED_KEYS = new Set([
  'used_custom_title',
  'has_resume',
  'is_resumed',
  'prompt_version',
  'company_size',
]);

const SmallCountBucket = z.enum(['0', '1-5', '6-15', '16+']);
const SourceCountBucket = z.enum(['1-5', '6-15', '16-50', '51+']);
const ReadCountBucket = z.enum(['0', '1-50', '51-200', '201-1000', '1000+']);
const DurationBucket = z.enum(['<15s', '15-45s', '45-90s', '>90s']);
const StepDurationBucket = z.enum(['<30s', '30-120s', '2-5m', '>5m']);
const TtfvBucket = z.enum(['<2m', '2-5m', '5-15m', '>15m', 'none']);
const LatencyBucket = z.enum(['<2s', '2-5s', '5-15s', '15-45s', '>45s']);
const CostBucket = z.enum(['free', '<1c', '1-5c', '5-20c', '>20c']);
const DaysBucket = z.enum(['0-2d', '3-7d', '8-14d', '15-30d', '31-60d', '61-90d', '>90d', 'unknown']);

const ProductEnvelopeSchema = z.object({
  schema_version: z.literal(TELEMETRY_SCHEMA_VERSION),
  event_id: z.string().uuid(),
  occurred_day: z.string().regex(DAY_RE),
  purpose: z.literal('product_analytics'),
  telemetry_install_id: z.string().uuid(),
  app_version: z.string().regex(SEMVER_RE),
  install_kind: z.enum(['desktop', 'source', 'server', 'unknown']),
  os: z.enum(OS_VALUES),
  arch: z.enum(ARCH_VALUES),
  locale: z.enum(['en', 'he', 'es', 'fr', 'uk']),
  has_ai_configured: z.boolean(),
  install_cohort: z.enum(INSTALL_COHORTS),
}).strict();

const QualityEnvelopeSchema = z.object({
  schema_version: z.literal(TELEMETRY_SCHEMA_VERSION),
  event_id: z.string().uuid(),
  occurred_day: z.string().regex(DAY_RE),
  purpose: z.literal('quality_feedback'),
  telemetry_install_id: z.string().uuid(),
  app_version: z.string().regex(SEMVER_RE),
  locale: z.enum(['en', 'he', 'es', 'fr', 'uk']),
}).strict();

const MarketEnvelopeSchema = z.object({
  schema_version: z.literal(TELEMETRY_SCHEMA_VERSION),
  event_id: z.string().uuid(),
  occurred_day: z.string().regex(DAY_RE),
  purpose: z.literal('market_research'),
  telemetry_install_id: z.string().uuid(),
}).strict();

const EventPayloads = {
  'app.session_started': z.object({
    entry_route_group: z.enum(['today', 'jobs', 'insights', 'welcome', 'settings', 'other']),
    ai_mode: z.enum(['none', 'local', 'cloud', 'cli']),
  }).strict(),

  'onboarding.started': z.object({
    is_resumed: z.boolean(),
  }).strict(),

  'onboarding.step_viewed': z.object({
    step: z.enum(['profile', 'place', 'sources', 'search', 'ai', 'done']),
    step_number: z.number().int().min(1).max(4),
  }).strict(),

  'onboarding.step_completed': z.object({
    step: z.enum(['profile', 'place', 'sources', 'search']),
    used_catalog_picker: z.boolean(),
    used_custom_title: z.boolean(),
    sources_selected_bucket: SmallCountBucket,
    duration_bucket: StepDurationBucket,
  }).strict(),

  'onboarding.completed': z.object({
    schedule_choice: z.enum(['daily', 'hourly', 'manual', 'custom']),
    has_ai: z.boolean(),
    has_resume: z.boolean(),
    ttfv_bucket: TtfvBucket,
    zero_results: z.boolean(),
  }).strict(),

  'onboarding.skipped': z.object({
    last_step: z.enum(['profile', 'place', 'sources', 'search']),
  }).strict(),

  'onboarding.validation_failed': z.object({
    step: z.enum(['profile', 'place', 'sources', 'search', 'ai']),
    field_group: z.enum(['roles', 'place', 'sources', 'ai', 'other']),
  }).strict(),

  'onboarding.recoverable_error': z.object({
    step: z.enum(['profile', 'place', 'sources', 'search', 'ai']),
    error_code: z.enum(ERROR_CODES),
  }).strict(),

  'search.completed': z.object({
    trigger: z.enum(['onboarding', 'manual']),
    outcome: z.enum(['jobs', 'zero_matches', 'partial_failure', 'failed', 'cancelled', 'no_sources']),
    sources_bucket: SourceCountBucket,
    failed_sources_bucket: z.enum(['0', '1-2', '3+']),
    relevant_bucket: SmallCountBucket,
    duration_bucket: DurationBucket,
    // Optional, so an event from an older producer still validates (schema version 1, additive):
    // what the sources returned, what was stored, and what AI scoring found, kept apart. A stored job
    // is never an AI-confirmed match; `scoring` says whether AI scoring ran at all (ADR 1079).
    read_bucket: ReadCountBucket.optional(),
    stored_bucket: SmallCountBucket.optional(),
    matched_bucket: SmallCountBucket.optional(),
    scoring: z.enum(['ran', 'not_run']).optional(),
  }).strict(),

  'source.reliability_summary': z.object({
    source_category: z.enum(SOURCE_CATEGORIES),
    ats_family: z.enum(ATS_FAMILIES),
    ok_bucket: SmallCountBucket,
    empty_bucket: SmallCountBucket,
    failed_bucket: SmallCountBucket,
  }).strict(),

  'gmail.sync_outcome': z.object({
    mode: z.enum(['manual_review', 'auto_import']),
    outcome: z.enum(['ok', 'auth_error', 'rate_limit', 'network', 'empty']),
    imported_bucket: z.enum(['0', '1-5', '6+']),
  }).strict(),

  'feature.used': z.object({
    feature: z.enum([
      'today', 'insights', 'job_saved', 'job_applied', 'tailoring',
      'cover_letter', 'story_bank', 'interview_prep', 'interview_debrief',
      'comp_benchmark', 'pack_export',
    ]),
  }).strict(),

  'app.error_occurred': z.object({
    subsystem: z.enum(['web', 'fetch', 'ai', 'db', 'gmail', 'update', 'export']),
    error_code: z.enum(ERROR_CODES),
  }).strict(),

  'update.check_outcome': z.object({
    outcome: z.enum(['ok', 'offline', 'failed', 'unconfigured']),
    condition: z.enum([
      'up_to_date', 'update_available', 'rebuild_required', 'restart_required',
      'migration_pending', 'local_changes', 'diverged', 'check_failed', 'offline', 'unknown',
    ]),
  }).strict(),

  'ai.task_completed': z.object({
    task: z.enum(['scoring', 'resume-read', 'analysis', 'letters', 'verify', 'screening']),
    provider_family: z.enum(['anthropic', 'openai', 'gemini', 'local', 'cli', 'other']),
    model_family: z.enum(MODEL_FAMILIES),
    prompt_version: z.string().regex(PROMPT_VERSION_RE),
    outcome: z.enum(['ok', 'rate_limited', 'credit_exhausted', 'auth_error', 'timeout', 'unparsed', 'error']),
    latency_bucket: LatencyBucket,
    cost_bucket: CostBucket,
    via_fallback: z.boolean(),
  }).strict(),

  'quality.prompt_shown': z.object({
    artifact_type: z.enum([
      'resume_match', 'tailoring', 'cover_letter', 'story',
      'interview_prep', 'rehearsal', 'debrief', 'research', 'salary',
    ]),
  }).strict(),

  'quality.prompt_dismissed': z.object({
    artifact_type: z.enum([
      'resume_match', 'tailoring', 'cover_letter', 'story',
      'interview_prep', 'rehearsal', 'debrief', 'research', 'salary',
    ]),
  }).strict(),

  'quality.behavioral_signal': z.object({
    artifact_type: z.enum([
      'resume_match', 'tailoring', 'cover_letter', 'story',
      'interview_prep', 'rehearsal', 'debrief', 'research', 'salary',
    ]),
    signal: z.enum(['first_pass_accepted', 'edited', 'regenerated', 'exported', 'abandoned']),
    prompt_version: z.string().regex(PROMPT_VERSION_RE),
    provider_family: z.enum(['anthropic', 'openai', 'gemini', 'local', 'cli', 'other']),
  }).strict(),

  'quality.feedback_submitted': z.object({
    artifact_type: z.enum([
      'resume_match', 'tailoring', 'cover_letter', 'story',
      'interview_prep', 'rehearsal', 'debrief', 'research', 'salary',
    ]),
    rating: z.number().int().min(1).max(5),
    reason_code: z.enum([
      'accurate_grounded', 'natural_tone', 'ready_to_use',
      'factual_error', 'generic_tone', 'missed_details', 'other',
    ]).nullable(),
    provider_family: z.enum(['anthropic', 'openai', 'gemini', 'local', 'cli', 'other']),
    prompt_version: z.string().regex(PROMPT_VERSION_RE),
    entry_mode: z.enum(['prompted', 'voluntary']),
  }).strict(),

  'market.process_summary': z.object({
    contribution_id: z.string().uuid(),
    role_family: z.string().refine((v) => ALLOWED_ROLE_FAMILIES.has(v), 'unknown role_family'),
    seniority: z.string().refine((v) => ALLOWED_SENIORITIES.has(v), 'unknown seniority'),
    industry: z.string().refine((v) => ALLOWED_INDUSTRIES.has(v), 'unknown industry'),
    market_country: z.string().refine(
      (v) => v === 'unknown' || isCountryCode(v) || isRegionCode(v),
      'unknown market_country',
    ),
    company_size: z.enum(['startup', 'mid', 'enterprise', 'unknown']),
    workplace: z.enum(['REMOTE', 'HYBRID', 'ONSITE', 'UNKNOWN']),
    source_category: z.enum(SOURCE_CATEGORIES),
    process_state: z.enum(PROCESS_STATES),
    days_to_first_response_bucket: DaysBucket,
    total_days_bucket: DaysBucket,
    completeness: z.enum(['complete', 'partial_dates']),
  }).strict(),
} as const;

export type TelemetryEventName = keyof typeof EventPayloads;

const EVENT_PURPOSE: Record<TelemetryEventName, TelemetryPurpose> = {
  'app.session_started': 'product_analytics',
  'onboarding.started': 'product_analytics',
  'onboarding.step_viewed': 'product_analytics',
  'onboarding.step_completed': 'product_analytics',
  'onboarding.completed': 'product_analytics',
  'onboarding.skipped': 'product_analytics',
  'onboarding.validation_failed': 'product_analytics',
  'onboarding.recoverable_error': 'product_analytics',
  'search.completed': 'product_analytics',
  'source.reliability_summary': 'product_analytics',
  'gmail.sync_outcome': 'product_analytics',
  'feature.used': 'product_analytics',
  'app.error_occurred': 'product_analytics',
  'update.check_outcome': 'product_analytics',
  'ai.task_completed': 'quality_feedback',
  'quality.prompt_shown': 'quality_feedback',
  'quality.prompt_dismissed': 'quality_feedback',
  'quality.behavioral_signal': 'quality_feedback',
  'quality.feedback_submitted': 'quality_feedback',
  'market.process_summary': 'market_research',
};

export interface TelemetryEvent<N extends TelemetryEventName = TelemetryEventName> {
  event_name: N;
  envelope:
    | z.infer<typeof ProductEnvelopeSchema>
    | z.infer<typeof QualityEnvelopeSchema>
    | z.infer<typeof MarketEnvelopeSchema>;
  properties: z.infer<(typeof EventPayloads)[N]>;
}

export interface TelemetryContext {
  appVersion: string;
  installKind: 'desktop' | 'source' | 'server' | 'unknown';
  os: string;
  arch: string;
  locale: 'en' | 'he' | 'es' | 'fr' | 'uk';
  hasAiConfigured: boolean;
  installCohort: InstallCohort;
  now?: Date;
  generateEventId?: () => string;
}

/**
 * Defense-in-depth detector rejecting emails, URLs, secret patterns, or blocked key names
 * anywhere in an outbound payload (both properties and envelope).
 */
export function containsSensitivePattern(value: unknown, key?: string): boolean {
  if (key && !SAFE_ALLOWLISTED_KEYS.has(key) && BLOCKED_KEY.test(key)) {
    return true;
  }
  if (typeof value === 'string') {
    if (EMAIL_RE.test(value) || URL_RE.test(value) || (!UUID_RE.test(value) && looksLikeSecret(value))) {
      return true;
    }
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsSensitivePattern(item));
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (containsSensitivePattern(v, k)) return true;
    }
  }
  return false;
}

export type BuildEventResult<N extends TelemetryEventName = TelemetryEventName> =
  | { ok: true; purpose: TelemetryPurpose; event: TelemetryEvent<N> }
  | { ok: false; reason: 'consent_off' | 'validation_failed' | 'sensitive_rejected' };

function formatUtcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Safe event constructor:
 * 1. Verifies matching purpose consent is ON (returns `consent_off` without creating IDs).
 * 2. Scans both properties and envelope for sensitive patterns.
 * 3. Validates both purpose-specific envelope and event properties with `.strict()`.
 */
export function buildTelemetryEvent<N extends TelemetryEventName>(
  eventName: N,
  properties: z.input<(typeof EventPayloads)[N]>,
  consentState: TelemetryConsentState,
  context: TelemetryContext,
): BuildEventResult<N> {
  const purpose = EVENT_PURPOSE[eventName];
  if (!isPurposeEnabled(consentState, purpose)) {
    return { ok: false, reason: 'consent_off' };
  }

  const telemetryInstallId = consentState.purposes[purpose].telemetryInstallId;
  if (!telemetryInstallId) {
    return { ok: false, reason: 'consent_off' };
  }

  if (containsSensitivePattern(properties)) {
    return { ok: false, reason: 'sensitive_rejected' };
  }

  const propParse = EventPayloads[eventName].safeParse(properties);
  if (!propParse.success) {
    return { ok: false, reason: 'validation_failed' };
  }

  const occurredDay = formatUtcDay(context.now ?? new Date());
  const eventId = (context.generateEventId ?? randomUUID)();

  let rawEnvelope: unknown;
  let envParse;
  if (purpose === 'product_analytics') {
    rawEnvelope = {
      schema_version: TELEMETRY_SCHEMA_VERSION,
      event_id: eventId,
      occurred_day: occurredDay,
      purpose: 'product_analytics',
      telemetry_install_id: telemetryInstallId,
      app_version: context.appVersion,
      install_kind: context.installKind,
      os: context.os,
      arch: context.arch,
      locale: context.locale,
      has_ai_configured: context.hasAiConfigured,
      install_cohort: context.installCohort,
    };
    envParse = ProductEnvelopeSchema.safeParse(rawEnvelope);
  } else if (purpose === 'quality_feedback') {
    rawEnvelope = {
      schema_version: TELEMETRY_SCHEMA_VERSION,
      event_id: eventId,
      occurred_day: occurredDay,
      purpose: 'quality_feedback',
      telemetry_install_id: telemetryInstallId,
      app_version: context.appVersion,
      locale: context.locale,
    };
    envParse = QualityEnvelopeSchema.safeParse(rawEnvelope);
  } else {
    rawEnvelope = {
      schema_version: TELEMETRY_SCHEMA_VERSION,
      event_id: eventId,
      occurred_day: occurredDay,
      purpose: 'market_research',
      telemetry_install_id: telemetryInstallId,
    };
    envParse = MarketEnvelopeSchema.safeParse(rawEnvelope);
  }

  if (containsSensitivePattern(rawEnvelope)) {
    return { ok: false, reason: 'sensitive_rejected' };
  }

  if (!envParse.success) {
    return { ok: false, reason: 'validation_failed' };
  }

  return {
    ok: true,
    purpose,
    event: {
      event_name: eventName,
      envelope: envParse.data,
      properties: propParse.data as z.infer<(typeof EventPayloads)[N]>,
    },
  };
}

/**
 * Validates an inbound/outbound `TelemetryEvent` against the registered
 * strict schemas and sensitive-pattern scrubber (reused by the Phase 2B Gateway).
 */
export function validateTelemetryEventPayload(
  raw: unknown,
): { ok: true; event: TelemetryEvent } | { ok: false; reason: 'validation_failed' | 'sensitive_rejected' } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'validation_failed' };
  }
  const candidate = raw as Record<string, unknown>;
  const eventName = candidate.event_name;
  if (typeof eventName !== 'string' || !(eventName in EventPayloads)) {
    return { ok: false, reason: 'validation_failed' };
  }
  const typedName = eventName as TelemetryEventName;
  const expectedPurpose = EVENT_PURPOSE[typedName];

  if (containsSensitivePattern(candidate.properties) || containsSensitivePattern(candidate.envelope)) {
    return { ok: false, reason: 'sensitive_rejected' };
  }

  const propParse = EventPayloads[typedName].safeParse(candidate.properties);
  if (!propParse.success) {
    return { ok: false, reason: 'validation_failed' };
  }

  const rawEnv = candidate.envelope;
  if (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv)) {
    return { ok: false, reason: 'validation_failed' };
  }
  if ((rawEnv as Record<string, unknown>).purpose !== expectedPurpose) {
    return { ok: false, reason: 'validation_failed' };
  }

  const envParse =
    expectedPurpose === 'product_analytics'
      ? ProductEnvelopeSchema.safeParse(rawEnv)
      : expectedPurpose === 'quality_feedback'
        ? QualityEnvelopeSchema.safeParse(rawEnv)
        : MarketEnvelopeSchema.safeParse(rawEnv);

  if (!envParse.success) {
    return { ok: false, reason: 'validation_failed' };
  }

  return {
    ok: true,
    event: {
      event_name: typedName,
      envelope: envParse.data,
      properties: propParse.data as z.infer<(typeof EventPayloads)[typeof typedName]>,
    },
  };
}
