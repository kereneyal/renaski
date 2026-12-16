/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, CardLink, Checkbox, Empty, Hint, Notice, PageHeader, Textarea } from '../ui';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import { isAchievedResult, type EvidenceLevel, type ItemKind } from '../../career/model';
import { draftText, type AssembledDraft, type DraftSelection, type DropReason, type ItemOffer } from '../../tailoring/draft';

const EVIDENCE_KEY: Record<EvidenceLevel, MessageKey> = {
  verified: 'career.evidence.verified',
  user_confirmed: 'career.evidence.userConfirmed',
  target_kpi: 'career.evidence.targetKpi',
  strategy_proposal: 'career.evidence.strategyProposal',
  gap: 'career.evidence.gap',
};

const KIND_KEY: Record<ItemKind, MessageKey> = {
  role: 'career.kind.role',
  achievement: 'career.kind.achievement',
  project: 'career.kind.project',
  expertise: 'career.kind.expertise',
  skill: 'career.kind.skill',
  metric: 'career.kind.metric',
  context: 'career.kind.context',
  other: 'career.kind.other',
};

const DROP_KEY: Record<DropReason, MessageKey> = {
  not_found: 'tailoringDraft.drop.notFound',
  not_usable: 'tailoringDraft.drop.notUsable',
  empty: 'tailoringDraft.drop.empty',
};

const EvidenceBadge: FC<{ level: EvidenceLevel }> = ({ level }) => <Badge tone={isAchievedResult(level) ? 'ok' : 'neutral'}>{t(EVIDENCE_KEY[level])}</Badge>;

export interface DraftResult {
  draft: AssembledDraft;
  selections: DraftSelection[];
  skillTerms: string[];
}

/**
 * ADR 1040: the evidence-backed tailoring draft builder. The person ticks the
 * Career Master items to include and adjusts each phrasing, then builds a
 * draft. Nothing here replaces a resume or leaves the machine; the only
 * exports are Copy and Download, and applying is a step the person takes on
 * the Tailor page.
 */
