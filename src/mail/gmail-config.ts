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
  /**
   * Explicit opt-in to one automatic read a day. A stored config without this
   * key (legacy, or an install that never saved it) means off: an upgrade never
   * starts reading Gmail on its own.
   */
  dailyEnabled: z.boolean().default(false),
  /**
   * When the last successful manual scan finished. Written only by the scan
   * route (`markGmailManualScanOk`), never by the settings form. The automatic
   * read waits for it, so the person has seen the query work once.
   */
  manualScanOkAt: z.string().datetime().nullable().default(null),
}).strict();

export type GmailScanConfig = z.infer<typeof GmailScanConfigSchema>;

export const defaultGmailScanConfig = (): GmailScanConfig => ({ clientId: '', query: '', maxMessages: 25, dailyEnabled: false, manualScanOkAt: null });

/** A blank query or disconnected account must never result in a Gmail read. */
export function mayReadGmail(config: GmailScanConfig, connected: boolean): boolean {
  return connected && config.query.trim().length > 0;
}

/** The initial manual scan adds a date constraint without changing the saved query. */
export function initialGmailQuery(config: GmailScanConfig): string | null {
  if (config.query.trim().length === 0) return null;
  return `(${config.query}) newer_than:${GMAIL_INITIAL_LOOKBACK_DAYS}d`;
}
