/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Button, Card, SectionTitle, Textarea } from '../ui';
import { formatDateTime } from '../../i18n/format';
import { t } from '../../i18n/t';
import type { ImportPanelView } from '../../mail/gmail-import-approval';
import { CONSENT_LOOKBACK_HOURS, CONSENT_RUN_LIMITS, SENDER_TEXT_MAX_CHARS } from '../../mail/gmail-import-policy';
import type { SenderSupport } from '../../mail/gmail-import-plan';
import { SOURCE_PARSER_VERSION } from '../../mail/gmail-import-sources';
import type { ApproveRefusal } from '../../mail/gmail-import-approval';

/*
 * The import approval panel on the Gmail page. Shows the latest preview and
 * what it would import, and asks for an explicit approval. Nothing here says
 * that automation is running: while the flag is off the copy says so, and the
 * approve control is disabled.
 */

export interface ImportPanelProps {
  view: ImportPanelView;
  flagOn: boolean;
  query: string;
  senders: readonly string[];
  domains: readonly string[];
  /** Whether consent is saved. Unchecked until the person gives it. */
  consented?: boolean;
  /** The time zone the consent records (the app's own). */
  timezone?: string;
  /** Line numbers of a refused sender list, shown next to the field. Never the values. */
  badLines?: readonly number[];
  /** The sender text as typed, shown again after a refused save. */
  typed?: string;
  /** What each saved sender can do: auto-import, preview only, or unsupported. */
  supports?: Readonly<Record<string, SenderSupport>>;
}

const SUPPORT_KEY: Record<SenderSupport, string> = {
  auto: 'gmailImport.settings.support.auto',
  preview: 'gmailImport.settings.support.preview',
  unsupported: 'gmailImport.settings.support.unsupported',
};

/** Consent and the sender allowlist. Saves only: it reads no mail and makes no preview. Off while the flag is off. */
const ImportSettingsForm: FC<{ props: ImportPanelProps }> = ({ props }) => {
  const { flagOn, consented = false, senders, timezone = 'UTC', badLines = [], supports = {}, typed } = props;
  const lineList = badLines.join(', ');
  return (
    <form method="post" action="/settings/gmail/import/settings" class="mt-3 space-y-3" aria-describedby={flagOn ? undefined : 'gmail-import-off'}>
      <fieldset class="space-y-3" disabled={!flagOn}>
        <legend class="text-entity text-ink">{t('gmailImport.settings.legend')}</legend>
        <label class="flex items-start gap-2 text-note text-ink">
          <input type="checkbox" name="consent" value="yes" checked={consented} class="mt-1" />
          <span class="text-note text-ink">{t('gmailImport.settings.consent')}</span>
        </label>
        <div>
          <label for="gmail-import-senders" class="text-label text-ink">{t('gmailImport.settings.sendersLabel')}</label>
          <p id="gmail-import-senders-hint" class="text-meta text-ink-muted">{t('gmailImport.settings.sendersHint')}</p>
          <Textarea
            id="gmail-import-senders"
            name="senders"
            rows={5}
            mono
            dir="ltr"
            class="mt-1 w-full"
            maxlength={SENDER_TEXT_MAX_CHARS}
            autofocus={badLines.length > 0}
            aria-describedby={badLines.length > 0 ? 'gmail-import-senders-hint gmail-import-senders-error' : 'gmail-import-senders-hint'}
            aria-invalid={badLines.length > 0 ? 'true' : undefined}
          >
            {typed ?? senders.join('\n')}
          </Textarea>
          {badLines.length > 0 ? (
            <p id="gmail-import-senders-error" role="alert" class="mt-1 text-meta text-danger">{t('gmailImport.settings.lineInvalid', { line: lineList })}</p>
          ) : null}
        </div>
        {senders.length > 0 ? (
          <ul class="space-y-1 text-meta text-ink-muted">
            {senders.map((address) => (
              <li dir="ltr" class="font-mono">{address}: {t(SUPPORT_KEY[supports[address] ?? 'unsupported'] as never)}</li>
            ))}
          </ul>
        ) : null}
        <p class="text-meta text-ink-muted">{t('gmailImport.settings.previewOnlyNote')}</p>
        <p class="text-meta text-ink-muted">
          {t('gmailImport.settings.limits', { messages: CONSENT_RUN_LIMITS.maxMessages, candidates: CONSENT_RUN_LIMITS.maxCandidates, imported: CONSENT_RUN_LIMITS.maxImported, hours: CONSENT_LOOKBACK_HOURS, zone: timezone })}
        </p>
        {!consented ? <p class="text-meta text-ink-muted">{t('gmailImport.settings.consentOff')}</p> : null}
        <Button type="submit">{t('gmailImport.settings.save')}</Button>
      </fieldset>
      {!flagOn ? <p id="gmail-import-off" class="text-meta text-ink-muted">{t('gmailImport.off')}</p> : null}
    </form>
  );
};

