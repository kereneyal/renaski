/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, CardHeader, Disclosure, Empty, Hint, HistoryChip, Notice, PageHeader, StatusBadge, Tag, When, latinLang } from '../ui';
import { formatDuration, formatStamp } from '../format';
import { formatNumber } from '../../i18n/format';
import { healthLabel } from '../health-label';
import { sourceLabel } from '../source-names';
import { wordedSource } from '../source-groups';
import { displayZoneLabel } from '../display-zone';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { isFailureStatus, QUIET_STREAK, SILENT_DAYS, type FetchStatus } from '../../fetchers/source-health';
import { DETAIL_TICKS, TICK_DAYS, type HubTotals, type NextStep, type Show, type SourceRow, type SourceState, type Tick } from '../../source-hub/model';
import type { RecentJob, SourceDetail } from '../../source-hub/store';
import type { UserMarkets } from '../../source-catalog/markets';
import { FOLDED_GROUPS, OPEN_GROUPS, type CatalogOffer, type Chip, type ChipKind, type Placement, type SourceGroup } from '../../source-catalog/placement';
import { placeName } from '../../i18n/places';

type Tone = 'ok' | 'warn' | 'danger' | 'neutral' | 'info';

const STATE_TONE: Record<SourceState, Tone> = {
  failing: 'danger',
  silent: 'warn',
  erroring: 'warn',
  never: 'info',
  paused: 'neutral',
  disabled: 'neutral',
  imported: 'info',
  healthy: 'ok',
};

const STATE_KEY: Record<SourceState, MessageKey> = {
  failing: 'sourceHub.state.failing',
  silent: 'sourceHub.state.silent',
  erroring: 'sourceHub.state.erroring',
  never: 'sourceHub.state.never',
  paused: 'sourceHub.state.paused',
  disabled: 'sourceHub.state.disabled',
  imported: 'sourceHub.state.imported',
  healthy: 'sourceHub.state.healthy',
};

/** The sentence for a step, and the page that can take it. */
function stepOf(step: NextStep, id: number): { key: MessageKey; href: string } | null {
  switch (step) {
    case 'none':
      return null;
    case 'enable':
      return { key: 'sourceHub.step.enable', href: `/companies?view=sources#row-${id}` };
    case 'family':
      return { key: 'sourceHub.step.family', href: '/settings?tab=sources' };
    case 'wait':
      return { key: 'sourceHub.step.wait', href: '/runs' };
    case 'reprobe':
      return { key: 'sourceHub.step.reprobe', href: `/companies?view=sources#row-${id}` };
    case 'keys':
      return { key: 'sourceHub.step.keys', href: '/settings?tab=sources' };
    case 'folder-files':
      return { key: 'sourceHub.step.folderFiles', href: `/companies/${id}/files` };
    case 'folder-mapping':
      return { key: 'sourceHub.step.folderMapping', href: `/companies/${id}/files` };
    case 'later':
      return { key: 'sourceHub.step.later', href: '/runs' };
    case 'import':
      return { key: 'sourceHub.step.import', href: '/jobs/import' };
  }
}

const StepLine: FC<{ row: Pick<SourceRow, 'step' | 'source'> }> = ({ row }) => {
  const step = stepOf(row.step, row.source.id);
  if (!step) return null;
  return (
    <p class="text-note text-ink-muted">
      {t(step.key)}{' '}
      <a href={step.href} class="text-accent hover:underline">
        {t('sourceHub.step.open')}
      </a>
    </p>
  );
};

const SourceKind: FC<{ atsType: string }> = ({ atsType }) => (
  <span translate={wordedSource(atsType) ? undefined : 'no'}>
    <Tag>{sourceLabel(atsType)}</Tag>
  </span>
);

const n = (v: number) => formatNumber(v);

