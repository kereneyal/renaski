/*
 * Pure prompt, schema, factual-integrity validator, token budget, and fingerprint
 * builder for optional AI Deep Evaluation of one DiscoverResult at a time (P1b).
 *
 * Pure: zero DB, zero HTTP, zero LLM calls.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { LinkableClaim } from '../fit/claim-links';
import { readJsonReply } from '../json-reply';
import { fence, FORGED_MARKER_PLACEHOLDER, untrustedDirective } from '../prompt-fence';
import { unbackedIn } from '../stories/numbers';
import { proseInLanguage } from '../stories/pack';
import {
  DISCOVER_FIT_VERSION,
  filterEligibleCareerItems,
  type DiscoverFitBreakdown,
  type FitCareerItemInput,
  type FitListingInput,
  type FitProfileInput,
} from './fit';

export const DEEP_EVAL_PROMPT_VERSION = 'p1b-v1';
export const DEEP_EVAL_PRIVACY_VERSION = 'p1b-privacy-v1';
export const MAX_DESC_CHARS = 6_000;
export const MAX_CAREER_ITEMS = 8;
export const MAX_CLAIMS = 6;
const MAX_ITEM_CHARS = 300;
export const MAX_CLAIM_CHARS = 250;
export const DEEP_EVAL_INPUT_TOKENS = 6_000;
export const DEEP_EVAL_OUTPUT_TOKENS = 1_500;
export const DEEP_EVAL_HEBREW_OUTPUT_TOKENS = 3_750;
export const DEEP_EVAL_TIMEOUT_MS = 45_000;
export const CONSENT_TTL_MS = 10 * 60_000;
export const UNCONSUMED_CONSENT_RETENTION_MS = 60 * 60_000; // 1h past expiry (70m total)
export const CONSUMED_CONSENT_RETENTION_MS = 24 * 60 * 60_000; // 24h past expiry

const TOKEN_HEX_RE = /^[0-9a-f]{64}$/i;

/**
 * Compute the persisted SHA-256 hex digest for a raw consent bearer token.
 * Raw tokens are sent only to the confirmation form and never stored in DB/logs/audits.
 */
export function hashConsentToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/**
 * Constant-time comparison between a submitted raw bearer token and a stored SHA-256 hex digest.
 */
export function verifyConsentTokenDigest(rawToken: string, storedDigestHex: string): boolean {
  if (!TOKEN_HEX_RE.test(storedDigestHex)) return false;
  const computed = createHash('sha256').update(rawToken, 'utf8').digest();
  const stored = Buffer.from(storedDigestHex, 'hex');
  if (computed.length !== stored.length) return false;
  return timingSafeEqual(computed, stored);
}

const DEEP_EVAL_LOCK_PREFIX = 0x444556000000; // "DEV" << 24, disjoint from "DSC" (0x44534300000) and FETCH_LOCK_KEY (0x41504b46)

/**
 * Deterministic 64-bit PostgreSQL advisory lock key for one DiscoverResult.
 * Prefix 0x444556000000 + unsigned 32-bit resultId fits well within JS MAX_SAFE_INTEGER
 * (2^53 - 1) and PostgreSQL bigint (2^63 - 1), and never collides with profile or fetch locks.
 */
export function discoverDeepEvalLockKey(resultId: number): number {
  return DEEP_EVAL_LOCK_PREFIX + (Math.trunc(resultId) >>> 0);
}

export interface DeepEvalClaimInput extends LinkableClaim {
  verificationStatus: string;
  sensitivity: string;
  externalUseAllowed: boolean;
}

const DeepEvalStrengthSchema = z
  .object({
    statement: z.string().trim().min(5).max(300),
    careerItemIds: z.array(z.number().int().positive()).max(8).default([]),
    claimIds: z.array(z.number().int().positive()).max(6).default([]),
  })
  .strict();

export const DiscoverDeepEvalOutputSchema = z
  .object({
    version: z.literal(DEEP_EVAL_PROMPT_VERSION),
    overallAssessment: z.string().trim().min(10).max(600),
    confidence: z.enum(['high', 'medium', 'low']),
    strengths: z.array(DeepEvalStrengthSchema).max(6).default([]),
    gaps: z.array(z.string().trim().min(3).max(250)).max(6).default([]),
    unknownsQuestions: z.array(z.string().trim().min(3).max(250)).max(6).default([]),
    recommendedEmphasis: z.array(z.string().trim().min(3).max(250)).max(5).default([]),
    warnings: z.array(z.string().trim().min(2).max(200)).max(6).default([]),
    limitations: z.string().trim().min(5).max(300),
  })
  .strict();