const when = (d: Date | string): string => formatDateTime(new Date(d), { dateStyle: 'short', timeStyle: 'short' });

const STATUS_KEY = {
  none: 'gmailImport.none',
  expired: 'gmailImport.expired',
  used: 'gmailImport.used',
  'parser-updated': 'gmailImport.parserUpdated',
  'settings-changed': 'gmailImport.settingsChanged',
} as const;

const SOURCE_KEY = {
  linkedin: 'gmailImport.source.linkedin',
  indeed: 'gmailImport.source.indeed',
  himalayas: 'gmailImport.source.himalayas',
  other: 'gmailImport.source.other',
  glassdoor: 'gmailImport.source.other',
} as const;

const POSTING_REASON_KEY = {
  NOT_ENOUGH_EVIDENCE: 'gmailImport.reason.posting.notEnoughEvidence',
  BELOW_STRONG: 'gmailImport.reason.posting.belowStrong',
  IMPORT_CAP: 'gmailImport.reason.posting.importCap',
} as const;

const REFUSAL_KEY = {
  COMPANY_UNRESOLVED: 'gmailImport.refusal.companyUnresolved',
  URL_INVALID: 'gmailImport.refusal.urlInvalid',
  DIGEST_TITLE: 'gmailImport.refusal.digestTitle',
  PARSER_UNSUPPORTED: 'gmailImport.refusal.parserUnsupported',
  SOURCE_PREVIEW_ONLY: 'gmailImport.refusal.sourcePreviewOnly',
} as const;

/** The refusal copy for an approve request, by the reason the approval returned. */
export function approveReasonText(reason: ApproveRefusal | 'generic'): string {
  const key = {
    'flag-off': 'gmailImport.reason.flagOff',
    'no-consent': 'gmailImport.reason.noConsent',
    'no-preview': 'gmailImport.reason.noPreview',
    'fingerprint-mismatch': 'gmailImport.reason.fingerprintMismatch',
    used: 'gmailImport.reason.used',
    expired: 'gmailImport.reason.expired',
    'parser-updated': 'gmailImport.reason.parserUpdated',
    'settings-changed': 'gmailImport.reason.settingsChanged',
    generic: 'gmailImport.reason.generic',
  } as const;
  return t(key[reason] as never);
}

const Row: FC<{ label: string; children?: unknown }> = ({ label, children }) => (
  <div class="mt-2 text-sm">
    <span class="font-medium text-ink">{label}: </span>
    <span class="text-ink-muted">{children as never}</span>
  </div>
);

