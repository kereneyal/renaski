/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { JobDocument } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, Checkbox, ConfirmAction, Empty, Field, Flash, Input, PageHeader, SectionTitle, Select } from '../ui';
import type { FlashMessage } from '../flash';
import { formatDate, type Tone } from '../format';
import { DOC_KINDS, SEND_CHANNELS, docStatusOf, isDocApproved, type DocStatus } from '../../documents/model';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * The documents kept for a job (ADR 1017): the exact files, the claims each
 * uses, the gate's reading, and what the person did with them. Nothing on
 * this page sends a file.
 */

const label = (prefix: string, v: string) => t(`${prefix}.${v}` as MessageKey);

const STATUS_TONE: Record<DocStatus, Tone> = { draft: 'warn', approved: 'ok', sent: 'neutral' };
const GATE_TONE: Record<string, Tone> = { pass: 'ok', warn: 'warn', block: 'danger' };

type Doc = Omit<JobDocument, 'bytes'>;
type ClaimChoice = { id: number; canonicalText: string };

const DocumentCard: FC<{ doc: Doc; claims: ClaimChoice[] }> = ({ doc, claims }) => {
  const status = docStatusOf(doc.status);
  const approved = isDocApproved(doc);
  const linked = new Set(doc.claimIds);
  const used = claims.filter((cl) => linked.has(cl.id));
  return (
    <Card class="mb-4" id={`document-${doc.id}`}>
      <div class="mb-2 flex flex-wrap items-center gap-2">
        <Badge tone={STATUS_TONE[status]}>{label('documents.status', status)}</Badge>
        <span class="text-label text-ink">
          {label('documents.kind', doc.kind)} · {t('documents.version', { n: doc.version })}
        </span>
        <span class="text-note text-ink-muted" translate="no" dir="auto">
          {doc.name}
        </span>
      </div>
      <p class="text-note text-ink-muted">
        {t('documents.keptOn', { day: formatDate(doc.createdAt) })} · {label('documents.origin', doc.origin)} ·{' '}
        <a href={`/documents/${doc.id}/file`} class="text-link hover:underline" translate="no">
          {doc.fileName}
        </a>
      </p>
      <p class="mt-1 break-all font-mono text-meta text-ink-faint" translate="no">
        sha256 {doc.sha256.slice(0, 16)}
      </p>
      {status === 'sent' && doc.sentAt && (
        <p class="mt-2 text-sm text-ink">
          {t('documents.sentLine', { day: formatDate(doc.sentAt), channel: label('documents.channel', doc.sentChannel ?? 'other') })}{' '}
          <span translate="no" dir="auto">
            {doc.sentTo}
          </span>
        </p>
      )}

      <div class="mt-3">
        <Badge tone={GATE_TONE[doc.gateVerdict] ?? 'neutral'}>{label('documents.gate', doc.gateVerdict in GATE_TONE ? doc.gateVerdict : 'warn')}</Badge>
        {doc.gateNotes.length > 0 && (
          <ul class="mt-1 list-disc ps-5 text-note text-ink-muted" lang="en">
            {doc.gateNotes.map((n) => (
              <li>{n}</li>
            ))}
          </ul>
        )}
      </div>

      <div class="mt-3">
        <SectionTitle>{t('documents.claims', { n: used.length })}</SectionTitle>
        {status === 'sent' ? (
          <ul class="list-disc ps-5 text-sm">
            {used.map((cl) => (
              <li translate="no" dir="auto">
                {cl.canonicalText}
              </li>
            ))}
          </ul>
        ) : claims.length === 0 ? (
          <p class="text-note text-ink-muted">{t('documents.noClaims')}</p>
        ) : (
          <form method="post" action={`/documents/${doc.id}/claims`} class="space-y-1">
            <input type="hidden" name="rev" value={String(doc.rev)} />
            {claims.map((cl) => (
              <div>
                <Checkbox name="claimIds" value={String(cl.id)} checked={linked.has(cl.id)}>
                  <span translate="no" dir="auto">
                    {cl.canonicalText.slice(0, 160)}
                  </span>
                </Checkbox>
              </div>
            ))}
            <p class="text-note text-ink-muted" data-ui="hint">
              {t('documents.claimsHint')}
            </p>
            <Button size="sm" variant="secondary">
              {t('documents.saveClaims')}
            </Button>
          </form>
        )}
      </div>

      <div class="mt-4 flex flex-wrap items-end gap-3">
        {status === 'draft' && doc.gateVerdict !== 'block' && (
          <ActionForm action={`/documents/${doc.id}/move`} hidden={{ move: 'approve', rev: doc.rev }}>
            <Button size="sm">{t('documents.approve')}</Button>
          </ActionForm>
        )}
        {status === 'approved' && approved && (
          <form method="post" action={`/documents/${doc.id}/move`} class="flex flex-wrap items-end gap-3">
            <input type="hidden" name="move" value="mark_sent" />
            <input type="hidden" name="rev" value={String(doc.rev)} />
            <Field label={t('documents.sentTo')}>
              <Input name="sentTo" required maxlength={200} dir="auto" />
            </Field>
            <Field label={t('documents.channelLabel')}>
              <Select name="channel">
                {SEND_CHANNELS.map((ch) => (
                  <option value={ch}>{label('documents.channel', ch)}</option>
                ))}
              </Select>
            </Field>
            <Button size="sm" variant="secondary">
              {t('documents.markSent')}
            </Button>
          </form>
        )}
        {status === 'approved' && (
          <ActionForm action={`/documents/${doc.id}/move`} hidden={{ move: 'unapprove', rev: doc.rev }}>
            <Button size="sm" variant="ghost">
              {t('documents.unapprove')}
            </Button>
          </ActionForm>
        )}
        <ConfirmAction action={`/documents/${doc.id}/delete`} label={t('documents.delete')} confirm={t('documents.deleteConfirm')} variant="ghost" size="sm" />
      </div>
      {status === 'approved' && <p class="mt-2 text-note text-ink-muted">{t('documents.markSentHint')}</p>}
    </Card>
  );
};

