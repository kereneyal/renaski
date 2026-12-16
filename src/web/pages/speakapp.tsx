/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { SpeakAppConnectionStatus } from '../../speakapp/connection';
import type { SpeakAppRecording } from '../../speakapp/model';
import type { SpeakAppIntelligenceState, SpeakAppRecoveryOffer, SpeakAppReview } from '../../speakapp/session';
import type { SpeakAppDebrief, SpeakAppDebriefFailure, InterviewIntelligenceBrief, InsightLabel } from '../../speakapp/debrief';
import type { InboxState } from '../../speakapp/inbox';
import { countByState } from '../../speakapp/inbox';
import type { MatchReason, RoundSuggestion } from '../../speakapp/match';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';
import type { FlashMessage } from '../flash';
import { Badge, Button, Card, Empty, Field, Flash, Notice, PageHeader, SectionTitle, Select, Textarea, When } from '../ui';
import { Layout } from '../layout';

export interface InboxItemView {
  recording: SpeakAppRecording;
  state: InboxState;
  confirmedRoundId: number | null;
  suggestion: RoundSuggestion | null;
}

type RoundChoice = { id: number; name: string; jobTitle: string };

export interface SpeakAppPageProps {
  /** The optional second stage, beside the draft; null until it is asked for. */
  intelligence?: SpeakAppIntelligenceState | null;
  /** The last failure of the summary draft, for the round it was asked for. */
  coreFailure?: { roundId: number; reason: SpeakAppDebriefFailure } | null;
  connection: SpeakAppConnectionStatus;
  items: readonly InboxItemView[];
  hasMore: boolean;
  review: SpeakAppReview | null;
  debrief: (SpeakAppDebrief & { roundId: number }) | null;
  /** The one other engine a cut-off draft may be tried on, if the person agrees. */
  recovery?: SpeakAppRecoveryOffer | null;
  rounds: readonly RoundChoice[];
  refreshedAt: Date | null;
  refreshStale: boolean;
  /** Recordings the stored inbox still owes a look (ADR 1052), listed here or not. */
  pending: number;
  flash?: FlashMessage | null;
}

const INBOX = '/interviews/speakapp';
const CONNECTION = '/settings/speakapp';

const ready = (status: string): boolean => status.toLowerCase() === 'done';

const STATE_TONE: Record<InboxState, 'neutral' | 'info' | 'ok'> = { new: 'info', reviewed: 'neutral', linked: 'ok', dismissed: 'neutral' };
const STATE_LABEL: Record<InboxState, MessageKey> = {
  new: 'speakapp.inbox.state.new',
  reviewed: 'speakapp.inbox.state.reviewed',
  linked: 'speakapp.inbox.state.linked',
  dismissed: 'speakapp.inbox.state.dismissed',
};
const CONFIDENCE_LABEL: Record<RoundSuggestion['confidence'], MessageKey> = {
  high: 'speakapp.inbox.confidence.high',
  medium: 'speakapp.inbox.confidence.medium',
  low: 'speakapp.inbox.confidence.low',
};
const REASON_LABEL: Record<MatchReason, MessageKey> = {
  sameDay: 'speakapp.inbox.reason.sameDay',
  within24h: 'speakapp.inbox.reason.within24h',
  companyMatch: 'speakapp.inbox.reason.companyMatch',
  jobTitleTokens: 'speakapp.inbox.reason.jobTitleTokens',
  roundNameTokens: 'speakapp.inbox.reason.roundNameTokens',
};

const metaLine = (r: SpeakAppRecording): string =>
  [r.date, r.language, r.duration === null ? null : String(r.duration)].filter(Boolean).join(' · ');

