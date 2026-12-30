import {
  GATEWAY_MAX_BODY_BYTES,
  GatewayDeletionRequestSchema,
  GatewayEventsRequestSchema,
  MIXPANEL_EU_DELETION_BASE_URL,
  MIXPANEL_EU_INGEST_URL,
  MixpanelEuDeletionCreateResponseSchema,
  MixpanelEuDeletionStatusResponseSchema,
  sha256HexWeb,
  type GatewayDeletionResponse,
  type GatewayDeletionStatusResponse,
  type GatewayEventsResponse,
} from './gateway-contract';
import { validateTelemetryEventPayload, type TelemetryEvent } from './registry';

/**
 * Phase 2B Cloudflare Worker Telemetry Gateway (ADR 1075).
 *
 * - Holds Mixpanel EU credentials exclusively in Worker Secrets.
 * - Rejects unapproved events, unknown properties, and sensitive patterns.
 * - Enforces per-install rate limits, global daily cap, and operational Kill Switch.
 * - Requires capability-token proof for Mixpanel EU GDPR deletion and status polling.
 */

export interface GatewayEnv {
  MIXPANEL_PROJECT_TOKEN: string;
  MIXPANEL_GDPR_OAUTH_TOKEN: string;
  /** 'pilot' (default, requires PILOT_OPERATOR_TOKEN) or 'public' (desktop release, no shared secret). */
  GATEWAY_MODE?: 'pilot' | 'public';
  /** Operator-only pilot gate (`X-Renaski-Pilot-Token`), never embedded in the Desktop app. */
  PILOT_OPERATOR_TOKEN?: string;
  /** Optional non-secret noise filter header (`X-Renaski-Client-Token`). */
  GATEWAY_CLIENT_TOKEN?: string;
  KILL_SWITCH?: string;
  DAILY_GLOBAL_EVENT_CAP?: string;
  DAILY_GLOBAL_REQUEST_CAP?: string;
  DAILY_GLOBAL_KV_WRITE_CAP?: string;
  PER_INSTALL_DAILY_CAP?: string;
  PER_INSTALL_HOURLY_CAP?: string;
  MIXPANEL_EU_INGEST_URL?: string;
  MIXPANEL_EU_DELETION_BASE_URL?: string;
}

export interface KvNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

const DELETION_HASH_TTL_SECONDS = 765 * 86_400;
const DELETION_TRACK_TTL_SECONDS = 765 * 86_400;
const DELETION_COMPLETED_GRACE_TTL_SECONDS = 7 * 86_400;

export interface GatewayStateStore {
  incrementCounter(key: string, ttlSeconds: number, delta?: number): Promise<number>;
  getDeletionTokenHash(installId: string): Promise<string | null>;
  setDeletionTokenHash(installId: string, hash: string, ttlSeconds?: number): Promise<void>;
  getTrackingInstallBinding(trackingId: string): Promise<string | null>;
  setTrackingInstallBinding(trackingId: string, installId: string, ttlSeconds?: number): Promise<void>;
}

export class MemoryGatewayStateStore implements GatewayStateStore {
  private readonly counters = new Map<string, number>();
  private readonly tokenHashes = new Map<string, string>();
  private readonly trackingBindings = new Map<string, string>();

  async incrementCounter(key: string, _ttlSeconds: number, delta: number = 1): Promise<number> {
    const next = (this.counters.get(key) ?? 0) + delta;
    this.counters.set(key, next);
    return next;
  }

  async getDeletionTokenHash(installId: string): Promise<string | null> {
    return this.tokenHashes.get(installId) ?? null;
  }

  async setDeletionTokenHash(installId: string, hash: string): Promise<void> {
    this.tokenHashes.set(installId, hash);
  }

  async getTrackingInstallBinding(trackingId: string): Promise<string | null> {
    return this.trackingBindings.get(trackingId) ?? null;
  }

  async setTrackingInstallBinding(trackingId: string, installId: string): Promise<void> {
    this.trackingBindings.set(trackingId, installId);
  }
}

export interface DurableObjectStubLike {
  fetch(input: string | URL, init?: RequestInit): Promise<Response>;
}

/**
 * Atomic Durable Object state adapter for production & pilot rate limiting.
 * Routes all counter increments and capability bindings through a single-threaded
 * Durable Object backed by transactional SQLite storage (no lost updates).
 */
