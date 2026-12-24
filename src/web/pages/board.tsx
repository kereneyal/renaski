/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { Layout } from '../layout';
import { ActionForm, Badge, Button, Checkbox, ConfirmAction, Empty, FitBadge, Flash, Hint, Input, PageHeader, StatusBadge } from '../ui';
import type { FlashMessage } from '../flash';
import { formatPostedShort } from '../format';
import { boardHref, boardMoves, columnStatus, isAppliedColumn, type BoardColumnKey, type BoardFilters } from '../jobs-board';
import { columnLabel } from '../board-labels';
import { daysSince } from '../no-response';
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
  /** When the card entered its column (web/board-dates.ts); null when nothing on record says. */
  since: Date | null;
  /** An application quiet for a month: offer the move to No response (web/no-response.ts). */
  noResponse: boolean;
}

export interface BoardColumn {
  column: BoardColumnKey;
  total: number;
  cards: BoardCard[];
}

/** One card's moves: Saved in one press, Dismiss behind a second (a dismissed posting is deleted a month on). */
const Moves: FC<{ card: BoardCard; from: BoardColumnKey; back: string; work: readonly string[] }> = ({ card, from, back, work }) => (
  <div class="flex flex-wrap items-center gap-1 border-t border-line px-3 py-2">
    {isAppliedColumn(from) ? (
      <form method="post" action={`/board/jobs/${card.id}/move`} class="flex items-center gap-1">
        <input type="hidden" name="from" value={from} />
        <input type="hidden" name="back" value={back} />
        <select name="to" class="h-[30px] rounded-md border border-line bg-surface-raised px-2 text-meta text-ink" aria-label={t('board.move.toNamed', { title: card.title })}>
          {boardMoves(from, work).map((to) => (
            <option value={to}>{columnLabel(to)}</option>
          ))}
        </select>
        <Button size="sm" variant="secondary">{t('board.move.go')}</Button>
      </form>
    ) : (
      boardMoves(from, work).map((to) =>
        to === 'DISMISSED' ? (
          <ConfirmAction
            action={`/board/jobs/${card.id}/move`}
            hidden={{ from, to, back }}
            label={t('board.move.dismiss')}
            confirm={t('board.move.dismissConfirm')}
            variant="ghost"
            ariaLabel={t('board.move.named', { to: columnLabel(to), title: card.title })}
          />
        ) : (
          <ActionForm action={`/board/jobs/${card.id}/move`} hidden={{ from, to, back }}>
            <Button size="sm" variant="secondary" aria-label={t('board.move.named', { to: columnLabel(to), title: card.title })}>
              {to === 'SAVED' && from === 'DISMISSED' ? t('board.move.restore') : t('board.move.save')}
            </Button>
          </ActionForm>
        ),
      )
    )}
    <a href={`/jobs/${card.id}/file`} class="ms-auto text-meta text-accent hover:underline">
      {t('board.caseFile')}
    </a>
  </div>
);

/** When the card entered its column, as a date only, and how many days ago; never guessed. */
const Since: FC<{ since: Date | null; now: Date }> = ({ since, now }) =>
  since ? (
    <p class="mt-1.5 text-meta text-ink-faint">
      <time datetime={since.toISOString()}>{t('board.since', { date: formatPostedShort(since), days: daysSince(since, now) })}</time>
    </p>
  ) : (
    <p class="mt-1.5 text-meta text-ink-faint">{t('board.sinceUnknown')}</p>
  );

/** The suggestion, with its three answers; nothing moves until one is pressed. */
const NoResponseAsk: FC<{ card: BoardCard; back: string }> = ({ card, back }) => (
  <div class="border-t border-line bg-surface-overlay/60 px-3 py-2" role="group" aria-label={t('board.noResponse.ask')}>
    <p class="text-note text-ink">{t('board.noResponse.ask')}</p>
    <div class="mt-1.5 flex flex-wrap items-center gap-1">
      <ActionForm action={`/board/jobs/${card.id}/no-response`} hidden={{ do: 'confirm', back }}>
        <Button size="sm" variant="secondary">{t('board.noResponse.confirm')}</Button>
      </ActionForm>
      <ActionForm action={`/board/jobs/${card.id}/no-response`} hidden={{ do: 'later', back }}>
        <Button size="sm" variant="ghost">{t('board.noResponse.later')}</Button>
      </ActionForm>
      <ActionForm action={`/board/jobs/${card.id}/no-response`} hidden={{ do: 'never', back }}>
        <Button size="sm" variant="ghost">{t('board.noResponse.never')}</Button>
      </ActionForm>
    </div>
  </div>
);

const Card: FC<{ card: BoardCard; from: BoardColumnKey; back: string; work: readonly string[]; now: Date }> = ({ card, from, back, work, now }) => {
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
            <Since since={card.since} now={now} />
          </a>
        </div>
      </div>
      {card.noResponse && <NoResponseAsk card={card} back={back} />}
      <Moves card={card} from={from} back={back} work={work} />
    </li>
  );
};

/** ADR 1031: every job by its status, the moves each card may make, and its case file one press away. */
export const BoardPage: FC<{ columns: BoardColumn[]; filters: BoardFilters; work: readonly string[]; now: Date; flash: FlashMessage | null }> = ({ columns, filters, work, now, flash }) => {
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
        <Checkbox name="ended" value="1" checked={filters.ended}>
          {t('board.filter.ended')}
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
            <section class="flex w-72 shrink-0 flex-col gap-2" aria-label={columnLabel(col.column)}>
              <h2 class="flex items-center justify-between gap-2 text-entity text-ink">
                {isAppliedColumn(col.column) && col.column !== 'APPLIED' ? <Badge tone="info">{columnLabel(col.column)}</Badge> : <StatusBadge status={columnStatus(col.column)} />}
                <div class="flex items-center gap-2">
                  {col.cards.length > 0 && (col.column === 'NEW' || col.column === 'ALERTED' || col.column === 'SAVED') && (
                    <button
                      type="button"
                      class="text-meta text-accent hover:underline cursor-pointer"
                      data-column-status={col.column}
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
                    <Card card={card} from={col.column} back={back} work={work} now={now} />
                  ))}
                </ul>
              )}
              {col.total > col.cards.length && (
                <a href={`/jobs?status=${columnStatus(col.column)}`} class="text-note text-accent hover:underline">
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
