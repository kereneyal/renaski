import { recordEvent } from '../audit/store';
import { checkConsent, CONSENT_LOOKBACK_HOURS, CONSENT_RUN_LIMITS, isValidTimezone, parseSenderLines, SENDER_TEXT_MAX_CHARS } from './gmail-import-policy';
import { grantImportConsent, readImportSettings, revokeImportConsent, setImportAllowlist } from './gmail-import-store';

/*
 * The consent and allowlist form on Settings → Gmail. It only calls the functions that already exist: the allowlist
 * save, the consent grant and the consent withdrawal. It reads no Gmail message, makes no preview, and writes no run,
 * job or acknowledgement. Every check happens before the first write, so a refused form changes nothing.
 */

export type ImportSettingsRefusal = 'flag-off' | 'invalid' | 'too-many' | 'no-senders' | 'bad-timezone' | 'failed';

export type ImportSettingsResult =
  | { ok: true; senders: number; consent: 'given' | 'kept' | 'withdrawn' | 'none' }
  | { ok: false; reason: ImportSettingsRefusal; badLines: number[] };

export async function applyImportSettings(input: {
  flag: boolean;
  now: Date;
  timezone: string;
  senders: string;
  consent: boolean;
}): Promise<ImportSettingsResult> {
  if (!input.flag) return { ok: false, reason: 'flag-off', badLines: [] };
  if (input.senders.length > SENDER_TEXT_MAX_CHARS) return { ok: false, reason: 'too-many', badLines: [] };
  const parsed = parseSenderLines(input.senders);
  if (!parsed.ok) return { ok: false, reason: parsed.reason === 'too-many' ? 'too-many' : 'invalid', badLines: parsed.badLines };
  if (input.consent && parsed.senders.length === 0) return { ok: false, reason: 'no-senders', badLines: [] };
  if (input.consent && !isValidTimezone(input.timezone)) return { ok: false, reason: 'bad-timezone', badLines: [] };

  // The consent fingerprint covers the scope of the list, not its addresses. So a changed list needs a new consent.
  const before = (await readImportSettings()).settings;
  const listChanged = before.allowlist.senders.join('\n') !== parsed.senders.join('\n') || before.allowlist.domains.length > 0;
  const saved = await setImportAllowlist({ senders: parsed.senders, domains: [] });
  if (!saved.ok) return { ok: false, reason: 'too-many', badLines: [] };
  await recordEvent({ actor: 'user', action: 'gmail.import.allowlist', entityType: 'gmail', details: { senders: saved.senders } });

  const { settings } = await readImportSettings();
  if (!input.consent) {
    if (settings.consent === null) return { ok: true, senders: saved.senders, consent: 'none' };
    await revokeImportConsent(input.now);
    return { ok: true, senders: saved.senders, consent: 'withdrawn' };
  }
  // The same list with a consent that still matches is kept as it is. A changed list gets a new consent, given now.
  if (!listChanged && settings.consent !== null && checkConsent(settings).ok) return { ok: true, senders: saved.senders, consent: 'kept' };
  const granted = await grantImportConsent({
    now: input.now,
    timezone: input.timezone,
    firstRunLookbackHours: CONSENT_LOOKBACK_HOURS,
    limits: CONSENT_RUN_LIMITS,
  });
  if (!granted.ok) return { ok: false, reason: 'failed', badLines: [] };
  return { ok: true, senders: saved.senders, consent: 'given' };
}
