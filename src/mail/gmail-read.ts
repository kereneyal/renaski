import { z } from 'zod';
import { classifyInboxMail, type InboxReview } from './inbox-review';
import { parseEml, type ParsedMail } from './eml';
import type { GmailScanConfig } from './gmail-config';

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const ListSchema = z.object({ messages: z.array(z.object({ id: z.string().min(1).max(512) })).optional(), nextPageToken: z.string().min(1).max(2048).optional() }).passthrough();
const RawSchema = z.object({ raw: z.string().min(1).max(8_000_000), internalDate: z.string().optional() }).passthrough();

export type GmailFetch = (input: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'json'> & { status?: number }>;

export interface GmailReviewItem {
  /** Ephemeral Gmail id: never write it to activity/audit logs. */
  gmailId: string;
  mail: ParsedMail;
  review: InboxReview;
}

const decodeBase64Url = (raw: string): Uint8Array => new Uint8Array(Buffer.from(raw, 'base64url'));

export class GmailReadError extends Error {
  constructor(readonly kind: 'api_disabled' | 'authorization' | 'quota' | 'read_failed') {
    super(kind);
  }
}

const ApiErrorSchema = z.object({
  error: z.object({
    status: z.string().optional(),
    details: z.array(z.object({ reason: z.string().optional() }).passthrough()).optional(),
  }).passthrough(),
}).passthrough();

async function googleJson(fetcher: GmailFetch, url: string, accessToken: string): Promise<unknown> {
  const response = await fetcher(url, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    const result = ApiErrorSchema.safeParse(await response.json());
    const reason = result.success ? result.data.error.details?.find((detail) => detail.reason)?.reason : undefined;
    if (reason === 'SERVICE_DISABLED') throw new GmailReadError('api_disabled');
    if (response.status === 401) throw new GmailReadError('authorization');
    if (response.status === 429) throw new GmailReadError('quota');
    throw new GmailReadError('read_failed');
  }
  return response.json();
}

/**
 * Lists the ids that match the saved query, newest first, up to the scan
 * limit. Ids only: no message is fetched here. Read-only (GET).
 */
export async function listGmailMessageIds(accessToken: string, config: GmailScanConfig, query: string, fetcher: GmailFetch = fetch): Promise<string[]> {
  if (accessToken.trim().length === 0) throw new Error('Gmail access token is required');
  if (query.trim().length === 0) return [];
  const listUrl = new URL(GMAIL_API);
  listUrl.searchParams.set('q', query);
  listUrl.searchParams.set('maxResults', String(config.maxMessages));
  const listed = ListSchema.safeParse(await googleJson(fetcher, listUrl.toString(), accessToken));
  if (!listed.success) throw new Error('Gmail returned an unreadable message list');
  return (listed.data.messages ?? []).map((message) => message.id);
}

export interface GmailIdPage {
  ids: string[];
  /** Present when the list has more pages. Pass it back for the next page. */
  nextPageToken: string | null;
}

/**
 * One page of the ids that match a query, newest first. Ids only, read-only (GET).
 * A transient failure throws GmailReadError, so the caller can stop without skipping anything.
 */
export async function listGmailMessagePage(accessToken: string, query: string, pageToken: string | null, maxResults: number, fetcher: GmailFetch = fetch): Promise<GmailIdPage> {
  if (accessToken.trim().length === 0) throw new Error('Gmail access token is required');
  const url = new URL(GMAIL_API);
  url.searchParams.set('q', query);
  url.searchParams.set('maxResults', String(Math.min(Math.max(maxResults, 1), 500)));
  if (pageToken) url.searchParams.set('pageToken', pageToken);
  const listed = ListSchema.safeParse(await googleJson(fetcher, url.toString(), accessToken));
  if (!listed.success) throw new Error('Gmail returned an unreadable message list');
  return { ids: (listed.data.messages ?? []).map((message) => message.id), nextPageToken: listed.data.nextPageToken ?? null };
}

/** Fetches one message's raw content and classifies it. Returns null when the body is unreadable. Read-only (GET). */
export async function readGmailMessage(accessToken: string, gmailId: string, fetcher: GmailFetch = fetch): Promise<GmailReviewItem | null> {
  return (await readGmailMessageTimed(accessToken, gmailId, fetcher))?.item ?? null;
}

/**
 * One message with Gmail's own receive time. The import uses the time to end a slice where its limit stopped it.
 * A missing time reads as the epoch, which makes that slice fail safely rather than guess a boundary.
 */
export async function readGmailMessageTimed(accessToken: string, gmailId: string, fetcher: GmailFetch = fetch): Promise<{ item: GmailReviewItem; receivedAt: Date } | null> {
  if (accessToken.trim().length === 0) throw new Error('Gmail access token is required');
  const rawUrl = `${GMAIL_API}/${encodeURIComponent(gmailId)}?format=raw`;
  const raw = RawSchema.safeParse(await googleJson(fetcher, rawUrl, accessToken));
  if (!raw.success) return null;
  const mail = parseEml(decodeBase64Url(raw.data.raw));
  const ms = raw.data.internalDate === undefined ? NaN : Number(raw.data.internalDate);
  return { item: { gmailId, mail, review: classifyInboxMail(mail) }, receivedAt: new Date(Number.isFinite(ms) ? ms : 0) };
}

/**
 * Bounded, read-only Gmail read. The caller supplies a short-lived access
 * token; this function neither refreshes nor stores credentials and it keeps
 * all email text in its returned in-memory review items.
 */
export async function readGmailForReview(accessToken: string, config: GmailScanConfig, query: string, fetcher: GmailFetch = fetch): Promise<GmailReviewItem[]> {
  const ids = await listGmailMessageIds(accessToken, config, query, fetcher);
  const out: GmailReviewItem[] = [];
  for (const id of ids) {
    const item = await readGmailMessage(accessToken, id, fetcher);
    if (item) out.push(item);
  }
  return out;
}
