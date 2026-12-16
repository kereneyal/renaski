/*
 * Explicit-consent AI Deep Evaluation service for a single DiscoverResult (P1b).
 *
 * Guarantees:
 * - Server-bound one-time expiring `DiscoverFitConsent` required for every new AI call.
 * - Policy A (exact provider only): `singleAttempt: true, engine: provider` — no silent failover.
 * - Cross-process per-DiscoverResult PostgreSQL advisory lock + DB partial unique index.
 * - Safe crash recovery of interrupted RUNNING rows under the acquired exclusive lock.
 * - No DB transaction held during external AI call.
 * - Strict output & citation validation before persisting SUCCEEDED.
 * - Single cost ledger (AiCall via AiRuntime) + metadata-only Event audit.
 * - Zero Career Master writes, zero DiscoverResult.state/Job writes, zero ATS calls.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DiscoverFitEvaluation, Prisma } from '../generated/prisma/client';
import { prisma } from '../db';
import { recordEvent } from '../audit/store';
import { billedThisMonth } from '../ai-ledger';
import { costMicroUsd as estimateCostMicroUsd } from '../ai-prices';
import { getAiRuntime, openAiBase, type AiRuntime } from '../ai-runtime';
import { billingOf } from '../ai-usage';
import type { AiProviderId } from '../ai-engine';
import { tryAdvisoryLock } from '../jobs/fetch-lock';
import { currentLocale, localeName, type Locale } from '../i18n/locale';
import { SETTINGS_ID } from '../settings';
import {
  buildDeepEvalPrompt,
  computeDeepEvalFingerprint,
  CONSENT_TTL_MS,
  CONSUMED_CONSENT_RETENTION_MS,
  DEEP_EVAL_HEBREW_OUTPUT_TOKENS,
  DEEP_EVAL_INPUT_TOKENS,
  DEEP_EVAL_OUTPUT_TOKENS,
  DEEP_EVAL_PRIVACY_VERSION,
  DEEP_EVAL_PROMPT_VERSION,
  DEEP_EVAL_TIMEOUT_MS,
  discoverDeepEvalLockKey,
  DiscoverDeepEvalOutputSchema,
  hashConsentToken,
  sanitizeDeepEvalDescription,
  selectDeepEvalEvidence,
  UNCONSUMED_CONSENT_RETENTION_MS,
  validateDeepEvalReply,
  verifyConsentTokenDigest,
  type DeepEvalClaimInput,
  type DiscoverDeepEvalOutput,
} from './deep-eval';
import {
  DISCOVER_FIT_VERSION,
  DiscoverFitBreakdownSchema,
  type FitCareerItemInput,
  type FitListingInput,
  type FitProfileInput,
} from './fit';

export type DeepEvalFailureReason =
  | 'not_found'
  | 'consent_required'
  | 'invalid_consent'
  | 'consent_expired'
  | 'consent_result_mismatch'
  | 'consent_stale'
  | 'consent_envelope_exceeded'
  | 'consent_reused'
  | 'already_in_progress'
  | 'ai_disabled'
  | 'budget_exhausted'
  | 'provider_failed'
  | 'validation_failed'
  | 'outcome_unknown'
  | 'accounting_unavailable';

export interface DeepEvalPreview {
  ok: true;
  discoverResultId: number;
  listingTitle: string;
  employerName: string;
  provider: string;
  model: string;
  consentToken: string;
  idempotencyKey: string;
  expiresAt: Date;
  estimatedMaxInputTokens: number;
  estimatedMaxOutputTokens: number;
  estimatedMaxCostMicroUsd: number | null;
  budgetRemainingMicroUsd: number | null;
  sentItemsCount: number;
  sentClaimsCount: number;
  descriptionChars: number;
  fingerprint: string;
}

export type DeepEvalPreviewResult = DeepEvalPreview | { ok: false; reason: DeepEvalFailureReason };

export type DeepEvalRunResult =
  | { ok: true; evaluation: DiscoverFitEvaluation; output: DiscoverDeepEvalOutput; cached: boolean }
  | { ok: false; reason: DeepEvalFailureReason; errorCode?: string };

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function parseMetricStrings(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string') out.push(item);
      else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const parts = [rec.label, rec.value, rec.unit]
          .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
          .map(String);
        if (parts.length > 0) out.push(parts.join(' '));
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function loadDeepEvalContext(discoverResultId: number) {
  const row = await prisma.discoverResult.findUnique({
    where: { id: discoverResultId },
    include: { profile: true, listing: true },
  });
  if (!row) return null;

  const [careerRows, claimRows, settings] = await Promise.all([
    row.profile.careerSourceId != null
      ? prisma.careerItem.findMany({ where: { sourceId: row.profile.careerSourceId }, orderBy: { id: 'asc' } })
      : Promise.resolve([]),
    prisma.claim.findMany({
      where: {
        verificationStatus: 'verified',
        externalUseAllowed: true,
        sensitivity: 'normal',
      },
      select: {
        id: true,
        type: true,
        canonicalText: true,
        skills: true,
        role: true,
        employer: true,
        verificationStatus: true,
        sensitivity: true,
        externalUseAllowed: true,
      },
      orderBy: { id: 'asc' },
    }),
    prisma.appSettings.findUnique({
      where: { id: SETTINGS_ID },
      select: { aiBudgetCents: true, adaptiveAi: true },
    }),
  ]);

  const careerInputs: FitCareerItemInput[] = careerRows.map((c) => ({
    id: c.id,
    kind: c.kind,
    status: c.status,
    evidenceLevel: c.evidenceLevel,
    employer: c.employer,
    role: c.role,
    skills: parseJsonStringArray(c.skills),
    metrics: parseMetricStrings(c.metrics),
    text: c.text,
  }));

  const claimInputs: DeepEvalClaimInput[] = claimRows.map((c) => ({
    id: c.id,
    type: c.type,
    canonicalText: c.canonicalText,
    skills: c.skills,
    role: c.role,
    employer: c.employer,
    verificationStatus: c.verificationStatus,
    sensitivity: c.sensitivity,
    externalUseAllowed: c.externalUseAllowed,
  }));

  const profileInput: FitProfileInput = {
    id: row.profile.id,
    countries: row.profile.countries,
    regions: row.profile.regions,
    cities: row.profile.cities,
    workplace: row.profile.workplace,
    includedTitles: row.profile.includedTitles,
    excludedTerms: row.profile.excludedTerms,
    seniority: row.profile.seniority,
    careerSourceId: row.profile.careerSourceId,
  };

  const listingInput: FitListingInput = {
    id: row.listing.id,
    title: row.listing.title,
    normalizedTitle: row.listing.normalizedTitle,
    seniority: row.listing.seniority,
    primaryLocation: row.listing.primaryLocation,
    countries: row.listing.countries,
    regions: row.listing.regions,
    city: row.listing.city,
    workplace: row.listing.workplace,
    locationConfidence: row.listing.locationConfidence,
    department: row.listing.department,
    descriptionText: row.listing.descriptionText,
    contentHash: row.listing.contentHash,
  };

  const parsedBreakdown = row.fitBreakdown ? DiscoverFitBreakdownSchema.safeParse(row.fitBreakdown) : null;
  const breakdown = parsedBreakdown?.success ? parsedBreakdown.data : null;
  const evidence = selectDeepEvalEvidence(careerInputs, claimInputs, breakdown);
  const privacyDigest = createHash('sha256')
    .update(JSON.stringify({ version: DEEP_EVAL_PRIVACY_VERSION, adaptiveAi: settings?.adaptiveAi ?? null }))
    .digest('hex');

  return { row, profileInput, listingInput, breakdown, evidence, settings, privacyDigest };
}

async function checkBudget(
  budgetCents: number | null | undefined,
  now: Date = new Date(),
): Promise<{ ok: true; remainingMicroUsd: number | null } | { ok: false }> {
  if (budgetCents == null || budgetCents <= 0) {
    return { ok: true, remainingMicroUsd: null };
  }
  const budgetMicroUsd = budgetCents * 10_000;
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const [spent, unresolved] = await Promise.all([
    billedThisMonth(now).catch(() => Number.POSITIVE_INFINITY),
    prisma.discoverFitEvaluation
      .aggregate({
        where: {
          accountingState: { in: ['RECONCILIATION_REQUIRED', 'PENDING'] },
          startedAt: { gte: monthStart, lt: nextMonthStart },
        },
        _sum: { reservedCostMicroUsd: true },
      })
      .catch(() => null),
  ]);
  if (!Number.isFinite(spent) || unresolved === null) return { ok: false };
  const totalSpent = spent + (unresolved._sum.reservedCostMicroUsd ?? 0);
  if (totalSpent >= budgetMicroUsd) return { ok: false };
  return { ok: true, remainingMicroUsd: budgetMicroUsd - totalSpent };
}

async function hasUnresolvedDeepEvalAccounting(now: Date = new Date()): Promise<boolean> {
  const row = await prisma.discoverFitEvaluation.findFirst({
    where: { accountingState: 'RECONCILIATION_REQUIRED' },
    select: { id: true },
  });
  if (!row) return false;
  await reconcileDeepEvalAccounting(now).catch(() => 0);
  const remaining = await prisma.discoverFitEvaluation.findFirst({
    where: { accountingState: 'RECONCILIATION_REQUIRED' },
    select: { id: true },
  });
  return remaining !== null;
}

function buildFingerprintFromCtx(
  ctx: NonNullable<Awaited<ReturnType<typeof loadDeepEvalContext>>>,
  provider: string,
  model: string,
): string {
  return computeDeepEvalFingerprint({
    promptVersion: DEEP_EVAL_PROMPT_VERSION,
    fitVersion: DISCOVER_FIT_VERSION,
    privacyVersion: DEEP_EVAL_PRIVACY_VERSION,
    fitFingerprint: ctx.row.fitFingerprint,
    listingContentHash: ctx.listingInput.contentHash,
    listingStructured: {
      normalizedTitle: ctx.listingInput.normalizedTitle,
      primaryLocation: ctx.listingInput.primaryLocation,
      workplace: ctx.listingInput.workplace,
      seniority: ctx.listingInput.seniority,
    },
    profile: ctx.profileInput,
    evidenceDigest: ctx.evidence.evidenceDigest,
    provider,
    model,
    privacyDigest: ctx.privacyDigest,
  });
}

export async function previewDeepEval(
  discoverResultId: number,
  options: { runtime?: AiRuntime; locale?: Locale; sessionContext?: string; now?: Date } = {},
): Promise<DeepEvalPreviewResult> {
  if (!Number.isInteger(discoverResultId) || discoverResultId <= 0) {
    return { ok: false, reason: 'not_found' };
  }

  const ctx = await loadDeepEvalContext(discoverResultId);
  if (!ctx) return { ok: false, reason: 'not_found' };

  const now = options.now ?? new Date();
  if (await hasUnresolvedDeepEvalAccounting(now)) {
    return { ok: false, reason: 'accounting_unavailable' };
  }

  const runtime = options.runtime ?? (await getAiRuntime());
  const chain = runtime.chainFor('analysis');
  if (chain.length === 0) return { ok: false, reason: 'ai_disabled' };

  const budget = await checkBudget(ctx.settings?.aiBudgetCents);
  if (!budget.ok) return { ok: false, reason: 'budget_exhausted' };

  // Policy A: Exact provider only — no silent failover to another provider.
  const provider = chain[0]!;
  const model = runtime.modelFor(provider, 'resume') || provider;
  const locale = options.locale ?? currentLocale();
  const estimatedMaxOutputTokens =
    locale === 'he' ? DEEP_EVAL_HEBREW_OUTPUT_TOKENS : DEEP_EVAL_OUTPUT_TOKENS;
  const estimatedMaxCostMicroUsd = estimateCostMicroUsd(model, {
    inputTokens: DEEP_EVAL_INPUT_TOKENS,
    cacheWriteTokens: null,
    cacheWrite1hTokens: null,
    cacheReadTokens: null,
    outputTokens: estimatedMaxOutputTokens,
    webSearches: null,
  });

  const fingerprint = buildFingerprintFromCtx(ctx, provider, model);
  const expiresAt = new Date(now.getTime() + CONSENT_TTL_MS);
  const consentToken = randomBytes(32).toString('hex');
  const idempotencyKey = randomUUID();
  const sessionContext = options.sessionContext ?? 'default';

  await prisma.discoverFitConsent.create({
    data: {
      discoverResultId: ctx.row.id,
      tokenDigest: hashConsentToken(consentToken),
      idempotencyKey,
      fingerprint,
      promptVersion: DEEP_EVAL_PROMPT_VERSION,
      privacyVersion: DEEP_EVAL_PRIVACY_VERSION,
      provider,
      model,
      maxInputTokens: DEEP_EVAL_INPUT_TOKENS,
      maxOutputTokens: estimatedMaxOutputTokens,
      maxCostMicroUsd: estimatedMaxCostMicroUsd,
      sessionContext,
      expiresAt,
    },
  });

  await pruneStaleDeepEvalConsents(now).catch(() => 0);

  return {
    ok: true,
    discoverResultId,
    listingTitle: ctx.listingInput.title,
    employerName: ctx.row.listing.employerName,
    provider,
    model,
    consentToken,
    idempotencyKey,
    expiresAt,
    estimatedMaxInputTokens: DEEP_EVAL_INPUT_TOKENS,
    estimatedMaxOutputTokens,
    estimatedMaxCostMicroUsd,
    budgetRemainingMicroUsd: budget.remainingMicroUsd,
    sentItemsCount: ctx.evidence.sentCareerItemIds.length,
    sentClaimsCount: ctx.evidence.sentClaimIds.length,
    descriptionChars: sanitizeDeepEvalDescription(ctx.listingInput.descriptionText).length,
    fingerprint,
  };
}

export async function runDeepEvalForResult(
  discoverResultId: number,
  options: {
    confirmed: boolean;
    consentToken: string;
    idempotencyKey: string;
    rerun?: boolean;
    runtime?: AiRuntime;
    locale?: Locale;
    sessionContext?: string;
    now?: Date;
  },
): Promise<DeepEvalRunResult> {
  const token = options.consentToken?.trim() ?? '';
  const idempotencyKey = options.idempotencyKey?.trim() ?? '';
  if (!options.confirmed || token.length < 32 || idempotencyKey.length < 8) {
    return { ok: false, reason: 'consent_required' };
  }
  if (!Number.isInteger(discoverResultId) || discoverResultId <= 0) {
    return { ok: false, reason: 'not_found' };
  }

  const lock = await tryAdvisoryLock(discoverDeepEvalLockKey(discoverResultId));
  if (!lock) {
    return { ok: false, reason: 'already_in_progress' };
  }

  let runningId: number | null = null;
  let aiCompleted = false;
  let recordedLedgerId: number | undefined;
  const now = options.now ?? new Date();
  try {
    // Under the exclusive result lock, any stale RUNNING row has no live worker.
    await prisma.discoverFitEvaluation.updateMany({
      where: { discoverResultId, status: 'RUNNING' },
      data: {
        status: 'FAILED',
        accountingState: 'NONE',
        reservedCostMicroUsd: 0,
        errorCode: 'interrupted_crash',
        errorSummary: 'Recovered interrupted deep evaluation under exclusive result lock',
        finishedAt: now,
      },
    });

    // 1. Validate persisted server-issued consent record via SHA-256 digest & timing-safe compare
    const tokenDigest = hashConsentToken(token);
    const consent = await prisma.discoverFitConsent.findUnique({
      where: { tokenDigest },
    });
    if (!consent || !verifyConsentTokenDigest(token, consent.tokenDigest)) {
      return { ok: false, reason: 'invalid_consent' };
    }
    if (consent.discoverResultId !== discoverResultId) {
      return { ok: false, reason: 'consent_result_mismatch' };
    }
    if (consent.idempotencyKey !== idempotencyKey) {
      return { ok: false, reason: 'invalid_consent' };
    }
    const expectedSessionContext = options.sessionContext ?? 'default';
    if (consent.sessionContext !== expectedSessionContext) {
      return { ok: false, reason: 'invalid_consent' };
    }

    // 2. If already consumed, return existing attempt on replay (0 new AI calls)
    if (consent.consumedAt !== null) {
      const existingByKey = await prisma.discoverFitEvaluation.findUnique({
        where: {
          discoverResultId_idempotencyKey: { discoverResultId, idempotencyKey },
        },
      });
      if (existingByKey) {
        if (existingByKey.status === 'SUCCEEDED' && existingByKey.output) {
          const parsed = DiscoverDeepEvalOutputSchema.safeParse(existingByKey.output);
          if (parsed.success) {
            return { ok: true, evaluation: existingByKey, output: parsed.data, cached: true };
          }
        }
        if (existingByKey.status === 'FAILED') {
          const reason =
            existingByKey.errorCode === 'provider_failed'
              ? 'provider_failed'
              : existingByKey.errorCode === 'accounting_unavailable'
                ? 'accounting_unavailable'
                : existingByKey.errorCode === 'outcome_unknown'
                  ? 'outcome_unknown'
                  : 'validation_failed';
          return {
            ok: false,
            reason,
            errorCode: existingByKey.errorCode ?? undefined,
          };
        }
      }
      return { ok: false, reason: 'consent_reused' };
    }

    // 3. Validate expiry
    if (consent.expiresAt <= now) {
      return { ok: false, reason: 'consent_expired' };
    }

    const ctx = await loadDeepEvalContext(discoverResultId);
    if (!ctx) return { ok: false, reason: 'not_found' };

    // 4. Re-resolve provider/model policy and recompute fingerprint
    const runtime = options.runtime ?? (await getAiRuntime());
    const chain = runtime.chainFor('analysis');
    if (chain.length === 0) return { ok: false, reason: 'ai_disabled' };

    const provider = chain[0]!;
    const model = runtime.modelFor(provider, 'resume') || provider;
    const locale = options.locale ?? currentLocale();
    const maxOutputTokens =
      locale === 'he' ? DEEP_EVAL_HEBREW_OUTPUT_TOKENS : DEEP_EVAL_OUTPUT_TOKENS;
    const maxCostMicroUsd = estimateCostMicroUsd(model, {
      inputTokens: DEEP_EVAL_INPUT_TOKENS,
      cacheWriteTokens: null,
      cacheWrite1hTokens: null,
      cacheReadTokens: null,
      outputTokens: maxOutputTokens,
      webSearches: null,
    });

    if (provider !== consent.provider || model !== consent.model) {
      return { ok: false, reason: 'consent_stale' };
    }
    if (
      DEEP_EVAL_INPUT_TOKENS > consent.maxInputTokens ||
      maxOutputTokens > consent.maxOutputTokens ||
      (maxCostMicroUsd != null &&
        consent.maxCostMicroUsd != null &&
        maxCostMicroUsd > consent.maxCostMicroUsd)
    ) {
      return { ok: false, reason: 'consent_envelope_exceeded' };
    }

    const fingerprint = buildFingerprintFromCtx(ctx, provider, model);
    if (
      fingerprint !== consent.fingerprint ||
      DEEP_EVAL_PROMPT_VERSION !== consent.promptVersion ||
      DEEP_EVAL_PRIVACY_VERSION !== consent.privacyVersion
    ) {
      return { ok: false, reason: 'consent_stale' };
    }

    // 5. Return cached valid SUCCEEDED result if present and not an explicit rerun
    if (!options.rerun) {
      const cached = await prisma.discoverFitEvaluation.findFirst({
        where: { discoverResultId, status: 'SUCCEEDED', fingerprint },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (cached && cached.output) {
        const parsed = DiscoverDeepEvalOutputSchema.safeParse(cached.output);
        if (parsed.success) {
          return { ok: true, evaluation: cached, output: parsed.data, cached: true };
        }
      }
    }

    if (await hasUnresolvedDeepEvalAccounting(now)) {
      return { ok: false, reason: 'accounting_unavailable' };
    }

    const budget = await checkBudget(ctx.settings?.aiBudgetCents, now);
    if (!budget.ok) return { ok: false, reason: 'budget_exhausted' };

    const reservedCostMicroUsd = consent.maxCostMicroUsd ?? maxCostMicroUsd ?? 0;

    // 6. Atomically consume consent and create RUNNING row BEFORE external AI call
    const running = await prisma.$transaction(async (tx) => {
      const consumed = await tx.discoverFitConsent.updateMany({
        where: { id: consent.id, consumedAt: null },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) return null;
      return tx.discoverFitEvaluation.create({
        data: {
          discoverResultId: ctx.row.id,
          profileId: ctx.row.profileId,
          listingId: ctx.row.listingId,
          status: 'RUNNING',
          accountingState: 'PENDING',
          reservedCostMicroUsd,
          idempotencyKey,
          fingerprint,
          promptVersion: DEEP_EVAL_PROMPT_VERSION,
          privacyDigest: ctx.privacyDigest,
          fitFingerprint: ctx.row.fitFingerprint,
          fitVersion: DISCOVER_FIT_VERSION,
          evidenceDigest: ctx.evidence.evidenceDigest,
          provider,
          model,
        },
      });
    });

    if (!running) {
      return { ok: false, reason: 'consent_reused' };
    }
    runningId = running.id;

    // 7. Call AI outside any DB transaction under Policy A (exact provider only, no failover)
    const prompt = buildDeepEvalPrompt({
      profile: ctx.profileInput,
      listing: ctx.listingInput,
      deterministicScore: ctx.row.fitScore,
      deterministicBand: ctx.row.fitBand,
      breakdown: ctx.breakdown,
      evidence: ctx.evidence,
      languageName: localeName(locale),
    });

    let lastError = 'provider_failed';
    const aiResult = await runtime.complete({
      system: prompt.system,
      user: prompt.user,
      maxTokens: maxOutputTokens,
      label: 'discover-deep-eval',
      role: 'resume',
      engine: provider,
      singleAttempt: true,
      timeoutMs: DEEP_EVAL_TIMEOUT_MS,
      thinking: 'off',
      webTools: false,
      json: true,
      approvedOnly: true,
      onError: (reason) => {
        lastError = reason;
      },
    });

    if (!aiResult) {
      await prisma.discoverFitEvaluation.update({
        where: { id: running.id },
        data: {
          status: 'FAILED',
          accountingState: 'NONE',
          reservedCostMicroUsd: 0,
          errorCode: 'provider_failed',
          errorSummary: lastError.slice(0, 120),
          finishedAt: new Date(),
        },
      });
      await recordEvent({
        actor: 'user',
        action: 'discover.deep_eval.failed',
        entityType: 'discover_result',
        entityId: ctx.row.id,
        details: { evaluationId: running.id, provider, model, reason: 'provider_failed' },
      }).catch(() => undefined);
      return { ok: false, reason: 'provider_failed' };
    }
    aiCompleted = true;

    const lastLedgerId = aiResult.ledgerIds.at(-1);
    recordedLedgerId = lastLedgerId;
    if (lastLedgerId === undefined) {
      // Option B: canonical AiCall write failed after provider response.
      // Reserve conservative maximum cost and withhold ordinary success until reconciled.
      await prisma.discoverFitEvaluation.update({
        where: { id: running.id },
        data: {
          status: 'FAILED',
          accountingState: 'RECONCILIATION_REQUIRED',
          reservedCostMicroUsd,
          costMicroUsd: reservedCostMicroUsd,
          provider: aiResult.providerId,
          model: aiResult.model || model,
          errorCode: 'accounting_unavailable',
          errorSummary: 'Provider call succeeded but canonical AiCall ledger write failed; reconciliation required',
          finishedAt: new Date(),
        },
      });
      await recordEvent({
        actor: 'user',
        action: 'discover.deep_eval.failed',
        entityType: 'discover_result',
        entityId: ctx.row.id,
        details: {
          evaluationId: running.id,
          provider: aiResult.providerId,
          model: aiResult.model || model,
          reason: 'accounting_unavailable',
          reservedCostMicroUsd,
        },
      }).catch(() => undefined);
      return { ok: false, reason: 'accounting_unavailable', errorCode: 'accounting_unavailable' };
    }

    const validation = validateDeepEvalReply(aiResult.text, {
      sentCareerItemIds: ctx.evidence.sentCareerItemIds,
      sentClaimIds: ctx.evidence.sentClaimIds,
      evidenceSupportText: ctx.evidence.evidenceSupportText,
      listingSupportText: `${ctx.listingInput.title} ${sanitizeDeepEvalDescription(ctx.listingInput.descriptionText)}`,
      language: locale === 'he' ? 'he' : undefined,
    });

    const ledgerRow = await prisma.aiCall.findUnique({
      where: { id: lastLedgerId },
      select: { inputTokens: true, outputTokens: true, costMicroUsd: true, resolvedModel: true },
    });

    if (!validation.ok) {
      await runtime.unparsed(aiResult).catch(() => undefined);
      await prisma.discoverFitEvaluation.update({
        where: { id: running.id },
        data: {
          status: 'FAILED',
          accountingState: 'RECORDED',
          reservedCostMicroUsd: 0,
          aiCallId: lastLedgerId,
          provider: aiResult.providerId,
          model: ledgerRow?.resolvedModel || aiResult.model || model,
          errorCode: validation.code,
          errorSummary: `Validation failed: ${validation.code}`,
          inputTokens: ledgerRow?.inputTokens ?? null,
          outputTokens: ledgerRow?.outputTokens ?? null,
          costMicroUsd: ledgerRow?.costMicroUsd ?? null,
          finishedAt: new Date(),
        },
      });
      await recordEvent({
        actor: 'user',
        action: 'discover.deep_eval.failed',
        entityType: 'discover_result',
        entityId: ctx.row.id,
        details: { evaluationId: running.id, provider: aiResult.providerId, errorCode: validation.code },
      }).catch(() => undefined);
      return { ok: false, reason: 'validation_failed', errorCode: validation.code };
    }

    const finalModel = ledgerRow?.resolvedModel || aiResult.model || model;
    const saved = await prisma.discoverFitEvaluation.update({
      where: { id: running.id },
      data: {
        status: 'SUCCEEDED',
        accountingState: 'RECORDED',
        reservedCostMicroUsd: 0,
        aiCallId: lastLedgerId,
        provider: aiResult.providerId,
        model: finalModel,
        output: validation.data as Prisma.InputJsonValue,
        inputTokens: ledgerRow?.inputTokens ?? null,
        outputTokens: ledgerRow?.outputTokens ?? null,
        costMicroUsd: ledgerRow?.costMicroUsd ?? null,
        finishedAt: new Date(),
      },
    });

    await recordEvent({
      actor: 'user',
      action: 'discover.deep_eval.completed',
      entityType: 'discover_result',
      entityId: ctx.row.id,
      details: {
        evaluationId: saved.id,
        provider: saved.provider,
        model: saved.model,
        inputTokens: saved.inputTokens,
        outputTokens: saved.outputTokens,
        costMicroUsd: saved.costMicroUsd,
      },
    }).catch(() => undefined);

    return { ok: true, evaluation: saved, output: validation.data, cached: false };
  } catch (err) {
    const failureCode = aiCompleted ? 'outcome_unknown' : 'unexpected_error';
    if (runningId !== null) {
      await prisma.discoverFitEvaluation
        .update({
          where: { id: runningId },
          data: {
            status: 'FAILED',
            accountingState: recordedLedgerId !== undefined ? 'RECORDED' : aiCompleted ? 'RECONCILIATION_REQUIRED' : 'NONE',
            ...(recordedLedgerId !== undefined ? { aiCallId: recordedLedgerId, reservedCostMicroUsd: 0 } : {}),
            errorCode: failureCode,
            errorSummary: (err instanceof Error ? err.message : String(err)).slice(0, 120),
            finishedAt: new Date(),
          },
        })
        .catch(() => undefined);
    }
    return aiCompleted
      ? { ok: false, reason: 'outcome_unknown', errorCode: 'outcome_unknown' }
      : { ok: false, reason: 'provider_failed' };
  } finally {
    await lock.release();
    await pruneStaleDeepEvalConsents(now).catch(() => 0);
  }
}

/**
 * Idempotently reconcile any DiscoverFitEvaluation rows whose provider call succeeded
 * while canonical AiCall ledger persistence failed.
 * Claims each row via `accountingState = 'RECONCILIATION_REQUIRED'` inside a transaction
 * so concurrent or repeated runs create at most one canonical AiCall row.
 */
