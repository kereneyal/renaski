/** @jsxImportSource hono/jsx */
import { PlaceUnverifiedTag } from './place-unverified-tag';
import { pointsOf, type FitBreakdown } from '../../fit/weighted';
import type { LinkedClaim } from '../../fit/store';
import type { FC, PropsWithChildren } from 'hono/jsx';
import type { AssistedApplyPacket, JobStatus } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { companyOnPage } from '../../employer';
import {
  CompanyName,
  ActionForm,
  Badge,
  Button,
  Card,
  Disclosure,
  Field,
  FitBadge,
  Flash,
  Hint,
  Input,
  Notice,
  SectionTitle,
  Select,
  StatusBadge,
  Tabs,
  Tag,
  Textarea,
  type ButtonVariant, Money, latinLang } from '../ui';
import { toCheckInterval } from '../../watchlist/interval';
import { formatDate, formatPosted, formatRelative, formatSalary, safeHref } from '../format';
import { techLabels } from '../tech-label';
import { sourceLabel } from '../source-names';
import { AdzunaLabel, FranceTravailLine, JsonTree } from './attribution';
import { formatUsdPerYear } from '../../currency';
import { flagOf } from '../../countries';
import type { WorkplaceCode } from '../../location';
import { appliedWithLabel } from '../../jobs/applied-with';
import { needsAppliedResume } from '../applied-resume';
import type { FlashMessage } from '../flash';
import type { JobTab } from '../job-tabs';
import { jobHref } from '../job-tabs';
import { CoverLetterCard, type CoverLetterCardProps } from './cover-letter-card';
import { notEnglishNotice } from '../../text-language';
import { ResumeMatchCard, type ResumeMatchCardProps } from './resume-match-card';
import { JobReadinessCard } from './job-readiness-card';
import type { Readiness } from '../readiness';
import type { PrepTask } from '../routes/today';
import { VerificationCard, type VerificationCardProps } from './verification-card';
import { livenessCodeLabel } from '../../verification/liveness';
import type { MessageKey } from '../../i18n/catalog';
import { placeName, workplaceName } from '../../i18n/places';
import { wordedStage, type StageDef } from '../stage-config';
import type { AiBilling } from '../../ai-usage';
import { AddTaskForm, TaskList } from './today';
import type { TaskItem } from '../today';
import { t } from '../../i18n/t';
import { tRich } from '../rich';
import { ApplicationPackCard, PACK_LINE_ID, type ApplicationPackProps } from './application-pack-card';
import { packBusy } from '../../pack/view';
import { NOT_A_POSTING_FLAG } from '../../datasets/posting-file';
import { NO_PROFILE_STACK_FLAG, NO_STACK_FIT_CAP } from '../../profile-guards';
import type { CompanyCompSummary } from '../../compensation/model';
import { CompSummaryCard } from './compensation';
import { editedFields, readManualEdits, scorePending } from '../../jobs/manual-edits';
import { formatList } from '../../i18n/format';

interface JobDetail {
  id: number;
  /** ADR 0062: the file of a folder source the job came from. */
  sourceFile: string | null;
  title: string;
  url: string;
  location: string;
  /** ADR 0031: the structured reading of `location`, shown as chips under it. */
  workplace: WorkplaceCode;
  countries: string[];
  regions: string[];
  description: string;
  /** ADR 0043: set when the description was replaced with the company's own listing (the original kept) or restored. */
  descriptionOriginal: string | null;
  descriptionRefreshedAt: Date | null;
  fitScore: number | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  /** ADR 0034: the offer as the source sent it, and the source's own last update. */
  sourcePayload: unknown;
  sourceUpdatedAt: Date | null;
  techMatch: string[];
  redFlags: string[];
  summary: string | null;
  status: JobStatus;
  fetchedAt: Date;
  postedAt: Date;
  /** #458: false when the source gave no date — `postedAt` is when the posting was first seen. */
  postedAtKnown: boolean;
  alertedAt: Date | null;
  externalId: string;
  /** ADR 0056: who hires, when an aggregator named them. */
  employer: string | null;
  company: {
    id: number;
    name: string;
    atsType: string;
    atsToken: string;
    /** §17: on the user's watchlist, and how it is checked (ADR 0036). */
    watched: boolean;
    checkEvery: string;
    alertPolicy: string;
  };
  appliedAt: Date | null;
  appliedResumeId: number | null;
  appliedResumeVersion: number | null;
  /** The resume's words as they were on the day — a version is edited in place (#74). */
  appliedResumeText: string | null;
  /** null once the resume row is deleted — the snapshot outlives it. */
  appliedResume: { name: string } | null;
  pipelineStage: string | null;
  recruiterContact: string | null;
  applicationNotes: string | null;
  priorityRulesApplied: string[];
  liveness: string | null;
  livenessCode: string | null;
  livenessCheckedAt: Date | null;
  // F3 (ADR 0018): the same posting seen at another company's source.
  crossListedOf: CrossListedJob | null;
  crossListings: CrossListedJob[];
  /** ADR 1076: the person's corrections (jobs/manual-edits.ts). */
  manualEdits: unknown;
}

export interface MuteState {
  name: string;
  key: string;
  muted: { reason: string | null; since: Date } | null;
}

export interface CrossListedJob {
  id: number;
  title: string;
  /** Who the copy says hires; null when it names nobody. */
  employer: string | null;
  company: { name: string; atsType: string };
}

/** One running search's verdict on this posting (ADR 0028). */
export interface ProfileScore {
  profileId: number;
  name: string;
  active: boolean;
  fitScore: number;
  locationMatch: boolean;
  /** Why the columns say it is a mismatch; null when only the summary can tell. */
  locationReason: string | null;
  /** Why the stored place opens a remote posting to this search (#605): shown beside a summary that may say the opposite. */
  openThrough: string | null;
  summary: string | null;
  /** How the code summed this search's score (ADR 1012); null for a score on the model's number alone. */
  breakdown: FitBreakdown | null;
  /** The claims its dimensions link (ADR 1021), by id. */
  fitClaims: ReadonlyMap<number, LinkedClaim>;
}

