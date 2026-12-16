/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { Answer, AnswerVersion } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, Checkbox, Empty, Field, Flash, Input, Notice, PageHeader, SectionTitle, Select, Table, Tabs, Td, Textarea, Tr } from '../ui';
import type { FlashMessage } from '../flash';
import { formatStamp, type Tone } from '../format';
import { ANSWER_LANGUAGES, ANSWER_STATUSES, ANSWER_TOPICS, isApproved, isStatementTopic, type AnswerStatus, type AnswerTopic, type ApprovalBlocker } from '../../answers/model';
import type { FactCheckResult } from '../../resume/fact-check';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * The approved-answers library on the dashboard (ADR 1013): the answers you
 * give again and again, each approved word for word, copied by you into the
 * form it is for. Nothing on these pages sends anything.
 */

const STATUS_TONE: Record<AnswerStatus, Tone> = { draft: 'warn', approved: 'ok', retired: 'neutral' };

function statusBadge(status: string) {
  const s = ((ANSWER_STATUSES as readonly string[]).includes(status) ? status : 'draft') as AnswerStatus;
  return <Badge tone={STATUS_TONE[s]}>{t(`answers.status.${s}` as MessageKey)}</Badge>;
}

const topicLabel = (topic: string) => ((ANSWER_TOPICS as readonly string[]).includes(topic) ? t(`answers.topic.${topic}` as MessageKey) : topic);

export interface AnswersPageProps {
  answers: Answer[];
  status: AnswerStatus | 'all';
  counts: Record<AnswerStatus, number>;
  flash?: FlashMessage | null;
}

const copyScript = <script type="module" dangerouslySetInnerHTML={{ __html: "import { wireCopy } from '/static/copy.mjs'; wireCopy(document);" }} />;