const Totals: FC<{ totals: HubTotals }> = ({ totals }) => (
  <Card class="mb-4">
    <CardHeader title={t('sourceHub.totals.title')} info={t('sourceHub.totals.info', { days: TICK_DAYS })} />
    <dl class="grid grid-cols-2 gap-4 sm:grid-cols-4">
      <div>
        <dt class="text-meta text-ink-muted">{t('sourceHub.totals.sources')}</dt>
        <dd class="text-section">{n(totals.sources)}</dd>
      </div>
      <div>
        <dt class="text-meta text-ink-muted">{t('sourceHub.totals.attention')}</dt>
        <dd class="text-section">{n(totals.attention)}</dd>
      </div>
      <div>
        <dt class="text-meta text-ink-muted">{t('sourceHub.totals.read', { days: TICK_DAYS })}</dt>
        <dd class="text-section">{n(totals.read)}</dd>
      </div>
      <div>
        <dt class="text-meta text-ink-muted">{t('sourceHub.totals.stored')}</dt>
        <dd class="text-section">{n(totals.stored30)}</dd>
      </div>
    </dl>
    <p class="mt-3 text-note text-ink-muted">
      {totals.lastWalkAt ? (
        <>
          {t('sourceHub.totals.lastWalk')} <When at={totals.lastWalkAt} />
          {' · '}
          {t('sourceHub.totals.walks', { n: totals.walks, failed: totals.walksFailed, days: TICK_DAYS })}
        </>
      ) : (
        t('sourceHub.totals.noWalk')
      )}
    </p>
    <Hint class="mt-2">
      {t('sourceHub.totals.funnel')}{' '}
      <a href="/runs" class="text-accent hover:underline">
        {t('sourceHub.totals.funnelLink')}
      </a>
    </Hint>
  </Card>
);

const RowCard: FC<{ row: SourceRow; placement?: Placement }> = ({ row, placement }) => {
  const s = row.source;
  return (
    <li class="py-3" data-source-row={s.id} data-source-state={row.state} data-source-group={placement?.group}>
      <div class="flex flex-wrap items-center gap-2">
        <a href={`/sources/${s.id}`} class="text-entity text-ink hover:text-accent" translate="no" lang={latinLang(s.name)}>
          {s.name}
        </a>
        <SourceKind atsType={s.atsType} />
        <Badge tone={STATE_TONE[row.state]}>{t(STATE_KEY[row.state])}</Badge>
        {placement?.chips.map((chip) => (
          <ReasonChip chip={chip} />
        ))}
      </div>
      <p class="text-note text-ink-muted">
        {row.state !== 'imported' && (
          <>
            {healthLabel(s.lastFetchStatus, s.atsType)}
            {s.consecutiveFailures > 0 && <> · {t('sourceHub.row.streak', { n: s.consecutiveFailures })}</>}
            {' · '}
            {t('sourceHub.row.lastRead')} <When at={s.lastFetchedAt} />
            {' · '}
            {t('sourceHub.row.lastOk')} <When at={s.lastOkAt} />
            {' · '}
            {t('sourceHub.row.ticks', { n: row.ticks, failed: row.failures, read: row.read, days: TICK_DAYS })}
            {' · '}
          </>
        )}
        {t('sourceHub.row.counts', { stored: row.counts.stored30, fresh: row.counts.new7, kept: row.counts.kept30, dismissed: row.counts.dismissed30 })}
      </p>
      {row.lastFailure && row.state !== 'healthy' && (
        <p class="text-note text-ink-muted">
          {t('sourceHub.row.lastFailure', { status: healthLabel(row.lastFailure.status, s.atsType) })} <When at={row.lastFailure.at} />
        </p>
      )}
      <StepLine row={row} />
      {placement && <RowControls row={row} pinned={placement.chips.some((c) => c.kind === 'pinned')} />}
    </li>
  );
};

const RowControls: FC<{ row: SourceRow; pinned: boolean }> = ({ row, pinned }) => (
  <div class="mt-1 flex flex-wrap gap-2">
    {row.state !== 'imported' && (
      <ActionForm action={`/companies/${row.source.id}/toggle`} hidden={{ back: '/sources', active: row.source.active ? '0' : '1' }}>
        <Button type="submit" size="sm" variant="secondary">
          {t(row.source.active ? 'sourceGeo.action.turnOff' : 'sourceGeo.action.turnOn')}
        </Button>
      </ActionForm>
    )}
    <ActionForm action={`/sources/${row.source.id}/pin`} hidden={{ pinned: pinned ? '0' : '1' }}>
      <Button type="submit" size="sm" variant="secondary">
        {t(pinned ? 'sourceGeo.action.unpin' : 'sourceGeo.action.pin')}
      </Button>
    </ActionForm>
  </div>
);

const CHIP_TONE: Record<ChipKind, Tone> = {
  country: 'ok',
  search: 'ok',
  region: 'ok',
  remote_worldwide: 'ok',
  sponsorship: 'neutral',
  possible: 'neutral',
  manual: 'neutral',
  pinned: 'neutral',
  needs_location: 'warn',
  out_of_scope: 'warn',
  unverified: 'warn',
  no_geo_filter: 'warn',
};

