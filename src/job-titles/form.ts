import { parseTagList, toStringArray } from '../text-utils';
import { catalogTitle, knownTitleIds, TITLE_CATALOG_VERSION, variationKey } from './catalog';
import { extraVariations, isTitleMatching, titleMatchingOf, variationOnByDefault, type TitleMatching, type TitleSettings } from './gate';

/*
 * The search editor's title fields read back into what a search stores.
 * Pure. The editor posts:
 *   titleMatching           the mode (a radio)
 *   titleIds                one per catalog title ticked
 *   roleTypes               the person's own titles (the chip editor)
 *   titleVariationShown     one per variation drawn with a box
 *   titleVariation          one per variation box ticked
 *   titleExtra.<titleId>    the person's own variations of a title, comma or line separated
 */

export interface TitleFields {
  roleTypes: string[];
  titleMatching: TitleMatching;
  titleIds: string[];
  titleVariationsOff: string[];
  titleVariationsOn: string[];
  titleVariationsExtra: string[];
  titleCatalogVersion: number;
}

/** The posted title fields over the stored search. A form that sends no mode keeps the stored one. */
export function readTitleForm(form: Readonly<Record<string, unknown>>, stored: TitleSettings): TitleFields {
  const mode = String(toStringArray(form.titleMatching)[0] ?? '');
  const titleIds = knownTitleIds(toStringArray(form.titleIds));
  const picked = new Set(titleIds);
  const shown = new Set(toStringArray(form.titleVariationShown));
  const ticked = new Set(toStringArray(form.titleVariation));
  const ownOf = (key: string): string => key.slice(0, key.indexOf(':'));

  // A save stamps the catalog version the editor drew: every variation it
  // showed was the person's to tick, and one it did not show keeps its stored state.
  const off = new Set<string>();
  const on = new Set<string>();
  for (const key of stored.titleVariationsOff ?? []) if (picked.has(ownOf(key)) && !shown.has(key)) off.add(key);
  for (const key of stored.titleVariationsOn ?? []) if (picked.has(ownOf(key)) && !shown.has(key)) on.add(key);
  for (const id of titleIds) {
    const title = catalogTitle(id)!;
    for (const v of title.variations) {
      const key = variationKey(id, v.text);
      if (!shown.has(key)) {
        // Not drawn with a box (ticked in this edit, or newer than the editor):
        // a variation the stored search had not seen is held off, so the new
        // stamp does not turn it on by itself.
        const seen = v.since <= (stored.titleCatalogVersion ?? 0) || !(stored.titleIds ?? []).includes(id);
        if (!seen && variationOnByDefault(v, TITLE_CATALOG_VERSION) && !on.has(key)) off.add(key);
        continue;
      }
      const byDefault = variationOnByDefault(v, TITLE_CATALOG_VERSION);
      if (ticked.has(key) && !byDefault) on.add(key);
      if (!ticked.has(key) && byDefault) off.add(key);
    }
  }

  const extras: string[] = [];
  for (const id of titleIds) {
    const field = form[`titleExtra.${id}`];
    const words = field === undefined ? extraVariations(id, stored) : parseTagList(toStringArray(field).join('\n'));
    for (const w of new Set(words)) extras.push(`${id}:${w}`);
  }

  // The canonical names stand in the target roles too, first, so the
  // classifier, the blank-search guard and every page that lists the roles
  // read the catalog titles with no change of their own.
  const canonical = titleIds.map((id) => catalogTitle(id)!.title);
  const typed = parseTagList(toStringArray(form.roleTypes).join('\n'));
  const roleTypes = dedupe([...canonical, ...typed]);

  return {
    roleTypes,
    titleMatching: isTitleMatching(mode) ? mode : titleMatchingOf(stored.titleMatching),
    titleIds,
    titleVariationsOff: [...off].sort(),
    titleVariationsOn: [...on].sort(),
    titleVariationsExtra: extras,
    titleCatalogVersion: titleIds.length > 0 ? TITLE_CATALOG_VERSION : (stored.titleCatalogVersion ?? 0),
  };
}

/** Each title once, compared without case; the first spelling kept. */
function dedupe(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const k = item.trim().toLowerCase();
    if (k.length === 0 || seen.has(k)) continue;
    seen.add(k);
    out.push(item.trim());
  }
  return out;
}