export interface JobDetailProps {
  job: JobDetail;
  /** Resumes offered by "Mark applied", and the one it starts on. */
  /** `packValue`: the picker's value for the application pack's file, while a ready pack no one froze exists (applied-resume.ts:packChoiceValue). */
  appliedResumePicker: { resumes: { id: number; name: string }[]; suggestedId: number | null; packValue: string | null };
  /** Every search that has scored this posting, best first. */
  profileScores: ProfileScore[];
  /** Where each running search looks, to say when this posting's place is unverified (ADR 1078). */
  searchAreas?: { countries: string[]; regions: string[]; residence: string | null }[];
  applicationTrackingEnabled: boolean;
  /** Configured funnel stages in order (ADR 0025). */
  pipelineStages: StageDef[];
  verification: VerificationCardProps['verification'];
  verificationCount: number;
  /** A verify run in flight for this job — the card points at its progress page instead of a second button (#161). */
  verificationRun: VerificationCardProps['run'];
  /** What the AI research usually costs here; null until there are three. */
  verifyCost: { micro: number; billing: AiBilling } | null;
  /** What the AI spent on this posting so far (ai-spend.ts:jobSpendText); null when nothing was recorded. */
  aiSpent: string | null;
  /** Who this posting's company is to the mute list (ADR 0056); null when nobody said who hires. */
  mute: MuteState | null;
  /** Market compensation & leveling benchmarks for the hiring company, if known. */
  compSummary?: CompanyCompSummary | null;
  /** The job's open follow-ups (ADR 1010), and today in the dashboard's zone. */
  followUps: { tasks: TaskItem[]; today: string };
  resumeMatch: ResumeMatchCardProps;
  coverLetters: CoverLetterCardProps;
  applicationPack: ApplicationPackProps;
  /** The system-computed readiness checklist for this posting (readiness.ts). */
  readiness: Readiness;
  /** The person's own prep tasks for the readiness card's manual half (today.ts:prepTasksForJob). */
  prepTasks: PrepTask[];
  /** The tab this request means (job-tabs.ts), and the four labels with what exists behind each. */
  tab: JobTab;
  tabs: { tab: JobTab; label: string }[];
  assistedApplyPackets?: AssistedApplyPacket[];
  flash?: FlashMessage | null;
}

/** How often the pack tab reloads while a pack is being prepared; a step takes from a second to a few minutes. */
const PACK_REFRESH_SECONDS = 8;

/** The id the out-of-form select and the in-row button both post through. */
const MARK_APPLIED_FORM = 'mark-applied';

// "Mark applied" is not in this list: it posts through MARK_APPLIED_FORM so the
// resume select can sit above the row while the button stays inside it.
// Each label is the catalog key of the button's word, read when the page renders.
const STATUS_ACTIONS: { status: JobStatus; label: MessageKey; variant: ButtonVariant }[] = [
  { status: 'SAVED', label: 'job.action.save', variant: 'violet' },
  { status: 'DISMISSED', label: 'job.action.dismiss', variant: 'secondary' },
  { status: 'NEW', label: 'job.action.reopen', variant: 'secondary' },
];

