/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { taskLabel } from '../../ai-tasks';
import { effectiveMode, UPDATE_INTERVALS, type AdaptiveSettings } from '../../adaptive-ai/activation';
import type { CostMode } from '../../adaptive-ai/policy';
import type { LocalRecommendation } from '../../adaptive-ai/select';
import type { HardwareTier } from '../../adaptive-ai/hardware';
import type { MessageKey } from '../../i18n/catalog';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import { Layout } from '../layout';
import { Button, Card, Checkbox, Hint, More, Notice, PageHeader, Radio, Select } from '../ui';

/*
 * The adaptive engine on the AI tab (ADR 1060 phase 2): one form for the
 * switch, the cost mode, the three consents and the update preference, and
 * a page the "Check this computer" POST renders — read from the machine at
 * that press, stored nowhere. Nothing here downloads, and nothing is sent.
 */

const MODE_TITLE: Record<CostMode, MessageKey> = {
  'free-first': 'adaptive.mode.freeFirst',
  'local-only': 'adaptive.mode.localOnly',
  balanced: 'adaptive.mode.balanced',
};
const MODE_DESC: Record<CostMode, MessageKey> = {
  'free-first': 'adaptive.mode.freeFirst.desc',
  'local-only': 'adaptive.mode.localOnly.desc',
  balanced: 'adaptive.mode.balanced.desc',
};

export const AdaptiveAiForm: FC<{ settings: AdaptiveSettings }> = ({ settings }) => {
  const inForce = effectiveMode(settings);
  return (
    <form method="post" action="/settings/ai/adaptive" class="space-y-4">
      <Checkbox name="enabled" checked={settings.enabled}>
        {t('adaptive.enabled')}
      </Checkbox>
      <fieldset class="space-y-2">
        <legend class="text-label text-ink">{t('adaptive.mode')}</legend>
        {(['free-first', 'local-only', 'balanced'] as const).map((mode) => (
          <Radio name="mode" value={mode} checked={settings.mode === mode} title={t(MODE_TITLE[mode])}>
            {t(MODE_DESC[mode])}
          </Radio>
        ))}
      </fieldset>
      <fieldset class="space-y-1">
        <legend class="text-label text-ink">{t('adaptive.consent')}</legend>
        <div>
          <Checkbox name="consentCloud" checked={settings.consent.cloud}>
            {t('adaptive.consent.cloud')}
          </Checkbox>
        </div>
        <div>
          <Checkbox name="consentPaid" checked={settings.consent.paid}>
            {t('adaptive.consent.paid')}
          </Checkbox>
        </div>
        <div>
          <Checkbox name="consentDownloads" checked={settings.consent.downloads}>
            {t('adaptive.consent.downloads')}
          </Checkbox>
        </div>
      </fieldset>
      <label class="block text-label text-ink">
        {t('adaptive.updates')}
        <Select name="checkEveryDays" class="mt-1 block">
          {UPDATE_INTERVALS.map((d) => (
            <option value={String(d)} selected={settings.updates.checkEveryDays === d}>
              {t('adaptive.updates.every', { days: d })}
            </option>
          ))}
        </Select>
      </label>
      {settings.enabled && inForce !== settings.mode && <Notice tone="warn">{t('adaptive.inForce', { mode: t(MODE_TITLE[inForce]) })}</Notice>}
      <Hint>{t('adaptive.budgetNote')}</Hint>
      <div class="flex flex-wrap gap-3">
        <Button variant="secondary">{t('adaptive.save')}</Button>
        <Button variant="ghost" formaction="/settings/ai/adaptive/check">
          {t('adaptive.check')}
        </Button>
      </div>
      <More>{t('adaptive.more')}</More>
    </form>
  );
};

const TIER: Record<HardwareTier, MessageKey> = { low: 'adaptive.tier.low', mid: 'adaptive.tier.mid', high: 'adaptive.tier.high' };

export interface AdaptiveCheckProps {
  machine: string;
  tier: HardwareTier;
  budgetGb: number;
  engines: string[];
  recommendations: LocalRecommendation[];
}

export const AdaptiveCheckPage: FC<AdaptiveCheckProps> = ({ machine, tier, budgetGb, engines, recommendations }) => (
  <Layout title={t('adaptive.check.title')} active="settings">
    <div class="max-w-3xl">
      <PageHeader title={t('adaptive.check.title')} back={{ href: '/settings?tab=ai#adaptive', label: t('nav.settings') }}>
        {t('adaptive.check.intro')}
      </PageHeader>
      <Card>
        <p class="text-sm text-ink" translate="no" lang="en">
          {machine}
        </p>
        <p class="mt-1 text-sm text-ink-muted">
          {t(TIER[tier])} · {t('adaptive.check.budget', { gb: formatNumber(budgetGb) })}
        </p>
        <p class="mt-1 text-sm text-ink-muted">
          {engines.length > 0 ? t('adaptive.check.engines', { count: engines.length }) : t('adaptive.check.noEngine')}{' '}
          <span translate="no">{engines.join(' · ')}</span>
        </p>
        <table class="mt-4 w-full text-sm">
          <thead>
            <tr class="text-start text-meta text-ink-faint">
              <th class="py-1 text-start">{t('adaptive.check.task')}</th>
              <th class="py-1 text-start">{t('adaptive.check.language')}</th>
              <th class="py-1 text-start">{t('adaptive.check.model')}</th>
            </tr>
          </thead>
          <tbody>
            {recommendations.map((r) => (
              <tr class="border-t border-line">
                <td class="py-1.5">{taskLabel(r.task)}</td>
                <td class="py-1.5">{r.language === 'he' ? t('adaptive.check.hebrew') : t('adaptive.check.english')}</td>
                <td class="py-1.5">
                  {r.model === null ? (
                    t('adaptive.check.none')
                  ) : (
                    <>
                      <span translate="no">{r.model}</span>{' '}
                      <span class="text-ink-muted">
                        {r.installed ? t('adaptive.check.installed') : t('adaptive.check.download', { gb: formatNumber(r.downloadGb ?? 0) })}
                      </span>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Hint class="mt-4">{t('adaptive.check.nothingDownloaded')}</Hint>
      </Card>
    </div>
  </Layout>
);
