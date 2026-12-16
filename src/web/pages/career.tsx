/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, ConfirmAction, Empty, Field, FILE_INPUT_CLASS, Flash, Hint, Input, PageHeader, Select, SUBMIT_ONCE, Textarea, When } from '../ui';
import type { FlashMessage } from '../flash';
import type { Tone } from '../format';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { ACCEPTED_EXTENSIONS } from '../../resume/resume-text';
import { MAX_UPLOAD_MB } from '../upload';
import { EVIDENCE_LEVELS, ITEM_KINDS, ITEM_STATUSES, careerFilterActive, filterCareerItems, isAchievedResult, usableAsResumeFact, type CareerItemFields, type CareerItemFilter, type EvidenceLevel, type ItemKind, type ItemStatus } from '../../career/model';
import type { CareerItemRecord, CareerSourceRecord } from '../../career/store';

export const EVIDENCE_KEY: Record<EvidenceLevel, MessageKey> = {
  verified: 'career.evidence.verified',
  user_confirmed: 'career.evidence.userConfirmed',
  target_kpi: 'career.evidence.targetKpi',
  strategy_proposal: 'career.evidence.strategyProposal',
  gap: 'career.evidence.gap',
};
const EVIDENCE_TONE: Record<EvidenceLevel, Tone> = { verified: 'ok', user_confirmed: 'info', target_kpi: 'warn', strategy_proposal: 'violet', gap: 'neutral' };
export const KIND_KEY: Record<ItemKind, MessageKey> = {
  role: 'career.kind.role',
  achievement: 'career.kind.achievement',
  project: 'career.kind.project',
  expertise: 'career.kind.expertise',
  skill: 'career.kind.skill',
  metric: 'career.kind.metric',
  context: 'career.kind.context',
  other: 'career.kind.other',
};
const STATUS_KEY: Record<ItemStatus, MessageKey> = { draft: 'career.status.draft', confirmed: 'career.status.confirmed', rejected: 'career.status.rejected' };
const STATUS_TONE: Record<ItemStatus, Tone> = { draft: 'warn', confirmed: 'ok', rejected: 'neutral' };

const EvidenceBadge: FC<{ level: EvidenceLevel }> = ({ level }) => (
  <span title={isAchievedResult(level) ? undefined : t('career.evidence.notAchievedHint')}>
    <Badge tone={EVIDENCE_TONE[level]}>{t(EVIDENCE_KEY[level])}</Badge>
  </span>
);

const SourceForm: FC = () => (
  <div class="grid gap-4 sm:grid-cols-2">
    <form method="post" action="/career/import" enctype="multipart/form-data" onsubmit={SUBMIT_ONCE} class="space-y-3">
      <Field label={t('career.import.file')} hint={t('upload.fileHint', { types: ACCEPTED_EXTENSIONS.join(', '), mb: MAX_UPLOAD_MB })}>
        <Input type="file" name="file" required accept={ACCEPTED_EXTENSIONS.join(',')} class={FILE_INPUT_CLASS} />
      </Field>
      <Button>{t('career.import.submit')}</Button>
    </form>
    <form method="post" action="/career/paste" onsubmit={SUBMIT_ONCE} class="space-y-3">
      <Field label={t('career.paste.label')} hint={t('career.paste.hint')}>
        <Textarea name="text" rows={6} />
      </Field>
      <Button variant="secondary">{t('career.paste.submit')}</Button>
    </form>
  </div>
);

const SourcePicker: FC<{ sources: readonly CareerSourceRecord[]; current: CareerSourceRecord }> = ({ sources, current }) =>
  sources.length <= 1 ? null : (
    <form method="get" action="/career" class="flex items-center gap-2">
      <Select name="source" onchange="this.form.submit()">
        {sources.map((s) => (
          <option value={s.id} selected={s.id === current.id}>
            {t('career.source.versionLabel', { version: s.version })}
          </option>
        ))}
      </Select>
    </form>
  );

const ReadinessForm: FC<{ source: CareerSourceRecord }> = ({ source }) => (
  <form method="post" action={`/career/sources/${source.id}/readiness?to=${source.readiness === 'ready' ? 'draft' : 'ready'}`}>
    <Button variant="secondary" size="sm">
      {t(source.readiness === 'ready' ? 'career.source.markDraft' : 'career.source.markReady')}
    </Button>
  </form>
);

const ReprocessForm: FC<{ source: CareerSourceRecord }> = ({ source }) => (
  <ConfirmAction action={`/career/sources/${source.id}/reprocess`} label={t('career.source.reprocess')} confirm={t('career.source.reprocessConfirm')} variant="secondary" size="sm" />
);

const STATUS_FILTER_KEY: Record<ItemStatus, MessageKey> = { draft: 'career.filter.status.draft', confirmed: 'career.filter.status.confirmed', rejected: 'career.filter.status.rejected' };