export const JobDetailPage: FC<JobDetailProps> = ({
  job,
  appliedResumePicker,
  profileScores,
  searchAreas = [],
  applicationTrackingEnabled,
  pipelineStages,
  verification,
  verificationCount,
  verificationRun,
  verifyCost,
  aiSpent,
  mute,
  compSummary = null,
  followUps,
  resumeMatch,
  coverLetters,
  applicationPack,
  readiness,
  prepTasks,
  tab,
  tabs,
  assistedApplyPackets = [],
  flash,
}) => (
  // A pack in the queue or in flight is the one thing on this page that changes by itself. The tab asks
  // for its state (public/pack-tab.mjs) rather than reloading: the rail beside it holds forms, and a
  // reload every few seconds threw away whatever was being typed into them (#378).
  <Layout
    title={job.title}
    titleIsData
    active="jobs"
    refreshWithoutScript={tab === 'pack' && packBusy(applicationPack.pack) ? PACK_REFRESH_SECONDS : undefined}
  >
    {/* One solid button a tab: the comparison and the letter bring their own
        ("Tailor resume", "Copy letter"), so the header's steps back on those. */}
    <PageHeaderBlock job={job} searchAreas={searchAreas} primary={tab === 'posting' || tab === 'verify'} />
    <Flash flash={flash}>
      {flash?.tailor && (
        <Button href={flash.tailor} size="sm">
          {t('job.tailorResume')}
        </Button>
      )}
      {flash?.rerun && resumeMatch.selected && (
        <form method="post" action={`/jobs/${job.id}/match`}>
          <input type="hidden" name="resumeId" value={resumeMatch.selected.resumeId} />
          <input type="hidden" name="force" value="1" />
          {/* Repeat the comparison the user asked for, not the default one. */}
          <input type="hidden" name="mode" value={flash.mode ?? 'fast'} />
          <Button variant="secondary" size="sm">
            {t('job.reRunAnyway')}
          </Button>
        </form>
      )}
    </Flash>
    <CrossListingNotice job={job} />

    <Tabs
      label={t('job.jobSections')}
      class="mb-4"
      tabs={tabs.map((entry) => ({ href: jobHref(job.id, entry.tab), label: entry.label, current: entry.tab === tab }))}
    />

    <div class="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div class="min-w-0 space-y-4">

        {tab === 'verify' && (
        <VerificationCard
          jobId={job.id}
          liveness={
            job.liveness && job.livenessCode && job.livenessCheckedAt
              ? { liveness: job.liveness, code: job.livenessCode, checkedAt: job.livenessCheckedAt }
              : null
          }
          verification={verification}
          verificationCount={verificationCount}
          run={verificationRun}
          url={job.url}
          cost={verifyCost}
        />
        )}

        {/* S20: the comparison and the letter are written for English; a posting that is not says so first. */}
        {(tab === 'match' || tab === 'letter') && notEnglishNotice(job.description) && (
          <Hint class="mb-3">{notEnglishNotice(job.description)}</Hint>
        )}
        {tab === 'match' && <ResumeMatchCard {...resumeMatch} />}

        {tab === 'letter' && <CoverLetterCard {...coverLetters} />}

        {tab === 'pack' && <ApplicationPackCard {...applicationPack} />}

        {/* Application readiness for this posting: what is already prepared, what is
            missing, the person's own reversible prep checks, and the one local next step
            (readiness.ts). Hidden once the job is applied to or dismissed; never an
            outward action. Shown on the posting tab, above the posting itself. */}
        {tab === 'posting' && <JobReadinessCard jobId={job.id} tab={tab} readiness={readiness} manual={prepTasks} />}

        {/* #570: on a narrower screen the posting's own words lead and the classifier follows them; from xl the
            classifier heads the column as before. The rules between the parts follow the order they are seen in. */}
        {tab === 'posting' && (
        <Card flush class="flex flex-col">
        <div class="order-last border-t border-line xl:order-none xl:border-t-0">
          <ClassifierCard job={job} scores={profileScores} tab={tab} />
        </div>
        {job.company.atsType === 'FRANCETRAVAIL' && job.sourcePayload !== null && job.sourcePayload !== undefined && (
          <Card variant="flat" class="border-t border-line p-5">
            <SectionTitle>{t('job.fullOfferAsPublishedBy')}</SectionTitle>
            <Hint class="mb-3">
              {t('job.everyFieldTheBoardSent')}
            </Hint>
            <details>
              <summary class="cursor-pointer select-none text-label text-ink">{t('job.showAllFields')}</summary>
              {/* The offer as France Travail wrote it. */}
              <div class="mt-3 overflow-x-auto" translate="no" lang="fr">
                <JsonTree value={job.sourcePayload} />
              </div>
            </details>
          </Card>
        )}

        <Card variant="flat" class="order-first p-5 xl:order-none xl:border-t xl:border-line">
          <SectionTitle>{t('job.description')}</SectionTitle>
          {job.descriptionRefreshedAt && (
            <div class="mb-3 flex flex-wrap items-center gap-2 text-note text-ink-muted">
              <span>
                {job.descriptionOriginal !== null
                  ? t('job.descriptionReplaced', { when: formatRelative(job.descriptionRefreshedAt), chars: job.descriptionOriginal.length })
                  : t('job.descriptionRestored', { when: formatRelative(job.descriptionRefreshedAt) })}
              </span>
              {job.descriptionOriginal !== null && (
                <ActionForm action={`/jobs/${job.id}/description/restore`}>
                  <Button variant="secondary" size="sm">
                    {t('job.restoreTheOriginal')}
                  </Button>
                </ActionForm>
              )}
            </div>
          )}
          {/* The posting's own words: data, whatever language the page is in; "empty" is ours. */}
          <div class="whitespace-pre-line break-words text-sm leading-6 text-ink-muted" translate={job.description ? 'no' : undefined}>
            {job.description || t('job.empty')}
          </div>
          <details class="mt-4 border-t border-line pt-4">
            <summary class="cursor-pointer select-none text-sm font-medium text-link hover:text-link-hover">
              {t('job.editDescription')}
            </summary>
            <form method="post" action={`/jobs/${job.id}/description/edit`} class="mt-3 space-y-3">
              <Hint>{t('job.editDescriptionHint')}</Hint>
              <Textarea name="text" rows={16} aria-label={t('job.description')}>
                {job.description}
              </Textarea>
              <Button variant="secondary">{t('job.saveDescription')}</Button>
            </form>
          </details>
        </Card>
        </Card>
        )}

        {tab === 'posting' && mute && (
          <CompSummaryCard
            companyName={mute.name}
            employerKey={mute.key}
            summary={compSummary}
            returnTo={jobHref(job.id, tab)}
            compact
          />
        )}
      </div>
      {/* The rail rides on every tab, and its forms carry the tab so a status change returns to it. From xl it
          stands beside the tab; on a narrower screen it is no box of its own (`contents`), so its status actions
          lead and its facts and tracking follow what the tab shows (#570). */}
      <div class="contents xl:block xl:space-y-4">
        <JobActions job={job} appliedResumePicker={appliedResumePicker} tab={tab} />
        <JobRail job={job} appliedResumePicker={appliedResumePicker} applicationTrackingEnabled={applicationTrackingEnabled} pipelineStages={pipelineStages} aiSpent={aiSpent} mute={mute} followUps={followUps} tab={tab} assistedApplyPackets={assistedApplyPackets} />
      </div>
    </div>
    {/* Copy on the suggestion cards and the change sheet; the card itself is
        server-rendered, so this is all the JavaScript this page needs. */}
    <script type="module" dangerouslySetInnerHTML={{ __html: COPY_BOOT }} />
    {tab === 'pack' && packBusy(applicationPack.pack) && <script type="module" dangerouslySetInnerHTML={{ __html: packBoot(job.id) }} />}
  </Layout>
);

type RailProps = Pick<JobDetailProps, 'job' | 'appliedResumePicker' | 'applicationTrackingEnabled' | 'pipelineStages' | 'aiSpent' | 'mute' | 'followUps' | 'tab' | 'assistedApplyPackets'>;

/** Mark applied and the status buttons: the rail's head, and on a narrower screen the row above the tab. */
const JobActions: FC<Pick<RailProps, 'job' | 'appliedResumePicker' | 'tab'>> = ({ job, appliedResumePicker, tab }) => (
  <Card class="order-first min-w-0">
    <MarkAppliedPicker job={job} picker={appliedResumePicker} tab={tab} />
    <div class="flex flex-wrap items-center gap-2">
      {job.status !== 'APPLIED' && (
        <Button variant="secondary" size="sm" form={MARK_APPLIED_FORM}>
          {t('job.markApplied')}
        </Button>
      )}
      {STATUS_ACTIONS.filter((a) => a.status !== job.status).map((a) => (
        <ActionForm action={`/jobs/${job.id}/status`} hidden={{ status: a.status, tab }}>
          <Button variant={a.variant} size="sm">
            {t(a.label)}
          </Button>
        </ActionForm>
      ))}
    </div>
  </Card>
);