function chipWords(chip: Chip): string {
  switch (chip.kind) {
    case 'country':
      return t('sourceGeo.chip.country', { place: placeName(chip.place ?? '') });
    case 'search':
      return t('sourceGeo.chip.search', { place: placeName(chip.place ?? '') });
    case 'region':
      return t('sourceGeo.chip.region', { place: placeName(chip.place ?? '') });
    case 'remote_worldwide':
      return t('sourceGeo.chip.remoteWorldwide');
    case 'sponsorship':
      return t('sourceGeo.chip.sponsorship');
    case 'possible':
      return t('sourceGeo.chip.possible');
    case 'manual':
      return t('sourceGeo.chip.manual');
    case 'pinned':
      return t('sourceGeo.chip.pinned');
    case 'needs_location':
      return t('sourceGeo.chip.needsLocation');
    case 'out_of_scope':
      return t('sourceGeo.chip.outOfScope');
    case 'unverified':
      return t('sourceGeo.chip.unverified');
    case 'no_geo_filter':
      return t('sourceGeo.chip.noGeoFilter');
  }
}

const ReasonChip: FC<{ chip: Chip }> = ({ chip }) => <Badge tone={CHIP_TONE[chip.kind]}>{chipWords(chip)}</Badge>;

const OfferRow: FC<{ offer: CatalogOffer }> = ({ offer }) => (
  <li class="py-3" data-source-offer={offer.key}>
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-entity text-ink" translate="no" lang={latinLang(offer.name)}>
        {offer.name}
      </span>
      <Badge tone="neutral">{t('sourceGeo.chip.notAdded')}</Badge>
      {offer.chips.map((chip) => (
        <ReasonChip chip={chip} />
      ))}
    </div>
    {offer.note && (
      <p class="text-note text-ink-muted" lang="en">
        {offer.note}
      </p>
    )}
    <div class="mt-1 flex flex-wrap gap-2">
      {offer.pack ? (
        <Button href="/companies/add#packs" size="sm" variant="secondary">
          {t('sourceGeo.action.previewPack')}
        </Button>
      ) : offer.keyed ? (
        <Button href="/settings?tab=sources" size="sm" variant="secondary">
          {t('sourceGeo.action.addKey')}
        </Button>
      ) : (
        <ActionForm action="/sources/catalog/add" hidden={{ key: offer.key }}>
          <Button type="submit" size="sm" variant="secondary">
            {t('sourceGeo.action.add')}
          </Button>
        </ActionForm>
      )}
    </div>
  </li>
);

const GROUP_TITLE: Record<SourceGroup, MessageKey> = {
  residence: 'sourceGeo.group.residence',
  searched: 'sourceGeo.group.searched',
  worldwide: 'sourceGeo.group.worldwide',
  yours: 'sourceGeo.group.yours',
  review: 'sourceGeo.group.review',
  other: 'sourceGeo.group.other',
  historical: 'sourceGeo.group.historical',
};

const GROUP_HINT: Record<SourceGroup, MessageKey> = {
  residence: 'sourceGeo.hint.residence',
  searched: 'sourceGeo.hint.searched',
  worldwide: 'sourceGeo.hint.worldwide',
  yours: 'sourceGeo.hint.yours',
  review: 'sourceGeo.hint.review',
  other: 'sourceGeo.hint.other',
  historical: 'sourceGeo.hint.historical',
};

interface GroupsProps {
  rows: SourceRow[];
  placements: ReadonlyMap<number, Placement>;
  offers: readonly CatalogOffer[];
  markets: UserMarkets;
}

const GroupList: FC<GroupsProps & { group: SourceGroup }> = ({ group, rows, placements, offers }) => (
  <ul class="divide-y divide-line">
    {rows
      .filter((r) => placements.get(r.source.id)?.group === group)
      .map((r) => (
        <RowCard row={r} placement={placements.get(r.source.id)} />
      ))}
    {offers
      .filter((o) => o.group === group)
      .map((o) => (
        <OfferRow offer={o} />
      ))}
  </ul>
);

const groupSize = ({ rows, placements, offers }: GroupsProps, group: SourceGroup): number =>
  rows.filter((r) => placements.get(r.source.id)?.group === group).length + offers.filter((o) => o.group === group).length;

