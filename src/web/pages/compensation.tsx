/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import {
  APIFY_MODES,
  COMP_SOURCES,
  mcpConfigSnippet,
  type CompBenchmarkItem,
  type CompanyCompSummary,
  type CompSource,
  type CompSyncConfig,
} from '../../compensation/model';
import type { ApifyTokenOrigin } from '../../compensation/store';
import { formatSalaryRange } from '../../currency';
import type { MessageKey } from '../../i18n/catalog';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import type { FlashMessage } from '../flash';
import { safeHref } from '../format';
import { Layout } from '../layout';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Code,
  ConfirmAction,
  Notice,
  Empty,
  Field,
  Flash,
  Hint,
  Input,
  PageHeader,
  SectionTitle,
  Select,
  Table,
  Tag,
  Td,
  Textarea,
  Tr, Money } from '../ui';

const SOURCE_LABEL: Record<CompSource, MessageKey> = {
  ratelys: 'comp.source.ratelys',
  levels_fyi: 'comp.source.levels_fyi',
  glassdoor: 'comp.source.glassdoor',
  linkedin: 'comp.source.linkedin',
  apify: 'comp.source.apify',
  import: 'comp.source.import',
  manual: 'comp.source.manual',
};

function sourceLabelOf(raw: string): string {
  const key = (COMP_SOURCES as readonly string[]).includes(raw) ? (raw as CompSource) : 'manual';
  return t(SOURCE_LABEL[key]);
}

const TOKEN_STATUS_KEY: Record<ApifyTokenOrigin, MessageKey> = {
  vault: 'comp.settings.tokenStatus.vault',
  env: 'comp.settings.tokenStatus.env',
  none: 'comp.settings.tokenStatus.none',
};

/**
 * Reusable Market Compensation & Leveling card shown on:
 * - `/compensation`
 * - `/jobs/:id` (Job detail page)
 * - `/targets/:id` (Target company page)
 */