/** Details, the mute and application tracking, beside every tab. */
const JobRail: FC<RailProps> = ({ job, appliedResumePicker, applicationTrackingEnabled, pipelineStages, aiSpent, mute, followUps, tab, assistedApplyPackets = [] }) => (
  <Card flush class="min-w-0 divide-y divide-line">
    <Card variant="flat" class="p-5">
      <SectionTitle>{t('job.details')}</SectionTitle>
      <dl class="space-y-2.5 text-sm">
        <FactRow label={t('job.salary')}>
          <span class="tabular-nums">
            <Money>{formatSalary(job.salaryMin, job.salaryMax, job.salaryCurrency, job.salaryPeriod)}</Money>
          </span>
          {formatUsdPerYear(job.salaryMin, job.salaryMax, job.salaryCurrency, job.salaryPeriod) && (
            <span class="ms-2 text-meta text-ink-faint">
              <Money>{formatUsdPerYear(job.salaryMin, job.salaryMax, job.salaryCurrency, job.salaryPeriod)}</Money>
            </span>
          )}
        </FactRow>
        <FactRow label={t(job.postedAtKnown ? 'job.posted' : 'job.firstSeen')}>{formatPosted(job.postedAt)}</FactRow>
        <FactRow label={t('job.fetched')}>{formatDate(job.fetchedAt)}</FactRow>
        {job.alertedAt && <FactRow label={t('job.alerted')}>{formatDate(job.alertedAt)}</FactRow>}
        <AppliedWithRow job={job} />
        <FactRow label={t('casefile.title')}>
          <a href={`/jobs/${job.id}/file`} class="text-accent hover:underline">
            {t('casefile.railLink')}
          </a>
        </FactRow>
        <FactRow label={t('tailoring.title')}>
          <a href={`/jobs/${job.id}/tailoring`} class="text-accent hover:underline">
            {t('tailoring.railLink')}
          </a>
        </FactRow>
        <FactRow label={t('job.documents')}>
          <a href={`/jobs/${job.id}/documents`} class="text-accent hover:underline">
            {t('job.documentsLink')}
          </a>
        </FactRow>
        <FactRow label={t('job.source')}>
          {/* A vendor's name is a name; a kind that is no vendor ("Folder on this computer") is worded (#405). */}
          <span translate="no">{sourceLabel(job.company.atsType)}</span>
        </FactRow>
        {job.sourceFile && (
          <FactRow label={t('job.from')}>
            <a href={`/companies/${job.company.id}/files`} class="text-accent hover:underline" translate="no">
              {job.company.name}
            </a>
            {' / '}
            <span class="break-all font-mono text-meta" translate="no">
              {job.sourceFile}
            </span>
          </FactRow>
        )}
        {aiSpent && <FactRow label={t('job.aiSpent')}>{aiSpent}</FactRow>}
        <FactRow label={t('job.externalId')}>
          <span class="block truncate font-mono text-meta" title={job.externalId} translate="no">
            {job.externalId}
          </span>
        </FactRow>
      </dl>
    </Card>

    {mute && <MuteCard jobId={job.id} tab={tab} mute={mute} />}

    <Card variant="flat" class="p-5">
      <SectionTitle>{t('assistedApply.title')}</SectionTitle>
      <p class="mt-1 text-note text-ink-muted">{t('assistedApply.dryRunNotice')}</p>
      <div class="mt-3 space-y-2">
        <ActionForm action={`/jobs/${job.id}/assisted-apply/prepare`}>
          <Button variant="secondary" size="sm">{t('assistedApply.prepareBtn')}</Button>
        </ActionForm>
        {assistedApplyPackets[0] && (
          <div class="rounded-md border border-line p-3 text-note space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium text-ink">{t('assistedApply.latestPacket')}</span>
              <Badge tone={assistedApplyPackets[0].status === 'APPROVED_FOR_MANUAL_SUBMISSION' ? 'ok' : assistedApplyPackets[0].status === 'BLOCKED' ? 'warn' : 'neutral'}>
                {assistedApplyPackets[0].status}
              </Badge>
            </div>
            {assistedApplyPackets[0].status === 'READY_FOR_REVIEW' && (
              <form method="post" action={`/assisted-apply/${assistedApplyPackets[0].id}/approve`} class="flex flex-wrap items-center gap-2">
                <input type="hidden" name="jobId" value={String(job.id)} />
                <label class="flex items-center gap-1.5 text-meta">
                  <input type="checkbox" name="confirmed" value="1" required />
                  <span>{t('assistedApply.confirmLabel')}</span>
                </label>
                <Button variant="primary" size="sm">{t('assistedApply.approveBtn')}</Button>
              </form>
            )}
            {(assistedApplyPackets[0].status === 'READY_FOR_REVIEW' || assistedApplyPackets[0].status === 'BLOCKED' || assistedApplyPackets[0].status === 'APPROVED_FOR_MANUAL_SUBMISSION') && (
              <ActionForm action={`/assisted-apply/${assistedApplyPackets[0].id}/cancel`}>
                <input type="hidden" name="jobId" value={String(job.id)} />
                <Button variant="ghost" size="sm">{t('assistedApply.cancelBtn')}</Button>
              </ActionForm>
            )}
          </div>
        )}
      </div>
    </Card>

    <Card variant="flat" class="p-5">
      <SectionTitle>{t('today.followUps')}</SectionTitle>
      {followUps.tasks.length > 0 && <TaskList tasks={followUps.tasks} today={followUps.today} from={{ job: job.id, tab }} showJob={false} />}
      <AddTaskForm today={followUps.today} from={{ job: job.id, tab }} />
    </Card>

    {applicationTrackingEnabled && (
      <Card variant="flat" class="p-5">
        <SectionTitle>{t('job.applicationTracking')}</SectionTitle>
        <form method="post" action={`/jobs/${job.id}/application`} class="space-y-3">
          <input type="hidden" name="tab" value={tab} />
          <Field label={t('job.pipelineStage')}>
            <Select name="pipelineStage">
              <option value="" selected={!job.pipelineStage}>
                {t('job.notInFunnel')}
              </option>
              {/* A column's name: the user's own (data, never translated), or one the stage list words itself. */}
              {pipelineStages.map((s) => (
                <option value={s.key} selected={job.pipelineStage === s.key} translate={wordedStage(s) ? undefined : 'no'}>
                  {s.label}
                </option>
              ))}
              {job.pipelineStage &&
                !pipelineStages.some((s) => s.key === job.pipelineStage) && (
                  <option value={job.pipelineStage} selected>
                    {t('job.removedColumn', { stage: job.pipelineStage })}
                  </option>
                )}
            </Select>
          </Field>
          <Field label={t('job.appliedOn')}>
            <Input
              type="date"
              name="appliedAt"
              value={job.appliedAt ? job.appliedAt.toISOString().slice(0, 10) : ''}
            />
          </Field>
          <AppliedWithField job={job} picker={appliedResumePicker} />
          <Field label={t('job.recruiterContact')}>
            <Input
              type="text"
              name="recruiterContact"
              value={job.recruiterContact ?? ''}
              placeholder={t('job.janeAcmeComOrJane')}
            />
          </Field>
          <Field label={t('job.notes')}>
            <Textarea name="applicationNotes" rows={3}>
              {job.applicationNotes ?? ''}
            </Textarea>
          </Field>
          <Button variant="secondary">{t('job.saveApplication')}</Button>
        </form>
        <AppliedTextDisclosure job={job} />
      </Card>
    )}
  </Card>
);

