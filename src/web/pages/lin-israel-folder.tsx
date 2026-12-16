/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { t } from '../../i18n/t';
import { Layout } from '../layout';
import { Button, Card, Code, Hint, PageHeader } from '../ui';

/**
 * The small, deliberately local bridge for Lin Israel exports.  It creates
 * no account, sends no request to Lin Israel and never clicks its export
 * button: the person downloads the CSV themselves, then the normal folder
 * source owns detecting and importing it.
 */
export const LinIsraelFolderPage: FC<{ folder: string; created: boolean }> = ({ folder, created }) => (
  <Layout title={t('linIsrael.title')} active="companies">
    <div class="max-w-2xl">
      <PageHeader title={t('linIsrael.title')} back={{ href: '/companies', label: t('nav.companies') }}>
        {t('linIsrael.intro')}
      </PageHeader>
      <Card>
        <p class="text-sm leading-6 text-ink-muted">{created ? t('linIsrael.created') : t('linIsrael.folderReady')}</p>
        <div class="mt-4 rounded-lg border border-line bg-surface-raised px-4 py-3">
          <div class="text-note font-medium text-ink-muted">{t('linIsrael.folder')}</div>
          <div class="mt-1 break-all"><Code>{folder}</Code></div>
        </div>
        {created ? (
          <>
            <ol class="mt-5 list-decimal space-y-2 ps-5 text-sm leading-6 text-ink-muted">
              <li>{t('linIsrael.step.download')}</li>
              <li>{t('linIsrael.step.move')}</li>
              <li>{t('linIsrael.step.confirm')}</li>
            </ol>
            <Hint class="mt-4">{t('linIsrael.localOnly')}</Hint>
            <form method="post" action="/companies/folder/lin-israel/check" class="mt-5">
              <Button>{t('linIsrael.checkCsv')}</Button>
            </form>
          </>
        ) : (
          <form method="post" action="/companies/folder/lin-israel" class="mt-5">
            <Button>{t('linIsrael.createFolder')}</Button>
          </form>
        )}
      </Card>
    </div>
  </Layout>
);