export type DiscoverDeepEvalOutput = z.infer<typeof DiscoverDeepEvalOutputSchema>;

export interface SelectedDeepEvalEvidence {
  items: FitCareerItemInput[];
  claims: DeepEvalClaimInput[];
  sentCareerItemIds: number[];
  sentClaimIds: number[];
  evidenceDigest: string;
  evidenceSupportText: string;
}

function clipText(raw: string, maxChars: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

/**
 * Strip HTML, script/style blocks, URLs, control characters, and collapse whitespace
 * before clipping to MAX_DESC_CHARS. Fence markers are neutralized by `fence()`.
 */
export function sanitizeDeepEvalDescription(raw: string, maxChars: number = MAX_DESC_CHARS): string {
  const cleaned = raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+|www\.\S+/gi, '[url-removed]')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clipText(cleaned, maxChars);
}

/**
 * Conservative token estimator: Hebrew takes ~2.5x tokens per char compared to English.
 */
export function estimateTokens(text: string): number {
  const hasHebrew = /[\u0590-\u05FF]/.test(text);
  const charsPerToken = hasHebrew ? 1.5 : 3.5;
  return Math.ceil(text.length / charsPerToken);
}

/**
 * Enforce repository Claim semantics:
 * Only verified Claims marked `sensitivity === 'normal'` and `externalUseAllowed === true`
 * may ever be included in P1b Deep Evaluation prompts or cited as evidence.
 */
export function filterEligibleDeepEvalClaims(claims: readonly DeepEvalClaimInput[]): DeepEvalClaimInput[] {
  return claims.filter(
    (c) =>
      c.verificationStatus === 'verified' &&
      c.externalUseAllowed === true &&
      c.sensitivity === 'normal',
  );
}

/**
 * Select up to MAX_CAREER_ITEMS eligible CareerItems and MAX_CLAIMS eligible Claims,
 * prioritizing items/claims cited by deterministic P1a fit scoring, in deterministic order.
 */
export function selectDeepEvalEvidence(
  careerItems: readonly FitCareerItemInput[],
  claims: readonly DeepEvalClaimInput[],
  breakdown: DiscoverFitBreakdown | null,
): SelectedDeepEvalEvidence {
  const eligibleItems = filterEligibleCareerItems(careerItems);
  const eligibleClaims = filterEligibleDeepEvalClaims(claims);
  const citedItemSet = new Set(breakdown?.evidenceRefs.careerItemIds ?? []);
  const citedClaimSet = new Set(breakdown?.evidenceRefs.claimIds ?? []);

  const sortedItems = [...eligibleItems].sort((a, b) => {
    const aCited = citedItemSet.has(a.id) ? 0 : 1;
    const bCited = citedItemSet.has(b.id) ? 0 : 1;
    if (aCited !== bCited) return aCited - bCited;
    return a.id - b.id;
  });
  const selectedItems = sortedItems.slice(0, MAX_CAREER_ITEMS);

  const sortedClaims = [...eligibleClaims].sort((a, b) => {
    const aCited = citedClaimSet.has(a.id) ? 0 : 1;
    const bCited = citedClaimSet.has(b.id) ? 0 : 1;
    if (aCited !== bCited) return aCited - bCited;
    return a.id - b.id;
  });
  const selectedClaims = sortedClaims.slice(0, MAX_CLAIMS);

  const canonical = {
    items: selectedItems
      .map((i) => ({
        id: i.id,
        kind: i.kind,
        status: i.status,
        evidenceLevel: i.evidenceLevel,
        role: i.role ?? null,
        employer: i.employer ?? null,
        text: clipText(i.text, MAX_ITEM_CHARS),
        skills: [...i.skills].sort(),
        metrics: [...i.metrics].sort(),
      }))
      .sort((a, b) => a.id - b.id),
    claims: selectedClaims
      .map((c) => ({
        id: c.id,
        type: c.type,
        role: c.role ?? null,
        employer: c.employer ?? null,
        canonicalText: clipText(c.canonicalText, MAX_CLAIM_CHARS),
        skills: [...c.skills].sort(),
      }))
      .sort((a, b) => a.id - b.id),
  };

  const evidenceDigest = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  const evidenceSupportText = [
    ...selectedItems.map((i) => `${i.role ?? ''} ${i.employer ?? ''} ${i.text} ${i.skills.join(' ')} ${i.metrics.join(' ')}`),
    ...selectedClaims.map((c) => `${c.role ?? ''} ${c.employer ?? ''} ${c.canonicalText} ${c.skills.join(' ')}`),
  ].join('\n');

  return {
    items: selectedItems,
    claims: selectedClaims,
    sentCareerItemIds: selectedItems.map((i) => i.id),
    sentClaimIds: selectedClaims.map((c) => c.id),
    evidenceDigest,
    evidenceSupportText,
  };
}

