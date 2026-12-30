import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * Purpose-separated, default-off telemetry consent model (ADR 1075).
 *
 * - Every purpose defaults to disabled (`enabled: false`) with NO tracking ID.
 * - `telemetryInstallId` is generated per purpose only when that purpose is granted.
 * - `deletionTokenHash` (SHA-256 of a separate 256-bit deletion capability token)
 *   authorizes future deletion requests even after consent revocation. A public
 *   installation UUID alone never authorizes deletion.
 * - All unfulfilled `pending_deletion` capabilities are preserved in `pendingDeletions`
 *   without lossy truncation until confirmed deleted.
 */

export const TELEMETRY_PURPOSES = [
  'product_analytics',
  'quality_feedback',
  'market_research',
] as const;

export type TelemetryPurpose = (typeof TELEMETRY_PURPOSES)[number];

const CONSENT_POLICY_VERSION = 1;

const DeletionCapabilityStatusSchema = z.enum([
  'active',
  'pending_deletion',
  'deleted',
]);

const DeletionCapabilitySchema = z.object({
  purpose: z.enum(TELEMETRY_PURPOSES),
  telemetryInstallId: z.string().uuid(),
  deletionTokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  deletionRequestId: z.string().uuid().nullable(),
  trackingId: z.string().min(1).nullable().default(null),
  createdAt: z.string().datetime(),
  status: DeletionCapabilityStatusSchema,
}).strict();

export type DeletionCapability = z.infer<typeof DeletionCapabilitySchema>;

const PurposeConsentSchema = z.object({
  enabled: z.boolean(),
  policyVersion: z.number().int().min(1),
  grantedAt: z.string().datetime().nullable(),
  revokedAt: z.string().datetime().nullable(),
  telemetryInstallId: z.string().uuid().nullable(),
  grantedUnderLiveTransport: z.boolean().optional(),
}).strict();

export type PurposeConsent = z.infer<typeof PurposeConsentSchema>;

const TelemetryConsentStateSchema = z.object({
  version: z.literal(1),
  promptDismissedAt: z.string().datetime().nullable().default(null),
  purposes: z.object({
    product_analytics: PurposeConsentSchema,
    quality_feedback: PurposeConsentSchema,
    market_research: PurposeConsentSchema,
  }).strict(),
  deletionCapabilities: z.object({
    product_analytics: DeletionCapabilitySchema.nullable(),
    quality_feedback: DeletionCapabilitySchema.nullable(),
    market_research: DeletionCapabilitySchema.nullable(),
  }).strict(),
  pendingDeletions: z.array(DeletionCapabilitySchema).default([]),
}).strict();

export type TelemetryConsentState = z.infer<typeof TelemetryConsentStateSchema>;

function emptyPurposeConsent(): PurposeConsent {
  return {
    enabled: false,
    policyVersion: CONSENT_POLICY_VERSION,
    grantedAt: null,
    revokedAt: null,
    telemetryInstallId: null,
  };
}

/** Default state for both fresh and existing installations: all OFF, no IDs. */
export function defaultTelemetryConsent(): TelemetryConsentState {
  return {
    version: 1,
    promptDismissedAt: null,
    purposes: {
      product_analytics: emptyPurposeConsent(),
      quality_feedback: emptyPurposeConsent(),
      market_research: emptyPurposeConsent(),
    },
    deletionCapabilities: {
      product_analytics: null,
      quality_feedback: null,
      market_research: null,
    },
    pendingDeletions: [],
  };
}

/** Parses stored JSON safely, falling back to all-OFF on null or invalid shapes. */
export function parseTelemetryConsent(raw: unknown): TelemetryConsentState {
  if (raw == null) return defaultTelemetryConsent();
  const parsed = TelemetryConsentStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : defaultTelemetryConsent();
}

/** True only when the purpose is explicitly enabled under the current policy version with an ID. */
export function isPurposeEnabled(
  state: TelemetryConsentState,
  purpose: TelemetryPurpose,
): boolean {
  const entry = state.purposes[purpose];
  return (
    entry.enabled === true &&
    entry.policyVersion === CONSENT_POLICY_VERSION &&
    typeof entry.telemetryInstallId === 'string' &&
    entry.telemetryInstallId.length > 0
  );
}

function hashDeletionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function defaultGenerateDeletionToken(): string {
  return randomBytes(32).toString('base64url');
}

export interface GrantConsentResult {
  state: TelemetryConsentState;
  telemetryInstallId: string;
  /** High-entropy capability token; store in secret store, never in plain DB settings. */
  deletionToken: string;
}

/**
 * Grants consent for one purpose only, creating a fresh purpose-scoped
 * pseudonymous `telemetryInstallId` and an independent 256-bit `deletionToken`.
 * Preserves ALL unfulfilled `pending_deletion` capabilities in `pendingDeletions`.
 */
export function grantPurposeConsent(
  state: TelemetryConsentState,
  purpose: TelemetryPurpose,
  now: Date = new Date(),
  generateId: () => string = randomUUID,
  generateToken: () => string = defaultGenerateDeletionToken,
  options?: { liveTransport?: boolean },
): GrantConsentResult {
  const iso = now.toISOString();
  const telemetryInstallId = generateId();
  const deletionToken = generateToken();
  const deletionTokenHash = hashDeletionToken(deletionToken);

  const priorCap = state.deletionCapabilities[purpose];
  const preservedPending =
    priorCap &&
    priorCap.status === 'pending_deletion' &&
    !state.pendingDeletions.some((p) => p.telemetryInstallId === priorCap.telemetryInstallId)
      ? [...state.pendingDeletions, priorCap]
      : state.pendingDeletions;

  const next: TelemetryConsentState = {
    version: 1,
    promptDismissedAt: state.promptDismissedAt ?? iso,
    purposes: {
      ...state.purposes,
      [purpose]: {
        enabled: true,
        policyVersion: CONSENT_POLICY_VERSION,
        grantedAt: iso,
        revokedAt: null,
        telemetryInstallId,
        grantedUnderLiveTransport: options?.liveTransport === true,
      },
    },
    deletionCapabilities: {
      ...state.deletionCapabilities,
      [purpose]: {
        purpose,
        telemetryInstallId,
        deletionTokenHash,
        deletionRequestId: null,
        trackingId: null,
        createdAt: iso,
        status: 'active',
      },
    },
    pendingDeletions: preservedPending,
  };

  return { state: next, telemetryInstallId, deletionToken };
}

/**
 * Immediately revokes consent for one purpose, clearing its active tracking ID
 * while preserving the separate deletion capability (with an idempotent request ID)
 * so previously shared data can still be deleted after revocation.
 */
export function revokePurposeConsent(
  state: TelemetryConsentState,
  purpose: TelemetryPurpose,
  now: Date = new Date(),
  generateRequestId: () => string = randomUUID,
): TelemetryConsentState {
  const iso = now.toISOString();
  const existingCap = state.deletionCapabilities[purpose];
  const nextCap: DeletionCapability | null = existingCap
    ? {
        ...existingCap,
        status: existingCap.status === 'deleted' ? 'deleted' : 'pending_deletion',
        deletionRequestId: existingCap.deletionRequestId ?? generateRequestId(),
      }
    : null;

  return {
    version: 1,
    promptDismissedAt: state.promptDismissedAt ?? iso,
    purposes: {
      ...state.purposes,
      [purpose]: {
        enabled: false,
        policyVersion: CONSENT_POLICY_VERSION,
        grantedAt: state.purposes[purpose].grantedAt,
        revokedAt: iso,
        telemetryInstallId: null,
      },
    },
    deletionCapabilities: {
      ...state.deletionCapabilities,
      [purpose]: nextCap,
    },
    pendingDeletions: state.pendingDeletions,
  };
}

/** Verifies a deletion capability token in constant time; public UUID alone fails. */
export function verifyDeletionToken(
  capability: DeletionCapability | null | undefined,
  candidateToken: string,
): boolean {
  if (!capability || !candidateToken) return false;
  const actualHash = Buffer.from(capability.deletionTokenHash, 'hex');
  const candidateHash = Buffer.from(hashDeletionToken(candidateToken), 'hex');
  if (actualHash.length !== candidateHash.length) return false;
  return timingSafeEqual(actualHash, candidateHash);
}