const SourceGroups: FC<GroupsProps> = (props) => {
  const places = props.markets.residence.map((c) => placeName(c)).join(', ');
  return (
    <>
      {!props.markets.hasLocation && (
        <Notice tone="warn" class="mb-4">
          {t('sourceGeo.noLocation')}{' '}
          <a href="/settings?tab=profile" class="text-accent hover:underline">
            {t('sourceGeo.noLocationLink')}
          </a>
        </Notice>
      )}
      {OPEN_GROUPS.filter((g) => groupSize(props, g) > 0).map((group) => (
        <section data-source-section={group}>
          <Card class="mb-4">
            <CardHeader title={group === 'residence' && places !== '' ? t('sourceGeo.group.residenceIn', { places }) : t(GROUP_TITLE[group])} info={t(GROUP_HINT[group])} />
            <GroupList {...props} group={group} />
          </Card>
        </section>
      ))}
      {props.markets.hasLocation && OPEN_GROUPS.every((g) => groupSize(props, g) === 0) && (
        <Card class="mb-4">
          <Empty bare title={t('sourceGeo.empty.title')}>
            {t('sourceGeo.empty.why')}
          </Empty>
        </Card>
      )}
      <Card class="mb-4">
        <CardHeader title={t('sourceGeo.more.title')} />
        {FOLDED_GROUPS.filter((g) => groupSize(props, g) > 0).map((group) => (
          <Disclosure variant="quiet" summary={`${t(GROUP_TITLE[group])} (${formatNumber(groupSize(props, group))})`}>
            <Hint class="mt-2">{t(GROUP_HINT[group])}</Hint>
            <GroupList {...props} group={group} />
          </Disclosure>
        ))}
        <Disclosure variant="quiet" summary={t('sourceGeo.group.manual')}>
          <Hint class="mt-2">{t('sourceGeo.hint.manual')}</Hint>
          <div class="mt-2">
            <Button href="/companies/add" size="sm" variant="secondary">
              {t('sourceGeo.action.addManually')}
            </Button>
          </div>
        </Disclosure>
      </Card>
    </>
  );
};

export const SourceHubPage: FC<{
  rows: SourceRow[];
  totals: HubTotals;
  show: Show;
  fetchingEnabled: boolean;
  placements: ReadonlyMap<number, Placement>;
  offers: readonly CatalogOffer[];
  markets: UserMarkets;
  grouped: boolean;
}> = ({ rows, totals, show, fetchingEnabled, placements, offers, markets, grouped }) => (
  <Layout title={t('sourceHub.title')} active="sources">
    <PageHeader title={t('sourceHub.title')} help="manage-sources-ai">
      <Hint>{t('sourceHub.intro')}</Hint>
    </PageHeader>
    {!fetchingEnabled && (
      <Notice tone="warn" class="mb-4">
        {t('sourceHub.paused')}{' '}
        <a href="/settings?tab=profile" class="text-accent hover:underline">
          {t('sourceHub.pausedLink')}
        </a>
      </Notice>
    )}
    <Totals totals={totals} />
    <Card>
      <CardHeader title={t('sourceHub.list.title')} info={t('sourceHub.list.info', { streak: QUIET_STREAK, days: SILENT_DAYS })} />
      <div class="mb-3 flex flex-wrap gap-2" role="group" aria-label={t('sourceHub.list.filter')}>
        <HistoryChip href="/sources" current={show === 'all'}>
          {t('sourceHub.show.all', { n: totals.sources })}
        </HistoryChip>
        <HistoryChip href="/sources?show=attention" current={show === 'attention'}>
          {t('sourceHub.show.attention', { n: totals.attention })}
        </HistoryChip>
      </div>
      <p class="mb-2 text-meta text-ink-muted" aria-live="polite">
        {t(show === 'attention' ? 'sourceHub.showing.attention' : 'sourceHub.showing.all')}
      </p>
      {grouped && show === 'all' ? null : rows.length === 0 ? (
        <Empty bare title={t(show === 'attention' ? 'sourceHub.empty.attention' : 'sourceHub.empty.all')}>
          {t('sourceHub.empty.why')}
        </Empty>
      ) : (
        <ul class="divide-y divide-line">
          {rows.map((r) => (
            <RowCard row={r} placement={placements.get(r.source.id)} />
          ))}
        </ul>
      )}
    </Card>
    {grouped && show === 'all' && <SourceGroups rows={rows} placements={placements} offers={offers} markets={markets} />}
  </Layout>
);