export const TailoringDraftPage: FC<{
  job: { id: number; title: string; company: string };
  matchId: number;
  offers: ItemOffer[];
  skillTerms: string[];
  result: DraftResult | null;
}> = ({ job, matchId, offers, skillTerms, result }) => {
  const base = `/jobs/${job.id}/tailoring/draft`;
  const withMatch = (href: string) => `${href}?match=${matchId}`;
  return (
    <Layout title={job.title} titleIsData active="jobs">
      <PageHeader title={t('tailoringDraft.title')} back={{ href: `/jobs/${job.id}/tailoring`, label: t('tailoringDraft.back') }}>
        {t('tailoringDraft.intro', { title: job.title, company: job.company })}
      </PageHeader>
      <Notice tone="ok">{t('tailoringDraft.safety')}</Notice>

      {offers.length === 0 ? (
        <Card class="mt-4">
          <Empty title={t('tailoringDraft.emptyTitle')} bare action={<Button href={`/jobs/${job.id}/tailoring`} variant="secondary">{t('tailoringDraft.toTailoring')}</Button>}>
            {t('tailoringDraft.emptyBody')}
          </Empty>
        </Card>
      ) : (
        <form method="post" action={withMatch(base)} class="mt-4 space-y-4">
          <Card>
            <CardHeader title={t('tailoringDraft.itemsTitle')} info={t('tailoringDraft.itemsInfo')} />
            <ul class="divide-y divide-line">
              {offers.map((o) => {
                const checked = result?.selections.some((s) => s.itemId === o.itemId) ?? false;
                const edited = result?.selections.find((s) => s.itemId === o.itemId)?.text;
                return (
                  <li class="py-3" data-offer-item={o.itemId} data-offer-evidence={o.evidenceLevel}>
                    <div class="flex flex-wrap items-center gap-2">
                      <Checkbox name="include" value={String(o.itemId)} checked={checked}>
                        <span class="font-medium text-ink">{t('tailoringDraft.answers', { terms: o.terms.join(', ') })}</span>
                      </Checkbox>
                      <Badge>{t(KIND_KEY[o.kind])}</Badge>
                      <EvidenceBadge level={o.evidenceLevel} />
                      <a href={`/career/items/${o.itemId}/edit`} class="ms-auto text-meta text-accent hover:underline">
                        {t('tailoringDraft.itemRef', { id: o.itemId })}
                      </a>
                    </div>
                    <label class="mt-2 block">
                      <span class="sr-only">{t('tailoringDraft.phrasingLabel', { id: o.itemId })}</span>
                      <Textarea name={`text_${o.itemId}`} rows={2} lang="en" translate="no" class="w-full">
                        {edited ?? o.suggested}
                      </Textarea>
                    </label>
                  </li>
                );
              })}
            </ul>
            <Hint>{t('tailoringDraft.itemsHint')}</Hint>
          </Card>

          {skillTerms.length > 0 && (
            <Card>
              <CardHeader title={t('tailoringDraft.skillsTitle')} info={t('tailoringDraft.skillsInfo')} />
              <div class="flex flex-wrap gap-x-4 gap-y-2">
                {skillTerms.map((term) => {
                  const checked = result ? result.skillTerms.includes(term) : true;
                  return (
                    <Checkbox name="skill" value={term} checked={checked}>
                      <span translate="no">{term}</span>
                    </Checkbox>
                  );
                })}
              </div>
              <Hint>{t('tailoringDraft.skillsHint')}</Hint>
            </Card>
          )}

          <Button>{t('tailoringDraft.build')}</Button>
        </form>
      )}

      {result && (
        <Card class="mt-4" id="draft">
          <CardHeader title={t('tailoringDraft.resultTitle')} />
          {result.draft.lines.length === 0 ? (
            <Empty title={t('tailoringDraft.nothingBuiltTitle')} bare>
              {t('tailoringDraft.nothingBuiltBody')}
            </Empty>
          ) : (
            <>
              <ul class="divide-y divide-line">
                {result.draft.lines.map((l) => (
                  <li class="py-2 text-sm">
                    <div class="text-meta text-ink-muted">
                      {t(l.kind === 'skills' ? 'tailoringDraft.line.skills' : 'tailoringDraft.line.bullet', { terms: l.terms.join(', ') || '—' })}
                    </div>
                    <div class="mt-1 whitespace-pre-line break-words text-ink" lang="en" translate="no">
                      {l.kind === 'bullet' ? `• ${l.text}` : l.text}
                    </div>
                    <div class="mt-1 flex flex-wrap gap-2">
                      {l.sources.map((s) => (
                        <a href={`/career/items/${s.itemId}/edit`} class="text-meta text-accent hover:underline" data-source-item={s.itemId} data-source-evidence={s.evidenceLevel}>
                          {t('tailoringDraft.source', { id: s.itemId, evidence: t(EVIDENCE_KEY[s.evidenceLevel]) })}
                        </a>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
              <div class="mt-3 flex flex-wrap items-center gap-3">
                <Button type="button" size="sm" variant="secondary" data-copy={draftText(result.draft)}>
                  {t('tailoringDraft.copy')}
                </Button>
                <form method="post" action={withMatch(`${base}.md`)}>
                  {result.selections.map((s) => (
                    <>
                      <input type="hidden" name="include" value={String(s.itemId)} />
                      <input type="hidden" name={`text_${s.itemId}`} value={s.text} />
                    </>
                  ))}
                  {result.skillTerms.map((term) => (
                    <input type="hidden" name="skill" value={term} />
                  ))}
                  <Button type="submit" size="sm" variant="secondary">
                    {t('tailoringDraft.download')}
                  </Button>
                </form>
                <CardLink href={`/jobs/${job.id}/target?match=${matchId}`}>{t('tailoringDraft.toTarget')}</CardLink>
              </div>
            </>
          )}
          {result.draft.dropped.length > 0 && (
            <Notice tone="warn" class="mt-3">
              <ul class="space-y-1">
                {result.draft.dropped.map((d) => (
                  <li>{t('tailoringDraft.dropped', { id: d.itemId, reason: t(DROP_KEY[d.reason]) })}</li>
                ))}
              </ul>
            </Notice>
          )}
          <Hint>{t('tailoringDraft.resultHint')}</Hint>
        </Card>
      )}
      <script type="module" dangerouslySetInnerHTML={{ __html: "import { wireCopy } from '/static/copy.mjs'; wireCopy(document);" }} />
    </Layout>
  );
};
