import { z } from 'zod';
import { classifyInboxMail, type InboxReview } from './inbox-review';
import { parseEml, type ParsedMail } from './eml';
import type { GmailScanConfig } from './gmail-config';

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const ListSchema = z.object({ messages: z.array(z.object({ id: z.string().min(1).max(512) })).optional() }).passthrough();
const RawSchema = z.object({ raw: z.string().min(1).max(8_000_000) }).passthrough();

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
 * Bounded, read-only Gmail read. The caller supplies a short-lived access
 * token; this function neither refreshes nor stores credentials and it keeps
 * all email text in its returned in-memory review items.
 */
export async function readGmailForReview(accessToken: string, config: GmailScanConfig, query: string, fetcher: GmailFetch = fetch): Promise<GmailReviewItem[]> {
  if (accessToken.trim().length === 0) throw new Error('Gmail access token is required');
  if (query.trim().length === 0) return [];
  const listUrl = new URL(GMAIL_API);
  listUrl.searchParams.set('q', query);
  listUrl.searchParams.set('maxResults', String(config.maxMessages));
  const listed = ListSchema.safeParse(await googleJson(fetcher, listUrl.toString(), accessToken));
  if (!listed.success) throw new Error('Gmail returned an unreadable message list');
  const out: GmailReviewItem[] = [];
  for (const { id } of listed.data.messages ?? []) {
    const rawUrl = `${GMAIL_API}/${encodeURIComponent(id)}?format=raw`;
    const raw = RawSchema.safeParse(await googleJson(fetcher, rawUrl, accessToken));
    if (!raw.success) continue;
    const mail = parseEml(decodeBase64Url(raw.data.raw));
    out.push({ gmailId: id, mail, review: classifyInboxMail(mail) });
  }
  return out;
}
