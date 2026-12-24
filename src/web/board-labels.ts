import type { MessageKey } from '../i18n/catalog';
import { t } from '../i18n/t';
import { statusLabel } from './format';
import { columnStatus, isAppliedColumn, type AppliedColumn, type BoardColumnKey } from './jobs-board';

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
