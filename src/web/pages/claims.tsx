/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { Claim, ClaimVersion } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, Checkbox, Empty, Field, Flash, Input, PageHeader, SectionTitle, Select, Table, Tabs, Td, Textarea, Tr } from '../ui';
import type { FlashMessage } from '../flash';
import { formatStamp, type Tone } from '../format';
import { CLAIM_STATUSES, CLAIM_TYPES, SENSITIVITIES, type ClaimStatus } from '../../claims/model';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * The truth store on the dashboard (ADR 1006): every fact about you the
 * copilot may use, what it rests on, and its history. Only a press here makes
 * a claim verified.
 */

const STATUS_TONE: Record<ClaimStatus, Tone> = { draft: 'warn', verified: 'ok', rejected: 'neutral', retired: 'neutral' };

function claimStatusBadge(status: string) {
  const s = ((CLAIM_STATUSES as readonly string[]).includes(status) ? status : 'draft') as ClaimStatus;
  return <Badge tone={STATUS_TONE[s]}>{t(`claims.status.${s}` as MessageKey)}</Badge>;
}

const typeLabel = (type: string) => ((CLAIM_TYPES as readonly string[]).includes(type) ? t(`claims.type.${type}` as MessageKey) : type);

export interface ClaimsPageProps {
  claims: Claim[];
  status: ClaimStatus | 'all';
  counts: Record<ClaimStatus, number>;
  resumes: { id: number; name: string }[];
  flash?: FlashMessage | null;
}

