/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Button, Card, Field, Flash, Input, Notice, PageHeader, SectionTitle } from '../ui';
import type { FlashMessage } from '../flash';
import type { GmailScanConfig } from '../../mail/gmail-config';
import type { GmailConnectionStatus } from '../../mail/gmail-connection';
import type { GmailReviewItem } from '../../mail/gmail-read';
import { t } from '../../i18n/t';

export interface SuggestedApplication { id: number; title: string; company: string | null; }

export const GmailSettingsPage: FC<{ config: GmailScanConfig; connection: GmailConnectionStatus; hasClientSecret: boolean; items: readonly GmailReviewItem[]; suggestions: ReadonlyMap<string, readonly SuggestedApplication[]>; flash?: FlashMessage | null }> = ({ config, connection, hasClientSecret, items, suggestions, flash }) => (
  <Layout title={t('gmail.title')} active="settings">
    <PageHeader title={t('gmail.title')} back={{ href: '/settings?tab=notifications', label: t('nav.settings') }}>
      {t('gmail.intro')}
    </PageHeader>
    <Flash flash={flash} />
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
    {items.length > 0 ? <Card class="mt-4"><SectionTitle>{t('gmail.reviewResults')}</SectionTitle><p class="text-sm text-ink-muted">{t('gmail.reviewIntro')}</p><ul class="mt-3 space-y-3">{items.map((item) => <li class="border-t border-line pt-3"><p class="font-medium text-ink">{item.mail.subject || t('gmail.noSubject')}</p><p class="text-sm text-ink-muted">{item.mail.from?.domain ?? t('gmail.unknownSender')} · {item.review.kind}</p>{(suggestions.get(item.gmailId) ?? []).map((match) => <p class="mt-1 text-sm text-ink-muted">{t('gmail.matchSuggestion')} <a class="underline" href={`/jobs/${match.id}`}>{match.title}{match.company ? ` · ${match.company}` : ''}</a></p>)}</li>)}</ul></Card> : null}
    {items.some((item) => item.review.kind === 'job_alert') ? <form method="post" action="/settings/gmail/review-jobs" class="mt-4"><Button variant="secondary">{t('gmail.reviewJobs')}</Button></form> : null}
  </Layout>
);