const Preview: FC<{ props: ImportPanelProps; view: ImportPanelView & { preview: NonNullable<ImportPanelView['preview']> } }> = ({ props, view }) => {
  const s = view.preview.summary;
  const counts = s.counts;
  const unresolved = s.refused.unresolvedEmployer ?? 0;
  const refusalEntries = (Object.keys(REFUSAL_KEY) as (keyof typeof REFUSAL_KEY)[]).filter((r) => (s.refused[r] ?? 0) > 0);
  return (
    <>
      <Row label={t('gmailImport.window', { start: when(s.window.start), end: when(s.window.end) })}>{null}</Row>
      <Row label={s.window.cursorAt ? t('gmailImport.cursor', { cursor: when(s.window.cursorAt) }) : t('gmailImport.firstRun')}>{null}</Row>
      <Row label={t('gmailImport.query')}><code dir="ltr" class="break-all">{props.query}</code></Row>
      <Row label={t('gmailImport.allowlist')}>
        <span dir="ltr" class="break-all">{[...props.senders, ...props.domains.map((d) => `@${d}`)].join(', ') || '—'}</span>
      </Row>
      <Row label={t('gmailImport.parserVersion', { version: SOURCE_PARSER_VERSION })}>{null}</Row>

      <h3 class="mt-4 text-entity text-ink">{t('gmailImport.bySource')}</h3>
      <table class="mt-1 w-full text-sm">
        <tbody>
          {(['linkedin', 'indeed', 'himalayas', 'other'] as const).map((source) => (
            <tr>
              <th scope="row" class="py-0.5 text-start font-normal text-ink-muted">{t(SOURCE_KEY[source] as never)}</th>
              <td class="py-0.5 text-end tabular-nums">{s.messagesBySource[source] ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 class="mt-4 text-entity text-ink">{t('gmailImport.counts')}</h3>
      <table class="mt-1 w-full text-sm">
        <tbody>
          <tr><th scope="row" class="py-0.5 text-start font-normal text-ink-muted">{t('gmailImport.high')}</th><td class="py-0.5 text-end tabular-nums">{s.wouldWrite}</td></tr>
          <tr><th scope="row" class="py-0.5 text-start font-normal text-ink-muted">{t('gmailImport.review')}</th><td class="py-0.5 text-end tabular-nums">{counts.review}</td></tr>
          <tr><th scope="row" class="py-0.5 text-start font-normal text-ink-muted">{t('gmailImport.skipped')}</th><td class="py-0.5 text-end tabular-nums">{counts.rejected}</td></tr>
          <tr><th scope="row" class="py-0.5 text-start font-normal text-ink-muted">{t('gmailImport.duplicate')}</th><td class="py-0.5 text-end tabular-nums">{counts.duplicate}</td></tr>
          <tr><th scope="row" class="py-0.5 text-start font-normal text-ink-muted">{t('gmailImport.unresolved')}</th><td class="py-0.5 text-end tabular-nums">{unresolved}</td></tr>
        </tbody>
      </table>
      {s.remaining ? <p class="mt-2 text-sm text-ink">{t('gmailImport.limitReached')}</p> : null}
      {refusalEntries.length > 0 ? (
        <ul class="mt-2 list-disc ps-5 text-sm text-ink-muted">
          {refusalEntries.map((r) => <li>{s.refused[r]} × {t(REFUSAL_KEY[r] as never)}</li>)}
        </ul>
      ) : null}

      <h3 class="mt-4 text-entity text-ink">{t('gmailImport.candidates')}</h3>
      {s.candidates.length === 0 ? (
        <p class="mt-1 text-sm text-ink-muted">{t('gmailImport.noStrong')}</p>
      ) : (
        <div class="mt-1 overflow-x-auto">
          <table class="w-full text-sm">
            <caption class="sr-only">{t('gmailImport.candidates')}</caption>
            <thead>
              <tr class="text-start text-ink-muted">
                <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.title')}</th>
                <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.employer')}</th>
                <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.location')}</th>
                <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.source')}</th>
                <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.url')}</th>
              </tr>
            </thead>
            <tbody>
              {s.candidates.map((c) => (
                <tr class="border-t border-line align-top">
                  <td class="py-1.5 pe-3" dir="auto">{c.title}</td>
                  <td class="py-1.5 pe-3" dir="auto">{c.employer}</td>
                  <td class="py-1.5 pe-3" dir="auto">{c.location || '—'}</td>
                  <td class="py-1.5 pe-3">{t(SOURCE_KEY[c.source] as never)}</td>
                  <td class="py-1.5"><code dir="ltr" class="break-all text-meta">{c.url}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
          {s.candidatesTruncated ? <p class="mt-1 text-meta text-ink-muted">{t('gmailImport.truncated')}</p> : null}
        </div>
      )}
      {(s.postings ?? []).length > 0 ? (
        <>
          <h3 class="mt-4 text-entity text-ink">{t('gmailImport.postingsTitle')}</h3>
          <div class="mt-1 overflow-x-auto">
            <table class="w-full text-sm">
              <caption class="sr-only">{t('gmailImport.postingsTitle')}</caption>
              <thead>
                <tr class="text-start text-ink-muted">
                  <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.title')}</th>
                  <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.employer')}</th>
                  <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.source')}</th>
                  <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.classification')}</th>
                  <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.reason')}</th>
                </tr>
              </thead>
              <tbody>
                {(s.postings ?? []).map((p) => (
                  <tr class="border-t border-line align-top">
                    <td class="py-1.5 pe-3" dir="auto">{p.title}</td>
                    <td class="py-1.5 pe-3" dir="auto">{p.company || '—'}</td>
                    <td class="py-1.5 pe-3">{t(SOURCE_KEY[p.source] as never)}</td>
                    <td class="py-1.5 pe-3">{t(p.verdict === 'review' ? 'gmailImport.review' : 'gmailImport.skipped')}</td>
                    <td class="py-1.5">{t(((POSTING_REASON_KEY as Record<string, string>)[p.reason] ?? (REFUSAL_KEY as Record<string, string>)[p.reason]) as never)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {s.postingsTruncated ? <p class="mt-1 text-meta text-ink-muted">{t('gmailImport.truncated')}</p> : null}
        </>
      ) : null}
      {(s.previewOnly ?? []).length > 0 ? (
        <>
          <h3 class="mt-4 text-entity text-ink">{t('gmailImport.previewOnlyTitle')}</h3>
          <div class="mt-1 overflow-x-auto">
            <table class="w-full text-sm">
              <caption class="sr-only">{t('gmailImport.previewOnlyTitle')}</caption>
              <thead>
                <tr class="text-start text-ink-muted">
                  <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.title')}</th>
                  <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.source')}</th>
                  <th scope="col" class="py-1 text-start font-medium">{t('gmailImport.col.reason')}</th>
                </tr>
              </thead>
              <tbody>
                {(s.previewOnly ?? []).map((p) => (
                  <tr class="border-t border-line align-top">
                    <td class="py-1.5 pe-3" dir="auto">{p.title}</td>
                    <td class="py-1.5 pe-3">{t(SOURCE_KEY[p.source] as never)}</td>
                    <td class="py-1.5">{t(REFUSAL_KEY[p.reason] as never)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </>
  );
};

export const GmailImportApprovalPanel: FC<{ props: ImportPanelProps }> = ({ props }) => {
  const { view, flagOn } = props;
  const statusText = view.status === 'none' || view.status === 'expired' || view.status === 'used' || view.status === 'parser-updated' || view.status === 'settings-changed'
    ? t(STATUS_KEY[view.status] as never)
    : null;
  const previewView = view.status === 'valid' && view.preview ? { ...view, preview: view.preview } : null;
  return (
    <Card class="mb-4" id="gmail-import">
      <section aria-labelledby="gmail-import-title">
        <SectionTitle>
          <span id="gmail-import-title">{t('gmailImport.title')}</span>
        </SectionTitle>
        {!flagOn ? <p class="mt-2 text-sm text-ink-muted" role="note">{t('gmailImport.off')}</p> : null}
        <p class="mt-2 text-sm text-ink-muted">{t('gmailImport.intro')}</p>
        <ImportSettingsForm props={props} />

        {view.approved ? (
          <div class="mt-3 rounded-md border border-line p-3">
            <p class="text-sm text-ink" role="status">{t('gmailImport.approved')}</p>
            <form method="post" action="/settings/gmail/import/revoke" class="mt-2">
              <Button variant="secondary">{t('gmailImport.revoke')}</Button>
            </form>
            <p class="mt-1 text-meta text-ink-muted">{t('gmailImport.revokeHint')}</p>
          </div>
        ) : null}

        {previewView ? (
          <div class="mt-3">
            <Preview props={props} view={previewView} />
            {view.approved ? null : (
              <form method="post" action="/settings/gmail/import/approve" class="mt-4 rounded-md border border-line p-3">
                <h3 class="text-entity text-ink">{t('gmailImport.approvalTitle')}</h3>
                <p class="mt-1 text-sm text-ink">{t('gmailImport.approvalWarning')}</p>
                <input type="hidden" name="previewId" value={String(previewView.preview.id)} />
                <input type="hidden" name="fingerprint" value={previewView.preview.fingerprint} />
                <p class="mt-1 text-meta text-ink-muted">{t('gmailImport.expiresAt', { time: when(previewView.preview.expiresAt) })}</p>
                <div class="mt-3">
                  <Button type="submit" disabled={!flagOn} aria-disabled={!flagOn ? 'true' : undefined}>{t('gmailImport.approve')}</Button>
                </div>
              </form>
            )}
          </div>
        ) : (
          <div class="mt-3">
            {statusText ? <p class="text-sm text-ink" role="status">{statusText}</p> : null}
            <form method="post" action="/settings/gmail/import/preview" class="mt-2">
              <Button variant="secondary" disabled={!flagOn} aria-disabled={!flagOn ? 'true' : undefined}>{t('gmailImport.createPreview')}</Button>
            </form>
          </div>
        )}
      </section>
    </Card>
  );
};
