import { listGmailMessageIds, readGmailMessage, type GmailFetch, type GmailReviewItem } from './gmail-read';
import type { GmailScanConfig } from './gmail-config';
import { reviewKey } from './gmail-daily';

/*
 * Option A (ADR 1041 addendum, 2026-12-20): the review list keeps metadata
 * only, so a stored item has no content to show. When the person opens one,
 * the saved query is listed again (ids only), each id is hashed with the
 * install salt locally, and only the matching message is fetched. The content
 * is returned to the caller for that one response and is not stored.
 *
 * A message that no longer matches the query is reported as unavailable. It
 * is never guessed at, and nothing is deleted or created because of it.
 */

export type OpenedReviewItem =
  | { status: 'found'; item: GmailReviewItem }
  | { status: 'unavailable' };

export interface OpenStoredReviewInput {
  accessToken: string;
  config: GmailScanConfig;
  /** The saved query exactly as the manual scan uses it. */
  query: string;
  instanceId: string;
  /** The stored salted key of the item the person opened. */
  msgKey: string;
  fetcher?: GmailFetch;
}

/** Throws GmailReadError when Gmail cannot be read; the caller then keeps every stored row. */
export async function openStoredReviewItem(input: OpenStoredReviewInput): Promise<OpenedReviewItem> {
  const fetcher = input.fetcher ?? fetch;
  const ids = await listGmailMessageIds(input.accessToken, input.config, input.query, fetcher);
  for (const id of ids) {
    if (reviewKey(input.instanceId, id) !== input.msgKey) continue;
    const item = await readGmailMessage(input.accessToken, id, fetcher);
    return item ? { status: 'found', item } : { status: 'unavailable' };
  }
  return { status: 'unavailable' };
}