export const ClaimsPage: FC<ClaimsPageProps> = ({ claims, status, counts, resumes, flash }) => (
  <Layout title={t('claims.title')} active="claims">
    <PageHeader title={t('claims.title')} meta={t('claims.meta', { verified: counts.verified, draft: counts.draft })} actions={<Button href="/claims/new" variant="secondary">{t('claims.add')}</Button>} help="career-master-claims">
      {t('claims.intro')}
      <p class="mt-1">{t('career.boundary')}</p>
    </PageHeader>
    <Flash flash={flash} />
    {resumes.length > 0 && (
      <Card class="mb-6">
        <form method="post" action="/claims/import" class="flex flex-wrap items-end gap-3">
          <Field label={t('claims.import.label')} hint={t('claims.import.hint')} class="min-w-64 flex-1">
            <Select name="resumeId">
              {resumes.map((r) => (
                <option value={String(r.id)} translate="no">
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          <Button variant="secondary">{t('claims.import.button')}</Button>
        </form>
      </Card>
    )}
    <Tabs
      label={t('claims.tabsLabel')}
      tabs={[
        ...(['draft', 'verified', 'rejected', 'retired'] as const).map((s) => ({ href: `/claims?status=${s}`, label: t(`claims.status.${s}`), count: counts[s], current: status === s })),
        { href: '/claims?status=all', label: t('claims.tab.all'), current: status === 'all' },
      ]}
    />
    {claims.length === 0 ? (
      <Empty title={t('claims.none')}>{t('claims.noneHint')}</Empty>
    ) : (
      <Card flush class="mt-4">
        <Table columns={[t('claims.column.claim'), t('claims.column.type'), t('claims.column.status'), '']} caption={t('claims.title')}>
          {claims.map((c) => (
            <Tr>
              <Td>
                <a href={`/claims/${c.id}`} class="text-ink hover:underline" translate="no" dir="auto">
                  {c.canonicalText}
                </a>
                {(c.role || c.employer) && (
                  <div class="text-note text-ink-muted" translate="no" dir="auto">
                    {[c.role, c.employer, [c.startDate, c.endDate].filter(Boolean).join('–')].filter(Boolean).join(' · ')}
                  </div>
                )}
              </Td>
              <Td>{typeLabel(c.type)}</Td>
              <Td>
                {claimStatusBadge(c.verificationStatus)}
                {c.sensitivity !== 'normal' && (
                  <Badge tone="danger" class="ms-1">
                    {t(`claims.sensitivity.${c.sensitivity}` as MessageKey)}
                  </Badge>
                )}
              </Td>
              <Td class="text-end">
                {c.verificationStatus === 'draft' && (
                  <div class="flex justify-end gap-2">
                    <ActionForm action={`/claims/${c.id}/move`} hidden={{ move: 'verify', version: c.version }}>
                      <Button size="sm">{t('claims.verify')}</Button>
                    </ActionForm>
                    <ActionForm action={`/claims/${c.id}/move`} hidden={{ move: 'reject', version: c.version }}>
                      <Button size="sm" variant="ghost">
                        {t('claims.reject')}
                      </Button>
                    </ActionForm>
                  </div>
                )}
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>
    )}
  </Layout>
);

const lines = (list: readonly string[]) => list.join('\n');

const ClaimForm: FC<{ claim?: Claim; action: string }> = ({ claim, action }) => (
  <form method="post" action={action} class="grid gap-4 sm:grid-cols-2">
    {claim && <input type="hidden" name="version" value={String(claim.version)} />}
    <Field label={t('claims.field.text')} hint={t('claims.field.textHint')} class="sm:col-span-2">
      <Textarea name="canonicalText" rows={3} required maxlength={2000} dir="auto">
        {claim?.canonicalText ?? ''}
      </Textarea>
    </Field>
    <Field label={t('claims.column.type')}>
      <Select name="type">
        {CLAIM_TYPES.map((type) => (
          <option value={type} selected={claim?.type === type}>
            {typeLabel(type)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('claims.field.sensitivity')} hint={t('claims.field.sensitivityHint')}>
      <Select name="sensitivity">
        {SENSITIVITIES.map((s) => (
          <option value={s} selected={(claim?.sensitivity ?? 'normal') === s}>
            {t(`claims.sensitivity.${s}` as MessageKey)}
          </option>
        ))}
      </Select>
    </Field>
    <Field label={t('claims.field.role')}>
      <Input name="role" value={claim?.role ?? ''} maxlength={200} dir="auto" />
    </Field>
    <Field label={t('claims.field.employer')}>
      <Input name="employer" value={claim?.employer ?? ''} maxlength={200} dir="auto" />
    </Field>
    <Field label={t('claims.field.start')}>
      <Input name="startDate" value={claim?.startDate ?? ''} maxlength={40} />
    </Field>
    <Field label={t('claims.field.end')}>
      <Input name="endDate" value={claim?.endDate ?? ''} maxlength={40} />
    </Field>
    <Field label={t('claims.field.project')}>
      <Input name="project" value={claim?.project ?? ''} maxlength={200} dir="auto" />
    </Field>
    <Field label={t('claims.field.skills')} hint={t('claims.field.oneALine')}>
      <Textarea name="skills" rows={3} dir="auto">
        {lines(claim?.skills ?? [])}
      </Textarea>
    </Field>
    <Field label={t('claims.field.variants')} hint={t('claims.field.variantsHint')} class="sm:col-span-2">
      <Textarea name="approvedVariants" rows={3} dir="auto">
        {lines(claim?.approvedVariants ?? [])}
      </Textarea>
    </Field>
    <Field label={t('claims.field.evidence')} hint={t('claims.field.evidenceHint')} class="sm:col-span-2">
      <Input name="evidenceNote" value="" maxlength={200} dir="auto" />
    </Field>
    <div class="sm:col-span-2">
      <Checkbox name="externalUseAllowed" value="1" checked={claim ? claim.externalUseAllowed : true}>
        {t('claims.field.external')}
      </Checkbox>
    </div>
    <div class="sm:col-span-2">
      <Button>{claim ? t('claims.save') : t('claims.add')}</Button>
    </div>
  </form>
);

export const ClaimNewPage: FC<{ flash?: FlashMessage | null }> = ({ flash }) => (
  <Layout title={t('claims.add')} active="claims">
    <PageHeader title={t('claims.add')} back={{ href: '/claims', label: t('claims.title') }}>
      {t('claims.newIntro')}
    </PageHeader>
    <Flash flash={flash} />
    <Card>
      <ClaimForm action="/claims" />
    </Card>
  </Layout>
);

export const ClaimDetailPage: FC<{ claim: Claim & { versions: ClaimVersion[] }; flash?: FlashMessage | null }> = ({ claim, flash }) => {
  const moves = (
    {
      draft: ['verify', 'reject'],
      verified: ['retire'],
      rejected: ['verify', 'restore'],
      retired: ['restore'],
    } as Record<string, string[]>
  )[claim.verificationStatus] ?? [];
  const evidence = Array.isArray(claim.evidence) ? (claim.evidence as { kind: string; source: string; quote?: string }[]) : [];
  return (
    <Layout title={claim.canonicalText.slice(0, 80)} titleIsData active="claims">
      <PageHeader title={claim.canonicalText.slice(0, 120)} titleIsData back={{ href: '/claims', label: t('claims.title') }} meta={claimStatusBadge(claim.verificationStatus)} />
      <Flash flash={flash} />
      <div class="mb-6 flex flex-wrap gap-2">
        {moves.map((move) => (
          <ActionForm action={`/claims/${claim.id}/move`} hidden={{ move, version: claim.version }}>
            <Button size="sm" variant={move === 'verify' ? 'primary' : 'secondary'}>
              {t(`claims.${move}` as MessageKey)}
            </Button>
          </ActionForm>
        ))}
      </div>
      {claim.verificationStatus !== 'verified' && <p class="mb-4 text-sm text-ink-muted">{t('claims.notUsedYet')}</p>}
      <Card>
        <ClaimForm claim={claim} action={`/claims/${claim.id}`} />
      </Card>
      {evidence.length > 0 && (
        <Card class="mt-4">
          <SectionTitle>{t('claims.field.evidence')}</SectionTitle>
          <ul class="space-y-2 text-sm">
            {evidence.map((e) => (
              <li>
                <code>{e.kind}</code> <span translate="no">{e.source}</span>
                {e.quote && (
                  <blockquote class="mt-1 border-s-2 border-line ps-3 text-ink-muted" translate="no" dir="auto">
                    {e.quote}
                  </blockquote>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card class="mt-4" flush>
        <div class="p-5 pb-0">
          <SectionTitle>{t('claims.history')}</SectionTitle>
        </div>
        <Table columns={[t('claims.column.version'), t('claims.column.change'), t('claims.column.by'), t('claims.column.when')]} caption={t('claims.history')}>
          {claim.versions.map((v) => (
            <Tr>
              <Td>v{v.version}</Td>
              <Td>
                <code>{v.change}</code>
                {v.approvalId && (
                  <a href={`/approvals/${v.approvalId}`} class="ms-2 text-note hover:underline">
                    {t('claims.viaApproval')}
                  </a>
                )}
              </Td>
              <Td>
                <code translate="no">{v.changedBy}</code>
              </Td>
              <Td>{formatStamp(v.at)}</Td>
            </Tr>
          ))}
        </Table>
      </Card>
    </Layout>
  );
};