/** The pack tab while a pack is queued or in flight: its state is asked for, the page is not reloaded. */
const packBoot = (jobId: number): string => `
import { init } from '/static/pack-tab.mjs';
init({ url: '/jobs/${jobId}/pack/state', line: document.getElementById('${PACK_LINE_ID}') });
`;

const COPY_BOOT = `
import { wireCopy } from '/static/copy.mjs';
import { wireSelectCommits } from '/static/select-commit.mjs';
wireCopy(document);
wireSelectCommits(document);
`;

/**
 * The verdict and the button that replaces it, on one card (#100). Rendered
 * for an unscored posting too — that is when Re-classify matters most.
 */
const ClassifierCard: FC<{ job: JobDetail; scores: ProfileScore[]; tab: JobTab }> = ({ job, scores, tab }) => {
  // A saved page its reader took for no posting (#451): said in words, not as a tag.
  const notAPosting = job.redFlags.includes(NOT_A_POSTING_FLAG);
  const flags = job.redFlags.filter((flag) => flag !== NOT_A_POSTING_FLAG);
  const scored =
    job.techMatch.length > 0 ||
    flags.length > 0 ||
    Boolean(job.summary) ||
    job.priorityRulesApplied.length > 0;
  // ADR 1076: a verdict written before the person corrected the job is shown as such, never as current.
  const stale = (scored || job.fitScore != null) && scorePending(readManualEdits(job.manualEdits));
  // The code may have found the place open where the summary says it is not (#605): its own reading goes beside it.
  const openThrough = scores.find((s) => s.summary === job.summary)?.openThrough ?? null;
  return (
    <Card variant="flat" class="p-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>{t('job.classifier')}</SectionTitle>
        <ActionForm action={`/jobs/${job.id}/reclassify`} hidden={{ tab }}>
          <Button variant="violet" size="sm">
            {t('job.reClassify')}
          </Button>
        </ActionForm>
      </div>
      {notAPosting && (
        <Notice tone="warn" class={scored ? 'mb-3' : undefined}>
          {t('job.notAPosting')}
        </Notice>
      )}
      {stale && (
        <Notice tone="warn" class="mb-3" role="status">
          {t('jobEdit.scorePendingNotice')}
        </Notice>
      )}
      {scored ? (
        <div class={stale ? 'border-s-2 border-warn ps-3' : undefined} data-stale={stale ? '1' : undefined}>
          {/* What the classifier wrote stays as it wrote it; the technologies and the user's own rules are data. */}
          {job.summary && (
            <div class="mb-3">
              <p class="text-sm leading-6 text-ink" lang="en">
                {job.summary}
              </p>
              {openThrough && <p class="mt-1 text-note text-ok">{openThrough}</p>}
            </div>
          )}
          <dl class="space-y-2">
            <TagRow label={t('job.tech')} items={techLabels(job.techMatch)} tone="ok" />
            <TagRow label={t('job.flags')} items={flags} tone="danger" modelText />
            <TagRow label={t('job.priorityRules')} items={job.priorityRulesApplied} tone="neutral" />
          </dl>
          <FitBreakdownRow
            breakdown={scores[0]?.breakdown ?? null}
            finalScore={scores[0]?.fitScore ?? job.fitScore}
            flags={job.redFlags}
            claims={scores[0]?.fitClaims ?? new Map()}
          />
          <ProfileScoreRow scores={scores} />
        </div>
      ) : (
        !notAPosting && <p class="text-sm text-ink-muted">{t('job.notScoredYetReClassify')}</p>
      )}
    </Card>
  );
};

/**
 * How the code reached the score the row shows (ADR 1012): each dimension's
 * points out of its weight, and the posting's words it stands on. The quotes
 * are the posting's own text — data, so not translated.
 */
export function displayedFitCap(
  breakdown: FitBreakdown,
  finalScore: number | null,
  flags: readonly string[],
): { uncapped: number; final: number; cap: FitBreakdown['cap'] } {
  if (breakdown.cap === 'no-profile-stack') {
    return { uncapped: breakdown.uncappedScore ?? breakdown.score, final: breakdown.score, cap: breakdown.cap };
  }
  // Rows written before the guard was included in the JSON still carry the
  // flag and final score. Reconcile those at read time; no rescore is needed.
  if (flags.includes(NO_PROFILE_STACK_FLAG) && finalScore !== null && finalScore <= NO_STACK_FIT_CAP && breakdown.score > finalScore) {
    return { uncapped: breakdown.score, final: finalScore, cap: 'no-profile-stack' };
  }
  return { uncapped: breakdown.uncappedScore ?? breakdown.score, final: breakdown.score, cap: breakdown.cap };
}

export const FitBreakdownRow: FC<{
  breakdown: FitBreakdown | null;
  finalScore: number | null;
  flags: readonly string[];
  claims: ReadonlyMap<number, LinkedClaim>;
}> = ({ breakdown, finalScore, flags, claims }) => {
  if (!breakdown) return null;
  const shown = displayedFitCap(breakdown, finalScore, flags);
  return (
    <div class="mt-3 border-t border-line pt-3">
      <div class="mb-2 text-meta font-medium text-ink-muted">{t('job.fit.title')}</div>
      <ul class="space-y-1.5">
        {breakdown.dimensions.map((d) => {
          const points = pointsOf(d);
          return (
            <li class="text-note">
              <div class="flex items-baseline justify-between gap-2">
                <span class="text-ink">{t(`fit.dim.${d.dimension}`)}</span>
                <span class={points === null ? 'text-meta text-ink-faint' : 'tabular-nums text-ink'}>
                  {points === null ? t('job.fit.left') : t('job.fit.points', { points, weight: d.weight })}
                </span>
              </div>
              {d.quote !== null ? (
                <div class="truncate text-meta text-ink-muted" title={d.quote} translate="no" lang="en">
                  “{d.quote}”
                </div>
              ) : (
                d.basis !== 'quote' && d.basis !== 'none' && <div class="text-meta text-ink-faint">{t(`job.fit.basis.${d.basis}`)}</div>
              )}
              <FitClaimLinks ids={d.claimIds} unbacked={d.unbacked} claims={claims} graded={d.quote !== null} read={breakdown.claimsRead} />
            </li>
          );
        })}
      </ul>
      <Hint class="mt-2">
        {shown.cap === 'no-profile-stack'
          ? t('job.fit.cap.noProfileStack', { raw: shown.uncapped, cap: NO_STACK_FIT_CAP, final: shown.final })
          : breakdown.cap === 'requirements-none'
          ? t('job.fit.cap.requirements', { cap: breakdown.score, model: breakdown.modelFit })
          : breakdown.cap === 'thin-evidence'
            ? t('job.fit.cap.thin', { model: breakdown.modelFit })
            : t('job.fit.model', { model: breakdown.modelFit, version: breakdown.weightsVersion })}
      </Hint>
    </div>
  );
};

