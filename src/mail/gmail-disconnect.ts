import { forgetGmailCredential } from './gmail-connection';
import { clearStoredReviewRows } from './gmail-review-store';
import { resetGmailImportState } from './gmail-import-store';

export interface GmailDisconnectDeps {
  clearStored: () => Promise<number>;
  resetImport: (now: Date) => Promise<void>;
}

/**
 * Forget Gmail on this computer only: the credential, the kept review rows and the automatic-import state (consent,
 * allowlist, cursors; ADR 1041 addendum, 2026-12-21). This intentionally makes no fetch, revocation or token request.
 * The daily-scan query and the OAuth client setup live in separate stores and are left untouched.
 */
export async function disconnectGmailLocally(deps: Partial<GmailDisconnectDeps> = {}): Promise<void> {
  // The import state goes first. If that fails, the credential is still here and the person can retry: consent
  // never survives into a later reconnect. Nothing is half-disconnected.
  await (deps.resetImport ?? resetGmailImportState)(new Date());
  await forgetGmailCredential();
  await (deps.clearStored ?? clearStoredReviewRows)();
}