const FilterBar: FC<{ source: CareerSourceRecord; filter: CareerItemFilter }> = ({ source, filter }) => (
  <form method="get" action="/career" class="flex flex-wrap items-end gap-3">
    <input type="hidden" name="source" value={String(source.id)} />
    <Field label={t('career.filter.status.label')}>
      <Select name="status" onchange="this.form.submit()">
        <option value="all" selected={filter.status === 'all'}>{t('career.filter.all')}</option>
        {ITEM_STATUSES.map((s) => (
          <option value={s} selected={filter.status === s}>{t(STATUS_FILTER_KEY[s])}</option>
        ))}
      </Select>
    </Field>
    <Field label={t('career.filter.kind.label')}>
      <Select name="kind" onchange="this.form.submit()">
        <option value="all" selected={filter.kind === 'all'}>{t('career.filter.all')}</option>
        {ITEM_KINDS.map((k) => (
          <option value={k} selected={filter.kind === k}>{t(KIND_KEY[k])}</option>
        ))}
      </Select>
    </Field>
    <Field label={t('career.filter.search.label')}>
      <Input name="q" value={filter.q} maxlength={200} placeholder={t('career.filter.search.placeholder')} />
    </Field>
    <Button variant="secondary" size="sm">{t('career.filter.apply')}</Button>
    {careerFilterActive(filter) && (
      <a href={`/career?source=${source.id}`} class="text-meta text-accent hover:underline self-center">
        {t('career.filter.clear')}
      </a>
    )}
  </form>
);

const ItemRow: FC<{ item: CareerItemRecord }> = ({ item }) => (
  <div class="flex flex-col gap-2 border-b border-line py-3 last:border-0" data-item-id={item.id} data-item-status={item.status} data-item-kind={item.kind} data-item-level={item.evidenceLevel}>
    <div class="flex flex-wrap items-center gap-2">
      <Badge tone="neutral">{t(KIND_KEY[item.kind])}</Badge>
      <EvidenceBadge level={item.evidenceLevel} />
      <Badge tone={STATUS_TONE[item.status]}>{t(STATUS_KEY[item.status])}</Badge>
      {usableAsResumeFact(item) && <Badge tone="info">{t('career.usableInTailor')}</Badge>}
    </div>
    <p class="text-sm" lang="en" translate="no">
      {item.text}
    </p>
    {(item.employer || item.role || item.startDate || item.endDate) && (
      <p class="text-meta text-ink-muted" lang="en" translate="no">
        {[item.role, item.employer, [item.startDate, item.endDate].filter(Boolean).join('–')].filter(Boolean).join(' · ')}
      </p>
    )}
    {item.sourceQuote && item.sourceQuote !== item.text && (
      <p class="text-meta text-ink-faint italic">
        {t('career.sourceQuote')}{' '}
        <span lang="en" translate="no">
          “{item.sourceQuote}”
        </span>
      </p>
    )}
    <div class="flex flex-wrap gap-2">
      {item.status !== 'confirmed' && (
        <form method="post" action={`/career/items/${item.id}/confirm`}>
          <input type="hidden" name="version" value={String(item.version)} />
          <Button size="sm">{t('career.item.confirm')}</Button>
        </form>
      )}
      {item.status !== 'rejected' && (
        <form method="post" action={`/career/items/${item.id}/reject`}>
          <input type="hidden" name="version" value={String(item.version)} />
          <Button variant="secondary" size="sm">
            {t('career.item.reject')}
          </Button>
        </form>
      )}
      <a href={`/career/items/${item.id}/edit`} class="text-meta text-accent hover:underline self-center">
        {t('career.item.editLink')}
      </a>
      <ConfirmAction action={`/career/items/${item.id}/delete`} label={t('career.item.delete')} confirm={t('career.item.deleteConfirm')} variant="danger" size="sm" />
    </div>
  </div>
);

