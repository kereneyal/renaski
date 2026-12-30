/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { DiscoverFitEvaluation } from '../../generated/prisma/client';
import { ActionForm, Badge, Button, Disclosure, FitBadge } from '../ui';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import {
  DiscoverFitBreakdownSchema,
  type DiscoverFitBand,
  type DiscoverFitBreakdown,
  type DiscoverFitConfidence,
} from '../../discover/fit';
import { DiscoverDeepEvalOutputSchema } from '../../discover/deep-eval';
import type { DeepEvalPreviewResult } from '../../discover/deep-eval-service';
import type { DiscoverResultWithListing } from '../../discover/store';

export const FIT_BAND_KEY: Record<DiscoverFitBand, MessageKey> = {
  strong: 'discover.fit.band.strong',
  good: 'discover.fit.band.good',
  partial: 'discover.fit.band.partial',
  weak: 'discover.fit.band.weak',
  insufficient_evidence: 'discover.fit.band.insufficient_evidence',
};

export const FIT_BAND_TONE: Record<DiscoverFitBand, 'ok' | 'warn' | 'danger' | 'neutral'> = {
  strong: 'ok',
  good: 'ok',
  partial: 'warn',
  weak: 'danger',
  insufficient_evidence: 'warn',
};

const FIT_CONFIDENCE_KEY: Record<DiscoverFitConfidence, MessageKey> = {
  high: 'discover.fit.confidence.high',
  medium: 'discover.fit.confidence.medium',
  low: 'discover.fit.confidence.low',
};

const FIT_REASON_CODES = new Set<string>([
  'reason.title_exact',
  'reason.role_history_match',
  'reason.leadership_match',
  'reason.seniority_match',
  'reason.seniority_near',
  'reason.skills_match',
  'reason.domain_match',
  'reason.evidence_backed',
  'reason.location_match',
  'reason.workplace_match',
  'gap.title_mismatch',
  'gap.seniority_mismatch',
  'gap.skills_missing',
  'gap.no_confirmed_evidence',
  'gap.location_mismatch',
  'gap.workplace_mismatch',
  'gap.language_mismatch',
  'unknown.title_missing',
  'unknown.seniority_unspecified',
  'unknown.description_missing',
  'unknown.no_career_master',
  'unknown.location_unknown',
  'unknown.workmode_unspecified',
  'constraint.location_mismatch',
  'constraint.workplace_mismatch',
  'constraint.language_mismatch',
  // ADR 1083: an occupation profile's parts.
  'reason.occupation_match',
  'reason.occupation_guess',
  'reason.occupation_family',
  'reason.no_experience_needed',
  'reason.experience_meets',
  'reason.degree_meets',
  'reason.no_degree_needed',
  'reason.license_held',
  'gap.occupation_mismatch',
  'gap.experience_short',
  'gap.degree_required',
  'gap.license_unlisted',
  'gap.license_missing',
  'unknown.occupation_guessed',
  'unknown.occupation_unclassified',
  'unknown.experience_unspecified',
  'unknown.experience_unstated',
  'unknown.degree_unstated',
  'unknown.degree_unspecified',
  'constraint.license_missing',
]);

/** A stored fit reason code in the reader's language; an unknown code is shown as stored. */
export function translateFitCode(code: string): string {
  if (!FIT_REASON_CODES.has(code)) return code;
  return t(`discover.fit.${code}` as MessageKey);
}

function buildPreviewHref(returnHref: string, resultId: number): string {
  const sep = returnHref.includes('?') ? '&' : '?';
  return `${returnHref}${sep}deepEvalPreviewId=${resultId}`;
}

function formatMicroUsd(microUsd: number): string {
  const dollars = microUsd / 1_000_000;
  return `$${dollars < 0.01 ? dollars.toFixed(4) : dollars.toFixed(2)}`;
}