/**
 * The verified claims a dimension stands on (ADR 1021), each a link to its
 * record, and the search's terms the posting names that no claim backs. A
 * row scored before the links existed, or a dimension with no quote, says
 * nothing. The claims are the person's own words, so not translated.
 */
const FitClaimLinks: FC<{ ids?: number[]; unbacked?: string[]; claims: ReadonlyMap<number, LinkedClaim>; graded: boolean; read?: number }> = ({ ids, unbacked, claims, graded, read }) => {
  if (ids === undefined || !graded) return null;
  const shown = ids.map((id) => claims.get(id)).filter((c): c is LinkedClaim => c !== undefined);
  return (
    <div class="mt-0.5 space-y-0.5 text-meta">
      {shown.length > 0 ? (
        <div class="text-ink-muted">
          {t('job.fit.claims')}{' '}
          {shown.map((c, i) => (
            <>
              {i > 0 && ' · '}
              <a href={`/claims/${c.id}`} class="text-link hover:underline" title={c.text} translate="no" dir="auto">
                {c.text.length > 60 ? `${c.text.slice(0, 60)}…` : c.text}
              </a>
              {!c.verified && <span class="text-warn"> {t('job.fit.claimNotVerified')}</span>}
            </>
          ))}
        </div>
      ) : (
        <div class="text-ink-faint">{read === 0 ? t('job.fit.noClaimsYet') : t('job.fit.noClaim')}</div>
      )}
      {unbacked && unbacked.length > 0 && (
        <div class="text-warn">
          {t('job.fit.unbacked')}{' '}
          <span translate="no">{unbacked.join(', ')}</span>
        </div>
      )}
    </div>
  );
};

/**
 * What each running search made of this posting. Hidden while only one search
 * has scored it — a single row is the Job's own score restated, and the card
 * already shows that. The top row is the search the page speaks for: it names
 * the winner and picks the resume the Compare card preselects.
 */