export class DurableObjectGatewayStateStore implements GatewayStateStore {
  constructor(private readonly stub: DurableObjectStubLike) {}

  async incrementCounter(key: string, ttlSeconds: number, delta: number = 1): Promise<number> {
    const res = await this.stub.fetch('https://do.internal/increment', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, ttlSeconds, delta }),
    });
    if (!res.ok) throw new Error(`DO increment failed: ${res.status}`);
    const data = (await res.json()) as { value: number };
    return data.value;
  }

  async getDeletionTokenHash(installId: string): Promise<string | null> {
    const res = await this.stub.fetch(`https://do.internal/binding?key=${encodeURIComponent(`delhash:${installId}`)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { value: string | null };
    return data.value;
  }

  async setDeletionTokenHash(
    installId: string,
    hash: string,
    ttlSeconds: number = DELETION_HASH_TTL_SECONDS,
  ): Promise<void> {
    const res = await this.stub.fetch('https://do.internal/binding', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: `delhash:${installId}`, value: hash, ttlSeconds }),
    });
    if (!res.ok) throw new Error(`DO setDeletionTokenHash failed: ${res.status}`);
  }

  async getTrackingInstallBinding(trackingId: string): Promise<string | null> {
    const res = await this.stub.fetch(`https://do.internal/binding?key=${encodeURIComponent(`deltrack:${trackingId}`)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { value: string | null };
    return data.value;
  }

  async setTrackingInstallBinding(
    trackingId: string,
    installId: string,
    ttlSeconds: number = DELETION_TRACK_TTL_SECONDS,
  ): Promise<void> {
    const res = await this.stub.fetch('https://do.internal/binding', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: `deltrack:${trackingId}`, value: installId, ttlSeconds }),
    });
    if (!res.ok) throw new Error(`DO setTrackingInstallBinding failed: ${res.status}`);
  }
}

/**
 * Cloudflare KV state adapter for low-volume fallback when Durable Objects are not bound.
 *
 * LIMITATION: KV is eventually consistent and `get` + `put` in `incrementCounter`
 * is non-atomic under concurrent requests (can under-count). Before opening a
 * public Gateway, replace KV rate counters with a Cloudflare Rate Limiting
 * binding and/or Durable Objects for atomic per-install and global counters.
 */
export class CloudflareKvGatewayStateStore implements GatewayStateStore {
  constructor(private readonly kv: KvNamespaceLike) {}

  async incrementCounter(key: string, ttlSeconds: number, delta: number = 1): Promise<number> {
    const currentRaw = await this.kv.get(key);
    const current = currentRaw ? Number.parseInt(currentRaw, 10) || 0 : 0;
    const next = current + delta;
    await this.kv.put(key, String(next), { expirationTtl: ttlSeconds });
    return next;
  }

  async getDeletionTokenHash(installId: string): Promise<string | null> {
    return this.kv.get(`delhash:${installId}`);
  }

  async setDeletionTokenHash(
    installId: string,
    hash: string,
    ttlSeconds: number = DELETION_HASH_TTL_SECONDS,
  ): Promise<void> {
    // Retain capability binding across the full Mixpanel event retention window + deletion SLA buffer.
    await this.kv.put(`delhash:${installId}`, hash, { expirationTtl: ttlSeconds });
  }

  async getTrackingInstallBinding(trackingId: string): Promise<string | null> {
    return this.kv.get(`deltrack:${trackingId}`);
  }

  async setTrackingInstallBinding(
    trackingId: string,
    installId: string,
    ttlSeconds: number = DELETION_TRACK_TTL_SECONDS,
  ): Promise<void> {
    await this.kv.put(`deltrack:${trackingId}`, installId, { expirationTtl: ttlSeconds });
  }
}