export function buildDeepEvalPrompt(input: {
  profile: FitProfileInput;
  listing: FitListingInput;
  deterministicScore: number | null;
  deterministicBand: string | null;
  breakdown: DiscoverFitBreakdown | null;
  evidence: SelectedDeepEvalEvidence;
  languageName: string;
}): { system: string; user: string; estimatedInputTokens: number } {
  const system = [
    'You perform a deep, evidence-grounded job fit evaluation for a single discovered job posting.',
    `Write all prose fields in ${input.languageName}.`,
    '',
    'Strict Rules:',
    '- Use ONLY the confirmed Career Master items and verified Claims provided below. Never invent experience, titles, employers, skills, or numbers.',
    '- Every entry in "strengths" MUST cite at least one valid numeric ID in "careerItemIds" or "claimIds" from the provided evidence.',
    '- Do not promote guesses or unconfirmed items to achievements. Put uncertainties or questions for the user into "unknownsQuestions".',
    '- Output STRICT JSON ONLY matching this exact schema (no extra keys):',
    '  {',
    `    "version": "${DEEP_EVAL_PROMPT_VERSION}",`,
    '    "overallAssessment": "string (10-600 chars)",',
    '    "confidence": "high" | "medium" | "low",',
    '    "strengths": [{ "statement": "string", "careerItemIds": [number], "claimIds": [number] }],',
    '    "gaps": ["string"],',
    '    "unknownsQuestions": ["string"],',
    '    "recommendedEmphasis": ["string"],',
    '    "warnings": ["string"],',
    '    "limitations": "string (5-300 chars)"',
    '  }',
    '',
    untrustedDirective('warnings'),
  ].join('\n');

  const prefsLine = [
    `Countries: ${input.profile.countries.join(', ') || 'any'}`,
    `Workplace: ${input.profile.workplace.join(', ') || 'any'}`,
    `Seniority: ${input.profile.seniority.join(', ') || 'any'}`,
    `Target titles: ${input.profile.includedTitles.slice(0, 10).join(', ') || 'none'}`,
  ].join(' | ');

  const p1aLine =
    input.deterministicScore != null && input.deterministicBand
      ? `P1a Deterministic Fit: ${input.deterministicScore}/100 (${input.deterministicBand})`
      : 'P1a Deterministic Fit: unavailable';

  const evidenceLines: string[] = [];
  for (const item of input.evidence.items) {
    const meta = [item.role, item.employer].filter(Boolean).join(' @ ');
    const skills = item.skills.length > 0 ? ` | skills: ${item.skills.slice(0, 8).join(', ')}` : '';
    const metrics = item.metrics.length > 0 ? ` | metrics: ${item.metrics.slice(0, 4).join(', ')}` : '';
    evidenceLines.push(`[CareerItem #${item.id}]${meta ? ` (${meta})` : ''}: ${clipText(item.text, MAX_ITEM_CHARS)}${skills}${metrics}`);
  }
  for (const claim of input.evidence.claims) {
    const meta = [claim.role, claim.employer].filter(Boolean).join(' @ ');
    evidenceLines.push(`[Claim #${claim.id}]${meta ? ` (${meta})` : ''}: ${clipText(claim.canonicalText, MAX_CLAIM_CHARS)}`);
  }

  let descCap = MAX_DESC_CHARS;
  let user = '';
  let estimatedInputTokens = 0;

  while (true) {
    const sanitizedDesc = sanitizeDeepEvalDescription(input.listing.descriptionText, descCap);
    const postingPayload = [
      `Title: ${input.listing.normalizedTitle || input.listing.title}`,
      `Location: ${input.listing.primaryLocation} (${input.listing.workplace})`,
      `Description: ${sanitizedDesc || '(no description)'}`,
    ].join('\n');

    user = [
      'PROFILE PREFERENCES:',
      prefsLine,
      '',
      p1aLine,
      '',
      'CONFIRMED CAREER EVIDENCE:',
      evidenceLines.length > 0 ? evidenceLines.join('\n') : '(no confirmed evidence available)',
      '',
      fence('JOB POSTING', postingPayload),
    ].join('\n');

    estimatedInputTokens = estimateTokens(`${system}\n${user}`);
    if (estimatedInputTokens <= DEEP_EVAL_INPUT_TOKENS || descCap <= 400) {
      break;
    }
    descCap = Math.max(400, Math.floor(descCap * 0.65));
  }

  return { system, user, estimatedInputTokens };
}

