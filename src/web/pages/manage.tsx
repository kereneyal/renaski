/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { APP_VERSION } from '../../app-version';
import type { MessageKey } from '../../i18n/catalog';
import { t } from '../../i18n/t';
import { Icon, type IconName } from '../icons';
import { LanguageMenu } from '../language-menu';
import { Layout } from '../layout';
import { MANAGE_AREA, sectionsOf, type NavKey } from '../shell-nav';
import { Card, IconTile, PageHeader } from '../ui';

/** What each page of Manage is for, in a line; `manage` itself is this page and is not listed. */
const CARD: Partial<Record<NavKey, { icon: IconName; body: MessageKey }>> = {
  approvals: { icon: 'inbox', body: 'manage.card.approvals' },
  sources: { icon: 'download', body: 'manage.card.sources' },
  discovery: { icon: 'radar', body: 'manage.card.discovery' },
  runs: { icon: 'activity', body: 'manage.card.runs' },
  ai: { icon: 'chart-column', body: 'manage.card.ai' },
  activity: { icon: 'layers', body: 'manage.card.activity' },
  screen: { icon: 'users', body: 'manage.card.screen' },
  settings: { icon: 'settings', body: 'manage.card.settings' },
  help: { icon: 'circle-help', body: 'manage.card.help' },
};

/**
 * The way to everything that is not one of the five areas. On a phone it is
 * also where the menu's foot went: the language and the version.
 */
export const ManagePage: FC<{ employerMode: boolean }> = ({ employerMode }) => (
  <Layout title={t('nav.manage')} active="manage">
    <PageHeader title={t('nav.manage')} help="manage-sources-ai">{t('manage.intro')}</PageHeader>
    <ul class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {sectionsOf(MANAGE_AREA, { employerMode }).map((section) => {
        const card = CARD[section.key];
        if (!card) return null;
        return (
          <li class="min-w-0">
            <a href={section.href} class="flex h-full items-start gap-3 rounded-lg border border-line bg-surface-raised p-4 transition-colors duration-150 hover:bg-surface-overlay">
              <IconTile icon={card.icon} tone="neutral" class="h-9 w-9 shrink-0" />
              <span class="min-w-0">
                <span class="block text-entity text-ink">{t(section.label)}</span>
                <span class="mt-0.5 block text-note text-ink-muted">{t(card.body)}</span>
              </span>
              <span class="ms-auto shrink-0 self-center text-ink-faint rtl:rotate-180" aria-hidden="true">
                <Icon name="arrow-right" size={16} />
              </span>
            </a>
          </li>
        );
      })}
    </ul>
    <Card class="mt-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0">
          <p class="text-note text-ink-muted">{t('layout.local')}</p>
          <p class="text-meta text-ink-faint" translate="no">
            {t('brand.name')} v{APP_VERSION}
          </p>
        </div>
        <LanguageMenu variant="inline" />
      </div>
    </Card>
  </Layout>
);
