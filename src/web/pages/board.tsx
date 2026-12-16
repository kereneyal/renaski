/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import type { JobStatus } from '../../generated/prisma/client';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Checkbox, ConfirmAction, Empty, FitBadge, Flash, Hint, Input, PageHeader, StatusBadge } from '../ui';
import type { FlashMessage } from '../flash';
import { statusLabel } from '../format';
import { boardHref, boardMoves, type BoardFilters } from '../jobs-board';
import { t } from '../../i18n/t';

export interface BoardCard {
  id: number;
  /** All grouped IDs when this card represents multi-location or duplicate postings. */
  groupedIds?: number[];
  title: string;
  company: string;
  fitScore: number | null;
  /** Other rows of this same job, hidden from the board. */
  copies: number;
  /** The applications board's column, worded; null when the job holds no stage. */
  stage: string | null;
}

export interface BoardColumn {
  status: JobStatus;
  total: number;
  cards: BoardCard[];
}

/** One card's moves: Saved in one press, Dismiss behind a second (a dismissed posting is deleted a month on). */
const Moves: FC<{ card: BoardCard; from: JobStatus; back: string }> = ({ card, from, back }) => (
  <div class="flex flex-wrap items-center gap-1 border-t border-line px-3 py-2">
    {boardMoves(from).map((to) =>
      to === 'DISMISSED' ? (
        <ConfirmAction
          action={`/board/jobs/${card.id}/move`}
          hidden={{ from, to, back }}
          label={t('board.move.dismiss')}
          confirm={t('board.move.dismissConfirm')}
          variant="ghost"
          ariaLabel={t('board.move.named', { to: statusLabel(to), title: card.title })}
        />
      ) : (
        <ActionForm action={`/board/jobs/${card.id}/move`} hidden={{ from, to, back }}>
          <Button size="sm" variant="secondary" aria-label={t('board.move.named', { to: statusLabel(to), title: card.title })}>
            {to === 'SAVED' && from === 'DISMISSED' ? t('board.move.restore') : t('board.move.save')}
          </Button>
        </ActionForm>
      ),
    )}
    <a href={`/jobs/${card.id}/file`} class="ms-auto text-meta text-accent hover:underline">
      {t('board.caseFile')}
    </a>
  </div>
);

const Card: FC<{ card: BoardCard; from: JobStatus; back: string }> = ({ card, from, back }) => {
  const actionable = from === 'NEW' || from === 'ALERTED' || from === 'SAVED';
  return (
    <li class="rounded-md border border-line bg-surface-raised shadow-sm" data-job-id={card.id} data-status={from}>
      <div class="p-3 transition-colors duration-150 hover:bg-surface-overlay/60">
        <div class="flex items-start gap-2.5">
          {actionable && (
            <input
              type="checkbox"
              name="ids"
              value={(card.groupedIds ?? [card.id]).join(',')}
              form="board-bulk-form"
              class="board-card-checkbox mt-1 h-4 w-4 shrink-0 rounded border-line text-accent focus:ring-accent cursor-pointer"
              aria-label={t('board.bulk.selectCard', { title: card.title })}
              data-status={from}
            />
          )}
          <a href={`/jobs/${card.id}`} class="block min-w-0 flex-1">
            <div class="line-clamp-2 text-sm font-medium leading-snug text-ink hover:text-accent" translate="no">
              {card.title}
            </div>
            <div class="mt-1 truncate text-note text-ink-muted" translate="no">
              {card.company}
            </div>
            <div class="mt-2 flex items-center justify-between gap-2">
              <span class="flex flex-wrap items-center gap-1">
                {card.stage && <Badge tone="info">{card.stage}</Badge>}
                {card.copies > 0 && <Badge>{t('board.alsoListed', { n: card.copies })}</Badge>}
              </span>
              <FitBadge score={card.fitScore} />
            </div>
          </a>
        </div>
      </div>
      <Moves card={card} from={from} back={back} />
    </li>
  );
};