const SuggestionLine: FC<{ suggestion: RoundSuggestion | null; roundsById: Map<number, string> }> = ({ suggestion, roundsById }) => {
  if (!suggestion) return <p class="text-note text-ink-muted" data-ui="hint">{t('speakapp.inbox.noMatch')}</p>;
  const label = roundsById.get(suggestion.roundId);
  if (!label) return <p class="text-note text-ink-muted" data-ui="hint">{t('speakapp.inbox.noMatch')}</p>;
  return (
    <p class="text-note text-ink-muted" data-ui="hint">
      {t('speakapp.inbox.suggested')} <span class="text-ink" translate="no">{label}</span>
      {' · '}
      {t(CONFIDENCE_LABEL[suggestion.confidence])}
      {' · '}
      {suggestion.reasons.map((r) => t(REASON_LABEL[r])).join(', ')}
    </p>
  );
};

const InboxRow: FC<{ item: InboxItemView; roundsById: Map<number, string> }> = ({ item, roundsById }) => {
  const { recording, state } = item;
  const confirmed = item.confirmedRoundId !== null ? roundsById.get(item.confirmedRoundId) : null;
  return (
    <li class="flex flex-wrap items-start justify-between gap-3 py-3">
      <div class="min-w-0">
        <p class="font-medium text-ink" translate="no" dir="auto">{recording.title || t('speakapp.inbox.untitled')}</p>
        {metaLine(recording) ? <p class="text-sm text-ink-muted" translate="no">{metaLine(recording)}</p> : null}
        {state === 'linked' && confirmed ? (
          <p class="text-note text-ink-muted" data-ui="hint">{t('speakapp.inbox.linkedTo')} <span class="text-ink" translate="no">{confirmed}</span></p>
        ) : null}
        {state === 'new' || state === 'reviewed' ? <SuggestionLine suggestion={item.suggestion} roundsById={roundsById} /> : null}
      </div>
      <div class="flex shrink-0 flex-col items-end gap-2">
        <Badge tone={STATE_TONE[state]}>{t(STATE_LABEL[state])}</Badge>
        <div class="flex flex-wrap items-center justify-end gap-2">
          {state === 'dismissed' ? (
            <form method="post" action={`${INBOX}/inbox/restore`}>
              <input type="hidden" name="id" value={recording.id} />
              <Button variant="secondary" size="sm">{t('speakapp.inbox.restore')}</Button>
            </form>
          ) : (
            <>
              {ready(recording.status)
                ? <form method="post" action={`${INBOX}/review`}><input type="hidden" name="id" value={recording.id} /><Button variant="secondary" size="sm">{t('speakapp.review')}</Button></form>
                : <span class="text-sm text-ink-muted">{t('speakapp.processing')}</span>}
              <form method="post" action={`${INBOX}/inbox/dismiss`}><input type="hidden" name="id" value={recording.id} /><Button variant="ghost" size="sm">{t('speakapp.inbox.dismiss')}</Button></form>
            </>
          )}
        </div>
      </div>
    </li>
  );
};

const InboxGroup: FC<{ title: string; items: readonly InboxItemView[]; roundsById: Map<number, string> }> = ({ title, items, roundsById }) =>
  items.length === 0 ? <></> : (
    <div class="mt-4 first:mt-0">
      <p class="text-label text-ink-muted">{title} ({items.length})</p>
      <ul class="divide-y divide-line">
        {items.map((item) => <InboxRow item={item} roundsById={roundsById} />)}
      </ul>
    </div>
  );

const IntelligenceConfidenceBadge: FC<{ label: InsightLabel }> = ({ label }) => {
  const tone =
    label === 'fact' ? 'ok' :
    label === 'inference' ? 'info' :
    label === 'recommendation' ? 'violet' :
    'neutral';
  return <Badge tone={tone}>{t(`speakapp.label.${label}`)}</Badge>;
};

const Bidi: FC<{ text: string }> = ({ text }) => <bdi dir="auto">{text}</bdi>;

