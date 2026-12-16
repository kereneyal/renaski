/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { MessageKey } from '../../i18n/catalog';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import {
  DIMENSION_KEYS,
  DIMENSION_MAX,
  type DimensionKey,
  type ScanDelta,
} from '../../linkedin/model';
import type { LinkedInScanRecord } from '../../linkedin/store';
import type { FlashMessage } from '../flash';
import { Layout } from '../layout';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmAction,
  Empty,
  Field,
  Flash,
  Hint,
  PageHeader,
  SectionTitle,
  Table,
  Tag,
  Td,
  Textarea,
  Tr,
  When,
} from '../ui';

const DIMENSION_LABEL: Record<DimensionKey, MessageKey> = {
  experience: 'linkedin.dim.experience',
  headline: 'linkedin.dim.headline',
  about: 'linkedin.dim.about',
  skills: 'linkedin.dim.skills',
  consistency: 'linkedin.dim.consistency',
  completeness: 'linkedin.dim.completeness',
};

function scoreTone(score: number): {
  badgeTone: 'danger' | 'warn' | 'ok';
  statusKey: MessageKey;
  strokeClass: string;
  barClass: string;
} {
  if (score >= 80) {
    return {
      badgeTone: 'ok',
      statusKey: 'linkedin.status.green',
      strokeClass: 'text-good',
      barClass: 'bg-good',
    };
  }
  if (score >= 60) {
    return {
      badgeTone: 'warn',
      statusKey: 'linkedin.status.amber',
      strokeClass: 'text-warn',
      barClass: 'bg-warn',
    };
  }
  return {
    badgeTone: 'danger',
    statusKey: 'linkedin.status.red',
    strokeClass: 'text-danger',
    barClass: 'bg-danger',
  };
}

const RadialScoreBadge: FC<{ score: number }> = ({ score }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const radius = 50;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;
  const { badgeTone, statusKey, strokeClass } = scoreTone(clamped);

  return (
    <div class="flex flex-col items-center gap-2">
      <div class="relative flex h-32 w-32 items-center justify-center">
        <svg class="h-32 w-32 -rotate-90 transform" viewBox="0 0 120 120" aria-hidden="true">
          <circle
            cx="60"
            cy="60"
            r={radius}
            fill="none"
            stroke="currentColor"
            stroke-width="10"
            class="text-line"
          />
          <circle
            cx="60"
            cy="60"
            r={radius}
            fill="none"
            stroke="currentColor"
            stroke-width="10"
            stroke-linecap="round"
            stroke-dasharray={String(circumference)}
            stroke-dashoffset={String(dashOffset)}
            class={strokeClass}
          />
        </svg>
        <div class="absolute inset-0 flex flex-col items-center justify-center" translate="no">
          <span class="text-kpi tabular-nums text-ink">{clamped}</span>
          <span class="text-meta text-ink-muted">/ 100</span>
        </div>
      </div>
      <Badge tone={badgeTone}>{t(statusKey)}</Badge>
    </div>
  );
};

export interface LinkedInPageProps {
  selected: LinkedInScanRecord | null;
  history: LinkedInScanRecord[];
  delta: ScanDelta | null;
  flash: FlashMessage | null;
}

