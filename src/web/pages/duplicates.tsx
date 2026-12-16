/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, CardHeader, ConfirmAction, Empty, Field, Flash, Hint, Notice, PageHeader, Select, When } from '../ui';
import type { FlashMessage } from '../flash';
import { safeHref, statusLabel } from '../format';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { MAX_HAMMING_DISTANCE } from '../../fingerprint';
import type { CalibrationRow, Confidence, DupGroup, DupPair } from '../../duplicates/model';
import type { DecisionRow } from '../../duplicates/store';
import type { ReviewJob } from '../../duplicates/jobs';
import type { JobStatus } from '../../generated/prisma/client';

const CONFIDENCE_TONE = { high: 'ok', medium: 'warn', low: 'neutral' } as const;
const CONFIDENCE_KEY: Record<Confidence, MessageKey> = { high: 'duplicates.confidence.high', medium: 'duplicates.confidence.medium', low: 'duplicates.confidence.low' };
const RECENT_DECISIONS = 20;

/** Why a pair looks alike, one chip a signal; what does not agree reads as a warning. */
const SignalChips: FC<{ pair: DupPair }> = ({ pair: { signals: s } }) => (
  <span class="flex flex-wrap gap-1">
    {s.sameLink && <Badge tone="ok">{t('duplicates.signal.sameLink')}</Badge>}
    {s.distance !== null && (
      <Badge tone={s.distance <= MAX_HAMMING_DISTANCE ? 'ok' : 'neutral'}>{t('duplicates.signal.distance', { n: s.distance })}</Badge>
    )}
    {s.distance === null && <Badge>{t('duplicates.signal.noFingerprint')}</Badge>}
    <Badge tone={s.title === 'differ' ? 'warn' : 'ok'}>{t(`duplicates.signal.title.${s.title}`)}</Badge>
    <Badge tone={s.employer === 'differ' ? 'warn' : s.employer === 'same' ? 'ok' : 'neutral'}>{t(`duplicates.signal.employer.${s.employer}`)}</Badge>
    <Badge tone={s.place === 'differ' ? 'warn' : s.place === 'same' ? 'ok' : 'neutral'}>{t(`duplicates.signal.place.${s.place}`)}</Badge>
    <Badge tone="info">{t(s.sameSource ? 'duplicates.signal.sameSource' : 'duplicates.signal.otherSource')}</Badge>
  </span>
);

const Member: FC<{ job: ReviewJob; original: number }> = ({ job, original }) => {
  const href = safeHref(job.url);
  return (
    <li class="py-2" data-dup-job={job.id}>
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <a href={`/jobs/${job.id}`} class="font-medium text-ink hover:text-accent" translate="no">
          {job.title}
        </a>
        <span class="text-meta text-ink-muted">#{job.id}</span>
        {job.id === original && <Badge tone="info">{t('duplicates.firstFound')}</Badge>}
        {job.crossListedOfJobId !== null && <Badge>{t('duplicates.copyOf', { id: job.crossListedOfJobId })}</Badge>}
      </div>
      <div class="text-meta text-ink-muted">
        <span translate="no">{job.company}</span>
        {' · '}
        {t('duplicates.via', { source: job.source })}
        {' · '}
        {statusLabel(job.status as JobStatus)}
        {' · '}
        {t('duplicates.found')} <When at={job.fetchedAt} />
        {href && (
          <>
            {' · '}
            <a href={href} rel="noopener noreferrer" target="_blank" class="text-accent hover:underline">
              {t('duplicates.openLink')}
            </a>
          </>
        )}
      </div>
    </li>
  );
};

const PairRow: FC<{ pair: DupPair; jobs: Map<number, ReviewJob>; back: string }> = ({ pair, jobs, back }) => {
  const a = jobs.get(pair.a)!;
  const b = jobs.get(pair.b)!;
  const hidden = { a: a.id, b: b.id, seenA: a.crossListedOfJobId ?? '', seenB: b.crossListedOfJobId ?? '', back };
  const linked = a.crossListedOfJobId === b.id || b.crossListedOfJobId === a.id;
  return (
    <li class="flex flex-wrap items-center justify-between gap-2 py-2" data-dup-pair={`${a.id}:${b.id}`}>
      <div class="min-w-0 space-y-1">
        <div class="text-meta text-ink">
          {t('duplicates.pair', { a: a.id, b: b.id })} <Badge tone={CONFIDENCE_TONE[pair.confidence]}>{t(CONFIDENCE_KEY[pair.confidence])}</Badge>
          {linked && (
            <>
              {' '}
              <Badge tone="ok">{t('duplicates.linkedPair')}</Badge>
            </>
          )}
        </div>
        <SignalChips pair={pair} />
      </div>
      <div class="flex flex-wrap items-center gap-1">
        {!linked && (
          <ConfirmAction
            action="/duplicates/decide"
            hidden={{ ...hidden, verdict: 'same' }}
            label={t('duplicates.same')}
            confirm={t('duplicates.sameConfirm')}
            variant="secondary"
            size="sm"
          />
        )}
        <ActionForm action="/duplicates/decide" hidden={{ ...hidden, verdict: 'different' }}>
          <Button size="sm" variant="ghost">
            {t(linked ? 'duplicates.differentUnlink' : 'duplicates.different')}
          </Button>
        </ActionForm>
      </div>
    </li>
  );
};