/** Finds a deletion capability for `purpose` (active/current or preserved `pendingDeletions`). */
export function findDeletionCapability(
  state: TelemetryConsentState,
  purpose: TelemetryPurpose,
  candidateToken?: string,
): DeletionCapability | null {
  const current = state.deletionCapabilities[purpose];
  if (current && current.status !== 'deleted') {
    if (!candidateToken || verifyDeletionToken(current, candidateToken)) {
      return current;
    }
  }
  for (const cap of state.pendingDeletions) {
    if (cap.purpose === purpose && cap.status !== 'deleted') {
      if (!candidateToken || verifyDeletionToken(cap, candidateToken)) {
        return cap;
      }
    }
  }
  return current ?? state.pendingDeletions.find((p) => p.purpose === purpose) ?? null;
}

/** Records a queued external deletion job tracking ID without marking deletion complete. */
export function recordDeletionTrackingId(
  state: TelemetryConsentState,
  purpose: TelemetryPurpose,
  trackingId: string,
  deletionRequestId?: string,
): TelemetryConsentState {
  const current = state.deletionCapabilities[purpose];
  const nextCurrent =
    current && (!deletionRequestId || current.deletionRequestId === deletionRequestId)
      ? { ...current, trackingId, status: 'pending_deletion' as const }
      : current;

  const nextPending = state.pendingDeletions.map((p) => {
    if (p.purpose !== purpose) return p;
    if (deletionRequestId && p.deletionRequestId !== deletionRequestId) return p;
    return { ...p, trackingId, status: 'pending_deletion' as const };
  });

  return {
    version: 1,
    promptDismissedAt: state.promptDismissedAt,
    purposes: state.purposes,
    deletionCapabilities: {
      ...state.deletionCapabilities,
      [purpose]: nextCurrent,
    },
    pendingDeletions: nextPending,
  };
}

/** Marks a pending deletion capability as confirmed and clears its tracking metadata. */
export function markDeletionConfirmed(
  state: TelemetryConsentState,
  purpose: TelemetryPurpose,
  deletionRequestId?: string,
): TelemetryConsentState {
  const current = state.deletionCapabilities[purpose];
  const clearCurrent =
    current && (!deletionRequestId || current.deletionRequestId === deletionRequestId)
      ? null
      : current;

  const nextPending = state.pendingDeletions.filter((p) => {
    if (p.purpose !== purpose) return true;
    if (deletionRequestId) return p.deletionRequestId !== deletionRequestId;
    return false;
  });

  return {
    version: 1,
    promptDismissedAt: state.promptDismissedAt,
    purposes: state.purposes,
    deletionCapabilities: {
      ...state.deletionCapabilities,
      [purpose]: clearCurrent,
    },
    pendingDeletions: nextPending,
  };
}

/** Records a user's one-time "Continue without sharing" choice without creating any tracking IDs. */
export function declineTelemetryPrompt(
  state: TelemetryConsentState,
  now: Date = new Date(),
): TelemetryConsentState {
  return {
    ...state,
    promptDismissedAt: state.promptDismissedAt ?? now.toISOString(),
  };
}

/** True only when the user has not yet answered, granted, or revoked the one-time consent prompt. */
/**
 * Returns true only if the purpose is enabled AND was granted under live external transport
 * (prevents a preview-mode SyntheticTransport grant from silently authorizing live uploads).
 */
export function hasLiveTransportConsent(
  state: TelemetryConsentState,
  purpose: TelemetryPurpose,
): boolean {
  const entry = state.purposes[purpose];
  return entry.enabled && entry.grantedUnderLiveTransport === true;
}

export function shouldShowTelemetryPrompt(
  state: TelemetryConsentState,
  options?: { externalDeliveryActive?: boolean },
): boolean {
  if (options?.externalDeliveryActive === false) return false;
  if (state.promptDismissedAt !== null) return false;
  const pa = state.purposes.product_analytics;
  if (pa.enabled || pa.grantedAt !== null || pa.revokedAt !== null) return false;
  return true;
}
