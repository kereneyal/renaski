/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { ActionForm, Badge, Button, Hint, Notice, When } from '../ui';
import type { Tone } from '../format';
import { needsLook, reviewCounts, type ReviewFinding, type ReviewVerdict } from '../../claim-review/model';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * What a second reader found in the letter (ADR 1019): one line per factual
 * sentence and what backs it. Advice only; the letter is never changed here.
 */

export interface ClaimReviewView {
  findings: ReviewFinding[];
  needsLook: number;
  claimsGiven: number;
  model: string;
  createdAt: Date;
  /** The letter was edited since this review read it. */
  stale: boolean;
}

const VERDICT: Record<ReviewVerdict, { label: MessageKey; tone: Tone }> = {
  claim: { label: 'claimReview.verdict.claim', tone: 'ok' },
  resume: { label: 'claimReview.verdict.resume', tone: 'info' },
  overstated: { label: 'claimReview.verdict.overstated', tone: 'danger' },
  none: { label: 'claimReview.verdict.none', tone: 'warn' },
};

/** The sentences that want a look first, then the rest in the letter's order. */
function ordered(findings: readonly ReviewFinding[]): ReviewFinding[] {
  return [...findings.filter((f) => needsLook(f.verdict)), ...findings.filter((f) => !needsLook(f.verdict))];
}

export const ClaimReviewBlock: FC<{ jobId: number; letterId: number; review: ClaimReviewView | null; costHint: string | null }> = ({ jobId, letterId, review, costHint }) => {
  const counts = review ? reviewCounts(review.findings) : null;
  return (
    <div id="claim-review" class="scroll-mt-4 space-y-3 border-t border-line pt-4">
      <div class="flex flex-wrap items-center gap-3">
        <div class="text-label text-ink">{t('claimReview.title')}</div>
        {review && (
          <span class="text-meta text-ink-faint">
            <When at={review.createdAt} /> ·{' '}
            <span class="font-mono" translate="no">
              {review.model}
            </span>
          </span>
        )}
        <ActionForm action={`/jobs/${jobId}/cover/${letterId}/claims`} class="ms-auto">
          <Button variant="secondary" size="sm">
            {t(review ? 'claimReview.again' : 'claimReview.run')}
          </Button>
        </ActionForm>
      </div>
      <Hint>{t('claimReview.hint')}</Hint>
      {costHint && <Hint>{costHint}</Hint>}
      {review && review.stale && <Notice tone="warn">{t('claimReview.stale')}</Notice>}
      {review && review.claimsGiven === 0 && <Notice tone="warn">{t('claimReview.noClaims')}</Notice>}
      {review && counts && (
        <p class="text-sm text-ink">
          {t('claimReview.summary', { claim: counts.claim, resume: counts.resume, none: counts.none, overstated: counts.overstated })}
        </p>
      )}
      {review && review.findings.length > 0 && (
        <ul class="space-y-2">
          {ordered(review.findings).map((f) => (
            <li class="rounded-md border border-line p-3">
              <div class="flex flex-wrap items-center gap-2">
                <Badge tone={VERDICT[f.verdict].tone}>{t(VERDICT[f.verdict].label)}</Badge>
                {f.claimIds.map((id) => (
                  <a href={`/claims/${id}`} class="text-meta text-link hover:underline">
                    {t('claimReview.claimLink', { id })}
                  </a>
                ))}
                {f.overruled && <span class="text-meta text-ink-faint">{t('claimReview.overruled')}</span>}
              </div>
              {/* The letter's own sentence and the model's note: written in English, never translated. */}
              <p class="mt-1 text-sm text-ink" lang="en">
                “{f.sentence}”
              </p>
              {f.resumeQuote && (
                <p class="mt-1 text-note text-ink-muted" lang="en">
                  {t('claimReview.resumeSays')} “{f.resumeQuote}”
                </p>
              )}
              {f.why && (
                <p class="mt-1 text-note text-ink-muted" lang="en">
                  {f.why}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
