/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Button, Card, Field, Flash, Input, Notice, PageHeader, SectionTitle } from '../ui';
import type { FlashMessage } from '../flash';
import type { GmailScanConfig } from '../../mail/gmail-config';
import type { GmailConnectionStatus } from '../../mail/gmail-connection';
import type { GmailAutomaticState } from '../../mail/gmail-daily';
import type { ReviewListRow, ReviewListSummary } from '../../mail/gmail-review-store';
import { formatDateTime } from '../../i18n/format';
import { t } from '../../i18n/t';
import { GmailImportApprovalPanel, type ImportPanelProps } from './gmail-import-approval';

export interface SuggestedApplication { id: number; title: string; company: string | null; }

/** What the automatic read is, and what it last did. Counts and a status only: no mail content. */
export interface GmailAutomaticView {
  state: GmailAutomaticState;
  hour: number;
  timezone: string;
  last: { startedAt: Date; status: string; messages: number | null; added: number | null } | null;
  review: ReviewListSummary;
}

const automaticLine = (automatic: GmailAutomaticView): string => {
  if (automatic.state === 'off') return t('gmail.auto.off');
  if (automatic.state === 'no-query') return t('gmail.auto.noQuery');
  if (automatic.state === 'waiting') return t('gmail.auto.waiting');
  if (automatic.state === 'needs-manual') return t('gmail.auto.needsManual');
  return t('gmail.auto.on', { hour: String(automatic.hour).padStart(2, '0') });
};

const lastRunLine = ({ last, timezone }: GmailAutomaticView): string => {
  if (!last) return t('gmail.auto.never');
  const when = formatDateTime(last.startedAt, { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' });
  const result = last.status === 'RUNNING'
    ? t('gmail.auto.resultRunning')
    : last.status === 'OK'
      ? t('gmail.auto.resultOk', { messages: last.messages ?? 0, added: last.added ?? 0 })
      : t('gmail.auto.resultFailed');
  return t('gmail.auto.last', { when, result });
};

export const GmailSettingsPage: FC<{ config: GmailScanConfig; connection: GmailConnectionStatus; hasClientSecret: boolean; rows: readonly ReviewListRow[]; automatic: GmailAutomaticView; flash?: FlashMessage | null; importPanel?: ImportPanelProps }> = ({ config, connection, hasClientSecret, rows, automatic, flash, importPanel }) => (
  <Layout title={t('gmail.title')} active="settings">
    <PageHeader title={t('gmail.title')} back={{ href: '/settings?tab=notifications', label: t('nav.settings') }}>
      {t('gmail.intro')}
    </PageHeader>
    <Flash flash={flash} />
    <Card class="mb-4">
      <SectionTitle>{t('gmail.auto.title')}</SectionTitle>
      <p class="text-sm text-ink">{automaticLine(automatic)}</p>
      <p class="mt-2 text-sm text-ink-muted">{lastRunLine(automatic)}</p>
      <p class="mt-2 text-sm text-ink-muted">{t('gmail.review.kept', { total: automatic.review.total, unseen: automatic.review.unseen })}</p>
    </Card>
    {importPanel ? <GmailImportApprovalPanel props={importPanel} /> : null}
    <Card class="mb-4">
      <SectionTitle>{t('gmail.connection')}</SectionTitle>
      <p class="text-sm text-ink-muted">{connection.connected ? t('gmail.connected') : t('gmail.disconnected')}</p>
      {connection.connected
        ? <div class="mt-3"><form method="post" action="/settings/gmail/disconnect"><Button variant="secondary">{t('gmail.disconnect')}</Button></form><p class="mt-2 text-meta text-ink-muted">{t('gmail.disconnectHint')}</p></div>
        : <div class="mt-3"><form method="post" action="/settings/gmail/connect"><Button disabled={config.clientId.length === 0}>{t('gmail.connect')}</Button></form></div>}
      <Notice tone="warn" class="mt-3">{t('gmail.readOnly')}</Notice>
      {connection.connected ? <form method="post" action="/settings/gmail/scan" class="mt-3"><Button disabled={config.query.length === 0}>{t('gmail.scan')}</Button></form> : null}
    </Card>
    <Card>
      <SectionTitle>{t('gmail.whatToSearch')}</SectionTitle>
      <p class="text-sm text-ink-muted">{t('gmail.searchIntro')}</p>
      <form method="post" action="/settings/gmail" class="mt-4 space-y-4">
        <Field label={t('gmail.clientIdLabel')} hint={t('gmail.clientIdHint')}>
          <Input name="clientId" value={config.clientId} maxlength={512} placeholder={t('gmail.clientIdPlaceholder')} dir="ltr" />
        </Field>
        <Field label={t('gmail.clientSecretLabel')} hint={hasClientSecret ? t('gmail.clientSecretSaved') : t('gmail.clientSecretNew')}>
          <Input name="clientSecret" type="password" maxlength={4096} placeholder={hasClientSecret ? t('gmail.clientSecretSavedPlaceholder') : t('gmail.clientSecretPlaceholder')} dir="ltr" autocomplete="off" />
        </Field>
        <Field label={t('gmail.queryLabel')} hint={t('gmail.queryHint')}>
          <Input name="query" value={config.query} maxlength={1000} placeholder={t('gmail.queryPlaceholder')} dir="ltr" />
        </Field>
        <Field label={t('gmail.maxLabel')} hint={t('gmail.maxHint')}>
          <Input name="maxMessages" value={String(config.maxMessages)} type="number" min="1" max="50" />
        </Field>
        <label class="flex items-center gap-2 text-sm text-ink"><input type="checkbox" name="dailyEnabled" value="yes" checked={config.dailyEnabled} /> {t('gmail.daily')}</label>
        <Button>{t('gmail.save')}</Button>
      </form>
    </Card>
    <Card class="mt-4">
      <SectionTitle>{t('gmail.reviewResults')}</SectionTitle>
      <p class="text-sm text-ink-muted">{t('gmail.review.listIntro')}</p>
      {rows.length === 0
        ? <p class="mt-3 text-sm text-ink-muted">{t('gmail.review.none')}</p>
        : <ul class="mt-3 space-y-3">{rows.map((row) => <li class="border-t border-line pt-3"><p class="text-sm text-ink">{row.kind} · {row.receivedAt ? formatDateTime(row.receivedAt, { timeZone: automatic.timezone, dateStyle: 'medium' }) : t('gmail.review.noDate')}{row.seen ? '' : ` · ${t('gmail.review.new')}`}</p><a class="mt-1 inline-block text-sm underline" href={`/settings/gmail/review/${row.id}`}>{t('gmail.review.open')}</a></li>)}</ul>}
    </Card>
  </Layout>
);
