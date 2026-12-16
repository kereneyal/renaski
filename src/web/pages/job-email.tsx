/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { MAX_EML_BYTES, MAX_EML_FILES } from '../../mail/eml';
import { MAX_CANDIDATES, mailJobId, pickedByDefault, type CandidateReason, type Confidence, type MailCandidate } from '../../mail/extract';
import type { MessageKey } from '../../i18n/catalog';
import { formatDateTime } from '../../i18n/format';
import { t } from '../../i18n/t';
import type { FlashMessage } from '../flash';
import { safeHref, type Tone } from '../format';
import { Layout } from '../layout';
import { pickId, type MailFile, type MailFileNote, type MailStash } from '../mail-stash';
import { Badge, Button, Card, Checkbox, Field, FILE_INPUT_CLASS, Flash, Hint, Input, NEEDS_FILE_JS, Notice, PageHeader, SectionTitle, SUBMIT_ONCE } from '../ui';

const CONFIDENCE_LABEL: Record<Confidence, MessageKey> = {
  high: 'mail.confidence.high',
  medium: 'mail.confidence.medium',
  low: 'mail.confidence.low',
};
const CONFIDENCE_TONE: Record<Confidence, Tone> = { high: 'ok', medium: 'info', low: 'warn' };

const REASON_LABEL: Record<CandidateReason, MessageKey> = {
  'ats-link': 'mail.reason.atsLink',
  'job-path': 'mail.reason.jobPath',
  'role-title': 'mail.reason.roleTitle',
  'no-role-title': 'mail.reason.noRoleTitle',
  'tracking-link': 'mail.reason.trackingLink',
  'listing-site': 'mail.reason.listingSite',
  'title-from-context': 'mail.reason.titleFromContext',
};

const NOTE_LABEL: Record<Exclude<MailFileNote, null>, MessageKey> = {
  empty: 'mail.note.empty',
  'too-large': 'mail.note.tooLarge',
  'no-links': 'mail.note.noLinks',
};

export const MailImportPage: FC<{ flash?: FlashMessage | null }> = ({ flash }) => (
  <Layout title={t('mail.title')} active="jobs">
    <div class="w-full">
      <PageHeader title={t('mail.title')} back={{ href: '/jobs', label: t('job.allJobs') }}>
        {t('mail.intro')}
      </PageHeader>
      <Flash flash={flash} />
      <Card>
        <form method="post" action="/jobs/email" enctype="multipart/form-data" class="grid gap-4" data-needs-file>
          <Field
            label={t('mail.filesLabel')}
            hint={t('mail.filesHint', { n: MAX_EML_FILES, mb: MAX_EML_BYTES / 1024 / 1024 })}
            more={
              <>
                <p>{t('mail.more.save')}</p>
                <p>{t('mail.more.nothingSent')}</p>
              </>
            }
          >
            <Input type="file" name="files" multiple required accept=".eml,message/rfc822" class={FILE_INPUT_CLASS} />
          </Field>
          <div class="flex flex-wrap items-center gap-3">
            <Button>{t('mail.read')}</Button>
            <Hint>{t('mail.readHint')}</Hint>
          </div>
        </form>
        <script dangerouslySetInnerHTML={{ __html: NEEDS_FILE_JS }} />
      </Card>
    </div>
  </Layout>
);

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