/** ADR 1031: every job by its status, the moves each card may make, and its case file one press away. */
export const BoardPage: FC<{ columns: BoardColumn[]; filters: BoardFilters; flash: FlashMessage | null }> = ({ columns, filters, flash }) => {
  const back = boardHref(filters);
  const empty = columns.every((col) => col.total === 0);
  return (
    <Layout title={t('board.title')} active="board">
      <PageHeader title={t('board.title')} actions={<Button href="/applications" variant="secondary">{t('board.applicationsLink')}</Button>} help="add-track-job">
        {t('board.intro')}
      </PageHeader>
      <Flash flash={flash} />
      <form method="get" action="/board" class="mb-4 flex flex-wrap items-end gap-3" role="search">
        <label class="flex min-w-[12rem] flex-1 flex-col gap-1 text-label text-ink">
          {t('board.filter.q')}
          <Input type="search" name="q" value={filters.q} placeholder={t('board.filter.qPlaceholder')} />
        </label>
        <label class="flex w-28 flex-col gap-1 text-label text-ink">
          {t('board.filter.fit')}
          <Input type="number" name="fit" min="1" max="100" value={filters.minFit ?? ''} />
        </label>
        <Checkbox name="tracked" value="1" checked={filters.tracked}>
          {t('board.filter.tracked')}
        </Checkbox>
        <Checkbox name="dismissed" value="1" checked={filters.dismissed}>
          {t('board.filter.dismissed')}
        </Checkbox>
        <Button variant="secondary">{t('board.filter.apply')}</Button>
        {back !== '/board' && (
          <a href="/board" class="text-note text-accent hover:underline">
            {t('board.filter.clear')}
          </a>
        )}
      </form>
      {!empty && (
        <form id="board-bulk-form" method="post" action="/board/bulk" class="mb-4">
          <input type="hidden" name="back" value={back} />
          <div id="board-bulk-bar" class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-overlay/80 px-4 py-2.5 shadow-sm">
            <div class="flex items-center gap-3">
              <label class="flex items-center gap-2 cursor-pointer text-note font-medium text-ink">
                <input
                  type="checkbox"
                  id="board-select-all"
                  class="h-4 w-4 rounded border-line text-accent focus:ring-accent cursor-pointer"
                  aria-label={t('board.bulk.selectAll')}
                />
                <span>{t('board.bulk.selectAll')}</span>
              </label>
              <span aria-hidden="true" class="h-4 w-px shrink-0 self-center bg-line-strong" />
              <span id="board-selection-count" class="text-note text-ink-muted">
                {t('board.bulk.selected', { n: 0 })}
              </span>
              <button
                type="button"
                id="board-clear-selection"
                class="hidden text-note text-accent hover:underline cursor-pointer"
              >
                {t('board.bulk.clearSelection')}
              </button>
            </div>
            <div class="flex items-center gap-2">
              <Button
                type="submit"
                name="do"
                value="SAVED"
                size="sm"
                variant="secondary"
                id="board-bulk-save"
                disabled
              >
                {t('board.bulk.save')}
              </Button>
              <Button
                type="submit"
                name="do"
                value="DISMISSED"
                size="sm"
                variant="danger"
                id="board-bulk-dismiss"
                disabled
              >
                {t('board.bulk.dismiss')}
              </Button>
            </div>
          </div>
        </form>
      )}
      {empty ? (
        <Empty title={t('board.empty')}>{t('board.emptyBody')}</Empty>
      ) : (
        <div class="flex gap-4 overflow-x-auto pb-2">
          {columns.map((col) => (
            <section class="flex w-72 shrink-0 flex-col gap-2" aria-label={statusLabel(col.status)}>
              <h2 class="flex items-center justify-between gap-2 text-entity text-ink">
                <StatusBadge status={col.status} />
                <div class="flex items-center gap-2">
                  {col.cards.length > 0 && (col.status === 'NEW' || col.status === 'ALERTED' || col.status === 'SAVED') && (
                    <button
                      type="button"
                      class="text-meta text-accent hover:underline cursor-pointer"
                      data-column-status={col.status}
                    >
                      {t('board.bulk.selectAll')}
                    </button>
                  )}
                  <span class="text-meta text-ink-muted">{col.total}</span>
                </div>
              </h2>
              {col.cards.length === 0 ? (
                <p class="rounded-md border border-dashed border-line p-3 text-note text-ink-faint" data-ui="hint">
                  {t('board.columnEmpty')}
                </p>
              ) : (
                <ul class="flex flex-col gap-2">
                  {col.cards.map((card) => (
                    <Card card={card} from={col.status} back={back} />
                  ))}
                </ul>
              )}
              {col.total > col.cards.length && (
                <a href={`/jobs?status=${col.status}`} class="text-note text-accent hover:underline">
                  {t('board.more', { count: col.total - col.cards.length })}
                </a>
              )}
            </section>
          ))}
        </div>
      )}
      <Hint>{t('board.hint')}</Hint>
      <script type="module" dangerouslySetInnerHTML={{ __html: "import { initJobsBoardBulk } from '/static/board.mjs'; initJobsBoardBulk();" }} />
    </Layout>
  );
};