export const CareerPage: FC<{ sources: readonly CareerSourceRecord[]; current: CareerSourceRecord | null; items: readonly CareerItemRecord[]; filter: CareerItemFilter; flash: FlashMessage | null }> = ({ sources, current, items, filter, flash }) => {
  const draftCount = items.filter((i) => i.status === 'draft').length;
  const confirmedAchieved = items.filter(usableAsResumeFact).length;
  const shown = filterCareerItems(items, filter);
  const filtered = careerFilterActive(filter);
  return (
    <Layout title={t('nav.career')} active="career">
      <PageHeader title={t('nav.career')} help="career-master-claims">
        <Hint>{t('career.intro')}</Hint>
        <Hint>{t('career.boundary')}</Hint>
      </PageHeader>
      <Flash flash={flash} />
      <Card class="mb-6">
        <CardHeader title={t('career.source.cardTitle')} />
        <SourceForm />
      </Card>
      {!current ? (
        <Empty title={t('career.empty.title')}>{t('career.empty.body')}</Empty>
      ) : (
        <>
          <Card class="mb-6">
            <CardHeader
              title={t('career.source.versionLabel', { version: current.version })}
              action={<SourcePicker sources={sources} current={current} />}
            />
            <div class="flex flex-wrap items-center gap-3">
              <span class="text-meta text-ink-muted">
                <When at={current.importedAt} /> · {current.filename ?? t('career.source.pasted')}
              </span>
              <Badge tone={current.readiness === 'ready' ? 'ok' : 'warn'}>{t(current.readiness === 'ready' ? 'career.readiness.ready' : 'career.readiness.draft')}</Badge>
              <ReadinessForm source={current} />
              <ReprocessForm source={current} />
              <span class="text-meta text-ink-muted" data-review-counts={`${items.length}:${draftCount}:${confirmedAchieved}`}>
                {t('career.reviewCounts', { total: items.length, draft: draftCount, achieved: confirmedAchieved })}
              </span>
            </div>
            <Hint>{t('career.source.reprocessHint')}</Hint>
          </Card>
          <Card>
            <CardHeader
              title={t('career.items.cardTitle')}
              action={<a href={`/career/items/new?source=${current.id}`} class="text-meta text-accent hover:underline">{t('career.item.addLink')}</a>}
            />
            {items.length > 0 && (
              <div class="mb-4 space-y-2">
                <FilterBar source={current} filter={filter} />
                {filtered && (
                  <p class="text-meta text-ink-muted" data-shown-count={`${shown.length}:${items.length}`}>
                    {t('career.filter.showing', { shown: shown.length, total: items.length })}
                  </p>
                )}
              </div>
            )}
            {items.length === 0 ? (
              <Empty title={t('career.items.emptyTitle')}>{t('career.items.emptyBody')}</Empty>
            ) : shown.length === 0 ? (
              <Empty title={t('career.filter.noneTitle')}>{t('career.filter.noneBody')}</Empty>
            ) : (
              <div>{shown.map((item) => <ItemRow item={item} />)}</div>
            )}
          </Card>
        </>
      )}
    </Layout>
  );
};

export const CareerItemFormPage: FC<{ sourceId: number; id: number | null; version: number | null; values: CareerItemFields; flash: FlashMessage | null }> = ({ sourceId, id, version, values, flash }) => (
  <Layout title={id === null ? t('career.item.newTitle') : t('career.item.editTitle')} active="career">
    <PageHeader title={id === null ? t('career.item.newTitle') : t('career.item.editTitle')} back={{ href: `/career?source=${sourceId}`, label: t('career.back') }}>
      <Hint>{t('career.item.formIntro')}</Hint>
    </PageHeader>
    <Flash flash={flash} />
    <Card>
      <form method="post" action={id === null ? '/career/items' : `/career/items/${id}/edit`} class="space-y-4">
        <input type="hidden" name="sourceId" value={String(sourceId)} />
        {version !== null && <input type="hidden" name="version" value={String(version)} />}
        <div class="flex flex-wrap gap-3">
          <Field label={t('career.item.kind')}>
            <Select name="kind">
              {ITEM_KINDS.map((k) => (
                <option value={k} selected={values.kind === k}>
                  {t(KIND_KEY[k])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('career.item.evidenceLevel')} hint={t('career.item.evidenceLevelHint')}>
            <Select name="evidenceLevel">
              {EVIDENCE_LEVELS.map((lvl) => (
                <option value={lvl} selected={values.evidenceLevel === lvl}>
                  {t(EVIDENCE_KEY[lvl])}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={t('career.item.text')}>
          <Textarea name="text" rows={3} required>
            {values.text}
          </Textarea>
        </Field>
        <div class="flex flex-wrap gap-3">
          <Field label={t('career.item.employer')}>
            <Input name="employer" value={values.employer ?? ''} maxlength={200} />
          </Field>
          <Field label={t('career.item.role')}>
            <Input name="role" value={values.role ?? ''} maxlength={200} />
          </Field>
          <Field label={t('career.item.startDate')}>
            <Input name="startDate" value={values.startDate ?? ''} maxlength={200} />
          </Field>
          <Field label={t('career.item.endDate')}>
            <Input name="endDate" value={values.endDate ?? ''} maxlength={200} />
          </Field>
        </div>
        <Field label={t('career.item.skills')} hint={t('career.item.skillsHint')}>
          <Input name="skills" value={values.skills.join(', ')} />
        </Field>
        <Field label={t('career.item.context')}>
          <Textarea name="context" rows={2}>
            {values.context ?? ''}
          </Textarea>
        </Field>
        <Button>{id === null ? t('career.item.create') : t('career.item.save')}</Button>
      </form>
    </Card>
  </Layout>
);
