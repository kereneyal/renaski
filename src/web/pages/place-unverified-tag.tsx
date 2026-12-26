/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { WorkplaceCode } from '../../location';
import { t } from '../../i18n/t';
import { Badge } from '../ui';
import { placeUnverifiedReason } from '../place-unverified';

type Props = {
  job: { workplace: WorkplaceCode; countries: readonly string[]; regions: readonly string[] };
  searches: readonly { countries: string[]; regions: string[]; residence: string | null }[];
  /** The whole sentence beside the tag (a job page); a list row keeps it in the tooltip. */
  long?: boolean;
};

/** "Location unverified" (ADR 1078): its own tag, never the fit column's "Not scored". */
export const PlaceUnverifiedTag: FC<Props> = ({ job, searches, long = false }) => {
  const reason = placeUnverifiedReason(job, searches);
  if (reason === null) return null;
  return (
    <div class="mt-0.5" data-place-unverified="1">
      <span title={reason}>
        <Badge tone="warn">{t('job.placeUnverified.badge')}</Badge>
      </span>
      {long && <p class="mt-1 text-note text-ink-muted">{reason}</p>}
    </div>
  );
};
