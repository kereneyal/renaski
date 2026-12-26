import { FeedbackWidget } from './feedback-widget';
/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, CardLink, Empty, FitBadge, Hint, Notice, PageHeader, Select } from '../ui';
import { formatDate } from '../format';
import { jobHref } from '../job-tabs';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import type { Gap, Tailoring } from '../../tailoring/model';
import { isAchievedResult, type CareerLine, type EvidenceLevel } from '../../career/model';

export interface TailoringChoice {
  id: number;
  resumeName: string;
  resumeVersion: number;
  score: number;
  createdAt: Date;
}

const STATUS_KEY: Record<Gap['status'], MessageKey> = {
  present: 'keyword.status.present',
  add: 'keyword.status.add',
  ask_user: 'keyword.status.askUser',
  cannot_claim: 'keyword.status.cannotClaim',
};

const STATE_TONE = { backed: 'ok', private: 'warn', unbacked: 'neutral' } as const;

const CAREER_EVIDENCE_KEY: Record<EvidenceLevel, MessageKey> = {
  verified: 'career.evidence.verified',
  user_confirmed: 'career.evidence.userConfirmed',
  target_kpi: 'career.evidence.targetKpi',
  strategy_proposal: 'career.evidence.strategyProposal',
  gap: 'career.evidence.gap',
};

const ClaimRefs: FC<{ ids: number[]; claimText: Map<number, string> }> = ({ ids, claimText }) => (
  <>
    {ids.map((id) => (
      <a href={`/claims/${id}`} class="me-2 text-meta text-accent hover:underline" title={claimText.get(id) ?? ''}>
        {t('tailoring.claimRef', { id })}
      </a>
    ))}
  </>
);

/** What the draft copies: the resume's own words, without the references, which are for the person. */
function draftText(view: Tailoring): string {
  return view.lines.map((l) => (l.kind === 'skills' ? l.text : `• ${l.text}`)).join('\n');
}