export async function reconcileDeepEvalAccounting(now: Date = new Date()): Promise<number> {
  const pending = await prisma.discoverFitEvaluation.findMany({
    where: { accountingState: 'RECONCILIATION_REQUIRED' },
    orderBy: { id: 'asc' },
  });
  if (pending.length === 0) return 0;

  const settings = await prisma.appSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { openAiBaseUrl: true },
  });

  let reconciledCount = 0;
  for (const row of pending) {
    const billing = billingOf(row.provider as AiProviderId, {
      openAiBaseUrl: openAiBase(settings?.openAiBaseUrl ?? null),
      geminiKey: false,
    });
    const amount = row.costMicroUsd ?? row.reservedCostMicroUsd ?? 0;

    const didReconcile = await prisma.$transaction(async (tx) => {
      const claimed = await tx.discoverFitEvaluation.updateMany({
        where: { id: row.id, accountingState: 'RECONCILIATION_REQUIRED' },
        data: {
          accountingState: 'RECORDED',
          reservedCostMicroUsd: 0,
          reconciledAt: now,
        },
      });
      if (claimed.count !== 1) return false;

      const ledger = await tx.aiCall.create({
        data: {
          at: row.startedAt,
          durationMs: 0,
          engine: row.provider,
          model: row.model,
          feature: 'discover-deep-eval',
          outcome: 'reconciled',
          viaFallback: false,
          billing,
          costMicroUsd: amount,
        },
        select: { id: true },
      });

      await tx.discoverFitEvaluation.update({
        where: { id: row.id },
        data: { aiCallId: ledger.id },
      });
      return true;
    });

    if (didReconcile) reconciledCount += 1;
  }

  return reconciledCount;
}

