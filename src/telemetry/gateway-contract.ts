import { z } from 'zod';
import { TELEMETRY_PURPOSES } from './consent';

/**
 * Shared Phase 2B Telemetry Gateway contract (ADR 1075).
 *
 * Security & privacy invariants:
 * - No Mixpanel credentials ever ship in the Desktop app.
 * - Optional `X-Renaski-Client-Token` is only a low-friction scanner filter,
 *   never the sole security boundary; real abuse control relies on strict
 *   server-side schema validation, per-install & global rate limits, and the
 *   operational Kill Switch.
 * - `POST /v1/delete` only queues a Mixpanel EU GDPR deletion job (`status: 'pending'`).
 *   Only `GET /v1/delete/:trackingId` returning `mixpanelStatus: 'SUCCESS'`
 *   (`status: 'completed'`) constitutes completion evidence.
 */

const GATEWAY_MAX_BATCH_SIZE = 50;
export const GATEWAY_MAX_BODY_BYTES = 131_072; // 128 KiB

export const MIXPANEL_EU_INGEST_URL = 'https://api-eu.mixpanel.com/track?ip=0';
export const MIXPANEL_EU_DELETION_BASE_URL = 'https://eu.mixpanel.com/api/app/data-deletions/v3.0';

export const GatewayEventsRequestSchema = z.object({
  events: z.array(z.unknown()).min(1).max(GATEWAY_MAX_BATCH_SIZE),
  deletionTokenHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).strict();

export type GatewayEventsRequest = z.infer<typeof GatewayEventsRequestSchema>;

export const GatewayEventsResponseSchema = z.object({
  acceptedIds: z.array(z.string()),
  rejectedIds: z.array(z.string()),
  retryable: z.boolean(),
  errorCode: z.string().optional(),
  killSwitchActive: z.boolean().optional(),
}).strict();

export type GatewayEventsResponse = z.infer<typeof GatewayEventsResponseSchema>;

export const GatewayDeletionRequestSchema = z.object({
  purpose: z.enum(TELEMETRY_PURPOSES),
  telemetryInstallId: z.string().uuid(),
  deletionToken: z.string().min(32).max(256),
  deletionRequestId: z.string().uuid(),
}).strict();

export type GatewayDeletionRequest = z.infer<typeof GatewayDeletionRequestSchema>;

export const GatewayDeletionResponseSchema = z.object({
  accepted: z.boolean(),
  status: z.enum(['pending', 'rejected']),
  trackingId: z.string().min(1).optional(),
  deletionRequestId: z.string().uuid(),
  errorCode: z.string().optional(),
}).strict();

export type GatewayDeletionResponse = z.infer<typeof GatewayDeletionResponseSchema>;

const MixpanelDeletionJobStatusSchema = z.enum([
  'PENDING',
  'STAGING',
  'STARTED',
  'SUCCESS',
  'FAILURE',
]);

export type MixpanelDeletionJobStatus = z.infer<typeof MixpanelDeletionJobStatusSchema>;

export const GatewayDeletionStatusResponseSchema = z.object({
  status: z.enum(['pending', 'completed', 'failed']),
  mixpanelStatus: MixpanelDeletionJobStatusSchema.optional(),
  trackingId: z.string().min(1),
  errorCode: z.string().optional(),
}).strict();

export type GatewayDeletionStatusResponse = z.infer<typeof GatewayDeletionStatusResponseSchema>;

export const MixpanelEuDeletionCreateResponseSchema = z.object({
  status: z.string(),
  results: z.union([
    z.object({ task_id: z.string().min(1) }),
    z.array(z.object({ tracking_id: z.string().min(1) })).length(1)
      .transform((results) => ({ task_id: results[0]!.tracking_id })),
  ]),
});

export const MixpanelEuDeletionStatusResponseSchema = z.object({
  status: z.string(),
  results: z.object({
    tracking_id: z.string().min(1).optional(),
    status: MixpanelDeletionJobStatusSchema,
  }),
});

/** WebCrypto SHA-256 hex helper compatible with both Cloudflare Workers and Node 22. */
export async function sha256HexWeb(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