export const LinkedInPage: FC<LinkedInPageProps> = ({ selected, history, delta, flash }) => (
  <Layout title={t('linkedin.title')} active="linkedin">
    <PageHeader title={t('linkedin.title')}>
      <Hint>{t('linkedin.intro')}</Hint>
    </PageHeader>
    <Flash flash={flash} />

    <Card class="mb-4">
      <SectionTitle>{t('linkedin.upload.title')}</SectionTitle>
      <Hint class="mb-3">{t('linkedin.upload.tooltip')}</Hint>
      <form
        method="post"
        action="/linkedin/scan"
        enctype="multipart/form-data"
        class="space-y-3"
      >
        <Field label={t('linkedin.upload.fileLabel')}>
          <input
            type="file"
            name="file"
            multiple
            accept=".pdf,application/pdf,.csv,text/csv,.txt,text/plain"
            class="block w-full cursor-pointer rounded-md border border-dashed border-control bg-surface-overlay px-3 py-3 text-sm text-ink file:me-3 file:rounded-md file:border-0 file:bg-accent-soft file:px-3 file:py-1.5 file:text-label file:text-accent-strong hover:border-accent"
          />
        </Field>
        <Field label={t('linkedin.upload.textLabel')}>
          <Textarea name="rawText" rows={5} dir="auto" translate="no" />
        </Field>
        <Button>{t('linkedin.upload.submit')}</Button>
      </form>
    </Card>

    {selected && (
      <>
        <Card class="mb-4" data-linkedin-scorecard={selected.version}>
          <CardHeader
            title={t('linkedin.scorecard.title')}
            action={
              <div class="flex flex-wrap items-center gap-2 text-meta text-ink-muted">
                <Tag>{t('linkedin.scorecard.version', { version: formatNumber(selected.version) })}</Tag>
                {delta && (
                  <Badge tone={delta.scoreDelta > 0 ? 'ok' : delta.scoreDelta < 0 ? 'danger' : 'neutral'}>
                    {delta.scoreDelta > 0
                      ? t('linkedin.scorecard.deltaPos', {
                          delta: formatNumber(delta.scoreDelta),
                          prev: formatNumber(delta.previousVersion),
                        })
                      : delta.scoreDelta < 0
                        ? t('linkedin.scorecard.deltaNeg', {
                            delta: formatNumber(delta.scoreDelta),
                            prev: formatNumber(delta.previousVersion),
                          })
                        : t('linkedin.scorecard.deltaZero', { prev: formatNumber(delta.previousVersion) })}
                  </Badge>
                )}
                <span class="font-mono" translate="no">
                  {t('linkedin.scorecard.hash', { hash: selected.fileHash.slice(0, 12) })}
                </span>
              </div>
            }
            class="mb-4"
          />

          <div class="grid gap-6 md:grid-cols-[180px_1fr] md:items-center">
            <RadialScoreBadge score={selected.totalScore} />

            <div class="space-y-3">
              {delta && delta.resolvedIssues.length > 0 && (
                <div class="rounded-md border border-line bg-surface-overlay px-3 py-2 text-note text-good">
                  {t('linkedin.scorecard.resolvedCount', { n: formatNumber(delta.resolvedIssues.length) })}
                </div>
              )}

              {DIMENSION_KEYS.map((key) => {
                const dim = selected.dimensions[key] ?? {
                  key,
                  score: 0,
                  maxScore: DIMENSION_MAX[key],
                  deducted: DIMENSION_MAX[key],
                };
                const pct = Math.max(0, Math.min(100, Math.round((dim.score / dim.maxScore) * 100)));
                const dimDelta = delta?.dimensionDeltas[key] ?? 0;
                const { barClass } = scoreTone(pct);

                return (
                  <div class="space-y-1" data-dimension={key}>
                    <div class="flex items-center justify-between text-note">
                      <span class="font-medium text-ink">{t(DIMENSION_LABEL[key])}</span>
                      <span class="tabular-nums text-ink-muted" translate="no">
                        <strong class="text-ink">{dim.score}</strong> / {dim.maxScore}
                        {dimDelta !== 0 && (
                          <span class={dimDelta > 0 ? 'ms-1.5 text-good' : 'ms-1.5 text-danger'}>
                            ({dimDelta > 0 ? `+${dimDelta}` : dimDelta})
                          </span>
                        )}
                      </span>
                    </div>
                    <div class="h-2 w-full overflow-hidden rounded-full bg-surface-overlay">
                      <div class={`h-full rounded-full ${barClass}`} style={`width: ${pct}%`} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div class="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-meta text-ink-muted">
            <span class="font-medium text-ink">{t('linkedin.parsed.title')}:</span>
            {selected.parsed.name && (
              <Tag>
                <span translate="no">{selected.parsed.name}</span>
              </Tag>
            )}
            {selected.parsed.location && (
              <Tag>
                <span translate="no">{selected.parsed.location}</span>
              </Tag>
            )}
            <span>{t('linkedin.parsed.rolesCount', { n: formatNumber(selected.parsed.experience.length) })}</span>
            <span>·</span>
            <span>{t('linkedin.parsed.skillsCount', { n: formatNumber(selected.parsed.skills.length) })}</span>
            <span>·</span>
            <span>{t('linkedin.parsed.educationCount', { n: formatNumber(selected.parsed.education.length) })}</span>
            <span>·</span>
            <span>{t('linkedin.parsed.linksCount', { n: formatNumber(selected.parsed.links.length) })}</span>
          </div>
        </Card>

        <Card class="mb-4">
          <SectionTitle>{t('linkedin.actions.title')}</SectionTitle>
          <Hint class="mb-3">{t('linkedin.actions.subtitle')}</Hint>

          {selected.issues.length === 0 ? (
            <Empty bare title={t('linkedin.actions.empty')} />
          ) : (
            <ul class="space-y-3" data-linkedin-issues>
              {selected.issues.map((issue) => (
                <li
                  class="rounded-lg border border-line bg-surface-overlay p-3.5"
                  data-issue-id={issue.id}
                >
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-2">
                      <Badge tone="danger">
                        {t('linkedin.actions.penalty', { pts: formatNumber(issue.pointsDeducted) })}
                      </Badge>
                      <Tag>{t(DIMENSION_LABEL[issue.dimension])}</Tag>
                      <span class="text-label text-ink" translate="no">
                        {issue.sectionContext}
                      </span>
                    </div>
                    {issue.careerMasterReference && (
                      <Badge tone="ok">{t('linkedin.actions.cmVerifiedBadge')}</Badge>
                    )}
                  </div>

                  <p class="mt-2 text-sm text-ink" translate="no">
                    {issue.description}
                  </p>

                  {issue.careerMasterReference ? (
                    <div class="mt-2.5 rounded-md border border-accent bg-accent-soft p-3">
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="text-label text-accent-strong">
                          {t('linkedin.actions.cmVerifiedBadge')} ·{' '}
                          <span translate="no">
                            {t('linkedin.actions.cmSource', {
                              source: issue.careerMasterReference.evidenceSource,
                            })}
                          </span>
                        </span>
                        <button
                          type="button"
                          data-copy-text={issue.careerMasterReference.verifiedText}
                          onclick="navigator.clipboard?.writeText(this.getAttribute('data-copy-text') || '')"
                          class="rounded border border-accent bg-surface-raised px-2.5 py-1 text-meta font-medium text-accent-strong hover:bg-surface-overlay"
                        >
                          {t('linkedin.actions.copyFix')}
                        </button>
                      </div>
                      <p class="mt-1.5 text-sm font-medium text-ink" translate="no">
                        "{issue.careerMasterReference.verifiedText}"
                      </p>
                      {issue.suggestedFix && (
                        <p class="mt-1 text-meta text-ink-muted" translate="no">
                          {issue.suggestedFix}
                        </p>
                      )}
                    </div>
                  ) : (
                    issue.suggestedFix && (
                      <div class="mt-2 rounded-md border border-line bg-surface-raised px-3 py-2 text-note text-ink-muted">
                        <span class="font-medium text-ink">{t('linkedin.actions.suggestedFix')}: </span>
                        <span translate="no">{issue.suggestedFix}</span>
                      </div>
                    )
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card class="mb-4">
          <CardHeader
            title={t('linkedin.draft.title')}
            action={
              <form method="post" action={`/linkedin/${selected.id}/draft`} class="inline">
                <Button variant="secondary" size="sm">
                  {t('linkedin.draft.button')}
                </Button>
              </form>
            }
            class="mb-2"
          />
          <Hint class="mb-3">{t('linkedin.draft.subtitle')}</Hint>

          {selected.draftHeadline && selected.draftAbout && (
            <div class="space-y-3 border-t border-line pt-3">
              <div>
                <div class="mb-1 flex items-center justify-between">
                  <span class="text-label text-ink">{t('linkedin.draft.headlineLabel')}</span>
                  <button
                    type="button"
                    data-copy-text={selected.draftHeadline}
                    onclick="navigator.clipboard?.writeText(this.getAttribute('data-copy-text') || '')"
                    class="text-meta text-accent hover:underline"
                  >
                    {t('linkedin.actions.copyFix')}
                  </button>
                </div>
                <pre
                  class="whitespace-pre-wrap rounded-md border border-line bg-surface-overlay p-3 font-sans text-sm text-ink"
                  translate="no"
                  dir="auto"
                >
                  {selected.draftHeadline}
                </pre>
              </div>

              <div>
                <div class="mb-1 flex items-center justify-between">
                  <span class="text-label text-ink">{t('linkedin.draft.aboutLabel')}</span>
                  <button
                    type="button"
                    data-copy-text={selected.draftAbout}
                    onclick="navigator.clipboard?.writeText(this.getAttribute('data-copy-text') || '')"
                    class="text-meta text-accent hover:underline"
                  >
                    {t('linkedin.actions.copyFix')}
                  </button>
                </div>
                <pre
                  class="whitespace-pre-wrap rounded-md border border-line bg-surface-overlay p-3 font-sans text-sm text-ink"
                  translate="no"
                  dir="auto"
                >
                  {selected.draftAbout}
                </pre>
              </div>

              {selected.draftModel && (
                <div class="text-meta text-ink-faint" translate="no">
                  {t('linkedin.draft.modelNote', { model: selected.draftModel })}
                </div>
              )}
            </div>
          )}
        </Card>
      </>
    )}

    {history.length > 0 && (
      <Card flush>
        <div class="px-5 pt-4">
          <SectionTitle>{t('linkedin.history.title')}</SectionTitle>
          <div class="mt-3 mb-4 flex items-end gap-2 overflow-x-auto pb-1">
            {[...history].reverse().map((h) => {
              const { barClass } = scoreTone(h.totalScore);
              const heightPx = Math.max(12, Math.round((h.totalScore / 100) * 64));
              return (
                <a
                  href={`/linkedin?scan=${h.id}`}
                  class="flex flex-col items-center gap-1 rounded px-2 py-1 hover:bg-surface-overlay"
                  translate="no"
                >
                  <span class="text-meta font-medium tabular-nums text-ink">{h.totalScore}</span>
                  <div class=" flex h-16 w-6 items-end rounded bg-surface-overlay">
                    <div class={`w-full rounded ${barClass}`} style={`height: ${heightPx}px`} />
                  </div>
                  <span class="text-meta text-ink-muted">v{h.version}</span>
                </a>
              );
            })}
          </div>
        </div>

        <Table
          columns={[
            t('linkedin.history.col.version'),
            t('linkedin.history.col.date'),
            t('linkedin.history.col.source'),
            t('linkedin.history.col.score'),
            t('linkedin.history.col.issues'),
            t('linkedin.history.col.actions'),
          ]}
          caption={t('linkedin.history.title')}
        >
          {history.map((h) => {
            const { badgeTone } = scoreTone(h.totalScore);
            return (
              <Tr>
                <Td>
                  <span class="font-medium text-ink" translate="no">
                    v{h.version}
                  </span>
                </Td>
                <Td>
                  <When at={h.createdAt} />
                </Td>
                <Td>
                  {h.filename ? (
                    <span translate="no">{h.filename}</span>
                  ) : (
                    t('linkedin.history.pasted')
                  )}
                </Td>
                <Td>
                  <Badge tone={badgeTone}>
                    <span translate="no">{h.totalScore} / 100</span>
                  </Badge>
                </Td>
                <Td>
                  <span translate="no">{formatNumber(h.issuesCount)}</span>
                </Td>
                <Td>
                  <div class="flex items-center gap-2">
                    <a
                      href={`/linkedin?scan=${h.id}`}
                      class="text-note text-accent hover:underline"
                    >
                      {t('linkedin.history.view')}
                    </a>
                    <ConfirmAction
                      action={`/linkedin/${h.id}/delete`}
                      label={t('linkedin.history.delete')}
                      confirm={t('linkedin.history.deleteConfirm')}
                      variant="ghost"
                      size="sm"
                    />
                  </div>
                </Td>
              </Tr>
            );
          })}
        </Table>
      </Card>
    )}
  </Layout>
);
