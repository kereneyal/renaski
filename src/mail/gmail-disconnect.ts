import { forgetGmailCredential } from './gmail-connection';
import { clearGmailReviewItems } from './gmail-review-session';

/**
 * Forget Gmail on this computer only. This intentionally has no fetch,
 * revocation or token dependency; scan settings and OAuth client setup live
 * in separate stores and are left untouched.
 */
export async function disconnectGmailLocally(): Promise<void> {
  await forgetGmailCredential();
  clearGmailReviewItems();
}
