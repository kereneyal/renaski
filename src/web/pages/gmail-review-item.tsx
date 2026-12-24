/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Button, Card, Notice, PageHeader, SectionTitle } from '../ui';
import type { GmailReviewItem } from '../../mail/gmail-read';
import type { SuggestedApplication } from './gmail-settings';
import { t } from '../../i18n/t';

/** One item, fetched from Gmail for this response only. Nothing on this page is stored. */
export type GmailReviewItemState =
  | { status: 'found'; item: GmailReviewItem; suggestions: readonly SuggestedApplication[]; rowId: number }
  | { status: 'unavailable' | 'not-connected' | 'failed' };

export const GmailReviewItemPage: FC<{ state: GmailReviewItemState }> = ({ state }) => (
  <Layout title={t('gmail.review.openTitle')} active="settings">
    <PageHeader title={t('gmail.review.openTitle')} back={{ href: '/settings/gmail', label: t('gmail.title') }}>
      {t('gmail.review.fetchedNote')}
    </PageHeader>
    {state.status === 'found' ? (
      <Card>
        <SectionTitle>{state.item.mail.subject || t('gmail.noSubject')}</SectionTitle>
        <p class="text-sm text-ink-muted">{state.item.mail.from?.domain ?? t('gmail.unknownSender')} · {state.item.review.kind}</p>
        {state.suggestions.map((match) => <p class="mt-1 text-sm text-ink-muted">{t('gmail.matchSuggestion')} <a class="underline" href={`/jobs/${match.id}`}>{match.title}{match.company ? ` · ${match.company}` : ''}</a></p>)}
        <p class="mt-3 whitespace-pre-wrap text-sm text-ink">{state.item.mail.text}</p>
        {state.item.review.kind === 'job_alert'
          ? <form method="post" action={`/settings/gmail/review/${state.rowId}/jobs`} class="mt-4"><Button variant="secondary">{t('gmail.review.importJob')}</Button></form>
          : null}
      </Card>
    ) : (
      <Notice tone="warn">
        {state.status === 'unavailable' ? t('gmail.review.unavailable') : state.status === 'not-connected' ? t('gmail.review.notConnected') : t('gmail.review.failed')}
      </Notice>
    )}
  </Layout>
);