export async function loadLatestDeepEvaluations(
  discoverResultIds: readonly number[],
): Promise<Map<number, DiscoverFitEvaluation>> {
  const out = new Map<number, DiscoverFitEvaluation>();
  if (discoverResultIds.length === 0) return out;

  const rows = await prisma.discoverFitEvaluation.findMany({
    where: { discoverResultId: { in: [...discoverResultIds] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });

  for (const row of rows) {
    if (!out.has(row.discoverResultId)) {
      out.set(row.discoverResultId, row);
    }
  }
  return out;
}

const CLEANUP_BATCH_LIMIT = 200;

/**
 * Bounded opportunistic retention cleanup using the indexed `expiresAt` column.
 * - Unconsumed expired consents: retained for 1h past `expiresAt` (70m total).
 * - Consumed consents: retained for 24h past `expiresAt` to preserve replay semantics.
 * Never deletes active or recently expired consents.
 */
async function pruneStaleDeepEvalConsents(now: Date = new Date()): Promise<number> {
  const unconsumedCutoff = new Date(now.getTime() - UNCONSUMED_CONSENT_RETENTION_MS);
  const consumedCutoff = new Date(now.getTime() - CONSUMED_CONSENT_RETENTION_MS);
  const stale = await prisma.discoverFitConsent.findMany({
    where: {
      OR: [
        { consumedAt: null, expiresAt: { lt: unconsumedCutoff } },
        { consumedAt: { not: null }, expiresAt: { lt: consumedCutoff } },
      ],
    },
    select: { id: true },
    take: CLEANUP_BATCH_LIMIT,
    orderBy: { expiresAt: 'asc' },
  });
  if (stale.length === 0) return 0;
  const res = await prisma.discoverFitConsent.deleteMany({
    where: { id: { in: stale.map((r) => r.id) } },
  });
  return res.count;
}

export async function pruneExpiredDeepEvalConsents(olderThan: Date = new Date(Date.now() - CONSUMED_CONSENT_RETENTION_MS)): Promise<number> {
  const res = await prisma.discoverFitConsent.deleteMany({
    where: { expiresAt: { lt: olderThan } },
  });
  return res.count;
}
