/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { ActionForm, Badge, Button, Card, CardHeader, CompanyName, Empty, FitBadge, Select, When, latinLang } from '../ui';
import { safeHref } from '../format';
import { sourceLabel } from '../source-names';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { DISMISS_REASONS, type DismissReason } from '../../discover/lifecycle';
import { DiscoverFitBreakdownSchema, type DiscoverFitBand } from '../../discover/fit';
import type { DailyReviewView, DiscoverResultWithListing } from '../../discover/store';
import { FIT_BAND_KEY, FIT_BAND_TONE, translateFitCode } from './discover-fit';

/*
 * The daily review (`discover/daily-review.ts`) drawn above the Discover list:
 * a greeting, what the last finished scan found, and up to ten cards, each
 * with the three decisions the list already offers — Save to pipeline
 * ("Interested"), Mark seen ("Later") and Dismiss with a reason. No new
 * action: every button posts to the route the list uses.
 */

/** Reasons a card shows for the fit; the stored breakdown has more, the list shows them. */
const REVIEW_POSITIVES = 2;

export const REASON_KEY: Record<DismissReason, MessageKey> = {
  wrong_role: 'discover.reason.wrong_role',
  wrong_seniority: 'discover.reason.wrong_seniority',
  salary: 'discover.reason.salary',
  location: 'discover.reason.location',
  company: 'discover.reason.company',
  missing_requirement: 'discover.reason.missing_requirement',
  already_applied: 'discover.reason.already_applied',
  duplicate: 'discover.reason.duplicate',
  other: 'discover.reason.other',
};

const ReviewCard: FC<{ item: DiscoverResultWithListing; profileId: number; returnHref: string }> = ({
  item,
  profileId,
  returnHref,
}) => {
  const { listing } = item;
  const parsed = item.fitBreakdown ? DiscoverFitBreakdownSchema.safeParse(item.fitBreakdown) : null;
  const breakdown = parsed?.success ? parsed.data : null;
  const band = item.fitBand && item.fitBand in FIT_BAND_KEY ? (item.fitBand as DiscoverFitBand) : null;
  const positives = breakdown?.positiveReasons.slice(0, REVIEW_POSITIVES) ?? [];
  const concern = breakdown ? (breakdown.hardConstraintCodes[0] ?? breakdown.gapReasons[0] ?? null) : null;
  const sources = [...new Set(listing.sources.map((s) => sourceLabel(s.provider)))].join(' + ');
  const postingHref = safeHref(listing.canonicalUrl);
  const caseFile = listing.savedJob ? `/jobs/${listing.savedJob.id}/file` : null;
  const titleId = `review-title-${item.id}`;

  return (
    <li class="rounded-md border border-line bg-surface-raised p-3" aria-labelledby={titleId}>
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0 space-y-0.5">
          <div id={titleId} class="text-entity text-ink" translate="no" lang={latinLang(listing.title)}>
            {listing.title}
          </div>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-note text-ink-muted">
            <CompanyName name={listing.employerName} />
            {sources && <span class="text-meta text-ink-faint">· {sources}</span>}
            <span class="text-meta text-ink-faint">
              · {t('discover.review.found')} <When at={item.firstMatchedAt} />
            </span>
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-1.5">
          {item.fitScore != null && band !== 'insufficient_evidence' && <FitBadge score={item.fitScore} />}
          {band ? (
            <Badge tone={FIT_BAND_TONE[band]}>{t(FIT_BAND_KEY[band])}</Badge>
          ) : (
            <Badge tone="neutral">{t('discover.fit.pending')}</Badge>
          )}
        </div>
      </div>

      {(positives.length > 0 || concern) && (
        <ul class="mt-2 space-y-0.5 text-meta text-ink-muted">
          {positives.map((code) => (
            <li>
              <span aria-hidden="true">+ </span>
              {translateFitCode(code)}
            </li>
          ))}
          {concern && (
            <li class="text-warn">
              {t('discover.review.concern')} {translateFitCode(concern)}
            </li>
          )}
        </ul>
      )}

      <div class="mt-3 flex flex-wrap items-center gap-1.5">
        <ActionForm
          action={`/discover/listings/${listing.id}/save`}
          hidden={{ profileId, returnTo: returnHref, stay: '1' }}
          once
        >
          <Button variant="primary" size="sm">
            {t('discover.review.action.interested')}
          </Button>
        </ActionForm>
        <ActionForm action={`/discover/results/${item.id}/state`} hidden={{ action: 'seen', returnTo: returnHref }}>
          <Button variant="secondary" size="sm">
            {t('discover.review.action.later')}
          </Button>
        </ActionForm>
        <form method="post" action={`/discover/results/${item.id}/state`} class="inline-flex flex-wrap items-center gap-1">
          <input type="hidden" name="action" value="dismiss" />
          <input type="hidden" name="returnTo" value={returnHref} />
          <Select name="reason" required aria-label={t('discover.action.dismissReasonLabel')} class="!w-auto !py-1 text-meta">
            <option value="">{t('discover.review.reasonPrompt')}</option>
            {DISMISS_REASONS.map((reason) => (
              <option value={reason}>{t(REASON_KEY[reason])}</option>
            ))}
          </Select>
          <Button variant="ghost" size="sm">
            {t('discover.review.action.dismiss')}
          </Button>
        </form>
        <span class="ms-auto flex items-center gap-3 text-meta">
          {caseFile && (
            <a href={caseFile} class="text-ink-faint hover:text-ink hover:underline">
              {t('discover.review.caseFile')}
            </a>
          )}
          {postingHref && (
            <a href={postingHref} target="_blank" rel="noopener noreferrer" class="text-ink-faint hover:text-ink hover:underline">
              {t('discover.action.sourceLink')}
            </a>
          )}
        </span>
      </div>
    </li>
  );
};

export const DailyReviewCard: FC<{
  view: DailyReviewView;
  greeting: string | null;
  profileId: number;
  returnHref: string;
  dismissedHref: string;
}> = ({ view, greeting, profileId, returnHref, dismissedHref }) => {
  const { review } = view;
  return (
    <Card class="mb-6" id="daily-review">
      <CardHeader title={t('discover.review.title')} />
      <div class="space-y-1">
        {greeting && <p class="text-section text-ink">{greeting}</p>}
        <p class="text-sm text-ink">
          {review.found === 0
            ? t('discover.review.summaryNone')
            : t('discover.review.summary', {
                found: review.found,
                strong: review.strong,
                possible: review.possible,
                other: review.other,
              })}
        </p>
        <p class="text-meta text-ink-faint">
          {t('discover.review.finished')} <When at={review.finishedAt} />
          {' · '}
          {t('discover.review.counts', { scanned: review.scanned, shown: review.cards.length, waiting: review.waiting })}
        </p>
      </div>

      {review.cards.length === 0 ? (
        <Empty bare title={t('discover.review.empty.title')}>
          {t('discover.review.empty.body')}
        </Empty>
      ) : (
        <>
          <ul class="mt-3 space-y-2">
            {review.cards.map((item) => (
              <ReviewCard item={item} profileId={profileId} returnHref={returnHref} />
            ))}
          </ul>
          <p class="mt-3 text-meta text-ink-faint">
            {t('discover.review.restoreHint')}{' '}
            <a href={dismissedHref} class="hover:text-ink hover:underline">
              {t('discover.review.restoreLink')}
            </a>
          </p>
        </>
      )}
    </Card>
  );
};