export type DeepEvalValidationResult =
  | { ok: true; data: DiscoverDeepEvalOutput }
  | {
      ok: false;
      code:
        | 'json_invalid'
        | 'schema_invalid'
        | 'missing_citation'
        | 'invalid_citation_id'
        | 'unbacked_number'
        | 'unbacked_year'
        | 'language_mismatch'
        | 'injection_leak';
    };

export function validateDeepEvalReply(
  rawText: string,
  ctx: {
    sentCareerItemIds: readonly number[];
    sentClaimIds: readonly number[];
    evidenceSupportText: string;
    listingSupportText: string;
    language?: 'en' | 'he';
  },
): DeepEvalValidationResult {
  const reply = readJsonReply(rawText);
  if (!reply.ok) {
    return { ok: false, code: 'json_invalid' };
  }

  const parsed = DiscoverDeepEvalOutputSchema.safeParse(reply.value);
  if (!parsed.success) {
    return { ok: false, code: 'schema_invalid' };
  }

  const allowedItems = new Set(ctx.sentCareerItemIds);
  const allowedClaims = new Set(ctx.sentClaimIds);

  for (const s of parsed.data.strengths) {
    if (s.careerItemIds.length === 0 && s.claimIds.length === 0) {
      return { ok: false, code: 'missing_citation' };
    }
    for (const id of s.careerItemIds) {
      if (!allowedItems.has(id)) return { ok: false, code: 'invalid_citation_id' };
    }
    for (const id of s.claimIds) {
      if (!allowedClaims.has(id)) return { ok: false, code: 'invalid_citation_id' };
    }
  }

  const allProse = [
    parsed.data.overallAssessment,
    ...parsed.data.strengths.map((s) => s.statement),
    ...parsed.data.gaps,
    ...parsed.data.unknownsQuestions,
    ...parsed.data.recommendedEmphasis,
    parsed.data.limitations,
  ];
  if (allProse.some((line) => line.includes(FORGED_MARKER_PLACEHOLDER) || /===.*UNTRUSTED/i.test(line))) {
    return { ok: false, code: 'injection_leak' };
  }

  if (ctx.language === 'he' && !proseInLanguage(allProse, 'he')) {
    return { ok: false, code: 'language_mismatch' };
  }

  const strengthText = parsed.data.strengths.map((s) => s.statement).join('\n');
  if (strengthText.length > 0) {
    const combinedSupport = `${ctx.evidenceSupportText}\n${ctx.listingSupportText}`;
    if (unbackedIn(strengthText, combinedSupport).length > 0) {
      return { ok: false, code: 'unbacked_number' };
    }
    const years = strengthText.match(/\b(19|20)\d{2}\b/g) ?? [];
    for (const y of years) {
      if (!combinedSupport.includes(y)) {
        return { ok: false, code: 'unbacked_year' };
      }
    }
  }

  return { ok: true, data: parsed.data };
}

export function computeDeepEvalFingerprint(input: {
  promptVersion?: string;
  fitVersion?: string;
  privacyVersion?: string;
  fitFingerprint: string | null;
  listingContentHash: string;
  listingStructured: {
    normalizedTitle: string;
    primaryLocation: string;
    workplace: string;
    seniority: string | null;
  };
  profile: FitProfileInput;
  evidenceDigest: string;
  provider: string;
  model: string;
  privacyDigest: string;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        promptVersion: input.promptVersion ?? DEEP_EVAL_PROMPT_VERSION,
        fitVersion: input.fitVersion ?? DISCOVER_FIT_VERSION,
        privacyVersion: input.privacyVersion ?? DEEP_EVAL_PRIVACY_VERSION,
        fitFingerprint: input.fitFingerprint,
        listingContentHash: input.listingContentHash,
        listingStructured: input.listingStructured,
        profilePrefs: {
          countries: [...input.profile.countries].sort(),
          workplace: [...input.profile.workplace].sort(),
          seniority: [...input.profile.seniority].sort(),
          includedTitles: [...input.profile.includedTitles].sort(),
        },
        evidenceDigest: input.evidenceDigest,
        provider: input.provider,
        model: input.model,
        privacyDigest: input.privacyDigest,
      }),
    )
    .digest('hex');
}
