import { z } from 'zod';

/** Never widen a mailbox query silently: an empty query is disabled. */
const GMAIL_INITIAL_LOOKBACK_DAYS = 7;
const GMAIL_MAX_MESSAGES = 50;

export const GmailScanConfigSchema = z.object({
  /** Desktop OAuth client id. It identifies the local app; it is not a secret. */
  clientId: z.string().trim().max(512),
  /** Gmail's own search syntax; blank means do not scan. */
  query: z.string().trim().max(1_000),
  /** A deliberately small upper bound protects a broad query from a large read. */
  maxMessages: z.number().int().min(1).max(GMAIL_MAX_MESSAGES),
  /** After the first bounded scan, the local worker is allowed one check a day. */
  dailyEnabled: z.boolean(),
}).strict();

export type GmailScanConfig = z.infer<typeof GmailScanConfigSchema>;

export const defaultGmailScanConfig = (): GmailScanConfig => ({ clientId: '', query: '', maxMessages: 25, dailyEnabled: true });

/** A blank query or disconnected account must never result in a Gmail read. */
export function mayReadGmail(config: GmailScanConfig, connected: boolean): boolean {
  return connected && config.query.trim().length > 0;
}

/** The initial manual scan adds a date constraint without changing the saved query. */
export function initialGmailQuery(config: GmailScanConfig): string | null {
  if (config.query.trim().length === 0) return null;
  return `(${config.query}) newer_than:${GMAIL_INITIAL_LOOKBACK_DAYS}d`;
}
