/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Card, Checkbox, Empty, Flash, PageHeader, SectionTitle, Table, Td, Tr } from '../ui';
import type { FlashMessage } from '../flash';
import { formatStamp, type Tone } from '../format';
import { isActionKind, ruleFor } from '../../approvals/policy';
import type { ApprovalRisk } from '../../approvals/store';
import type { ApprovalStatus } from '../../approvals/state';
import { t } from '../../i18n/t';
import type { MessageKey } from '../../i18n/catalog';

/*
 * The approval screen (ADR 1004, spec §8): the whole content, where it goes,
 * who receives it, what is sensitive and whether it can be undone — and a
 * yes that is a yes to exactly these words (the form carries their hash).
 */

export interface ApprovalRow {
  id: number;
  createdAt: Date;
  action: string;
  target: string;
  recipient: string | null;
  title: string;
  content: string;
  contentHash: string;
  risks: unknown;
  reversible: boolean;
  status: string;
  decidedAt: Date | null;
  executedAt: Date | null;
  result: string | null;
}

const STATUS_TONE: Record<ApprovalStatus, Tone> = {
  pending: 'warn',
  approved: 'info',
  rejected: 'neutral',
  executed: 'ok',
  failed: 'danger',
  expired: 'neutral',
};

const RISK_KINDS = ['salary', 'eligibility', 'personal', 'irreversible', 'external', 'other'] as const;

function statusBadge(status: string) {
  const s = (status in STATUS_TONE ? status : 'expired') as ApprovalStatus;
  return <Badge tone={STATUS_TONE[s]}>{t(`approvals.status.${s}` as MessageKey)}</Badge>;
}

function risksOf(raw: unknown): ApprovalRisk[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is ApprovalRisk => !!r && typeof r === 'object' && RISK_KINDS.includes((r as ApprovalRisk).kind));
}

export const ApprovalsPage: FC<{ rows: ApprovalRow[]; flash?: FlashMessage | null }> = ({ rows, flash }) => {
  const pending = rows.filter((r) => r.status === 'pending');
  const rest = rows.filter((r) => r.status !== 'pending');
  const columns = [t('approvals.column.what'), t('approvals.column.action'), t('approvals.column.asked'), t('approvals.column.status')];
  const list = (items: ApprovalRow[], caption: string) => (
    <Card flush>
      <Table columns={columns} caption={caption}>
        {items.map((r) => (
          <Tr>
            <Td>
              <a href={`/approvals/${r.id}`} class="font-medium text-ink hover:underline" translate="no">
                {r.title}
              </a>
            </Td>
            <Td>
              <code class="text-note">{r.action}</code>
            </Td>
            <Td>{formatStamp(r.createdAt)}</Td>
            <Td>{statusBadge(r.status)}</Td>
          </Tr>
        ))}
      </Table>
    </Card>
  );
  return (
    <Layout title={t('approvals.title')} active="approvals">
      <PageHeader title={t('approvals.title')} meta={t('approvals.pendingCount', { n: pending.length })} help="manage-sources-ai">
        {t('approvals.intro')}
      </PageHeader>
      <Flash flash={flash} />
      {pending.length === 0 ? <Empty title={t('approvals.nonePending')}>{t('approvals.nonePendingHint')}</Empty> : list(pending, t('approvals.pending'))}
      {rest.length > 0 && (
        <div class="mt-8">
          <SectionTitle level="section">{t('approvals.history')}</SectionTitle>
          {list(rest, t('approvals.history'))}
        </div>
      )}
    </Layout>
  );
};

export const ApprovalDetailPage: FC<{ row: ApprovalRow; flash?: FlashMessage | null }> = ({ row, flash }) => {
  const risks = risksOf(row.risks);
  const verbatim = isActionKind(row.action) && ruleFor(row.action) === 'verbatim';
  return (
    <Layout title={row.title} titleIsData active="approvals">
      <PageHeader title={row.title} titleIsData back={{ href: '/approvals', label: t('approvals.title') }} meta={statusBadge(row.status)} />
      <Flash flash={flash} />
      <Card>
        <dl class="grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
          <dt class="text-ink-muted">{t('approvals.column.action')}</dt>
          <dd>
            <code>{row.action}</code>
          </dd>
          <dt class="text-ink-muted">{t('approvals.target')}</dt>
          <dd translate="no">{row.target}</dd>
          <dt class="text-ink-muted">{t('approvals.recipient')}</dt>
          <dd translate="no">{row.recipient ?? t('approvals.noRecipient')}</dd>
          <dt class="text-ink-muted">{t('approvals.undo')}</dt>
          <dd>{row.reversible ? t('approvals.reversible') : <strong class="text-danger">{t('approvals.irreversible')}</strong>}</dd>
          <dt class="text-ink-muted">{t('approvals.hash')}</dt>
          <dd>
            <code class="break-all text-note">{row.contentHash}</code>
          </dd>
        </dl>
      </Card>
      {risks.length > 0 && (
        <Card class="mt-4">
          <SectionTitle>{t('approvals.risks')}</SectionTitle>
          <ul class="list-disc space-y-1 ps-5 text-sm">
            {risks.map((r) => (
              <li>
                <strong>{t(`approvals.risk.${r.kind}` as MessageKey)}</strong> <span translate="no">{r.note}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card class="mt-4">
        <SectionTitle>{t('approvals.content')}</SectionTitle>
        <pre class="whitespace-pre-wrap break-words font-sans text-sm" translate="no" dir="auto">
          {row.content}
        </pre>
      </Card>
      {row.result && (
        <Card class="mt-4">
          <SectionTitle>{t('approvals.result')}</SectionTitle>
          <pre class="whitespace-pre-wrap break-words text-sm" translate="no">
            {row.result}
          </pre>
        </Card>
      )}
      {row.status === 'pending' && (
        <form method="post" action={`/approvals/${row.id}/decide`} class="mt-6 flex flex-wrap items-center gap-3">
          <input type="hidden" name="hash" value={row.contentHash} />
          {verbatim && (
            <Checkbox name="verbatim" value="1" required>
              {t('approvals.verbatimConfirm')}
            </Checkbox>
          )}
          <Button name="decision" value="approve">
            {t('approvals.approve')}
          </Button>
          <Button name="decision" value="reject" variant="secondary" formnovalidate>
            {t('approvals.reject')}
          </Button>
        </form>
      )}
      {row.status === 'approved' && (
        <ActionForm action={`/approvals/${row.id}/decide`} hidden={{ hash: row.contentHash, decision: 'reject' }} class="mt-6">
          <Button variant="secondary">{t('approvals.withdraw')}</Button>
        </ActionForm>
      )}
    </Layout>
  );
};