export const AnswersPage: FC<AnswersPageProps> = ({ answers, status, counts, flash }) => (
  <Layout title={t('answers.title')} active="answers">
    <PageHeader title={t('answers.title')} meta={t('answers.meta', { approved: counts.approved, draft: counts.draft })} actions={<Button href="/answers/new" variant="secondary">{t('answers.add')}</Button>}>
      {t('answers.intro')}
    </PageHeader>
    <Flash flash={flash} />
    <Tabs
      label={t('answers.tabsLabel')}
      tabs={[
        ...(['approved', 'draft', 'retired'] as const).map((s) => ({ href: `/answers?status=${s}`, label: t(`answers.status.${s}`), count: counts[s], current: status === s })),
        { href: '/answers?status=all', label: t('answers.tab.all'), current: status === 'all' },
      ]}
    />
    {answers.length === 0 ? (
      <Empty title={t('answers.none')}>{t('answers.noneHint')}</Empty>
    ) : (
      <Card flush class="mt-4">
        <Table columns={[t('answers.column.question'), t('answers.column.topic'), t('answers.column.status'), '']} caption={t('answers.title')}>
          {answers.map((a) => (
            <Tr>
              <Td>
                <a href={`/answers/${a.id}`} class="text-ink hover:underline" translate="no" dir="auto">
                  {a.question}
                </a>
                <div class="line-clamp-2 text-note text-ink-muted" translate="no" dir="auto">
                  {a.text}
                </div>
              </Td>
              <Td>{topicLabel(a.topic)}</Td>
              <Td>
                {statusBadge(a.status)}
                {a.sensitive && (
                  <Badge tone="danger" class="ms-1">
                    {t('answers.sensitive')}
                  </Badge>
                )}
              </Td>
              <Td class="text-end">
                {isApproved(a) && (
                  <Button type="button" size="sm" variant="secondary" data-copy={a.text}>
                    {t('answers.copy')}
                  </Button>
                )}
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>
    )}
    {copyScript}
  </Layout>
);

const AnswerForm: FC<{ answer?: Answer; action: string }> = ({ answer, action }) => (
  <form method="post" action={action} class="grid gap-4 sm:grid-cols-2">
    {answer && <input type="hidden" name="version" value={String(answer.version)} />}
    <Field label={t('answers.field.question')} hint={t('answers.field.questionHint')} class="sm:col-span-2">
      <Input name="question" value={answer?.question ?? ''} required maxlength={500} dir="auto" />
    </Field>
    <Field label={t('answers.column.topic')} hint={t('answers.field.topicHint')}>
      <Select name="topic">
        {ANSWER_TOPICS.map((topic) => (
          <option value={topic} selected={answer?.topic === topic}>
            {topicLabel(topic)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('answers.field.language')}>
      <Select name="language">
        {ANSWER_LANGUAGES.map((l) => (
          <option value={l} selected={(answer?.language ?? 'en') === l}>
            {t(`answers.language.${l}` as MessageKey)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('answers.field.text')} hint={t('answers.field.textHint')} class="sm:col-span-2">
      <Textarea name="text" rows={6} required maxlength={4000} dir="auto">
        {answer?.text ?? ''}
      </Textarea>
    </Field>
    <Field label={t('answers.field.claims')} hint={t('answers.field.claimsHint')}>
      <Input name="claimIds" value={(answer?.claimIds ?? []).join(', ')} maxlength={300} inputmode="numeric" />
    </Field>
    <div class="self-end">
      <Checkbox name="sensitive" value="1" checked={answer?.sensitive ?? false}>
        {t('answers.field.sensitive')}
      </Checkbox>
    </div>
    <div class="sm:col-span-2">
      <Button>{answer ? t('answers.save') : t('answers.add')}</Button>
    </div>
  </form>
);

export const AnswerNewPage: FC<{ flash?: FlashMessage | null }> = ({ flash }) => (
  <Layout title={t('answers.add')} active="answers">
    <PageHeader title={t('answers.add')} back={{ href: '/answers', label: t('answers.title') }}>
      {t('answers.newIntro')}
    </PageHeader>
    <Flash flash={flash} />
    <Card>
      <AnswerForm action="/answers" />
    </Card>
  </Layout>
);

function blockerLine(b: ApprovalBlocker) {
  if (b.kind === 'claim_missing') return t('answers.blocker.claimMissing', { id: b.claimId });
  if (b.kind === 'claim_unverified')
    return t('answers.blocker.claimUnverified', { id: b.claimId });
  return t('answers.blocker.fact');
}

export interface AnswerReview {
  blockers: ApprovalBlocker[];
  facts: FactCheckResult | null;
}

export const AnswerDetailPage: FC<{ answer: Answer & { versions: AnswerVersion[] }; review: AnswerReview | null; flash?: FlashMessage | null }> = ({ answer, review, flash }) => {
  const approved = isApproved(answer);
  const blocked = (review?.blockers.length ?? 0) > 0;
  const statement = isStatementTopic(answer.topic as AnswerTopic);
  const factReasons = review?.facts && review.facts.verdict !== 'pass' ? review.facts.reasons : [];
  return (
    <Layout title={answer.question.slice(0, 80)} titleIsData active="answers">
      <PageHeader title={answer.question.slice(0, 120)} titleIsData back={{ href: '/answers', label: t('answers.title') }} meta={statusBadge(answer.status)} />
      <Flash flash={flash} />
      {approved && (
        <Card class="mb-4">
          <SectionTitle>{t('answers.approvedText')}</SectionTitle>
          {blocked && (
            <Notice tone="warn">
              {t('answers.approvedButBlocked')}
              <ul class="list-disc ps-5">
                {review?.blockers.map((b) => (
                  <li>{blockerLine(b)}</li>
                ))}
              </ul>
            </Notice>
          )}
          <p class="whitespace-pre-wrap text-sm text-ink" translate="no" dir="auto" lang={answer.language}>
            {answer.text}
          </p>
          <div class="mt-3 flex flex-wrap items-center gap-3">
            <Button type="button" size="sm" data-copy={answer.text}>
              {t('answers.copy')}
            </Button>
            <span class="text-note text-ink-muted" data-ui="hint">
              {t('answers.copyHint')}
            </span>
          </div>
        </Card>
      )}
      {answer.status === 'draft' && (
        <Card class="mb-4">
          <SectionTitle>{t('answers.review')}</SectionTitle>
          {statement ? (
            <p class="text-sm text-ink-muted">{t('answers.statementNote')}</p>
          ) : review?.facts?.verdict === 'pass' && !blocked ? (
            <p class="text-sm text-ink-muted">{t('answers.factsPass')}</p>
          ) : null}
          {review && review.blockers.length > 0 && (
            <Notice tone="danger">
              <ul class="list-disc ps-5">
                {review.blockers.map((b) => (
                  <li>{blockerLine(b)}</li>
                ))}
              </ul>
            </Notice>
          )}
          {factReasons.length > 0 && (
            <ul class="mt-2 list-disc ps-5 text-note text-ink-muted" lang="en">
              {factReasons.map((r) => (
                <li>{r}</li>
              ))}
            </ul>
          )}
          {review?.facts?.verdict === 'warn' && <p class="mt-2 text-note text-ink-muted">{t('answers.factsWarn')}</p>}
          <div class="mt-3">
            {blocked ? (
              <p class="text-sm text-ink-muted">{t('answers.cannotApprove')}</p>
            ) : (
              <ActionForm action={`/answers/${answer.id}/move`} hidden={{ move: 'approve', version: answer.version }}>
                <Button size="sm">{t('answers.approve')}</Button>
              </ActionForm>
            )}
          </div>
        </Card>
      )}
      <div class="mb-4 flex flex-wrap gap-2">
        {answer.status !== 'retired' ? (
          <ActionForm action={`/answers/${answer.id}/move`} hidden={{ move: 'retire', version: answer.version }}>
            <Button size="sm" variant="secondary">
              {t('answers.retire')}
            </Button>
          </ActionForm>
        ) : (
          <ActionForm action={`/answers/${answer.id}/move`} hidden={{ move: 'restore', version: answer.version }}>
            <Button size="sm" variant="secondary">
              {t('answers.restore')}
            </Button>
          </ActionForm>
        )}
      </div>
      <Card>
        {approved && <p class="mb-3 text-note text-ink-muted" data-ui="hint">{t('answers.editUnapproves')}</p>}
        <AnswerForm answer={answer} action={`/answers/${answer.id}`} />
      </Card>
      <Card class="mt-4" flush>
        <div class="p-5 pb-0">
          <SectionTitle>{t('answers.history')}</SectionTitle>
        </div>
        <Table columns={[t('answers.column.version'), t('answers.column.change'), t('answers.column.when')]} caption={t('answers.history')}>
          {answer.versions.map((v) => (
            <Tr>
              <Td>v{v.version}</Td>
              <Td>
                <code>{v.change}</code>
              </Td>
              <Td>{formatStamp(v.at)}</Td>
            </Tr>
          ))}
        </Table>
      </Card>
      {copyScript}
    </Layout>
  );
};
