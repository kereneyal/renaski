/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Button, Card, Field, Flash, Input, Notice, PageHeader, SectionTitle, Select } from '../ui';
import type { FlashMessage } from '../flash';
import { formatNumber } from '../../i18n/format';
import { ACTIVITY_RETENTION_CHOICES, DISMISSED_RETENTION_CHOICES, ERASE_WORD } from '../../backup/lifecycle';
import { t } from '../../i18n/t';

/*
 * Your data (ADR 1018, spec §9.4): take everything with you, choose how
 * long the activity log and dismissed postings stay, delete everything.
 */

export const DataPage: FC<{ retention: { activityDays: number | null; dismissedDays: number }; events: number; flash?: FlashMessage | null }> = ({ retention, events, flash }) => (
  <Layout title={t('data.title')} active="settings">
    <PageHeader title={t('data.title')} back={{ href: '/settings?tab=general', label: t('nav.settings') }}>
      {t('data.intro')}
    </PageHeader>
    <Flash flash={flash} />

    <Card class="mb-4" id="export">
      <SectionTitle>{t('data.export.title')}</SectionTitle>
      <p class="text-sm text-ink-muted">{t('data.export.desc')}</p>
      <Notice tone="warn" class="mt-3">
        {t('data.export.clear')}
      </Notice>
      <div class="mt-3">
        <Button href="/settings/data/export.json" variant="secondary">
          {t('data.export.button')}
        </Button>
      </div>
      <p class="mt-3 text-note text-ink-muted" data-ui="hint">
        {t('data.export.backupHint')}
      </p>
    </Card>

    <Card class="mb-4" id="retention">
      <SectionTitle>{t('data.retention.title')}</SectionTitle>
      <form method="post" action="/settings/data/retention" class="grid gap-3 sm:grid-cols-2">
        <Field label={t('data.retention.activity')} hint={t('data.retention.activityHint', { n: formatNumber(events) })}>
          <Select name="activityDays">
            {ACTIVITY_RETENTION_CHOICES.map((d) => (
              <option value={d === null ? '' : String(d)} selected={retention.activityDays === d}>
                {d === null ? t('data.retention.forever') : t('data.retention.days', { n: d })}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('data.retention.dismissed')} hint={t('data.retention.dismissedHint')}>
          <Select name="dismissedDays">
            {DISMISSED_RETENTION_CHOICES.map((d) => (
              <option value={String(d)} selected={retention.dismissedDays === d}>
                {t('data.retention.days', { n: d })}
              </option>
            ))}
          </Select>
        </Field>
        <div>
          <Button>{t('data.retention.save')}</Button>
        </div>
      </form>
    </Card>

    <Card id="erase">
      <SectionTitle>{t('data.erase.title')}</SectionTitle>
      <Notice tone="danger">{t('data.erase.desc')}</Notice>
      <p class="mt-3 text-note text-ink-muted" data-ui="hint">
        {t('data.erase.rest')}
      </p>
      <form method="post" action="/settings/data/erase" class="mt-3 flex flex-wrap items-end gap-3">
        <Field label={t('data.erase.type', { word: ERASE_WORD })}>
          <Input name="confirm" autocomplete="off" required />
        </Field>
        <Button variant="danger">{t('data.erase.button')}</Button>
      </form>
    </Card>
  </Layout>
);