export const ResultFitCell: FC<{
  item: DiscoverResultWithListing;
  returnHref?: string;
  deepEval?: DiscoverFitEvaluation | null;
  deepEvalPreview?: DeepEvalPreviewResult | null;
  deepEvalPreviewId?: number | null;
}> = ({ item, returnHref = '/discover', deepEval = null, deepEvalPreview = null, deepEvalPreviewId = null }) => {
  const parsed = item.fitBreakdown ? DiscoverFitBreakdownSchema.safeParse(item.fitBreakdown) : null;
  const breakdown: DiscoverFitBreakdown | null = parsed?.success ? parsed.data : null;
  const band: DiscoverFitBand | null =
    item.fitBand && item.fitBand in FIT_BAND_KEY ? (item.fitBand as DiscoverFitBand) : null;
  const confidence: DiscoverFitConfidence | null =
    item.fitConfidence && item.fitConfidence in FIT_CONFIDENCE_KEY
      ? (item.fitConfidence as DiscoverFitConfidence)
      : null;

  if (item.fitScore == null || !band || !breakdown) {
    return <Badge tone="neutral">{t('discover.fit.pending')}</Badge>;
  }

  const occupationModel = breakdown.model === 'occupation';
  const componentRows: Array<{ label: string; score: number; max: number }> = [
    // An occupation profile's first two parts are its occupation and the listing's requirements (ADR 1083).
    {
      label: t(occupationModel ? 'discover.fit.component.occupation' : 'discover.fit.component.titleRole'),
      ...breakdown.components.titleRole,
    },
    {
      label: t(occupationModel ? 'discover.fit.component.requirements' : 'discover.fit.component.seniorityLeadership'),
      ...breakdown.components.seniorityLeadership,
    },
    { label: t('discover.fit.component.skillsDomain'), ...breakdown.components.skillsDomain },
    { label: t('discover.fit.component.evidenceBacking'), ...breakdown.components.evidenceBacking },
    { label: t('discover.fit.component.locationWorkLanguage'), ...breakdown.components.locationWorkLanguage },
  ];

  const topPositives = breakdown.positiveReasons.slice(0, 3);
  const topConcerns = [...breakdown.gapReasons, ...breakdown.unknownReasons].slice(0, 2);

  return (
    <div class="space-y-1.5" data-fit-band={band} data-fit-score={item.fitScore}>
      <div class="flex flex-wrap items-center gap-1.5">
        {band !== 'insufficient_evidence' && <FitBadge score={item.fitScore} />}
        <Badge tone={FIT_BAND_TONE[band]}>{t(FIT_BAND_KEY[band])}</Badge>
        {confidence && <Badge tone="neutral">{t(FIT_CONFIDENCE_KEY[confidence])}</Badge>}
      </div>

      {breakdown.hardConstraintCodes.length > 0 && (
        <div class="flex flex-wrap gap-1">
          {breakdown.hardConstraintCodes.map((code) => (
            <Badge tone="danger" wrap>
              {translateFitCode(code)}
            </Badge>
          ))}
        </div>
      )}

      {topPositives.length > 0 && (
        <ul class="space-y-0.5 text-meta text-ink-muted">
          {topPositives.map((code) => (
            <li>+ {translateFitCode(code)}</li>
          ))}
        </ul>
      )}

      {topConcerns.length > 0 && (
        <ul class="space-y-0.5 text-meta text-ink-faint">
          {topConcerns.map((code) => (
            <li>• {translateFitCode(code)}</li>
          ))}
        </ul>
      )}

      <Disclosure summary={t('discover.fit.why')}>
        <div class="space-y-2 pt-1 text-meta text-ink-muted">
          <div class="space-y-1">
            {componentRows.map((comp) => (
              <div class="flex items-center justify-between gap-2">
                <span>{comp.label}</span>
                <span class="tabular-nums text-ink">
                  {formatNumber(comp.score)}/{formatNumber(comp.max)}
                </span>
              </div>
            ))}
          </div>
          <div class="text-ink-faint">
            {t('discover.fit.evidenceRefs', {
              items: breakdown.evidenceRefs.careerItemIds.length,
              claims: breakdown.evidenceRefs.claimIds.length,
            })}
          </div>
          <div class="text-ink-faint">{t('discover.fit.disclaimer')}</div>
          <DeepEvalSection
            item={item}
            returnHref={returnHref}
            deepEval={deepEval}
            deepEvalPreview={deepEvalPreview}
            deepEvalPreviewId={deepEvalPreviewId}
          />
        </div>
      </Disclosure>
    </div>
  );
};