const CandidateRow: FC<{ cand: MailCandidate; id: string; known: boolean }> = ({ cand, id, known }) => {
  const href = safeHref(cand.url);
  return (
    <li class="grid gap-2 py-3 sm:grid-cols-[auto_1fr_1fr] sm:items-start">
      <Checkbox name="pick" value={id} checked={!known && pickedByDefault(cand)} aria-label={t('mail.pick')}>
        <span class="sr-only">{t('mail.pick')}</span>
      </Checkbox>
      <div class="min-w-0 space-y-1">
        <Input type="text" name={`title.${id}`} value={cand.title} maxlength="150" placeholder={t('mail.titlePlaceholder')} aria-label={t('mail.titleLabel')} translate="no" />
        <div class="flex flex-wrap items-center gap-2 text-meta text-ink-muted">
          <Badge tone={CONFIDENCE_TONE[cand.confidence]}>{t(CONFIDENCE_LABEL[cand.confidence])}</Badge>
          {known && <Badge>{t('mail.known')}</Badge>}
          <span>{cand.reasons.map((r) => t(REASON_LABEL[r])).join(' · ')}</span>
        </div>
      </div>
      <div class="min-w-0 space-y-1">
        <Input type="text" name={`company.${id}`} value={cand.company ?? ''} maxlength="80" placeholder={t('mail.companyPlaceholder')} aria-label={t('mail.companyLabel')} translate="no" />
        {/* Shown, never requested: a click opens it in the person's own browser. */}
        <div class="truncate text-meta text-ink-muted" translate="no">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" class="underline">
              {hostOf(cand.url)}
            </a>
          ) : (
            hostOf(cand.url)
          )}
          {cand.context && ` · ${cand.context}`}
        </div>
        {cand.descriptionPreview && <p class="text-sm leading-5 text-ink-muted">{cand.descriptionPreview}</p>}
      </div>
    </li>
  );
};

const FileCard: FC<{ file: MailFile; f: number; known: ReadonlySet<string> }> = ({ file, f, known }) => (
  <Card class="mt-6">
    <SectionTitle>
      <span translate="no">{file.subject || file.name}</span>
    </SectionTitle>
    <Hint>
      <span translate="no">{file.name}</span>
      {file.sender && (
        <>
          {' · '}
          {t('mail.from', { sender: file.sender })}
        </>
      )}
      {file.date && ` · ${formatDateTime(file.date, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`}
    </Hint>
    {file.note && <Notice tone="warn" class="mt-3">{t(NOTE_LABEL[file.note])}</Notice>}
    {file.candidates.length > 0 && (
      <ul class="mt-2 divide-y divide-line">
        {file.candidates.map((cand, i) => (
          <CandidateRow cand={cand} id={pickId(f, i)} known={known.has(mailJobId(cand.key))} />
        ))}
      </ul>
    )}
    {file.ignored > 0 && <Hint class="mt-2">{t('mail.ignored', { n: file.ignored })}</Hint>}
    {file.over > 0 && <Hint class="mt-1">{t('mail.over', { n: file.over, max: MAX_CANDIDATES })}</Hint>}
  </Card>
);

export const MailReviewPage: FC<{ stash: MailStash; known: ReadonlySet<string>; flash?: FlashMessage | null }> = ({ stash, known, flash }) => {
  const total = stash.files.reduce((n, f) => n + f.candidates.length, 0);
  return (
    <Layout title={t('mail.reviewTitle')} active="jobs">
      <div class="w-full">
        <PageHeader title={t('mail.reviewTitle')} back={{ href: '/jobs/email', label: t('mail.chooseOthers') }}>
          {t('mail.reviewIntro', { files: stash.files.length, n: total })}
        </PageHeader>
        <Flash flash={flash} />
        <form method="post" action={`/jobs/email/${stash.id}`} onsubmit={SUBMIT_ONCE}>
          {stash.files.map((file, f) => (
            <FileCard file={file} f={f} known={known} />
          ))}
          <Card class="mt-6">
            <ul class="space-y-1 text-sm text-ink">
              <li>{t('mail.review.handPicked')}</li>
              <li>{t('mail.review.noAlerts')}</li>
              <li>{t('mail.review.nothingFetched')}</li>
            </ul>
            <div class="mt-4 flex flex-wrap items-center gap-3">
              <Button disabled={total === 0}>{t('mail.addPicked')}</Button>
              <Hint>{t('mail.addHint')}</Hint>
            </div>
          </Card>
        </form>
      </div>
    </Layout>
  );
};
