/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { LevelsConnectionStatus } from '../../levels/connection';
import { SALARY_TYPES, TIME_RANGES, type SalaryType, type TimeRange } from '../../levels/model';
import type { LevelsResult } from '../../levels/session';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import type { FlashMessage } from '../flash';
import { Button, Card, Empty, Field, Flash, Hint, Input, Notice, PageHeader, SectionTitle, Select, Table, When } from '../ui';
import { Layout } from '../layout';

/** Where Levels.fyi takes access requests (www.levels.fyi/api-access). */
const ACCESS_URL = 'https://www.levels.fyi/api-access';

const SALARY_LABEL: Record<SalaryType, MessageKey> = {
  total_compensation: 'levels.salary.totalCompensation',
  base_salary: 'levels.salary.baseSalary',
  avg_annual_stock_grant_value: 'levels.salary.stock',
  avg_annual_bonus_value: 'levels.salary.bonus',
  total_cash: 'levels.salary.totalCash',
  tc_first_year: 'levels.salary.firstYear',
};
const RANGE_LABEL: Record<TimeRange, MessageKey> = {
  '0-12': 'levels.range.m12',
  '0-6': 'levels.range.m6',
  '0-24': 'levels.range.m24',
  '0-60': 'levels.range.m60',
};

const amount = (n: number | undefined): string => (n === undefined ? '—' : formatNumber(Math.round(n)));

export interface LevelsPageProps {
  connection: LevelsConnectionStatus;
  result: LevelsResult | null;
  flash?: FlashMessage | null;
}

export const LevelsPage: FC<LevelsPageProps> = ({ connection, result, flash }) => {
  const query = result?.query;
  return (
    <Layout title={t('levels.title')} active="settings">
      <PageHeader title={t('levels.title')} back={{ href: '/settings?tab=notifications', label: t('nav.settings') }}>
        {t('levels.intro')}
      </PageHeader>
      <Flash flash={flash} />
      <Notice tone="warn" class="mb-4">{t('levels.readOnly')}</Notice>

      <Card class="mb-4">
        <SectionTitle>{t('levels.keyTitle')}</SectionTitle>
        {connection.hasKey ? (
          <div class="grid gap-3">
            <p class="text-sm text-ink">{t('levels.keySaved')} <When at={connection.savedAt} /></p>
            <form method="post" action="/settings/levels/forget" class="flex flex-wrap items-center gap-3">
              <Button variant="secondary">{t('levels.forgetKey')}</Button>
              <Hint>{t('levels.forgetHint')}</Hint>
            </form>
          </div>
        ) : (
          <form method="post" action="/settings/levels/key" class="grid gap-3">
            <p class="text-sm text-ink-muted">
              {t('levels.noKey')}{' '}
              <a href={ACCESS_URL} target="_blank" rel="noopener noreferrer" class="text-link underline">{t('levels.requestAccess')}</a>
            </p>
            <div class="flex flex-wrap items-end gap-2">
              <Field label={t('levels.keyLabel')} hint={t('levels.keyHint')} class="min-w-[16rem] flex-1">
                <Input type="password" name="apiKey" autocomplete="off" spellcheck="false" required mono />
              </Field>
              <Button>{t('levels.saveKey')}</Button>
            </div>
          </form>
        )}
      </Card>

      <Card class="mb-4">
        <SectionTitle>{t('levels.queryTitle')}</SectionTitle>
        <form method="post" action="/settings/levels/pull" class="grid gap-3 sm:grid-cols-2">
          <Field label={t('levels.jobFamily')} hint={t('levels.jobFamilyHint')}>
            <Input type="text" name="jobFamilySlug" value={query?.jobFamilySlug ?? 'software-engineer'} required mono translate="no" />
          </Field>
          <Field label={t('levels.locations')} hint={t('levels.locationsHint')}>
            <Input type="text" name="locationSlugs" value={query?.locationSlugs.join(', ') ?? ''} required mono translate="no" />
          </Field>
          <Field label={t('levels.salaryType')}>
            <Select name="salaryType">
              {SALARY_TYPES.map((s) => <option value={s} selected={(query?.salaryType ?? 'total_compensation') === s}>{t(SALARY_LABEL[s])}</option>)}
            </Select>
          </Field>
          <Field label={t('levels.timeRange')}>
            <Select name="timeRange">
              {TIME_RANGES.map((r) => <option value={r} selected={(query?.timeRange ?? '0-12') === r}>{t(RANGE_LABEL[r])}</option>)}
            </Select>
          </Field>
          <div class="flex flex-wrap items-center gap-3 sm:col-span-2">
            <Button disabled={!connection.hasKey}>{t('levels.pull')}</Button>
            {connection.hasKey ? null : <Hint>{t('levels.pullNeedsKey')}</Hint>}
          </div>
        </form>
      </Card>

      {result ? (
        <Card class="mb-4" flush>
          <div class="p-5 pb-3">
            <SectionTitle>{t('levels.resultTitle')}</SectionTitle>
            <p class="text-note text-ink-muted" data-ui="hint">
              <span translate="no">{result.query.jobFamilySlug} · {result.query.locationSlugs.join(', ')}</span>
              {' · '}{t(SALARY_LABEL[result.query.salaryType])} · {t(RANGE_LABEL[result.query.timeRange])}
              {' · '}{t('levels.resultRead')} <When at={result.readAt} />
            </p>
            <Hint class="mt-1">{t('levels.unitNote')}</Hint>
          </div>
          {result.rows.length === 0 ? (
            <div class="p-5 pt-0"><Empty title={t('levels.noRows')} bare>{t('levels.noRowsWhy')}</Empty></div>
          ) : (
            <Table caption={t('levels.resultTitle')} columns={[t('levels.col.level'), t('levels.col.samples'), t('levels.col.p25'), t('levels.col.p50'), t('levels.col.p75'), t('levels.col.p90')]}>
              {result.rows.map((row) => (
                <tr>
                  <td class="px-2.5 py-2.5 ps-3.5 sm:ps-5" translate="no">{row.level}{row.secondaryLevelName ? ` · ${row.secondaryLevelName}` : ''}</td>
                  <td class="px-2.5 py-2.5">{formatNumber(row.sampleSize)}</td>
                  <td class="px-2.5 py-2.5">{amount(row.p25)}</td>
                  <td class="px-2.5 py-2.5 font-medium">{amount(row.p50)}</td>
                  <td class="px-2.5 py-2.5">{amount(row.p75)}</td>
                  <td class="px-2.5 py-2.5 pe-3.5 sm:pe-5">{amount(row.p90)}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      ) : null}

      <Hint>{t('levels.mcpNote')}</Hint>
    </Layout>
  );
};