const ProfileScoreRow: FC<{ scores: ProfileScore[] }> = ({ scores }) => {
  if (scores.length < 2) return null;
  return (
    <div class="mt-3 border-t border-line pt-3">
      <div class="mb-2 text-meta font-medium text-ink-muted">{t('job.bySearch')}</div>
      <ul class="space-y-1.5">
        {scores.map((s, i) => (
          <li class="flex items-start gap-2 text-note">
            <FitBadge score={s.fitScore} />
            <div class="min-w-0 flex-1">
              <a
                href={`/jobs?profile=${s.profileId}`}
                class="font-medium text-ink transition-colors duration-150 hover:text-accent-strong"
                translate="no"
              >
                {s.name}
              </a>
              {i === 0 && (
                <span class="ms-1.5 text-meta text-ink-faint">· {t('job.score.best')}</span>
              )}
              {!s.active && (
                <span class="ms-1.5 text-meta text-ink-faint">· {t('job.score.paused')}</span>
              )}
              {!s.locationMatch && (
                <span class="ms-1.5 text-meta text-warn">
                  · {s.locationReason ? t('job.score.locationWhy', { reason: s.locationReason }) : t('job.score.location')}
                </span>
              )}
              {s.openThrough && <span class="ms-1.5 text-meta text-ok">· {s.openThrough}</span>}
              {s.summary && (
                <div class="truncate text-meta text-ink-muted" title={s.summary} lang="en">
                  {s.summary}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
};

/**
 * "The same posting is also over there." Both directions are shown: the job
 * this one duplicates, and later arrivals that duplicate it. Nothing is
 * merged or hidden — the point is to stop you applying twice (ADR 0018).
 */
/**
 * The sentence for one other copy (#444): who hires and, apart from it, where
 * the copy is listed. "<job> at <source>" read the source as the employer.
 */
function crossListedKey(copy: CrossListedJob): MessageKey {
  const { name, via } = companyOnPage(copy.employer, copy.company);
  return via === null ? 'job.crossListed' : name === null ? 'job.crossListedUnnamed' : 'job.crossListedVia';
}

const CrossListingNotice: FC<{ job: JobDetail }> = ({ job }) => {
  const others = [
    ...(job.crossListedOf ? [job.crossListedOf] : []),
    ...job.crossListings,
  ];
  if (others.length === 0) return null;
  return (
    <div class="mb-4 rounded-lg border border-warn/25 bg-warn/5 px-4 py-3 text-sm text-ink">
      <p class="font-medium">
        {t('job.alsoListedElsewhereApplyThrough')}
      </p>
      <ul class="mt-1.5 space-y-1 text-note text-ink-muted">
        {others.map((o) => (
          <li>
            {tRich(crossListedKey(o), {}, {
              job: () => (
                <a
                  href={`/jobs/${o.id}`}
                  class="font-medium text-link transition-colors duration-150 hover:text-link-hover"
                  translate="no"
                >
                  {o.title}
                </a>
              ),
              company: () => <span translate="no">{companyOnPage(o.employer, o.company).name}</span>,
              source: () => <span translate="no">{o.company.name}</span>,
            })}
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The fields the person corrected (ADR 1076), named, with the way back to them. */
const CorrectedLine: FC<{ job: JobDetail }> = ({ job }) => {
  const fields = editedFields(readManualEdits(job.manualEdits));
  if (fields.length === 0) return null;
  return (
    <p data-ui="hint" class="mt-2 text-meta text-ink-faint">
      {t('jobEdit.correctedLine', { fields: formatList(fields.map((f) => t(`jobEdit.field.${f}`))) })}{' '}
      <a href={`/jobs/${job.id}/edit`} class="text-accent hover:underline">
        {t('jobEdit.review')}
      </a>
    </p>
  );
};

const PageHeaderBlock: FC<{ job: JobDetail; primary: boolean; searchAreas: NonNullable<JobDetailProps['searchAreas']> }> = ({ job, primary, searchAreas }) => (
  <header class="mb-5 shrink-0">
    <a
      href="/jobs"
      class="mb-1.5 inline-flex items-center gap-1 text-note text-ink-faint transition-colors duration-150 hover:text-ink"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="h-3.5 w-3.5"
        aria-hidden="true"
      >
        <path d="m15 18-6-6 6-6" />
      </svg>
      {t('job.allJobs')}
    </a>
    <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div class="min-w-0 flex-1 basis-72">
        {/* The title, the company and the place as the posting gives them: data, whatever language the page is in. */}
        <h1 class="text-title text-ink" translate="no" lang={latinLang(job.title)}>
          {job.title}
        </h1>
        <div class="mt-1 text-sm text-ink-muted">
          {job.company.watched && <span aria-label={t('job.watchedCompany')}>★ </span>}
          <CompanyName name={companyOnPage(job.employer, job.company).name} />
          {companyOnPage(job.employer, job.company).via !== null && job.company.atsType !== 'ADZUNA' && job.company.atsType !== 'FRANCETRAVAIL' && (
            <span class="text-ink-faint"> · {tRich('job.via', {}, { source: () => <span translate="no">{job.company.name}</span> })}</span>
          )}{' '}
          · {job.location ? <span translate="no">{job.location}</span> : workplaceName('REMOTE')}
        </div>
        {job.company.watched && (
          <div data-ui="hint" class="mt-1 text-meta text-ink-faint">
            {tRich(
              'job.watchedLine',
              { every: toCheckInterval(job.company.checkEvery), policy: job.company.alertPolicy === 'all' ? 'all' : 'matches' },
              {
                link: (words) => (
                  <a href="/companies" class="underline">
                    {words}
                  </a>
                ),
              },
            )}
          </div>
        )}
        {job.company.atsType === 'ADZUNA' && <AdzunaLabel market={job.company.atsToken} class="mt-1" />}
        {job.company.atsType === 'FRANCETRAVAIL' && <FranceTravailLine updatedAt={job.sourceUpdatedAt} class="mt-1" />}
        <PlaceChips job={job} />
        <PlaceUnverifiedTag job={job} searches={searchAreas} long />
      </div>
      <div class="flex shrink-0 flex-wrap items-center gap-3">
        <FitBadge score={job.fitScore} worded stale={scorePending(readManualEdits(job.manualEdits))} />
        <StatusBadge status={job.status} />
        {/* A whole board listing no longer carries it, or a check found it gone (TASKS S13, ADR 0016). */}
        {job.liveness === 'expired' && (
          <span title={closedTitle(job)}>
            <Badge tone="warn">{t('job.closed')}</Badge>
          </span>
        )}
        <Button href={`/jobs/${job.id}/edit`} size="sm" variant="secondary">
          {t('jobEdit.button')}
        </Button>
        {safeHref(job.url) && (
          <Button href={safeHref(job.url)!} target="_blank" rel="noopener" size="sm" variant={primary ? 'primary' : 'secondary'}>
            {t('job.openPosting')}
          </Button>
        )}
      </div>
    </div>
    <CorrectedLine job={job} />
  </header>
);

/**
 * The parsed location as chips: the arrangement, then one chip per country
 * or region, each a link into the /jobs facet. Nothing when the parser found
 * nothing — the raw string above is all there is.
 */
const PlaceChips: FC<{ job: Pick<JobDetail, 'workplace' | 'countries' | 'regions' | 'location'> }> = ({ job }) => {
  const places = [...job.countries, ...job.regions];
  if (job.workplace === 'UNKNOWN' && places.length === 0) return null;
  return (
    // The chips are in the reader's language already (the catalog, the country names); the tooltip is the posting's
    // own string, so the list is marked as data whole — it only keeps a browser's translator off the posting's words.
    <ul class="mt-2 flex flex-wrap items-center gap-1.5" aria-label={t('job.whereThisJobIs')} title={job.location} translate="no">
      {job.workplace !== 'UNKNOWN' && (
        <li>
          <Tag tone="info">{workplaceName(job.workplace)}</Tag>
        </li>
      )}
      {places.map((code) => (
        <li>
          <a href={`/jobs?country=${encodeURIComponent(code)}`} class="hover:underline">
            <Tag>
              {flagOf(code) && <span aria-hidden="true" class="me-1">{flagOf(code)}</span>}
              {placeName(code)}
            </Tag>
          </a>
        </li>
      ))}
    </ul>
  );
};

/**
 * "Mark applied" plus the resume it went out with. The select is the whole
 * point of the button here: the answer is only knowable at the moment of
 * applying, and a resume is edited in place afterwards, so the route stores a
 * text snapshot alongside the id (Stage C).
 */
/**
 * The full-width "Applied with" select, plus the empty form its select and its
 * button both post through.
 *
 * They are bound by the HTML `form` attribute rather than nesting, because the
 * two want opposite layouts: the select is a full-width labelled field, while
 * "Mark applied" belongs on the same row as Save / Dismiss / Re-classify.
 * Wrapping both in one form put the primary action on a line of its own above
 * the others, which read as two unrelated groups of buttons.
 */
const MarkAppliedPicker: FC<{
  job: JobDetail;
  picker: JobDetailProps['appliedResumePicker'];
  tab: JobTab;
}> = ({ job, picker, tab }) =>
  job.status === 'APPLIED' ? null : (
    <>
      <form id={MARK_APPLIED_FORM} method="post" action={`/jobs/${job.id}/status`}>
        <input type="hidden" name="status" value="APPLIED" />
        <input type="hidden" name="tab" value={tab} />
      </form>
      {picker.resumes.length > 0 && (
        <Field
          label={t('job.appliedWith')}
          hint={t('job.keptForTheFollowUp')}
          class="mb-3"
        >
          <Select name="appliedResumeId" form={MARK_APPLIED_FORM}>
            <option value="">{t('job.dontRecordAResume')}</option>
            {/* A pack is ready: its file is the likely answer, and choosing it keeps that file for good. */}
            {picker.packValue && (
              <option value={picker.packValue} selected>
                {t('job.applied.packFile')}
              </option>
            )}
            {picker.resumes.map((r) => (
              <option value={r.id} selected={!picker.packValue && r.id === picker.suggestedId} translate="no">
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </>
  );

/**
 * "Which resume did I send?" on the card that records the application (#75).
 *
 * Shown once the job is applied — before that the Actions card asks the same
 * question with "Mark applied", and asking twice with two different answers
 * preselected was the bug (#101). Never preselected when nothing is stored: a
 * card dragged into Applied on the board carries no picker, and filling this
 * in on the user's behalf would turn a guess into a recorded fact. The hint
 * says which one the page would have suggested; choosing it stays the user's
 * move.
 */
const AppliedWithField: FC<{ job: JobDetail; picker: JobDetailProps['appliedResumePicker'] }> = ({
  job,
  picker,
}) => {
  if (picker.resumes.length === 0 || job.status !== 'APPLIED') return null;
  const asking = needsAppliedResume(job);
  const suggestion = picker.resumes.find((r) => r.id === picker.suggestedId);
  return (
    <Field
      label={t('job.appliedWith')}
      hint={
        asking
          ? suggestion
            ? t('job.applied.pickLikely', { name: suggestion.name })
            : t('job.applied.pick')
          : t('job.keptAsItWasOn')
      }
    >
      <Select name="appliedResumeId">
        <option value="" selected={job.appliedResumeId === null}>
          {t('job.notRecorded')}
        </option>
        {picker.packValue && <option value={picker.packValue}>{t('job.applied.packFile')}</option>}
        {picker.resumes.map((r) => (
          <option value={r.id} selected={r.id === job.appliedResumeId} translate="no">
            {r.name}
          </option>
        ))}
      </Select>
    </Field>
  );
};

/** The words that actually went out (#74) — written since v1.11.0, read by nothing until now. */
const AppliedTextDisclosure: FC<{ job: JobDetail }> = ({ job }) =>
  job.appliedResumeText ? (
    <details class="mt-3 rounded-md border border-line px-3 py-2">
      <summary class="cursor-pointer select-none text-note font-medium text-ink-muted transition-colors duration-150 hover:text-ink">
        {t('job.applied.textSent', { n: job.appliedResumeText.length })}
      </summary>
      <pre class="mt-3 whitespace-pre-wrap break-words font-sans text-note leading-6 text-ink-muted">
        {job.appliedResumeText}
      </pre>
    </details>
  ) : null;

/** Silent until an application recorded its resume — most rows never will. */
const AppliedWithRow: FC<{ job: JobDetail }> = ({ job }) => {
  const label = appliedWithLabel({
    name: job.appliedResume?.name ?? null,
    version: job.appliedResumeVersion,
  });
  if (label === null) return null;
  // A resume's own name is data; the words for one that was deleted since are applied-with.ts's.
  return <FactRow label={t('job.appliedWith')}>{job.appliedResume?.name?.trim() ? <span translate="no">{label}</span> : label}</FactRow>;
};

const FactRow: FC<PropsWithChildren<{ label: string }>> = ({ label, children }) => (
  <div class="flex items-baseline justify-between gap-4">
    <dt class="shrink-0 text-note text-ink-faint">{label}</dt>
    <dd class="min-w-0 text-end text-ink">{children}</dd>
  </div>
);

/** `modelText`: the items are a model's own words (`lang="en"`); otherwise they are names, kept as they are. */
const TagRow: FC<{ label: string; items: string[]; tone: 'ok' | 'danger' | 'neutral'; modelText?: boolean }> = ({
  label,
  items,
  tone,
  modelText = false,
}) =>
  items.length === 0 ? null : (
    <div class="flex flex-wrap items-center gap-1.5">
      <dt class="me-1 text-note font-medium text-ink-muted">{label}</dt>
      {items.map((item) => (
        <dd lang={modelText ? 'en' : undefined} translate={modelText ? undefined : 'no'}>
          <Tag tone={tone}>{item}</Tag>
        </dd>
      ))}
    </div>
  );

/**
 * ADR 0056: stop seeing a company from the posting that made you want to. A
 * mute turns its new postings away before any AI and hides the stored ones;
 * it never changes a status, and Unmute undoes both.
 */
const MuteCard: FC<{ jobId: number; tab: JobTab; mute: MuteState }> = ({ jobId, tab, mute }) => {
  const back = jobHref(jobId, tab);
  if (mute.muted) {
    return (
      <Card variant="flat" class="p-5">
        <SectionTitle>{t('job.mute.isMuted', { name: mute.name })}</SectionTitle>
        <Hint>
          {mute.muted.reason
            ? t('job.mute.sinceWhy', { when: formatDate(mute.muted.since), reason: mute.muted.reason })
            : t('job.mute.since', { when: formatDate(mute.muted.since) })}
        </Hint>
        <ActionForm action="/companies/mutes/delete" hidden={{ key: mute.key, back }} class="mt-3">
          <Button size="sm" variant="secondary">
            {t('job.unmute')}
          </Button>
        </ActionForm>
      </Card>
    );
  }
  return (
    <Card variant="flat" class="px-5 py-4">
      <Disclosure summary={t('job.mute.mute', { name: mute.name })}>
        <form method="post" action="/companies/mutes" class="mt-3 space-y-3">
          <input type="hidden" name="name" value={mute.name} />
          <input type="hidden" name="back" value={back} />
          <Field label={t('job.whyOptional')} hint={t('job.shownBesideTheMuteSo')}>
            <Input name="reason" maxlength="300" placeholder={t('job.rejectedInSeptember')} />
          </Field>
          <Hint>
            {t('job.itsNewPostingsAreTurned')}
          </Hint>
          <Button variant="secondary">
            {t('job.mute.mute', { name: mute.name })}
          </Button>
        </form>
      </Disclosure>
    </Card>
  );
};

/** Why a posting reads as closed, and since when — the badge's tooltip. */
function closedTitle(job: { livenessCode: string | null; livenessCheckedAt: Date | null }): string {
  const why = (job.livenessCode && livenessCodeLabel(job.livenessCode)) || t('job.closedFoundGone');
  return job.livenessCheckedAt ? t('job.closedWhySeen', { why, when: formatDate(job.livenessCheckedAt) }) : t('job.closedWhy', { why });
}