export interface GatewayDeps {
  store: GatewayStateStore;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isKillSwitchActive(env: GatewayEnv): boolean {
  return env.KILL_SWITCH === '1' || env.KILL_SWITCH === 'true';
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function toMixpanelTrackEvent(ev: TelemetryEvent, projectToken: string) {
  const { event_name, envelope, properties } = ev;
  const epochSeconds = Math.floor(Date.parse(`${envelope.occurred_day}T00:00:00Z`) / 1000);
  const envExtras: Record<string, unknown> = {};
  if ('app_version' in envelope) envExtras.app_version = envelope.app_version;
  if ('os' in envelope) envExtras.os = envelope.os;
  if ('arch' in envelope) envExtras.arch = envelope.arch;
  if ('locale' in envelope) envExtras.locale = envelope.locale;
  if ('has_ai_configured' in envelope) envExtras.has_ai_configured = envelope.has_ai_configured;
  if ('install_cohort' in envelope) envExtras.install_cohort = envelope.install_cohort;

  return {
    event: event_name,
    properties: {
      token: projectToken,
      distinct_id: envelope.telemetry_install_id,
      $insert_id: envelope.event_id,
      time: epochSeconds,
      schema_version: envelope.schema_version,
      purpose: envelope.purpose,
      ...envExtras,
      ...properties,
    },
  };
}

export function createTelemetryGatewayHandler(env: GatewayEnv, deps: GatewayDeps) {
  const fetchFn = deps.fetchImpl ?? globalThis.fetch;
  const getNow = deps.now ?? (() => new Date());
  const ingestUrl = env.MIXPANEL_EU_INGEST_URL ?? MIXPANEL_EU_INGEST_URL;
  const deletionBaseUrl = env.MIXPANEL_EU_DELETION_BASE_URL ?? MIXPANEL_EU_DELETION_BASE_URL;

  const dailyGlobalCap = parsePositiveInt(env.DAILY_GLOBAL_EVENT_CAP, 50_000);
  const dailyGlobalRequestCap = parsePositiveInt(env.DAILY_GLOBAL_REQUEST_CAP, 100_000);
  const dailyGlobalKvWriteCap = parsePositiveInt(env.DAILY_GLOBAL_KV_WRITE_CAP, 100_000);
  const perInstallDailyCap = parsePositiveInt(env.PER_INSTALL_DAILY_CAP, 300);
  const perInstallHourlyCap = parsePositiveInt(env.PER_INSTALL_HOURLY_CAP, 60);

  return async function handleRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (method === 'GET' && url.pathname === '/v1/health') {
      return jsonResponse({
        ok: true,
        killSwitchActive: isKillSwitchActive(env),
        version: 1,
      }, 200);
    }

    if (env.GATEWAY_MODE !== 'public') {
      if (!env.PILOT_OPERATOR_TOKEN?.trim()) {
        return jsonResponse({ errorCode: 'pilot_not_configured' }, 503);
      }
      const presentedPilot = request.headers.get('x-renaski-pilot-token') ?? '';
      if (!constantTimeStringEqual(presentedPilot, env.PILOT_OPERATOR_TOKEN)) {
        return jsonResponse({ errorCode: 'unauthorized_pilot_operator' }, 401);
      }
    }

    if (env.GATEWAY_CLIENT_TOKEN) {
      const presented = request.headers.get('x-renaski-client-token') ?? '';
      if (!constantTimeStringEqual(presented, env.GATEWAY_CLIENT_TOKEN)) {
        return jsonResponse({ errorCode: 'unauthorized_client' }, 401);
      }
    }

    const requestDayKey = getNow().toISOString().slice(0, 10);
    const requestCount = await deps.store.incrementCounter(`req:${requestDayKey}`, 90_000, 1);
    if (requestCount > dailyGlobalRequestCap) {
      return jsonResponse({
        acceptedIds: [],
        rejectedIds: [],
        retryable: true,
        errorCode: 'global_request_cap_exceeded',
      }, 429);
    }

    if (method === 'POST' && url.pathname === '/v1/events') {
      if (isKillSwitchActive(env)) {
        const res: GatewayEventsResponse = {
          acceptedIds: [],
          rejectedIds: [],
          retryable: false,
          errorCode: 'kill_switch_active',
          killSwitchActive: true,
        };
        return jsonResponse(res, 503);
      }

      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).byteLength > GATEWAY_MAX_BODY_BYTES) {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds: [],
          retryable: false,
          errorCode: 'payload_too_large',
        } satisfies GatewayEventsResponse, 413);
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds: [],
          retryable: false,
          errorCode: 'invalid_json',
        } satisfies GatewayEventsResponse, 400);
      }

      const reqParse = GatewayEventsRequestSchema.safeParse(parsedJson);
      if (!reqParse.success) {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds: [],
          retryable: false,
          errorCode: 'invalid_request_shape',
        } satisfies GatewayEventsResponse, 400);
      }

      const validEvents: TelemetryEvent[] = [];
      const rejectedIds: string[] = [];

      for (const rawEv of reqParse.data.events) {
        const validated = validateTelemetryEventPayload(rawEv);
        if (validated.ok) {
          validEvents.push(validated.event);
        } else if (
          rawEv &&
          typeof rawEv === 'object' &&
          'envelope' in rawEv &&
          rawEv.envelope &&
          typeof rawEv.envelope === 'object' &&
          'event_id' in rawEv.envelope &&
          typeof rawEv.envelope.event_id === 'string'
        ) {
          rejectedIds.push(rawEv.envelope.event_id);
        }
      }

      if (validEvents.length === 0) {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds,
          retryable: false,
          errorCode: 'no_valid_events',
        } satisfies GatewayEventsResponse, 400);
      }

      // Bind deletion capability hash to install ID(s) if provided.
      if (reqParse.data.deletionTokenHash) {
        const uniqueInstallIds = new Set(validEvents.map((e) => e.envelope.telemetry_install_id));
        if (uniqueInstallIds.size > 1) {
          return jsonResponse({
            acceptedIds: [],
            rejectedIds: validEvents.map((e) => e.envelope.event_id),
            retryable: false,
            errorCode: 'mixed_install_ids_with_token_hash',
          } satisfies GatewayEventsResponse, 400);
        }
        const [installId] = uniqueInstallIds;
        if (installId) {
          const existingHash = await deps.store.getDeletionTokenHash(installId);
          if (existingHash && !constantTimeStringEqual(existingHash, reqParse.data.deletionTokenHash)) {
            return jsonResponse({
              acceptedIds: [],
              rejectedIds: validEvents.map((e) => e.envelope.event_id),
              retryable: false,
              errorCode: 'deletion_token_mismatch',
            } satisfies GatewayEventsResponse, 403);
          }
          await deps.store.setDeletionTokenHash(installId, reqParse.data.deletionTokenHash, DELETION_HASH_TTL_SECONDS);
        }
      }

      const now = getNow();
      const dayKey = now.toISOString().slice(0, 10);
      const hourKey = now.toISOString().slice(0, 13);

      const eventsByInstall = new Map<string, number>();
      for (const ev of validEvents) {
        const id = ev.envelope.telemetry_install_id;
        eventsByInstall.set(id, (eventsByInstall.get(id) ?? 0) + 1);
      }

      // Guard KV write budget before incrementing per-install counters (1 global + 2 per unique install + 1 request).
      const estimatedKvWrites = 1 + eventsByInstall.size * 2;
      const kvWriteCount = await deps.store.incrementCounter(`kv:${dayKey}`, 90_000, estimatedKvWrites);
      if (kvWriteCount > dailyGlobalKvWriteCap) {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds: [],
          retryable: true,
          errorCode: 'global_kv_write_cap_exceeded',
        } satisfies GatewayEventsResponse, 429);
      }

      const globalCount = await deps.store.incrementCounter(`global:${dayKey}`, 90_000, validEvents.length);
      if (globalCount > dailyGlobalCap) {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds: [],
          retryable: true,
          errorCode: 'global_daily_cap_exceeded',
        } satisfies GatewayEventsResponse, 429);
      }

      for (const [id, count] of eventsByInstall) {
        const hourly = await deps.store.incrementCounter(`inst:h:${id}:${hourKey}`, 7_200, count);
        const daily = await deps.store.incrementCounter(`inst:d:${id}:${dayKey}`, 90_000, count);
        if (hourly > perInstallHourlyCap || daily > perInstallDailyCap) {
          return jsonResponse({
            acceptedIds: [],
            rejectedIds,
            retryable: true,
            errorCode: 'install_rate_limit_exceeded',
          } satisfies GatewayEventsResponse, 429);
        }
      }
      const rateAllowed = validEvents;

      const mixpanelPayload = rateAllowed.map((ev) => toMixpanelTrackEvent(ev, env.MIXPANEL_PROJECT_TOKEN));
      let mpRes: Response;
      try {
        mpRes = await fetchFn(ingestUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'text/plain',
            // Use a fixed non-identifying User-Agent; never forward client User-Agent or IP headers.
            'user-agent': 'Renaski-Gateway/1.0',
          },
          body: JSON.stringify(mixpanelPayload),
        });
      } catch {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds,
          retryable: true,
          errorCode: 'upstream_network_error',
        } satisfies GatewayEventsResponse, 502);
      }

      if (!mpRes.ok) {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds,
          retryable: mpRes.status >= 500 || mpRes.status === 429,
          errorCode: `upstream_http_${mpRes.status}`,
        } satisfies GatewayEventsResponse, mpRes.status >= 500 ? 502 : 400);
      }

      const mpBody = (await mpRes.text()).trim();
      let mpAccepted = mpBody === '1';
      if (!mpAccepted && mpBody.startsWith('{')) {
        try {
          const parsedMp = JSON.parse(mpBody) as { status?: unknown };
          mpAccepted = parsedMp.status === 1;
        } catch {
          mpAccepted = false;
        }
      }
      if (!mpAccepted) {
        return jsonResponse({
          acceptedIds: [],
          rejectedIds,
          retryable: true,
          errorCode: 'upstream_rejected',
        } satisfies GatewayEventsResponse, 502);
      }

      return jsonResponse({
        acceptedIds: rateAllowed.map((e) => e.envelope.event_id),
        rejectedIds,
        retryable: false,
      } satisfies GatewayEventsResponse, 200);
    }

    if (method === 'POST' && url.pathname === '/v1/delete') {
      let parsedJson: unknown;
      try {
        parsedJson = await request.json();
      } catch {
        return jsonResponse({ errorCode: 'invalid_json' }, 400);
      }

      const reqParse = GatewayDeletionRequestSchema.safeParse(parsedJson);
      if (!reqParse.success) {
        return jsonResponse({ errorCode: 'invalid_deletion_request' }, 400);
      }

      const { telemetryInstallId, deletionToken, deletionRequestId } = reqParse.data;
      const presentedHash = await sha256HexWeb(deletionToken);
      const storedHash = await deps.store.getDeletionTokenHash(telemetryInstallId);
      if (!storedHash || !constantTimeStringEqual(storedHash, presentedHash)) {
        return jsonResponse({
          accepted: false,
          status: 'rejected',
          deletionRequestId,
          errorCode: 'unknown_or_invalid_deletion_token',
        } satisfies GatewayDeletionResponse, 403);
      }

      let mpRes: Response;
      try {
        mpRes = await fetchFn(
          `${deletionBaseUrl}/?token=${encodeURIComponent(env.MIXPANEL_PROJECT_TOKEN)}`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${env.MIXPANEL_GDPR_OAUTH_TOKEN}`,
            },
            body: JSON.stringify({
              distinct_ids: [telemetryInstallId],
              compliance_type: 'GDPR',
            }),
          },
        );
      } catch {
        return jsonResponse({
          accepted: false,
          status: 'rejected',
          deletionRequestId,
          errorCode: 'upstream_network_error',
        } satisfies GatewayDeletionResponse, 502);
      }

      if (!mpRes.ok) {
        return jsonResponse({
          accepted: false,
          status: 'rejected',
          deletionRequestId,
          errorCode: `upstream_http_${mpRes.status}`,
        } satisfies GatewayDeletionResponse, mpRes.status >= 500 ? 502 : 400);
      }

      const mpJson = MixpanelEuDeletionCreateResponseSchema.safeParse(await mpRes.json());
      if (!mpJson.success || mpJson.data.status !== 'ok') {
        return jsonResponse({
          accepted: false,
          status: 'rejected',
          deletionRequestId,
          errorCode: 'invalid_upstream_response',
        } satisfies GatewayDeletionResponse, 502);
      }

      await deps.store.setTrackingInstallBinding(
        mpJson.data.results.task_id,
        telemetryInstallId,
        DELETION_TRACK_TTL_SECONDS,
      );
      await deps.store.setDeletionTokenHash(telemetryInstallId, storedHash, DELETION_HASH_TTL_SECONDS);

      return jsonResponse({
        accepted: true,
        status: 'pending',
        trackingId: mpJson.data.results.task_id,
        deletionRequestId,
      } satisfies GatewayDeletionResponse, 202);
    }

    if (method === 'GET' && url.pathname.startsWith('/v1/delete/')) {
      const trackingId = decodeURIComponent(url.pathname.slice('/v1/delete/'.length));
      const telemetryInstallId = url.searchParams.get('telemetryInstallId') ?? '';
      const deletionToken = request.headers.get('x-renaski-deletion-token') ?? '';

      if (!trackingId || !telemetryInstallId || deletionToken.length < 32) {
        return jsonResponse({ errorCode: 'invalid_status_request' }, 400);
      }

      const presentedHash = await sha256HexWeb(deletionToken);
      const storedHash = await deps.store.getDeletionTokenHash(telemetryInstallId);
      if (!storedHash || !constantTimeStringEqual(storedHash, presentedHash)) {
        return jsonResponse({ errorCode: 'unknown_or_invalid_deletion_token' }, 403);
      }

      const boundInstallId = await deps.store.getTrackingInstallBinding(trackingId);
      if (!boundInstallId || !constantTimeStringEqual(boundInstallId, telemetryInstallId)) {
        return jsonResponse({ errorCode: 'tracking_id_mismatch' }, 403);
      }

      let mpRes: Response;
      try {
        mpRes = await fetchFn(
          `${deletionBaseUrl}/${encodeURIComponent(trackingId)}?token=${encodeURIComponent(env.MIXPANEL_PROJECT_TOKEN)}`,
          {
            method: 'GET',
            headers: {
              authorization: `Bearer ${env.MIXPANEL_GDPR_OAUTH_TOKEN}`,
            },
          },
        );
      } catch {
        await deps.store.setTrackingInstallBinding(trackingId, telemetryInstallId, DELETION_TRACK_TTL_SECONDS);
        await deps.store.setDeletionTokenHash(telemetryInstallId, storedHash, DELETION_TRACK_TTL_SECONDS);
        return jsonResponse({
          status: 'pending',
          trackingId,
          errorCode: 'upstream_network_error',
        } satisfies GatewayDeletionStatusResponse, 502);
      }

      if (!mpRes.ok) {
        if (mpRes.status >= 500) {
          await deps.store.setTrackingInstallBinding(trackingId, telemetryInstallId, DELETION_TRACK_TTL_SECONDS);
          await deps.store.setDeletionTokenHash(telemetryInstallId, storedHash, DELETION_TRACK_TTL_SECONDS);
        }
        return jsonResponse({
          status: 'pending',
          trackingId,
          errorCode: `upstream_http_${mpRes.status}`,
        } satisfies GatewayDeletionStatusResponse, mpRes.status >= 500 ? 502 : 400);
      }

      const mpJson = MixpanelEuDeletionStatusResponseSchema.safeParse(await mpRes.json());
      if (!mpJson.success || mpJson.data.status !== 'ok') {
        await deps.store.setTrackingInstallBinding(trackingId, telemetryInstallId, DELETION_TRACK_TTL_SECONDS);
        await deps.store.setDeletionTokenHash(telemetryInstallId, storedHash, DELETION_TRACK_TTL_SECONDS);
        return jsonResponse({
          status: 'pending',
          trackingId,
          errorCode: 'invalid_upstream_response',
        } satisfies GatewayDeletionStatusResponse, 502);
      }

      const mpStatus = mpJson.data.results.status;
      const mappedStatus: GatewayDeletionStatusResponse['status'] =
        mpStatus === 'SUCCESS'
          ? 'completed'
          : mpStatus === 'FAILURE'
            ? 'failed'
            : 'pending';

      if (mappedStatus === 'pending') {
        await deps.store.setTrackingInstallBinding(trackingId, telemetryInstallId, DELETION_TRACK_TTL_SECONDS);
        await deps.store.setDeletionTokenHash(telemetryInstallId, storedHash, DELETION_HASH_TTL_SECONDS);
      } else {
        // Keep delhash on its 765-day sliding window so overlapping deletion tasks
        // or renewed telemetry usage are never broken by an earlier SUCCESS;
        // shrink only the terminal deltrack binding to a 7-day retry grace window.
        await deps.store.setTrackingInstallBinding(
          trackingId,
          telemetryInstallId,
          DELETION_COMPLETED_GRACE_TTL_SECONDS,
        );
      }

      return jsonResponse({
        status: mappedStatus,
        mixpanelStatus: mpStatus,
        trackingId,
      } satisfies GatewayDeletionStatusResponse, 200);
    }

    return jsonResponse({ errorCode: 'not_found' }, 404);
  };
}
