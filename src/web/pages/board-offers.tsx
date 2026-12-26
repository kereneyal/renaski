/** @jsxImportSource hono/jsx */
import type { FC } from 'hono/jsx';
import { placeName } from '../../i18n/places';
import { currentLocale } from '../../i18n/locale';
import { catalogFamilies, nameIn } from '../../job-titles/catalog';
import { t } from '../../i18n/t';
import { formatDateTime, formatList } from '../../i18n/format';
import type { BoardReason, BoardSuggestion } from '../../starter-packs/board-suggest';
import { Button, Hint } from '../ui';

/** One measured reason in words: "6 roles in Israel", "3 remote roles in Israel", "7 remote, open worldwide". */
export function boardReasonText(r: BoardReason): string {
  const fields = r.families ? familyNames(r.families) : null;
  if (r.kind === 'remote_worldwide') {
    return fields ? t('boards.reason.remoteWorldwideIn', { n: r.roles, fields }) : t('boards.reason.remoteWorldwide', { n: r.roles });
  }
  // The name alone: a flag glued after a preposition ("ב🇮🇱") reads badly in Hebrew.
  const place = placeName(r.country);
  if (r.kind === 'roles_in') {
    return fields ? t('boards.reason.rolesInFields', { n: r.roles, place, fields }) : t('boards.reason.rolesIn', { n: r.roles, place });
  }
  return fields ? t('boards.reason.remoteInFields', { n: r.remote, place, fields }) : t('boards.reason.remoteIn', { n: r.remote, place });
}

/** The job-title families a reason counted, named in the reader's language. */
function familyNames(ids: readonly string[]): string {
  const locale = currentLocale();
  const names = ids.map((id) => catalogFamilies().find((f) => f.id === id)).filter((f) => f !== undefined).map((f) => nameIn(f.names, locale));
  return formatList(names);
}

/** The value the import route reads back and holds to the catalog: `segment|name|atsType|atsToken`. */
export function boardPick(s: BoardSuggestion): string {
  return [s.board.segment, s.board.name, s.board.atsType, s.board.atsToken].join('|');
}

/**
 * Companies hiring where the searches look, one board at a time (Smart
 * Source Discovery, phase 2). Every line says what was measured and when;
 * the import route adds the ticked ones switched off, as a pack does.
 */
export const BoardOffers: FC<{ boards: BoardSuggestion[] }> = ({ boards }) => {
  if (boards.length === 0) return null;
  const checkedAt = boards.find((b) => b.board.checkedAt)?.board.checkedAt;
  const date = checkedAt ? formatDateTime(new Date(`${checkedAt}T12:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' }) : '';
  return (
    <div>
      <div class="text-label text-ink">{t('boards.title')}</div>
      <Hint class="mt-0.5">{t('boards.hint', { date })}</Hint>
      <form method="post" action="/companies/starter-pack/import" class="mt-2">
        <ul class="mb-3 divide-y divide-line">
          {boards.map((s) => (
            <li class="py-2">
              <label class="flex items-start gap-2">
                <input type="checkbox" name="pick" value={boardPick(s)} checked class="mt-1" />
                <span class="min-w-0">
                  <span class="text-label text-ink" translate="no">
                    {s.board.name}
                  </span>
                  <span class="block text-meta text-ink-faint">
                    {formatList(s.reasons.map(boardReasonText))}
                    {s.countries > 1 && <> · {t('boards.countries', { n: s.countries })}</>}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <Button size="sm" variant="secondary">
          {t('boards.add')}
        </Button>
      </form>
    </div>
  );
};
