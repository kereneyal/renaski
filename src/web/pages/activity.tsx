/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { Card, Empty, PageHeader, Table, Td, Tr } from '../ui';
import { formatStamp } from '../format';
import { displayZoneLabel } from '../display-zone';
import { t } from '../../i18n/t';

/* The activity log (ADR 1003): newest first, references only — the log never holds the content itself. */

export interface ActivityRow {
  id: bigint;
  at: Date;
  actor: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  correlationId: string | null;
  details: unknown;
}

function detailLine(details: unknown): string {
  if (!details || typeof details !== 'object') return '';
  return Object.entries(details as Record<string, unknown>)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' · ');
}

export const ActivityPage: FC<{ rows: ActivityRow[]; correlation?: string }> = ({ rows, correlation }) => (
  <Layout title={t('activity.title')} active="activity">
    <PageHeader
      title={t('activity.title')}
      meta={t('activity.lastN', { n: rows.length })}
      back={correlation ? { href: '/activity', label: t('activity.all') } : undefined}
    >
      {t('activity.intro')}
    </PageHeader>
    {rows.length === 0 ? (
      <Empty title={t('activity.none')} />
    ) : (
      <Card flush>
        <Table
          caption={t('activity.title')}
          columns={[t('activity.column.when', { zone: displayZoneLabel() }), t('activity.column.who'), t('activity.column.what'), t('activity.column.row'), t('activity.column.details')]}
        >
          {rows.map((r) => (
            <Tr>
              <Td class="whitespace-nowrap">{formatStamp(r.at)}</Td>
              <Td>
                <code translate="no">{r.actor}</code>
              </Td>
              <Td>
                {r.correlationId ? (
                  <a href={`/activity?correlation=${encodeURIComponent(r.correlationId)}`} class="hover:underline" title={t('activity.sameRun')}>
                    <code>{r.action}</code>
                  </a>
                ) : (
                  <code>{r.action}</code>
                )}
              </Td>
              <Td>
                {r.entityType === 'approval' && r.entityId ? (
                  <a href={`/approvals/${r.entityId}`} class="hover:underline" translate="no">{`${r.entityType} ${r.entityId}`}</a>
                ) : (
                  <span translate="no">{[r.entityType, r.entityId].filter(Boolean).join(' ')}</span>
                )}
              </Td>
              <Td class="text-note text-ink-muted">
                <span translate="no">{detailLine(r.details)}</span>
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>
    )}
  </Layout>
);
