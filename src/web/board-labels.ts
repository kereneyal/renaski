import type { MessageKey } from '../i18n/catalog';
import { t } from '../i18n/t';
import { statusLabel } from './format';
import { columnStatus, isAppliedColumn, type AppliedColumn, type BoardColumnKey, type BoardLaneKey, type EndedOutcome } from './jobs-board';

/** The applied columns' names; the ends read as /applications names them. */
const APPLIED_LABEL: Record<Exclude<AppliedColumn, 'APPLIED'>, MessageKey> = {
  FINAL: 'board.column.final',
  OFFER: 'board.column.offer',
  NO_RESPONSE: 'board.column.noResponse',
  REJECTED: 'board.column.rejected',
  WITHDRAWN: 'board.column.withdrawn',
};

/** A board column in the reader's language. */
export function columnLabel(column: BoardColumnKey): string {
  if (column === 'APPLIED' || !isAppliedColumn(column)) return statusLabel(columnStatus(column));
  return t(APPLIED_LABEL[column]);
}

/** A board lane in the reader's language: a column's name, or Ended. */
export function laneLabel(lane: BoardLaneKey): string {
  return lane === 'ENDED' ? t('board.column.ended') : columnLabel(lane);
}

const OUTCOME_LABEL: Record<Exclude<EndedOutcome, 'NO_RESPONSE' | 'REJECTED' | 'WITHDRAWN'>, MessageKey> = {
  OFFER_ACCEPTED: 'board.outcome.offerAccepted',
  OFFER_DECLINED: 'board.outcome.offerDeclined',
  OFFER_EXPIRED: 'board.outcome.offerExpired',
};

/** What ended a process, as its card's badge in Ended says it: the closing column's own name, or the offer's decision. */
export function outcomeLabel(outcome: EndedOutcome): string {
  if (outcome === 'NO_RESPONSE' || outcome === 'REJECTED' || outcome === 'WITHDRAWN') return columnLabel(outcome);
  return t(OUTCOME_LABEL[outcome]);
}