const GroupCard: FC<{ group: DupGroup; jobs: Map<number, ReviewJob>; back: string }> = ({ group, jobs, back }) => (
  <Card>
    <div data-dup-group={group.original}>
      <div class="flex flex-wrap items-center gap-2">
        <Badge tone={CONFIDENCE_TONE[group.confidence]}>{t(CONFIDENCE_KEY[group.confidence])}</Badge>
        <span class="text-label text-ink">{t('duplicates.groupSize', { n: group.members.length })}</span>
        {group.linked && <Badge tone="ok">{t('duplicates.groupLinked')}</Badge>}
      </div>
      <ul class="mt-2 divide-y divide-line">
        {group.members.map((id) => {
          const job = jobs.get(id);
          return job ? <Member job={job} original={group.original} /> : null;
        })}
      </ul>
      <div class="mt-2 text-label text-ink">{t('duplicates.pairs')}</div>
      <ul class="divide-y divide-line">
        {group.pairs.map((p) => (
          <PairRow pair={p} jobs={jobs} back={back} />
        ))}
      </ul>
    </div>
  </Card>
);

/** ADR 1034: duplicate review — what looks like one posting, and why; the person decides. */
export const DuplicatesPage: FC<{
  filters: { confidence: Confidence | 'all'; show: 'open' | 'linked' | 'all' };
  back: string;
  jobs: Map<number, ReviewJob>;
  groups: DupGroup[];
  more: number;
  counts: Record<Confidence, number>;
  linkedCount: number;
  decisions: DecisionRow[];
  calibration: CalibrationRow[];
  flash: FlashMessage | null;
}> = ({ filters, back, jobs, groups, more, counts, linkedCount, decisions, calibration, flash }) => (
  <Layout title={t('duplicates.title')} active="duplicates">
    <PageHeader title={t('duplicates.title')} meta={t('duplicates.counts', { high: counts.high, medium: counts.medium, low: counts.low, linked: linkedCount })}>
      {t('duplicates.intro')}
    </PageHeader>
    <Flash flash={flash} />
    <Notice tone="ok">{t('duplicates.safety')}</Notice>
    <div class="mt-4 space-y-4">
      <Card>
        <form method="get" action="/duplicates" class="flex flex-wrap items-end gap-2">
          <Field label={t('duplicates.filter.confidence')}>
            <Select name="confidence">
              <option value="all" selected={filters.confidence === 'all'}>
                {t('duplicates.filter.any')}
              </option>
              {(['high', 'medium', 'low'] as const).map((k) => (
                <option value={k} selected={filters.confidence === k}>
                  {t(CONFIDENCE_KEY[k])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('duplicates.filter.show')}>
            <Select name="show">
              {(['open', 'linked', 'all'] as const).map((k) => (
                <option value={k} selected={filters.show === k}>
                  {t(`duplicates.show.${k}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Button variant="secondary">{t('duplicates.filter.apply')}</Button>
        </form>
        <Hint>{t('duplicates.how', { max: MAX_HAMMING_DISTANCE })}</Hint>
      </Card>
      {groups.length === 0 ? (
        <Card>
          <Empty title={t('duplicates.none')} bare>
            {t('duplicates.noneBody')}
          </Empty>
        </Card>
      ) : (
        groups.map((g) => <GroupCard group={g} jobs={jobs} back={back} />)
      )}
      {more > 0 && <Hint>{t('duplicates.more', { n: more })}</Hint>}
      <Card>
        <CardHeader title={t('duplicates.decisions')} />
        {decisions.length === 0 ? (
          <Hint>{t('duplicates.noDecisions')}</Hint>
        ) : (
          <ul class="divide-y divide-line">
            {decisions.slice(0, RECENT_DECISIONS).map((d) => (
              <li class="flex flex-wrap items-center justify-between gap-2 py-2" data-decision={d.id}>
                <div class="min-w-0 text-sm">
                  <Badge tone={d.verdict === 'same' ? 'ok' : 'neutral'}>{t(d.verdict === 'same' ? 'duplicates.verdict.same' : 'duplicates.verdict.different')}</Badge>{' '}
                  <a href={`/jobs/${d.jobId}`} class="text-ink hover:text-accent" translate="no">
                    {d.titles[0]}
                  </a>
                  {' · '}
                  <a href={`/jobs/${d.otherJobId}`} class="text-ink hover:text-accent" translate="no">
                    {d.titles[1]}
                  </a>
                  <div class="text-meta text-ink-muted">
                    <When at={d.createdAt} />
                    {d.confidence && ` · ${t(CONFIDENCE_KEY[d.confidence])}`}
                  </div>
                </div>
                <ActionForm action={`/duplicates/decisions/${d.id}/undo`} hidden={{ back }}>
                  <Button size="sm" variant="ghost">
                    {t('duplicates.undo')}
                  </Button>
                </ActionForm>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title={t('duplicates.calibration')} info={t('duplicates.calibrationInfo')} />
        {calibration.length === 0 ? (
          <Hint>{t('duplicates.noDecisions')}</Hint>
        ) : (
          <ul class="divide-y divide-line">
            {calibration.map((r) => (
              <li class="flex flex-wrap items-center gap-2 py-2 text-sm" data-calibration={r.label}>
                <span class="text-ink">{r.label === 'unrated' ? t('duplicates.confidence.unrated') : t(CONFIDENCE_KEY[r.label])}</span>
                <span class="text-meta text-ink-muted">
                  {r.share === null ? t('duplicates.calibrationFew', { same: r.same, different: r.different }) : t('duplicates.calibrationShare', { same: r.same, different: r.different, share: r.share })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  </Layout>
);