const DeepEvalSection: FC<{
  item: DiscoverResultWithListing;
  returnHref: string;
  deepEval: DiscoverFitEvaluation | null;
  deepEvalPreview: DeepEvalPreviewResult | null;
  deepEvalPreviewId: number | null;
}> = ({ item, returnHref, deepEval, deepEvalPreview, deepEvalPreviewId }) => {
  const previewHref = buildPreviewHref(returnHref, item.id);
  const parsedOutput =
    deepEval?.status === 'SUCCEEDED' && deepEval.output
      ? DiscoverDeepEvalOutputSchema.safeParse(deepEval.output)
      : null;
  const output = parsedOutput?.success ? parsedOutput.data : null;
  const showingPreview = deepEvalPreview != null && deepEvalPreviewId === item.id;
  const isStale =
    Boolean(deepEvalPreview?.ok && deepEval && deepEval.fingerprint !== deepEvalPreview.fingerprint) ||
    Boolean(deepEval && item.fitFingerprint && deepEval.fitFingerprint !== item.fitFingerprint);

  return (
    <div class="space-y-1.5 border-t border-line pt-2" data-deep-eval-result-id={item.id}>
      {output && (
        <div class="space-y-1.5 rounded border border-line bg-surface-muted/40 p-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <Badge tone="info">{t('discover.deepEval.badge')}</Badge>
            <Badge tone="neutral">{`${deepEval!.provider} / ${deepEval!.model}`}</Badge>
            {isStale && <Badge tone="warn">{t('discover.deepEval.stale')}</Badge>}
          </div>
          <p class="text-ink">{output.overallAssessment}</p>
          {output.strengths.length > 0 && (
            <div>
              <div class="text-label text-ink">{t('discover.deepEval.strengths')}</div>
              <ul class="space-y-0.5">
                {output.strengths.map((s) => (
                  <li>
                    + {s.statement}{' '}
                    <span class="text-ink-faint">
                      [
                      {[
                        ...s.careerItemIds.map((id) => `#${id}`),
                        ...s.claimIds.map((id) => `C#${id}`),
                      ].join(', ')}
                      ]
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {output.gaps.length > 0 && (
            <div>
              <div class="text-label text-ink">{t('discover.deepEval.gaps')}</div>
              <ul class="space-y-0.5">
                {output.gaps.map((g) => (
                  <li>• {g}</li>
                ))}
              </ul>
            </div>
          )}
          {output.unknownsQuestions.length > 0 && (
            <div>
              <div class="text-label text-ink">{t('discover.deepEval.unknowns')}</div>
              <ul class="space-y-0.5">
                {output.unknownsQuestions.map((q) => (
                  <li>? {q}</li>
                ))}
              </ul>
            </div>
          )}
          {output.recommendedEmphasis.length > 0 && (
            <div>
              <div class="text-label text-ink">{t('discover.deepEval.emphasis')}</div>
              <ul class="space-y-0.5">
                {output.recommendedEmphasis.map((e) => (
                  <li>→ {e}</li>
                ))}
              </ul>
            </div>
          )}
          {output.warnings.length > 0 && (
            <div class="flex flex-wrap gap-1">
              {output.warnings.map((w) => (
                <Badge tone="warn" wrap>
                  {w}
                </Badge>
              ))}
            </div>
          )}
          <div class="text-ink-faint">
            {t('discover.deepEval.limitations')}: {output.limitations}
          </div>
        </div>
      )}

      {deepEval?.status === 'RUNNING' && (
        <div class="rounded border border-line p-2 text-ink-muted">
          {t('discover.deepEval.running')}
        </div>
      )}

      {deepEval?.status === 'FAILED' && (
        <div class="rounded border border-line p-2 text-ink-muted">
          {t('discover.deepEval.failed')}
        </div>
      )}

      {showingPreview && deepEvalPreview && (
        <div class="space-y-1.5 rounded border border-line p-2" data-deep-eval-consent="required">
          {deepEvalPreview.ok ? (
            <>
              <div class="text-label text-ink">{t('discover.deepEval.previewTitle')}</div>
              <div>
                {t('discover.deepEval.previewJob', {
                  title: deepEvalPreview.listingTitle,
                  company: deepEvalPreview.employerName,
                })}
              </div>
              <div>
                {t('discover.deepEval.previewSummary', {
                  items: deepEvalPreview.sentItemsCount,
                  claims: deepEvalPreview.sentClaimsCount,
                  chars: deepEvalPreview.descriptionChars,
                })}
              </div>
              <div>
                {t('discover.deepEval.previewProvider', {
                  provider: deepEvalPreview.provider,
                  model: deepEvalPreview.model,
                })}
              </div>
              <div>
                {t('discover.deepEval.previewTokens', {
                  input: deepEvalPreview.estimatedMaxInputTokens,
                  output: deepEvalPreview.estimatedMaxOutputTokens,
                })}
              </div>
              <div>
                {deepEvalPreview.estimatedMaxCostMicroUsd != null
                  ? t('discover.deepEval.previewCost', {
                      cost: formatMicroUsd(deepEvalPreview.estimatedMaxCostMicroUsd),
                    })
                  : t('discover.deepEval.previewCostIncluded')}
              </div>
              <div class="text-ink-faint">{t('discover.deepEval.noAtsNotice')}</div>
              <div class="text-ink-faint">{t('discover.deepEval.advisoryNotice')}</div>
              <div class="flex flex-wrap items-center gap-2 pt-1">
                <ActionForm action={`/discover/results/${item.id}/deep-eval`}>
                  <input type="hidden" name="confirmed" value="1" />
                  <input type="hidden" name="consentToken" value={deepEvalPreview.consentToken} />
                  <input type="hidden" name="idempotencyKey" value={deepEvalPreview.idempotencyKey} />
                  {output && <input type="hidden" name="rerun" value="1" />}
                  <input type="hidden" name="returnTo" value={returnHref} />
                  <Button type="submit" variant="primary">
                    {t('discover.deepEval.confirmRun')}
                  </Button>
                </ActionForm>
                <a href={returnHref} class="text-meta text-ink-muted hover:underline">
                  {t('discover.deepEval.cancel')}
                </a>
              </div>
            </>
          ) : (
            <div class="text-ink-muted">
              {deepEvalPreview.reason === 'budget_exhausted'
                ? t('discover.deepEval.budgetExhausted')
                : t('discover.deepEval.aiDisabled')}
            </div>
          )}
        </div>
      )}

      {!showingPreview && deepEval?.status !== 'RUNNING' && (
        <div>
          <a href={previewHref} class="text-meta text-link hover:underline">
            {deepEval?.status === 'FAILED'
              ? t('discover.deepEval.retry')
              : output
                ? t('discover.deepEval.rerun')
                : t('discover.deepEval.action')}
          </a>
        </div>
      )}
    </div>
  );
};
