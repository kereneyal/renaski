/** @jsxImportSource hono/jsx */
import type { FC, PropsWithChildren } from 'hono/jsx';
import { Layout } from '../layout';
import { Badge, Button, Card, CardHeader, CardLink, Empty, FitBadge, Hint, PageHeader, StatusBadge, latinLang } from '../ui';
import { formatDate, safeHref } from '../format';
import { eventText, eventWhen, label, type CaseView, type StageName } from '../casefile-view';
import { t } from '../../i18n/t';
import type { JobStatus } from '../../generated/prisma/client';

const Section: FC<PropsWithChildren<{ title: string; action?: { href: string; label: string } }>> = ({ title, action, children }) => (
  <Card>
    <CardHeader title={title} action={action && <CardLink href={action.href}>{action.label}</CardLink>} />
    {children}
  </Card>
);

const Rows: FC<PropsWithChildren> = ({ children }) => <ul class="divide-y divide-line">{children}</ul>;

/** ADR 1030: everything kept about one application, on one page. Read-only: every change is made on the page a row links to. */
export const CaseFilePage: FC<{ view: CaseView; stageName: StageName }> = ({ view, stageName }) => {
  const { file } = view;
  const { job } = file;
  const posting = safeHref(job.url);
  return (
    <Layout title={job.title} titleIsData active="applications">
      <PageHeader
        title={job.title}
        titleIsData
        back={{ href: `/jobs/${job.id}`, label: t('casefile.backToJob') }}
        actions={
          <>
            <Button href={`/jobs/${job.id}/edit`} variant="secondary">
              {t('jobEdit.button')}
            </Button>
            <Button href={`/jobs/${job.id}/file.md`} variant="secondary">
              {t('casefile.download')}
            </Button>
          </>
        }
      >
        {t('casefile.intro')}
      </PageHeader>
      <div class="space-y-4">
        <Card>
          <div class="flex flex-wrap items-center gap-3 text-sm text-ink-muted">
            <span class="text-entity text-ink" translate="no" lang={latinLang(view.company)}>
              {view.company}
            </span>
            <StatusBadge status={job.status as JobStatus} />
            {view.stageText && <Badge tone="info">{view.stageText}</Badge>}
            {job.fitScore !== null && <FitBadge score={job.fitScore} worded />}
            {view.latest && <span translate="no">{view.latest}</span>}
            {posting && (
              <a href={posting} class="text-accent hover:underline" rel="noopener noreferrer" target="_blank">
                {t('casefile.posting')}
              </a>
            )}
          </div>
        </Card>

        <Section title={t('casefile.next')}>
          {view.steps.length === 0 ? (
            <Empty title={t('casefile.nextEmpty')} bare>
              {t('casefile.nextEmptyBody')}
            </Empty>
          ) : (
            <Rows>
              {view.steps.map((s) => (
                <li class="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div class={`text-sm ${s.urgent ? 'text-danger' : 'text-ink'}`}>
                    {s.text}
                    {s.title && (
                      <>
                        {': '}
                        <span translate="no">{s.title}</span>
                      </>
                    )}
                  </div>
                  <CardLink href={s.href}>{t('casefile.open')}</CardLink>
                </li>
              ))}
            </Rows>
          )}
          <Hint>{t('casefile.nextHint')}</Hint>
        </Section>

        <Section title={t('casefile.versions')} action={{ href: `/jobs/${job.id}/documents`, label: t('job.documentsLink') }}>
          {file.input.matches.length === 0 && file.letters.length === 0 && file.input.documents.length === 0 && !file.input.job.appliedResume && !file.input.pack ? (
            <Empty title={t('casefile.versionsEmpty')} bare>
              {t('casefile.versionsEmptyBody')}
            </Empty>
          ) : (
            <Rows>
              {file.input.job.appliedResume && (
                <li class="py-2 text-sm text-ink">{t('casefile.appliedWith', { name: file.input.job.appliedResume.name, version: file.input.job.appliedResume.version ?? '—' })}</li>
              )}
              {file.input.matches.map((m) => (
                <li class="py-2 text-sm text-ink">
                  <span translate="no">{eventText({ at: m.createdAt, kind: 'match', score: m.score, resumeName: m.resumeName, draft: m.draft }, stageName)}</span>
                  <span class="text-meta text-ink-muted"> · {formatDate(m.createdAt)}</span>
                </li>
              ))}
              {file.letters.map((l) => (
                <li class="py-2 text-sm text-ink">
                  {t('casefile.letterLine', { resume: l.resumeName, gate: label('letter.gate', l.gateVerdict) })}
                  <span class="text-meta text-ink-muted"> · {formatDate(l.createdAt)}</span>
                </li>
              ))}
              {file.input.documents.map((d) => (
                <li class="py-2 text-sm text-ink">
                  {t('casefile.documentLine', { name: d.name, version: d.version, kind: label('documents.kind', d.kind), status: label('documents.status', d.status) })}
                </li>
              ))}
              {file.input.pack && (
                <li class="py-2 text-sm text-ink">
                  <a href={`/jobs/${job.id}?tab=pack`} class="text-accent hover:underline">
                    {t('casefile.packLine', { status: file.input.pack.status })}
                  </a>
                </li>
              )}
            </Rows>
          )}
        </Section>

        <Section title={t('casefile.answers')} action={{ href: '/answers', label: t('casefile.answersLink') }}>
          {file.answers.length === 0 ? (
            <Empty title={t('casefile.answersEmpty')} bare>
              {t('casefile.answersEmptyBody')}
            </Empty>
          ) : (
            <Rows>
              {file.answers.map((a) => (
                <li class="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <a href={`/answers/${a.id}`} class="text-ink hover:text-accent" translate="no">
                    {a.question}
                  </a>
                  <Badge>{label('answers.topic', a.topic)}</Badge>
                  {a.sensitive && <Badge tone="warn">{t('casefile.sensitive')}</Badge>}
                </li>
              ))}
            </Rows>
          )}
        </Section>

        <Section title={t('casefile.contacts')} action={{ href: '/contacts', label: t('casefile.contactsLink') }}>
          {file.contacts.length === 0 ? (
            <Empty title={t('casefile.contactsEmpty')} bare>
              {t('casefile.contactsEmptyBody')}
            </Empty>
          ) : (
            <Rows>
              {file.contacts.map((p) => (
                <li class="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <a href={`/contacts/${p.id}`} class="font-medium text-ink hover:text-accent" translate="no">
                    {p.name}
                  </a>
                  {p.title && (
                    <span class="text-ink-muted" translate="no">
                      {p.title}
                    </span>
                  )}
                  <Badge>{label('contacts.kind', p.kind)}</Badge>
                  {p.doNotContact && <Badge tone="danger">{t('casefile.doNotContact')}</Badge>}
                </li>
              ))}
            </Rows>
          )}
          {file.drafts.length > 0 && (
            <Rows>
              {file.drafts.map((d) => (
                <li class="py-2 text-sm">
                  <a href={`/outreach/${d.id}`} class="text-accent hover:underline">
                    {t('casefile.draftLine', { name: d.contactName, status: label('contacts.draftStatus', d.status) })}
                  </a>
                </li>
              ))}
            </Rows>
          )}
        </Section>

        <Section title={t('casefile.interviews')} action={{ href: '/interviews/stories', label: t('casefile.storiesLink') }}>
          {file.rounds.length === 0 && !file.offer ? (
            <Empty title={t('casefile.interviewsEmpty')} bare>
              {t('casefile.interviewsEmptyBody')}
            </Empty>
          ) : (
            <Rows>
              {file.rounds.map((r) => (
                <li class="py-2 text-sm">
                  <div class="flex flex-wrap items-center gap-2">
                    <a href={`/interviews/${r.id}`} class="font-medium text-ink hover:text-accent" translate="no">
                      {r.name}
                    </a>
                    <Badge>{label('interviews.kind', r.kind)}</Badge>
                    <Badge tone={r.outcome === 'passed' ? 'ok' : r.outcome === 'failed' ? 'danger' : 'neutral'}>{label('interviews.outcome', r.outcome)}</Badge>
                    {r.scheduledAt && <span class="text-meta text-ink-muted">{formatDate(r.scheduledAt)}</span>}
                  </div>
                  {r.prep && r.prep.trim() ? (
                    <p class="mt-1 whitespace-pre-line break-words text-note text-ink-muted" translate="no">
                      {r.prep}
                    </p>
                  ) : (
                    <p class="mt-1 text-note text-ink-faint">{t('casefile.noPrep')}</p>
                  )}
                </li>
              ))}
              {file.offer && (
                <li class="py-2 text-sm">
                  <a href="/offers" class="text-accent hover:underline">
                    {t('casefile.offerLine', { status: label('interviews.offerStatus', file.offer.status) })}
                  </a>
                </li>
              )}
            </Rows>
          )}
          {file.researchCount > 0 && (
            <Hint>
              <a href="/research" class="text-accent hover:underline">
                {t('casefile.research', { count: file.researchCount })}
              </a>
            </Hint>
          )}
        </Section>

        <Section title={t('casefile.timeline')}>
          <Rows>
            {view.events.map((e) => (
              <li class="flex flex-wrap gap-x-3 py-2 text-sm">
                <span class="w-40 shrink-0 text-meta text-ink-muted">{eventWhen(e)}</span>
                <span class="min-w-0 break-words text-ink">{eventText(e, stageName)}</span>
              </li>
            ))}
          </Rows>
        </Section>
      </div>
    </Layout>
  );
};