export const DocumentsPage: FC<{
  job: { id: number; title: string };
  documents: Doc[];
  claims: ClaimChoice[];
  packReady: boolean;
  hasLetter: boolean;
  flash?: FlashMessage | null;
}> = ({ job, documents, claims, packReady, hasLetter, flash }) => (
  <Layout title={t('documents.title')} active="jobs">
    <PageHeader title={t('documents.title')} back={{ href: `/jobs/${job.id}`, label: t('documents.backToJob') }}>
      {t('documents.intro')}
    </PageHeader>
    <Flash flash={flash} />
    {documents.length === 0 ? <Empty title={t('documents.none')}>{t('documents.noneHint')}</Empty> : documents.map((d) => <DocumentCard doc={d} claims={claims} />)}
    <Card>
      <SectionTitle>{t('documents.keep')}</SectionTitle>
      <form method="post" action={`/jobs/${job.id}/documents`} enctype="multipart/form-data" class="grid gap-3 sm:grid-cols-2">
        <Field label={t('documents.file')}>
          <Input name="file" type="file" required accept=".pdf,.docx,.md,.txt" />
        </Field>
        <Field label={t('documents.kindLabel')}>
          <Select name="kind">
            {DOC_KINDS.map((k) => (
              <option value={k}>{label('documents.kind', k)}</option>
            ))}
          </Select>
        </Field>
        <Field label={t('documents.name')} class="sm:col-span-2">
          <Input name="name" maxlength={200} dir="auto" />
        </Field>
        <div>
          <Button>{t('documents.keepUpload')}</Button>
        </div>
      </form>
      {(packReady || hasLetter) && (
        <div class="mt-4 flex flex-wrap gap-3 border-t border-line pt-4">
          {packReady && (
            <ActionForm action={`/jobs/${job.id}/documents/from-pack`}>
              <Button size="sm" variant="secondary">
                {t('documents.fromPack')}
              </Button>
            </ActionForm>
          )}
          {hasLetter && (
            <ActionForm action={`/jobs/${job.id}/documents/from-letter`}>
              <Button size="sm" variant="secondary">
                {t('documents.fromLetter')}
              </Button>
            </ActionForm>
          )}
        </div>
      )}
    </Card>
  </Layout>
);
