import {
  GatewayDeletionResponseSchema,
  GatewayDeletionStatusResponseSchema,
  GatewayEventsResponseSchema,
  type GatewayEventsRequest,
} from './gateway-contract';
import type {
  DeletionRequest,
  DeletionRequestResult,
  DeletionStatusRequest,
  DeletionStatusResult,
  SendBatchResult,
  TelemetryTransport,
} from './outbox';
import type { TelemetryEvent } from './registry';

export interface GatewayHttpTransportOptions {
  baseUrl: string;
  /** Operator-only pilot token (`X-Renaski-Pilot-Token`), never embedded in Desktop builds. */
  pilotOperatorToken?: string;
  /** Optional non-secret client filter header (`X-Renaski-Client-Token`). */
  clientToken?: string;
  fetchImpl?: typeof fetch;
  /** Optional resolver providing `sha256(deletionToken)` for the batch's `telemetry_install_id`. */
  getDeletionTokenHash?: (telemetryInstallId: string) => Promise<string | null>;
}

/**
 * Phase 2B HTTPS Gateway transport.
 *
 * Talks exclusively to the owner-controlled Cloudflare Gateway (never directly
 * to Mixpanel, and never embeds Mixpanel secrets).
 */
export class GatewayHttpTransport implements TelemetryTransport {
  readonly mode = 'gateway' as const;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: GatewayHttpTransportOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchFn = options.fetchImpl ?? globalThis.fetch;
  }

  private commonHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (this.options.pilotOperatorToken) {
      headers['x-renaski-pilot-token'] = this.options.pilotOperatorToken;
    }
    if (this.options.clientToken) {
      headers['x-renaski-client-token'] = this.options.clientToken;
    }
    return headers;
  }

  async sendBatch(events: TelemetryEvent[], signal: AbortSignal): Promise<SendBatchResult> {
    if (signal.aborted) {
      return { acceptedIds: [], rejectedIds: [], retryable: true, errorCode: 'aborted' };
    }
    if (events.length === 0) {
      return { acceptedIds: [], rejectedIds: [], retryable: false };
    }

    const firstInstallId = events[0]?.envelope.telemetry_install_id;
    const deletionTokenHash =
      firstInstallId && this.options.getDeletionTokenHash
        ? await this.options.getDeletionTokenHash(firstInstallId)
        : null;

    const body: GatewayEventsRequest = deletionTokenHash
      ? { events, deletionTokenHash }
      : { events };

    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}/v1/events`, {
        method: 'POST',
        headers: this.commonHeaders(),
        body: JSON.stringify(body),
        signal,
      });
    } catch {
      return {
        acceptedIds: [],
        rejectedIds: [],
        retryable: true,
        errorCode: signal.aborted ? 'aborted' : 'network_error',
      };
    }

    const parsed = GatewayEventsResponseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      return {
        acceptedIds: [],
        rejectedIds: [],
        retryable: res.status >= 500 || res.status === 429,
        errorCode: `http_${res.status}`,
      };
    }
    return parsed.data;
  }

  async requestDeletion(req: DeletionRequest, signal: AbortSignal): Promise<DeletionRequestResult> {
    if (signal.aborted) {
      return { acknowledged: false, status: 'failed', errorCode: 'aborted' };
    }

    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}/v1/delete`, {
        method: 'POST',
        headers: this.commonHeaders(),
        body: JSON.stringify(req),
        signal,
      });
    } catch {
      return {
        acknowledged: false,
        status: 'failed',
        errorCode: signal.aborted ? 'aborted' : 'network_error',
      };
    }

    const parsed = GatewayDeletionResponseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success || !parsed.data.accepted || parsed.data.status !== 'pending') {
      return {
        acknowledged: false,
        status: 'failed',
        errorCode: parsed.success ? parsed.data.errorCode : `http_${res.status}`,
      };
    }

    return {
      acknowledged: true,
      status: 'pending',
      trackingId: parsed.data.trackingId,
    };
  }

  async checkDeletionStatus(req: DeletionStatusRequest, signal: AbortSignal): Promise<DeletionStatusResult> {
    if (signal.aborted) {
      return { status: 'pending', errorCode: 'aborted' };
    }

    const headers = this.commonHeaders();
    headers['x-renaski-deletion-token'] = req.deletionToken;

    let res: Response;
    try {
      res = await this.fetchFn(
        `${this.baseUrl}/v1/delete/${encodeURIComponent(req.trackingId)}?telemetryInstallId=${encodeURIComponent(req.telemetryInstallId)}`,
        {
          method: 'GET',
          headers,
          signal,
        },
      );
    } catch {
      return {
        status: 'pending',
        errorCode: signal.aborted ? 'aborted' : 'network_error',
      };
    }

    const parsed = GatewayDeletionStatusResponseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      return { status: 'pending', errorCode: `http_${res.status}` };
    }

    return {
      status: parsed.data.status,
      mixpanelStatus: parsed.data.mixpanelStatus,
      errorCode: parsed.data.errorCode,
    };
  }
}