const TickList: FC<{ ticks: Tick[]; atsType: string }> = ({ ticks, atsType }) =>
  ticks.length === 0 ? (
    <Empty bare title={t('sourceHub.detail.noTicks')}>
      {t('sourceHub.detail.noTicksWhy')}
    </Empty>
  ) : (
    <>
      <p class="mb-2 text-meta text-ink-muted">{t('sourceHub.detail.zone', { zone: displayZoneLabel() })}</p>
      <ol class="divide-y divide-line">
        {ticks.slice(0, DETAIL_TICKS).map((tick) => (
          <li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm" data-tick={tick.runId}>
            <span class="tabular-nums text-ink-muted">{formatStamp(tick.at)}</span>
            <Badge tone={isFailureStatus(tick.status as FetchStatus) ? 'warn' : 'ok'}>{healthLabel(tick.status, atsType)}</Badge>
            <span>{t('sourceHub.detail.listed', { n: tick.count })}</span>
            <span class="text-ink-muted">{formatDuration(tick.ms)}</span>
          </li>
        ))}
      </ol>
      {ticks.length > DETAIL_TICKS && <Hint class="mt-2">{t('sourceHub.detail.more', { n: ticks.length - DETAIL_TICKS })}</Hint>}
    </>
  );

const RecentJobs: FC<{ jobs: RecentJob[] }> = ({ jobs }) =>
  jobs.length === 0 ? (
    <Empty bare title={t('sourceHub.detail.noJobs')}>
      {t('sourceHub.detail.noJobsWhy')}
    </Empty>
  ) : (
    <ul class="divide-y divide-line">
      {jobs.map((j) => (
        <li class="flex flex-wrap items-center gap-2 py-2 text-sm">
          <a href={`/jobs/${j.id}`} class="text-ink hover:text-accent" translate="no">
            {j.title}
          </a>
          <StatusBadge status={j.status} />
          {j.fitScore !== null && <span class="text-meta text-ink-muted">{t('sourceHub.detail.fit', { n: j.fitScore })}</span>}
          <span class="text-meta text-ink-muted">
            <When at={j.fetchedAt} />
          </span>
        </li>
      ))}
    </ul>
  );

export const SourceDetailPage: FC<{ detail: SourceDetail; row: SourceRow }> = ({ detail, row }) => {
  const s = detail.source;
  return (
    <Layout title={s.name} titleIsData active="sources">
      <PageHeader title={s.name} titleIsData back={{ href: '/sources', label: t('sourceHub.detail.back') }}>
        <Hint>{t('sourceHub.detail.intro')}</Hint>
      </PageHeader>
      <Card class="mb-4">
        <CardHeader title={t('sourceHub.detail.now')} />
        <div class="mb-2 flex flex-wrap items-center gap-2">
          <SourceKind atsType={s.atsType} />
          <Badge tone={STATE_TONE[row.state]}>{t(STATE_KEY[row.state])}</Badge>
          {row.state !== 'imported' && <span class="text-note text-ink-muted">{healthLabel(s.lastFetchStatus, s.atsType)}</span>}
        </div>
        {row.state !== 'imported' && (
          <p class="text-note text-ink-muted">
            {t('sourceHub.row.lastRead')} <When at={s.lastFetchedAt} />
            {' · '}
            {t('sourceHub.row.lastOk')} <When at={s.lastOkAt} />
            {' · '}
            {t('sourceHub.detail.streak', { n: s.consecutiveFailures, of: QUIET_STREAK })}
            {row.medianMs !== null && (
              <>
                {' · '}
                {t('sourceHub.detail.median', { time: formatDuration(row.medianMs) })}
              </>
            )}
          </p>
        )}
        <p class="text-note text-ink-muted">
          {t('sourceHub.row.counts', { stored: detail.counts.stored30, fresh: detail.counts.new7, kept: detail.counts.kept30, dismissed: detail.counts.dismissed30 })}
        </p>
        <StepLine row={row} />
        {s.atsType === 'FOLDER' && (
          <div class="mt-3">
            <Button href={`/companies/${s.id}/files`} size="sm" variant="secondary">
              {t('sourceHub.detail.files')}
            </Button>
          </div>
        )}
      </Card>
      {row.state !== 'imported' && (
        <Card class="mb-4">
          <CardHeader title={t('sourceHub.detail.ticks')} info={t('sourceHub.detail.ticksInfo')} />
          <TickList ticks={detail.ticks} atsType={s.atsType} />
        </Card>
      )}
      <Card>
        <CardHeader title={t('sourceHub.detail.recent')} />
        <RecentJobs jobs={detail.recent} />
      </Card>
    </Layout>
  );
};