const InterviewIntelligenceCard: FC<{ intelligence: InterviewIntelligenceBrief }> = ({ intelligence }) => {
  const { topInsights, recruiterSignals, performance, hiringRisks, nextRoundPrep } = intelligence;
  const hasTopInsights = Boolean(topInsights && topInsights.length > 0);
  const hasSignals = recruiterSignals.length > 0;
  const hasPerformance =
    performance.strengths.length > 0 ||
    performance.weakExplanations.length > 0 ||
    performance.unsupportedClaims.length > 0 ||
    performance.missedOpportunities.length > 0;
  const hasRisks = hiringRisks.length > 0;
  const hasPrep =
    nextRoundPrep.recommendations.length > 0 ||
    nextRoundPrep.likelyQuestions.length > 0 ||
    nextRoundPrep.recommendedStories.length > 0 ||
    nextRoundPrep.specificImprovements.length > 0;

  if (!hasTopInsights && !hasSignals && !hasPerformance && !hasRisks && !hasPrep) return null;

  return (
    <div class="mb-4 grid gap-4 rounded-card border border-line bg-surface-overlay/50 p-4">
      <div>
        <div class="flex items-center justify-between gap-2">
          <SectionTitle>{t('speakapp.intelligence.title')}</SectionTitle>
          <Badge tone="violet">Intelligence</Badge>
        </div>
        <p class="text-sm text-ink-muted">{t('speakapp.intelligence.hint')}</p>
      </div>

      {hasTopInsights ? (
        <div class="rounded-card border border-accent/40 bg-surface p-3.5 shadow-sm">
          <div class="mb-2 flex items-center justify-between gap-2">
            <span class="text-entity text-ink" dir="auto">★ {t('speakapp.intelligence.topInsights')}</span>
            <Badge tone="violet">{topInsights!.length}</Badge>
          </div>
          <ul class="space-y-2">
            {topInsights!.map((item) => (
              <li class="space-y-0.5 rounded border border-line bg-surface-overlay/30 p-2 text-sm">
                <div class="flex items-start justify-between gap-2">
                  <span class="text-ink font-medium" dir="auto">• <Bidi text={item.text} /></span>
                  <IntelligenceConfidenceBadge label={item.label} />
                </div>
                {item.quote ? (
                  <blockquote class="border-s-2 border-line ps-2 text-meta italic text-ink-faint" dir="auto">
                    “<Bidi text={item.quote} />”
                  </blockquote>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {hasSignals ? (
        <div class="grid gap-2 border-t border-line pt-3">
          <p class="text-label font-semibold text-ink">{t('speakapp.intelligence.recruiterSignals')}</p>
          <div class="grid gap-2">
            {recruiterSignals.map((sig) => (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <div class="flex items-start justify-between gap-2">
                  <span class="font-medium text-ink" dir="auto">{sig.topic}</span>
                  <IntelligenceConfidenceBadge label={sig.label} />
                </div>
                <p class="mt-1 text-ink-muted" dir="auto">{sig.evaluationFocus}</p>
                {sig.quote ? (
                  <blockquote class="mt-2 border-s-2 border-line ps-2 text-meta italic text-ink-faint" dir="auto">
                    “{sig.quote}”
                  </blockquote>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {hasPerformance ? (
        <div class="grid gap-2 border-t border-line pt-3">
          <p class="text-label font-semibold text-ink">{t('speakapp.intelligence.performance')}</p>
          <div class="grid gap-3 sm:grid-cols-2">
            {performance.strengths.length > 0 ? (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <p class="font-medium text-ok">{t('speakapp.intelligence.strengths')}</p>
                <ul class="mt-2 space-y-2">
                  {performance.strengths.map((item) => (
                    <li class="space-y-1">
                      <div class="flex items-start justify-between gap-2">
                        <span class="text-ink" dir="auto">• {item.text}</span>
                        <IntelligenceConfidenceBadge label={item.label} />
                      </div>
                      {item.quote ? (
                        <blockquote class="border-s-2 border-line ps-2 text-meta italic text-ink-faint" dir="auto">
                          “{item.quote}”
                        </blockquote>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {performance.weakExplanations.length > 0 ? (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <p class="font-medium text-warn">{t('speakapp.intelligence.weakExplanations')}</p>
                <ul class="mt-2 space-y-2">
                  {performance.weakExplanations.map((item) => (
                    <li class="space-y-1">
                      <div class="flex items-start justify-between gap-2">
                        <span class="text-ink" dir="auto">• {item.text}</span>
                        <IntelligenceConfidenceBadge label={item.label} />
                      </div>
                      {item.quote ? (
                        <blockquote class="border-s-2 border-line ps-2 text-meta italic text-ink-faint" dir="auto">
                          “{item.quote}”
                        </blockquote>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {performance.unsupportedClaims.length > 0 ? (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <p class="font-medium text-ink-muted">{t('speakapp.intelligence.unsupportedClaims')}</p>
                <ul class="mt-2 space-y-2">
                  {performance.unsupportedClaims.map((item) => (
                    <li class="space-y-1">
                      <div class="flex items-start justify-between gap-2">
                        <span class="text-ink" dir="auto">• {item.text}</span>
                        <IntelligenceConfidenceBadge label={item.label} />
                      </div>
                      {item.quote ? (
                        <blockquote class="border-s-2 border-line ps-2 text-meta italic text-ink-faint" dir="auto">
                          “{item.quote}”
                        </blockquote>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {performance.missedOpportunities.length > 0 ? (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <p class="font-medium text-ink-muted">{t('speakapp.intelligence.missedOpportunities')}</p>
                <ul class="mt-2 space-y-2">
                  {performance.missedOpportunities.map((item) => (
                    <li class="space-y-1">
                      <div class="flex items-start justify-between gap-2">
                        <span class="text-ink" dir="auto">• {item.text}</span>
                        <IntelligenceConfidenceBadge label={item.label} />
                      </div>
                      {item.quote ? (
                        <blockquote class="border-s-2 border-line ps-2 text-meta italic text-ink-faint" dir="auto">
                          “{item.quote}”
                        </blockquote>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {hasRisks ? (
        <div class="grid gap-2 border-t border-line pt-3">
          <p class="text-label font-semibold text-ink">{t('speakapp.intelligence.hiringRisks')}</p>
          <div class="grid gap-2">
            {hiringRisks.map((risk) => (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <div class="flex items-start justify-between gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <Badge tone="warn">{t(`speakapp.riskCategory.${risk.category}` as MessageKey)}</Badge>
                    <span class="font-medium text-ink" dir="auto">{risk.concern}</span>
                  </div>
                  <IntelligenceConfidenceBadge label={risk.label} />
                </div>
                {risk.quote ? (
                  <blockquote class="mt-2 border-s-2 border-line ps-2 text-meta italic text-ink-faint" dir="auto">
                    “{risk.quote}”
                  </blockquote>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {hasPrep ? (
        <div class="grid gap-2 border-t border-line pt-3">
          <p class="text-label font-semibold text-ink">{t('speakapp.intelligence.nextRoundPrep')}</p>
          <div class="grid gap-3 sm:grid-cols-2">
            {nextRoundPrep.recommendations.length > 0 ? (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <p class="font-medium text-ink">{t('speakapp.intelligence.recommendations')}</p>
                <ul class="mt-2 space-y-2">
                  {nextRoundPrep.recommendations.map((rec) => (
                    <li class="space-y-1">
                      <div class="flex items-start justify-between gap-2">
                        <span class="text-ink" dir="auto">• {rec.text}</span>
                        <IntelligenceConfidenceBadge label={rec.label} />
                      </div>
                      {rec.quote ? (
                        <blockquote class="border-s-2 border-line ps-2 text-meta italic text-ink-faint" dir="auto">
                          “{rec.quote}”
                        </blockquote>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {nextRoundPrep.likelyQuestions.length > 0 ? (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <p class="font-medium text-ink">{t('speakapp.intelligence.likelyQuestions')}</p>
                <ul class="mt-2 space-y-1">
                  {nextRoundPrep.likelyQuestions.map((q) => (
                    <li class="text-ink" dir="auto">• {q}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {nextRoundPrep.recommendedStories.length > 0 ? (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <p class="font-medium text-ink">{t('speakapp.intelligence.recommendedStories')}</p>
                <ul class="mt-2 space-y-2">
                  {nextRoundPrep.recommendedStories.map((story) => (
                    <li class="space-y-0.5">
                      <p class="font-medium text-ink" dir="auto">• {story.topic}</p>
                      <p class="text-meta text-ink-muted" dir="auto">{story.why}</p>
                      {story.existingEvidenceMatch ? (
                        <p class="text-meta text-accent-strong" dir="auto">
                          {t('speakapp.existingMatch')} {story.existingEvidenceMatch}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {nextRoundPrep.specificImprovements.length > 0 ? (
              <div class="rounded-card border border-line bg-surface p-3 text-sm">
                <p class="font-medium text-ink">{t('speakapp.intelligence.specificImprovements')}</p>
                <ul class="mt-2 space-y-1">
                  {nextRoundPrep.specificImprovements.map((imp) => (
                    <li class="text-ink" dir="auto">• {imp}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
};

type StageStatus = 'notGenerated' | 'ready' | 'failed';
const STATUS_TONE: Record<StageStatus, 'neutral' | 'ok' | 'danger'> = { notGenerated: 'neutral', ready: 'ok', failed: 'danger' };

/** The two stages side by side: a missing intelligence is "not generated", never a failed summary. */
const DraftStatus: FC<{ core: StageStatus; intelligence: StageStatus }> = ({ core, intelligence }) => (
  <div class="mb-5 rounded-card border border-line p-4" data-ui="draft-status">
    <SectionTitle>{t('speakapp.status.title')}</SectionTitle>
    <ul class="mt-2 grid gap-2 text-sm">
      <li class="flex items-center justify-between gap-3"><span>{t('speakapp.status.core')}</span><Badge tone={STATUS_TONE[core]}>{t(`speakapp.status.${core}` as MessageKey)}</Badge></li>
      <li class="flex items-center justify-between gap-3"><span>{t('speakapp.status.intelligence')}</span><Badge tone={STATUS_TONE[intelligence]}>{t(`speakapp.status.${intelligence}` as MessageKey)}</Badge></li>
    </ul>
  </div>
);

/** The optional second stage: the button that asks for it, or what came of it. Its own form: it never rides with Save. */
const IntelligencePanel: FC<{ roundId: number; state: SpeakAppIntelligenceState | null }> = ({ roundId, state }) => (
  <div class="mb-5 grid gap-3 rounded-card border border-line p-4" data-ui="intelligence-stage">
    {state?.status === 'ready'
      ? <>
          {state.intelligence ? <InterviewIntelligenceCard intelligence={state.intelligence} /> : <Notice tone="warn">{t('speakapp.intelligence.empty')}</Notice>}
          <p class="text-meta text-ink-muted">{t('speakapp.debriefModel', { model: state.model })}</p>
        </>
      : <form method="post" action={`${INBOX}/debrief/intelligence`} class="grid gap-3">
          <input type="hidden" name="roundId" value={String(roundId)} />
          <p class="text-sm text-ink-muted" data-ui="hint">{t('speakapp.intelligence.generateHint')}</p>
          <div><Button variant={state?.status === 'failed' ? 'secondary' : 'primary'}>{state?.status === 'failed' ? t('speakapp.intelligence.retry') : t('speakapp.intelligence.generate')}</Button></div>
        </form>}
  </div>
);

export const SpeakAppPage: FC<SpeakAppPageProps> = ({ connection, items, hasMore, review, debrief, intelligence = null, coreFailure = null, recovery, rounds, refreshedAt, refreshStale, pending, flash }) => {
  const roundsById = new Map(rounds.map((r) => [r.id, `${r.name} · ${r.jobTitle}`]));
  const counts = countByState(items.map((i) => i.state));
  const group = (state: InboxState): readonly InboxItemView[] => items.filter((i) => i.state === state);
  // Pre-select the suggested round for the recording under review, so the person confirms rather than hunts (never auto-links).
  const reviewItem = review ? items.find((i) => i.recording.id === review.recording.id) : undefined;
  const suggestedRoundId = reviewItem?.suggestion?.roundId ?? null;
  return (
    <Layout title={t('speakapp.inbox.title')} active="speakappInbox">
      <PageHeader title={t('speakapp.inbox.title')} help="interview-practice">{t('speakapp.intro')}</PageHeader>
      <Flash flash={flash} />
      {connection.connected ? <Card class="mb-4">
        <Notice tone="warn">{t('speakapp.readOnly')}</Notice>
        <div class="mt-4 flex flex-wrap items-center gap-3">
          <form method="post" action={`${INBOX}/recordings`}><Button>{t('speakapp.inbox.refreshNow')}</Button></form>
          <a href={CONNECTION} class="text-note font-medium text-link hover:text-link-hover">{t('speakapp.manageConnection')}</a>
        </div>
        <p class="mt-2 text-meta text-ink-muted">
          {refreshedAt ? <>{t('speakapp.inbox.lastRefreshed')} <When at={refreshedAt} />{refreshStale ? ` · ${t('speakapp.inbox.stale')}` : ''}</> : t('speakapp.inbox.neverRefreshed')}
        </p>
        <div class="mt-4 border-t border-line pt-4">
          <SectionTitle>{t('speakapp.library')}</SectionTitle>
          <p class="text-sm text-ink-muted" data-ui="hint">{t('speakapp.inbox.hint')}</p>
          {items.length === 0
            ? <div class="mt-3"><Empty title={pending > 0 ? t('speakapp.inbox.pendingUnlisted', { count: pending }) : t('speakapp.empty')}>{t('speakapp.inbox.emptyHint')}</Empty></div>
            : <div class="mt-3">
                <p class="mb-2 text-meta text-ink-muted">{t('speakapp.inbox.newCount', { count: counts.new })}</p>
                <InboxGroup title={t('speakapp.inbox.state.new')} items={group('new')} roundsById={roundsById} />
                <InboxGroup title={t('speakapp.inbox.state.reviewed')} items={group('reviewed')} roundsById={roundsById} />
                <InboxGroup title={t('speakapp.inbox.state.linked')} items={group('linked')} roundsById={roundsById} />
                <InboxGroup title={t('speakapp.inbox.state.dismissed')} items={group('dismissed')} roundsById={roundsById} />
              </div>}
          {hasMore ? <form method="post" action={`${INBOX}/recordings/more`} class="mt-3"><Button variant="secondary">{t('speakapp.previous')}</Button></form> : null}
        </div>
      </Card> : <Empty title={t('speakapp.disconnected')} action={<Button href={CONNECTION} variant="secondary">{t('speakapp.connect')}</Button>}>{t('speakapp.consent')}</Empty>}
      {review ? <Card>
        <SectionTitle>{t('speakapp.transcript')}</SectionTitle>
        <p class="mb-3 text-sm text-ink-muted" translate="no">{review.recording.title} · {t('speakapp.transcriptHint')}</p>
        <pre class="max-h-[36rem] overflow-auto whitespace-pre-wrap rounded-card bg-surface-overlay p-4 text-sm text-ink" dir="auto">{review.transcript}</pre>
        <div class="mt-5 border-t border-line pt-5">
          <SectionTitle>{t('speakapp.linkTitle')}</SectionTitle>
          <p class="mb-3 text-sm text-ink-muted">{t('speakapp.inbox.confirmHint')}</p>
          {rounds.length === 0
            ? <Notice tone="warn">{t('speakapp.noRounds')}</Notice>
            : <>
              <form method="post" action={`${INBOX}/debrief`} class="mb-5 grid gap-3 rounded-card border border-line p-4">
                <SectionTitle>{t('speakapp.debriefTitle')}</SectionTitle>
                <p class="text-sm text-ink-muted">{t('speakapp.debriefHint')}</p>
                <Field label={t('speakapp.pickRound')}>
                  <Select name="roundId" required>
                    <option value="">{t('speakapp.pickRound')}</option>
                    {rounds.map((round) => <option value={String(round.id)} selected={(debrief?.roundId ?? suggestedRoundId) === round.id} translate="no">{round.name} · {round.jobTitle}</option>)}
                  </Select>
                </Field>
                <div><Button>{t('speakapp.makeDebrief')}</Button></div>
              </form>
              <DraftStatus core={debrief?.roundId !== undefined ? 'ready' : coreFailure ? 'failed' : 'notGenerated'} intelligence={intelligence?.status ?? 'notGenerated'} />
              {recovery && !debrief ? <form method="post" action={`${INBOX}/debrief`} class="mb-5 grid gap-3 rounded-card border border-line p-4">
                <input type="hidden" name="roundId" value={String(recovery.roundId)} />
                <input type="hidden" name="recover" value="1" />
                <input type="hidden" name="engine" value={recovery.engine} />
                <Notice tone="warn">{t('speakapp.debriefRecoverHint', { engine: recovery.engineLabel })}</Notice>
                <div><Button>{t('speakapp.debriefRecoverButton', { engine: recovery.engineLabel })}</Button></div>
              </form> : null}
              {debrief ? <form method="post" action={`${INBOX}/debrief/save`} class="mb-5 grid gap-3 rounded-card border border-line p-4">
                <input type="hidden" name="roundId" value={String(debrief.roundId)} />
                <Notice tone="warn">{t('speakapp.debriefReview')}</Notice>
                {debrief.warnings?.includes('no-speaker-labels') ? <Notice tone="warn">{t('speakapp.noSpeakerLabels')}</Notice> : null}
                {([
                  ['overview', 'speakapp.debriefOverview', debrief.overview],
                  ['questionsAsked', 'interviews.field.questionsAsked', debrief.questionsAsked],
                  ['feedback', 'interviews.field.feedback', debrief.feedback],
                  ['followUps', 'speakapp.debriefFollowUps', debrief.followUps],
                  ['terms', 'speakapp.debriefTerms', debrief.terms],
                ] as const).map(([name, label, value]) => <div class="grid gap-2">
                  <label class="flex items-center gap-2 text-sm font-medium"><input type="checkbox" name="section" value={name} checked={Boolean(value)} /> {t(label)}</label>
                  <Textarea name={name} rows={4} maxlength={4000} dir="auto">{value}</Textarea>
                </div>)}
                {debrief.factSuggestions.length > 0 ? <div class="grid gap-3 border-t border-line pt-4">
                  <div>
                    <SectionTitle>{t('speakapp.factSuggestions')}</SectionTitle>
                    <p class="text-sm text-ink-muted">{t('speakapp.factSuggestionsHint')}</p>
                  </div>
                  {debrief.factSuggestions.map((fact, index) => <div class="grid gap-2 rounded-card border border-line p-3">
                    <div class="flex items-start justify-between gap-2">
                      <label class="flex items-start gap-2 text-sm font-medium">
                        <input type="checkbox" name="fact" value={String(index)} />
                        <span>{t('speakapp.addFactDraft')}</span>
                      </label>
                      {fact.isDuplicate ? (
                        <Badge tone="neutral">{t('speakapp.duplicateBadge')}</Badge>
                      ) : fact.isEnrichment ? (
                        <Badge tone="violet">{t('speakapp.enrichmentBadge')}</Badge>
                      ) : (
                        <Badge tone="ok">{t('speakapp.newFactBadge')}</Badge>
                      )}
                    </div>
                    {fact.existingMatchText ? (
                      <div class="rounded border border-line bg-surface-overlay/80 p-2 text-meta text-ink-muted" dir="auto">
                        <span class="font-medium text-ink">{fact.isDuplicate ? t('speakapp.duplicateBadge') : t('speakapp.existingMatch')}</span>{' '}
                        <span class="italic text-ink"><bdi dir="auto">{fact.existingMatchText}</bdi></span>
                      </div>
                    ) : null}
                    <Textarea name={`factText.${index}`} rows={2} maxlength={2000} dir="auto">{fact.text}</Textarea>
                    <p class="text-note text-ink-muted">{t('speakapp.factEvidence')}</p>
                    <blockquote class="border-s-2 border-line ps-3 text-sm text-ink-muted" dir="auto"><bdi dir="auto">{fact.quote}</bdi></blockquote>
                  </div>)}
                </div> : null}
                <p class="text-meta text-ink-muted">{t('speakapp.debriefModel', { model: debrief.model })}</p>
                <div><Button>{t('speakapp.saveApproved')}</Button></div>
              </form> : null}
              {debrief
                ? <IntelligencePanel roundId={debrief.roundId} state={intelligence?.roundId === debrief.roundId ? intelligence : null} />
                : <p class="mb-5 text-meta text-ink-muted" data-ui="hint">{t('speakapp.intelligence.needsCore')}</p>}
              <form method="post" action={`${INBOX}/link`} class="grid gap-3">
                <Field label={t('speakapp.pickRound')}>
                  <Select name="roundId" required>
                    <option value="">{t('speakapp.pickRound')}</option>
                    {rounds.map((round) => <option value={String(round.id)} selected={suggestedRoundId === round.id} translate="no">{round.name} · {round.jobTitle}</option>)}
                  </Select>
                </Field>
                <Field label={t('interviews.field.questionsAsked')} hint={t('speakapp.notesHint')}>
                  <Textarea name="questionsAsked" rows={4} maxlength={8000} dir="auto" />
                </Field>
                <Field label={t('interviews.field.feedback')} hint={t('speakapp.notesHint')}>
                  <Textarea name="feedback" rows={4} maxlength={8000} dir="auto" />
                </Field>
                <div><Button>{t('speakapp.saveNotes')}</Button></div>
              </form>
            </>}
        </div>
      </Card> : null}
    </Layout>
  );
};

/** Settings keeps only this (ADR 1054): the OAuth connection, and the way to the inbox. */
export const SpeakAppConnectionPage: FC<{ connection: SpeakAppConnectionStatus; flash?: FlashMessage | null }> = ({ connection, flash }) => (
  <Layout title={t('speakapp.title')} active="settings">
    <PageHeader title={t('speakapp.title')} back={{ href: '/settings?tab=notifications', label: t('nav.settings') }}>
      {t('speakapp.connectionIntro')}
    </PageHeader>
    <Flash flash={flash} />
    <Card>
      <SectionTitle>{connection.connected ? t('speakapp.connected') : t('speakapp.disconnected')}</SectionTitle>
      <Notice tone="warn" class="mt-3">{t('speakapp.readOnly')}</Notice>
      {connection.connected ? (
        <div class="mt-4 flex flex-wrap gap-2">
          <Button href={INBOX}>{t('speakapp.openInbox')}</Button>
          <form method="post" action={`${CONNECTION}/disconnect`}><Button variant="secondary">{t('speakapp.disconnect')}</Button></form>
        </div>
      ) : (
        <div class="mt-4">
          <p class="mb-3 text-sm text-ink-muted">{t('speakapp.consent')}</p>
          <form method="post" action={`${CONNECTION}/connect`}><Button>{t('speakapp.connect')}</Button></form>
        </div>
      )}
    </Card>
  </Layout>
);