/** ADR 1032: the tailoring workspace. A draft to read and copy; nothing on this page changes a resume. */
export const TailoringPage: FC<{
  job: { id: number; title: string; company: string };
  choices: TailoringChoice[];
  matchId: number | null;
  view: Tailoring | null;
  career: readonly CareerLine[];
  claimText: Map<number, string>;
  verifiedCount: number;
  feedbackAllowed?: boolean;
}> = ({ job, choices, matchId, view, career, claimText, verifiedCount, feedbackAllowed = true }) => {
  const chosen = choices.find((m) => m.id === matchId) ?? null;
  return (
    <Layout title={job.title} titleIsData active="jobs">
      <PageHeader title={job.title} titleIsData back={{ href: `/jobs/${job.id}`, label: t('casefile.backToJob') }}>
        {t('tailoring.intro', { company: job.company })}
      </PageHeader>
      <Notice tone="ok">{t('tailoring.safety')}</Notice>
      {!view || !chosen ? (
        <Card>
          <Empty title={t('tailoring.noComparison')} bare action={<Button href={jobHref(job.id, 'match')}>{t('tailoring.compare')}</Button>}>
            {t('tailoring.noComparisonBody')}
          </Empty>
        </Card>
      ) : (
        <div class="mt-4 space-y-4">
          <Card>
            <form method="get" action={`/jobs/${job.id}/tailoring`} class="flex flex-wrap items-end gap-3">
              <label class="flex min-w-[16rem] flex-1 flex-col gap-1 text-label text-ink">
                {t('tailoring.comparison')}
                <Select name="match">
                  {choices.map((m) => (
                    <option value={String(m.id)} selected={m.id === chosen.id}>
                      {t('tailoring.choice', { name: m.resumeName, version: m.resumeVersion, score: m.score, date: formatDate(m.createdAt) })}
                    </option>
                  ))}
                </Select>
              </label>
              <Button variant="secondary">{t('tailoring.show')}</Button>
            </form>
            <div class="mt-3 flex flex-wrap items-center gap-3 text-sm text-ink-muted">
              <FitBadge score={chosen.score} />
              <span>{t('tailoring.summary', { present: view.present, gaps: view.gaps.length, backed: view.gaps.filter((g) => g.state === 'backed').length })}</span>
              {verifiedCount === 0 && (
                <a href="/claims" class="text-accent hover:underline">
                  {t('tailoring.noClaims')}
                </a>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title={t('tailoring.gaps')} />
            {view.gaps.length === 0 ? (
              <Empty title={t('tailoring.noGaps')} bare>
                {t('tailoring.noGapsBody')}
              </Empty>
            ) : (
              <ul class="divide-y divide-line">
                {view.gaps.map((g) => (
                  <li class="flex flex-wrap items-center gap-2 py-2 text-sm" data-gap={g.state}>
                    <span class="font-medium text-ink" translate="no">
                      {g.term}
                    </span>
                    <Badge>{t(`keyword.level.${g.requirement}`)}</Badge>
                    {g.primary && <Badge tone="info">{t('keyword.primary')}</Badge>}
                    <span class="text-meta text-ink-muted">{t(STATUS_KEY[g.status])}</span>
                    <Badge tone={STATE_TONE[g.state]}>{t(`tailoring.state.${g.state}`)}</Badge>
                    <span class="ms-auto">
                      <ClaimRefs ids={g.state === 'private' ? g.privateIds : g.claimIds} claimText={claimText} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Hint>{t('tailoring.gapsHint')}</Hint>
          </Card>

          <Card>
            <CardHeader title={t('tailoring.career.title')} />
            {career.length === 0 ? (
              <Empty title={t('tailoring.career.emptyTitle')} bare>
                {t('tailoring.career.emptyBody')}
              </Empty>
            ) : (
              <ul class="divide-y divide-line">
                {career.map((line) => (
                  <li class="flex flex-wrap items-center gap-2 py-2 text-sm" data-career-term={line.term} data-career-evidence={line.evidenceLevel}>
                    <span class="font-medium text-ink" translate="no">
                      {line.term}
                    </span>
                    {/* isAchievedResult is always true here — careerLines already filters to usableAsResumeFact items — asserted for anyone reading this page's markup, not just the code that built it. */}
                    <Badge tone={isAchievedResult(line.evidenceLevel) ? 'ok' : 'neutral'}>{t(CAREER_EVIDENCE_KEY[line.evidenceLevel])}</Badge>
                    <span class="text-meta text-ink-muted" lang="en" translate="no">
                      {line.text}
                    </span>
                    <a href={`/career/items/${line.itemId}/edit`} class="ms-auto text-meta text-accent hover:underline">
                      {t('tailoring.career.itemRef', { id: line.itemId })}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <Hint>{t('tailoring.career.hint')}</Hint>
          </Card>

          <Card>
            <CardHeader title={t('tailoring.draft')} />
            {view.lines.length === 0 ? (
              <Empty title={t('tailoring.noDraft')} bare action={<Button href="/claims" variant="secondary">{t('tailoring.toClaims')}</Button>}>
                {t('tailoring.noDraftBody')}
              </Empty>
            ) : (
              <>
                <ul class="divide-y divide-line">
                  {view.lines.map((l) => (
                    <li class="py-2 text-sm">
                      <div class="text-meta text-ink-muted">{t(l.kind === 'skills' ? 'tailoring.line.skills' : 'tailoring.line.bullet', { terms: l.terms.join(', ') })}</div>
                      <div class="mt-1 whitespace-pre-line break-words text-ink" lang="en" translate="no">
                        {l.kind === 'bullet' ? `• ${l.text}` : l.text}
                      </div>
                      <div class="mt-1">
                        <ClaimRefs ids={l.claimIds} claimText={claimText} />
                      </div>
                    </li>
                  ))}
                </ul>
                <div class="mt-3 flex flex-wrap items-center gap-3">
                  <Button type="button" size="sm" variant="secondary" data-copy={draftText(view)}>
                    {t('tailoring.copy')}
                  </Button>
                  <CardLink href={`/jobs/${job.id}/target?match=${chosen.id}`}>{t('tailoring.toTarget')}</CardLink>
                </div>
              </>
            )}
            <Hint>{t('tailoring.draftHint')}</Hint>
          </Card>
        </div>
      )}
      <script type="module" dangerouslySetInnerHTML={{ __html: "import { wireCopy } from '/static/copy.mjs'; wireCopy(document);" }} />
    
      {view && (
        <FeedbackWidget
          artifactType="tailoring"
          artifactRefId={matchId}
          returnTo={`/jobs/${job.id}/tailoring`}
          promptAllowed={feedbackAllowed}
        />
      )}
  </Layout>
  );
};