export const CompSummaryCard: FC<{
  companyName: string;
  employerKey: string;
  summary: CompanyCompSummary | null;
  returnTo?: string;
  compact?: boolean;
}> = ({ companyName, employerKey, summary, returnTo, compact = false }) => (
  <Card class="mb-4" data-comp-card={employerKey}>
    <CardHeader
      title={t('comp.summary.title')}
      action={
        <div class="flex flex-wrap items-center gap-2">
          <form method="post" action="/compensation/sync" class="inline">
            <input type="hidden" name="companyName" value={companyName} />
            {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}
            <Button variant="secondary" size="sm">
              {t('comp.card.syncNow')}
            </Button>
          </form>
          <a href={`/compensation?company=${encodeURIComponent(employerKey)}`} class="text-note text-accent hover:underline">
            {t('comp.card.openAll')}
          </a>
        </div>
      }
      class="mb-3"
    />
    {!summary || summary.count === 0 ? (
      <Hint>{t('comp.empty.title')}</Hint>
    ) : (
      <div class="space-y-3">
        <div class="flex flex-wrap items-center gap-2 text-meta text-ink-muted">
          <span class="font-medium text-ink" translate="no">
            {summary.companyName}
          </span>
          <span>·</span>
          <span>{t('comp.summary.samples', { n: formatNumber(summary.count) })}</span>
          {summary.avgYearsExperience !== null && (
            <>
              <span>·</span>
              <span>{t('comp.summary.avgYoe', { n: formatNumber(summary.avgYearsExperience) })}</span>
            </>
          )}
        </div>
        <div class={`grid gap-2.5 ${compact ? 'grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-4'}`}>
          <div class="rounded-lg border border-line bg-surface-overlay p-3">
            <div class="text-label text-ink-muted">{t('comp.summary.medianTotal')}</div>
            <div class="mt-0.5 text-kpi tabular-nums text-ink" translate="no">
              <Money>{formatSalaryRange(summary.medianTotalUsd, null, 'USD', 'year')}</Money>
            </div>
            {summary.p25TotalUsd !== null && summary.p75TotalUsd !== null && (
              <div class="mt-0.5 text-note text-ink-faint" translate="no">
                <Money>{formatSalaryRange(summary.p25TotalUsd, summary.p75TotalUsd, 'USD', 'year')}</Money>
              </div>
            )}
          </div>
          <div class="rounded-lg border border-line bg-surface-overlay p-3">
            <div class="text-label text-ink-muted">{t('comp.summary.medianBase')}</div>
            <div class="mt-0.5 text-kpi tabular-nums text-ink" translate="no">
              <Money>{formatSalaryRange(summary.medianBaseUsd, null, 'USD', 'year')}</Money>
            </div>
          </div>
          <div class="rounded-lg border border-line bg-surface-overlay p-3">
            <div class="text-label text-ink-muted">{t('comp.summary.medianStock')}</div>
            <div class="mt-0.5 text-kpi tabular-nums text-ink" translate="no">
              <Money>{formatSalaryRange(summary.medianStockUsd, null, 'USD', 'year')}</Money>
            </div>
          </div>
          <div class="rounded-lg border border-line bg-surface-overlay p-3">
            <div class="text-label text-ink-muted">{t('comp.summary.medianBonus')}</div>
            <div class="mt-0.5 text-kpi tabular-nums text-ink" translate="no">
              <Money>{formatSalaryRange(summary.medianBonusUsd, null, 'USD', 'year')}</Money>
            </div>
          </div>
        </div>
        {summary.levels.length > 0 && (
          <div class="pt-1">
            <div class="mb-1.5 text-label text-ink">{t('comp.summary.byLevel')}</div>
            <div class="flex flex-wrap gap-2">
              {summary.levels.slice(0, compact ? 4 : 8).map((lvl) => (
                <div class="rounded-md border border-line bg-surface-overlay px-2.5 py-1.5 text-meta" translate="no">
                  <span class="font-semibold text-ink">{lvl.level}</span>
                  {' · '}
                  <span class="text-accent-strong"><Money>{formatSalaryRange(lvl.medianTotalUsd, null, 'USD', 'year')}</Money></span>
                  {' ('}
                  <span><Money>{formatSalaryRange(lvl.medianBaseUsd, null, 'USD', 'year')}</Money></span>
                  {lvl.medianStockUsd > 0 ? ` + RSU ${formatSalaryRange(lvl.medianStockUsd, null, 'USD', 'year')}` : ''}
                  {lvl.medianBonusUsd > 0 ? ` + ${formatSalaryRange(lvl.medianBonusUsd, null, 'USD', 'year')}` : ''}
                  {lvl.avgYearsExperience !== null ? ` · ${lvl.avgYearsExperience}y` : ''}
                  {')'}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    )}
  </Card>
);

export interface CompensationPageProps {
  items: CompBenchmarkItem[];
  companies: { employerKey: string; companyName: string; count: number }[];
  selectedCompany: string | null;
  searchQuery: string;
  summary: CompanyCompSummary | null;
  config: CompSyncConfig;
  tokenOrigin: ApifyTokenOrigin;
  /** Stored rows that are certainly Levels.fyi's, shown or hidden. */
  levelsFyiRows: number;
  inferredLevelsFyi: { rows: number; jobs: number };
  flash: FlashMessage | null;
}

export const CompensationPage: FC<CompensationPageProps> = ({
  items,
  companies,
  selectedCompany,
  searchQuery,
  summary,
  config,
  tokenOrigin,
  levelsFyiRows,
  inferredLevelsFyi,
  flash,
}) => {
  const activeCompanyName =
    companies.find((c) => c.employerKey === selectedCompany)?.companyName ?? selectedCompany ?? '';
  const snippet = mcpConfigSnippet(config.apifyActor);

  return (
    <Layout title={t('comp.title')} active="compensation">
      <PageHeader title={t('comp.title')}>
        <Hint>{t('comp.intro')}</Hint>
      </PageHeader>
      {levelsFyiRows > 0 && config.hideLevelsFyi ? (
        <Notice tone="warn">{t('comp.levelsFyi.hiddenNotice', { count: formatNumber(levelsFyiRows) })}</Notice>
      ) : null}
      {inferredLevelsFyi.rows + inferredLevelsFyi.jobs > 0 && config.hideInferredLevelsFyi ? (
        <Notice tone="warn">
          {t('comp.levelsFyi.inferredNotice', { rows: formatNumber(inferredLevelsFyi.rows), jobs: formatNumber(inferredLevelsFyi.jobs) })}
        </Notice>
      ) : null}
      <Flash flash={flash} />

      <Card class="mb-4">
        <SectionTitle>{t('comp.sync.title')}</SectionTitle>
        <Hint class="mb-3">{t('comp.sync.hint')}</Hint>
        <form method="post" action="/compensation/sync" class="flex flex-wrap items-end gap-3">
          <Field label={t('comp.sync.company')} class="min-w-[240px] flex-1">
            <Input name="companyName" value={activeCompanyName} required maxlength={200} dir="auto" />
          </Field>
          <Button>{t('comp.sync.button')}</Button>
        </form>
      </Card>

      {companies.length > 0 && (
        <div class="mb-4 flex flex-wrap items-center gap-1.5">
          <a
            href="/compensation"
            class={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-meta font-medium ${
              !selectedCompany
                ? 'border-accent bg-accent-soft text-accent-strong'
                : 'border-line bg-surface-raised text-ink-muted hover:border-line-strong hover:text-ink'
            }`}
          >
            {t('comp.filter.all')}
          </a>
          {companies.map((c) => (
            <a
              href={`/compensation?company=${encodeURIComponent(c.employerKey)}`}
              class={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-meta font-medium ${
                selectedCompany === c.employerKey
                  ? 'border-accent bg-accent-soft text-accent-strong'
                  : 'border-line bg-surface-raised text-ink-muted hover:border-line-strong hover:text-ink'
              }`}
            >
              <span translate="no">{c.companyName}</span>
              <span class="tabular-nums opacity-75" translate="no">
                {formatNumber(c.count)}
              </span>
            </a>
          ))}
        </div>
      )}

      {summary && (
        <CompSummaryCard
          companyName={summary.companyName}
          employerKey={summary.employerKey}
          summary={summary}
        />
      )}

      <Card class="mb-4">
        <form method="get" action="/compensation" class="flex flex-wrap items-end gap-3">
          {selectedCompany && <input type="hidden" name="company" value={selectedCompany} />}
          <Field label={t('comp.filter.search')} class="min-w-[240px] flex-1">
            <Input name="q" value={searchQuery} maxlength={200} dir="auto" />
          </Field>
          <Button variant="secondary">{t('comp.filter.apply')}</Button>
        </form>
      </Card>

      {items.length === 0 ? (
        <Empty title={t('comp.empty.title')}>{t('comp.empty.body')}</Empty>
      ) : (
        <Card flush class="mb-4">
          <Table
            columns={[
              t('comp.table.company'),
              t('comp.table.role'),
              t('comp.table.level'),
              t('comp.table.location'),
              t('comp.table.yoe'),
              t('comp.table.base'),
              t('comp.table.stock'),
              t('comp.table.bonus'),
              t('comp.table.total'),
              t('comp.table.source'),
              t('comp.table.actions'),
            ]}
            caption={t('comp.title')}
          >
            {items.map((item) => {
              const href = safeHref(item.sourceUrl);
              return (
                <Tr>
                  <Td>
                    <a
                      href={`/compensation?company=${encodeURIComponent(item.employerKey)}`}
                      class="font-medium text-ink hover:text-accent"
                      translate="no"
                    >
                      {item.companyName}
                    </a>
                  </Td>
                  <Td>
                    <span translate="no" dir="auto">
                      {item.roleTitle}
                    </span>
                  </Td>
                  <Td>{item.level ? <Tag><span translate="no">{item.level}</span></Tag> : '—'}</Td>
                  <Td>
                    <span translate="no" dir="auto">
                      {item.location ?? '—'}
                    </span>
                  </Td>
                  <Td>
                    <span translate="no">
                      {item.yearsExperience !== null ? `${item.yearsExperience}y` : '—'}
                    </span>
                  </Td>
                  <Td>
                    <span translate="no">
                      <Money>{formatSalaryRange(item.baseSalary, null, item.currency, 'year')}</Money>
                    </span>
                  </Td>
                  <Td>
                    <span translate="no">
                      <Money>{item.stockAnnual > 0 ? formatSalaryRange(item.stockAnnual, null, item.currency, 'year') : '—'}</Money>
                    </span>
                  </Td>
                  <Td>
                    <span translate="no">
                      <Money>{item.bonusAnnual > 0 ? formatSalaryRange(item.bonusAnnual, null, item.currency, 'year') : '—'}</Money>
                    </span>
                  </Td>
                  <Td>
                    <span class="font-semibold text-ink" translate="no">
                      <Money>{formatSalaryRange(item.totalComp, null, item.currency, 'year')}</Money>
                    </span>
                  </Td>
                  <Td>
                    {href ? (
                      <a href={href} target="_blank" rel="noreferrer" class="text-accent hover:underline">
                        {sourceLabelOf(item.source)}
                      </a>
                    ) : (
                      <Badge>{sourceLabelOf(item.source)}</Badge>
                    )}
                  </Td>
                  <Td>
                    <ConfirmAction
                      action={`/compensation/${item.id}/delete`}
                      label={t('comp.delete')}
                      confirm={t('comp.deleteConfirm')}
                      variant="ghost"
                      size="sm"
                    />
                  </Td>
                </Tr>
              );
            })}
          </Table>
        </Card>
      )}

      <div class="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <SectionTitle>{t('comp.import.title')}</SectionTitle>
          <Hint class="mb-3">{t('comp.import.hint')}</Hint>
          <form method="post" action="/compensation/import" class="space-y-3">
            <Field label={t('comp.sync.company')}>
              <Input name="defaultCompany" value={activeCompanyName} maxlength={200} dir="auto" />
            </Field>
            <Textarea name="payload" rows={6} required dir="ltr" translate="no" />
            <Button variant="secondary">{t('comp.import.button')}</Button>
          </form>
        </Card>

        <Card>
          <SectionTitle>{t('comp.manual.title')}</SectionTitle>
          <form method="post" action="/compensation/manual" class="grid gap-3 sm:grid-cols-2">
            <Field label={t('comp.table.company')}>
              <Input name="companyName" value={activeCompanyName} required maxlength={200} dir="auto" />
            </Field>
            <Field label={t('comp.table.role')}>
              <Input name="roleTitle" required maxlength={200} dir="auto" />
            </Field>
            <Field label={t('comp.table.level')}>
              <Input name="level" maxlength={80} dir="auto" />
            </Field>
            <Field label={t('comp.table.location')}>
              <Input name="location" maxlength={200} dir="auto" />
            </Field>
            <Field label={t('comp.table.base')}>
              <Input name="baseSalary" inputmode="numeric" required maxlength={15} />
            </Field>
            <Field label={t('comp.table.stock')}>
              <Input name="stockAnnual" inputmode="numeric" value="0" maxlength={15} />
            </Field>
            <Field label={t('comp.table.bonus')}>
              <Input name="bonusAnnual" inputmode="numeric" value="0" maxlength={15} />
            </Field>
            <Field label={t('comp.table.yoe')}>
              <Input name="yearsExperience" inputmode="decimal" maxlength={6} />
            </Field>
            <div class="sm:col-span-2">
              <Button variant="secondary">{t('comp.manual.save')}</Button>
            </div>
          </form>
        </Card>
      </div>

      <Card class="mt-4">
        <SectionTitle>{t('comp.settings.title')}</SectionTitle>
        <form method="post" action="/compensation/settings" class="mt-3 grid gap-3 sm:grid-cols-2">
          <div class="sm:col-span-2 space-y-2">
            <Checkbox name="autoSync" value="1" checked={config.autoSync}>
              {t('comp.settings.autoSync')}
            </Checkbox>
            <Checkbox name="ratelysEnabled" value="1" checked={config.ratelysEnabled}>
              {t('comp.settings.ratelysEnabled')}
            </Checkbox>
            <Checkbox name="apifyEnabled" value="1" checked={config.apifyEnabled}>
              {t('comp.settings.apifyEnabled')}
            </Checkbox>
            <Checkbox name="importJobs" value="1" checked={config.importJobs}>
              {t('comp.settings.importJobs')}
            </Checkbox>
            <Checkbox name="hideLevelsFyi" value="1" checked={config.hideLevelsFyi}>
              {t('comp.settings.hideLevelsFyi')}
            </Checkbox>
            <Checkbox name="hideInferredLevelsFyi" value="1" checked={config.hideInferredLevelsFyi}>
              {t('comp.settings.hideInferredLevelsFyi')}
            </Checkbox>
          </div>

          <Field label={t('comp.settings.ratelysUrl')}>
            <Input name="ratelysUrl" value={config.ratelysUrl} maxlength={500} dir="ltr" translate="no" />
          </Field>

          <Field label={t('comp.settings.apifyMode')}>
            <Select name="apifyMode">
              {APIFY_MODES.map((m) => (
                <option value={m} selected={config.apifyMode === m}>
                  {t(`comp.settings.mode.${m}` as MessageKey)}
                </option>
              ))}
            </Select>
          </Field>

          <Field label={t('comp.settings.apifyActor')}>
            <Input name="apifyActor" value={config.apifyActor} maxlength={200} dir="ltr" translate="no" />
          </Field>

          <Field label={t('comp.settings.maxItems')}>
            <Input name="maxItemsPerSync" inputmode="numeric" value={String(config.maxItemsPerSync)} maxlength={5} />
          </Field>

          <Field
            label={t('comp.settings.apifyToken')}
            hint={t(TOKEN_STATUS_KEY[tokenOrigin])}
            class="sm:col-span-2"
          >
            <Input name="apifyToken" type="password" autocomplete="off" maxlength={300} dir="ltr" translate="no" />
          </Field>

          <div class="sm:col-span-2">
            <Button>{t('comp.settings.save')}</Button>
          </div>
        </form>

        {snippet ? (
          <div class="mt-5 border-t border-line pt-4">
            <div class="mb-2 text-label text-ink">{t('comp.settings.mcpSnippet')}</div>
            <pre class="overflow-x-auto rounded-md border border-line bg-surface-overlay p-3 font-mono text-meta text-ink" translate="no">
              <Code>{snippet}</Code>
            </pre>
          </div>
        ) : null}
      </Card>
    </Layout>
  );
};
