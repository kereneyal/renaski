/** @jsxImportSource hono/jsx */
import type { Child, FC } from 'hono/jsx';
import { catalogFamilies, catalogTitle, catalogTitles, nameIn, seniorityName, type CatalogTitle } from '../../job-titles/catalog';
import {
  extraVariations,
  ownTitles,
  pickedTitles,
  titleMatchingOf,
  variationStates,
  TITLE_MATCHING_MODES,
  type TitleMatching,
  type TitleSettings,
} from '../../job-titles/gate';
import { currentLocale } from '../../i18n/locale';
import type { MessageKey } from '../../i18n/catalog';
import { t } from '../../i18n/t';
import { PREVIEW_TITLE_MAX, type PreviewRow, type TitlePreview } from '../../job-titles/preview';
import { tRich } from '../rich';
import { Badge, Button, Disclosure, Field, Hint, Input, Notice, Radio, TagListInput } from '../ui';

/*
 * The search editor's job titles (Settings → Job search → Edit search
 * profile): the matching mode, the catalog browsed by field, the titles
 * picked as chips, the person's own titles, and the variations of each
 * picked title. Everything posts as plain form fields, read back by
 * job-titles/form.ts, so it works with no script; public/title-picker.mjs
 * adds the search, the live chips, "Clear all" and the suggestions under the
 * own-title input. Catalog names are data: `translate="no"`.
 */

const MODE_LABEL = {
  strict: 'titles.mode.strict',
  flexible: 'titles.mode.flexible',
  all: 'titles.mode.all',
} as const satisfies Record<TitleMatching, MessageKey>;

const MODE_HINT = {
  strict: 'titles.mode.strictHint',
  flexible: 'titles.mode.flexibleHint',
  all: 'titles.mode.allHint',
} as const satisfies Record<TitleMatching, MessageKey>;

/** The words a search over the catalog reads for one title: its names, its variations, its field. */
export function titleSearchText(title: CatalogTitle, familyName: string): string {
  return [title.names.en, title.names.he ?? '', ...title.variations.map((v) => v.text), familyName].join(' | ');
}

function checkboxId(id: string): string {
  return `title-${id}`;
}

export const TitleFields: FC<{ profile: TitleSettings; compact?: boolean }> = ({ profile, compact = false }) => {
  const locale = currentLocale();
  const mode = titleMatchingOf(profile.titleMatching);
  const picked = pickedTitles(profile);
  const pickedIds = new Set(picked.map((p) => p.id));
  const own = ownTitles(profile);
  const strictWithoutTitle = mode === 'strict' && picked.length === 0 && own.length === 0 && profile.stackRequired.length > 0;
  const families = catalogFamilies();
  const titles = catalogTitles();
  const matchingBlock = (
    <div>
      <div class="text-label text-ink">{t('titles.matching')}</div>
      <div class="mt-1.5 grid gap-2 sm:grid-cols-3">
        {TITLE_MATCHING_MODES.map((m) => (
          <Radio
            name="titleMatching"
            value={m}
            checked={mode === m}
            title={
              <span class="inline-flex flex-wrap items-center gap-1.5">
                {t(MODE_LABEL[m])}
                {m === 'strict' && <Badge tone="info">{t('titles.recommended')}</Badge>}
              </span>
            }
          >
            {t(MODE_HINT[m])}
          </Radio>
        ))}
      </div>
      <Hint class="mt-1.5">{t('titles.exceptions')}</Hint>
      {strictWithoutTitle && (
        <Notice tone="warn" role="status" class="mt-2">
          {t('titles.strictNeedsTitle')}
        </Notice>
      )}
    </div>
  );
  return (
    <div class="space-y-4" data-title-picker>
      {!compact && matchingBlock}

      <div>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span class="text-label text-ink" id="title-picked-label">
            {t(compact ? 'qs.profile.roles' : 'settings.roleTypes')}
          </span>
          <span class="text-meta text-ink-muted" data-title-count aria-live="polite">
            {t('titles.selected', { n: picked.length })}
          </span>
          <button
            type="button"
            data-title-clear
            hidden
            class="text-meta font-medium text-link hover:text-link-hover"
          >
            {t('titles.clearAll')}
          </button>
        </div>
        <Hint class="mt-0.5">{t('titles.targetRolesHint')}</Hint>
        <ul class="mt-1.5 flex flex-wrap gap-1.5" data-title-chips aria-labelledby="title-picked-label">
          {picked.map((p) => (
            <li class="inline-flex items-center gap-1 rounded-md bg-surface-selected px-2 py-0.5 text-note text-ink ring-1 ring-inset ring-accent/30">
              <span translate="no" dir="auto">{nameIn(p.names, locale)}</span>
              <label
                for={checkboxId(p.id)}
                class="grid h-4 w-4 cursor-pointer place-items-center rounded text-ink-faint hover:bg-line hover:text-ink"
                title={t('titles.remove', { title: nameIn(p.names, locale) })}
              >
                <span aria-hidden="true">×</span>
                <span class="sr-only">{t('titles.remove', { title: nameIn(p.names, locale) })}</span>
              </label>
            </li>
          ))}
        </ul>
        <Disclosure summary={t(compact ? 'qs.profile.roleSearch' : 'titles.browse')} variant="button" open={picked.length === 0 && own.length === 0} class="mt-2 block">
          <div class="mt-2 rounded-md border border-line p-3">
            <input
              type="search"
              data-title-search
              hidden
              aria-label={t('titles.search')}
              placeholder={t('titles.search')}
              class="w-full rounded-md border border-control bg-surface-raised px-3 py-[7px] text-sm text-ink placeholder:text-ink-faint focus:border-accent-strong focus:outline-none focus:ring-2 focus:ring-accent/25"
            />
            <p data-title-empty hidden class="mt-2 text-note text-ink-muted">
              {t('titles.noMatch')}
            </p>
            <div class="mt-2 grid gap-x-4 gap-y-1 md:grid-cols-2">
              {families.map((f) => {
                const members = titles.filter((x) => x.family === f.id);
                const chosen = members.filter((x) => pickedIds.has(x.id)).length;
                const familyName = nameIn(f.names, locale);
                return (
                  <details data-title-family class="group/family rounded-md">
                    <summary class="flex cursor-pointer list-none items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm text-ink hover:bg-surface-overlay [&::-webkit-details-marker]:hidden">
                      <span translate="no">{familyName}</span>
                      <span class="text-meta tabular-nums text-ink-faint" data-family-count>
                        {chosen > 0 ? t('titles.familyPicked', { n: chosen, total: members.length }) : members.length}
                      </span>
                    </summary>
                    <ul class="mb-1 ms-2 space-y-0.5 border-s border-line ps-2">
                      {members.map((x) => {
                        const also = x.variations.filter((v) => !v.ambiguous && v.text !== x.names.he).map((v) => v.text);
                        return (
                          <li data-title-row data-search={titleSearchText(x, familyName)} data-title-id={x.id} data-label={nameIn(x.names, locale)}>
                            <label class="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 hover:bg-surface-overlay has-[:checked]:bg-surface-selected">
                              <input
                                type="checkbox"
                                name="titleIds"
                                value={x.id}
                                id={checkboxId(x.id)}
                                checked={pickedIds.has(x.id)}
                                class="mt-0.5 h-3.5 w-3.5 accent-accent"
                              />
                              <span class="min-w-0">
                                <span class="text-sm text-ink" translate="no" dir="auto">
                                  {nameIn(x.names, locale)}
                                </span>
                                {x.seniority && (
                                  <span class="ms-1.5 text-meta text-ink-faint" translate="no">
                                    · {seniorityName(x.seniority, locale)}
                                  </span>
                                )}
                                {also.length > 0 && (
                                  <span data-ui="hint" class="block text-meta text-ink-faint">
                                    {t('titles.also')}{' '}
                                    <span translate="no" dir="auto">{also.join(', ')}</span>
                                  </span>
                                )}
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                );
              })}
            </div>
          </div>
        </Disclosure>
      </div>

      <TagListInput
        label={t(compact ? 'qs.profile.addCustomRole' : 'titles.own')}
        hint={t('titles.ownHint')}
        name="roleTypes"
        values={own}
        placeholder={t('settings.backendFullStack')}
        picker="titles"
      />

      {compact && (
        <Disclosure summary={t('titles.matching')} variant="quiet">
          <div class="mt-2">{matchingBlock}</div>
        </Disclosure>
      )}

      {picked.length > 0 && (
        <Disclosure summary={t('titles.variations')} variant="quiet">
          <div class="mt-2 space-y-3">
            <Hint>{t('titles.variationsHint')}</Hint>
            {picked.map((p) => {
              const states = variationStates(p, profile);
              const extras = extraVariations(p.id, profile);
              return (
                <fieldset class="rounded-md border border-line p-3">
                  <legend class="px-1 text-label text-ink" translate="no">
                    {nameIn(p.names, locale)}
                  </legend>
                  {states.length > 0 && (
                    <div class="flex flex-wrap gap-1.5">
                      {states.map((v) => (
                        <label class="inline-flex min-h-[28px] cursor-pointer items-center gap-2 rounded-md border border-line bg-surface-raised px-2.5 py-1 text-sm text-ink-muted hover:border-line-strong has-[:checked]:border-accent/40 has-[:checked]:bg-surface-selected has-[:checked]:text-ink">
                          <input type="hidden" name="titleVariationShown" value={v.key} />
                          <input type="checkbox" name="titleVariation" value={v.key} checked={v.active} class="h-3.5 w-3.5 accent-accent" />
                          <span translate="no" dir="auto">{v.text}</span>
                          {v.ambiguous && <Badge tone="warn">{t('titles.variationAmbiguous')}</Badge>}
                          {v.isNew && <Badge tone="info">{t('titles.variationNew')}</Badge>}
                        </label>
                      ))}
                    </div>
                  )}
                  <label class="mt-2 block">
                    <span class="block text-meta text-ink-muted">{t('titles.variationAdd')}</span>
                    <input
                      type="text"
                      name={`titleExtra.${p.id}`}
                      value={extras.join(', ')}
                      class="mt-1 w-full rounded-md border border-control bg-surface-raised px-3 py-[7px] text-sm text-ink focus:border-accent-strong focus:outline-none focus:ring-2 focus:ring-accent/25"
                    />
                  </label>
                </fieldset>
              );
            })}
            <Hint>{t('titles.variationsAfterSave')}</Hint>
          </div>
        </Disclosure>
      )}
    </div>
  );
};

/** The sentence that says why one search accepted or rejected the title. */
function previewReason(row: PreviewRow, locale: string): Child {
  const titleName = (id: string): string => {
    const x = catalogTitle(id);
    return x ? nameIn(x.names, locale) : id;
  };
  const data = (words: string): Child => <span translate="no" dir="auto" class="font-medium">{words}</span>;
  if (row.accepted) {
    const hit = row.gate.hit;
    if (hit === null) return t('titles.preview.blank');
    if (hit.kind === 'open') return t('titles.preview.open');
    if (hit.kind === 'own') return tRich('titles.preview.byOwn', { term: hit.term }, { b: () => data(hit.term) });
    if (hit.kind === 'skill') return tRich('titles.preview.bySkill', { term: hit.term }, { b: () => data(hit.term) });
    return hit.variation
      ? tRich('titles.preview.byVariation', { title: titleName(hit.titleId), term: hit.term }, { b: (w) => data(String(w)) })
      : tRich('titles.preview.byTitle', { title: titleName(hit.titleId) }, { b: (w) => data(String(w)) });
  }
  if (row.reason === 'excluded' && row.excluded) return tRich('titles.preview.excluded', { term: row.excluded }, { b: () => data(row.excluded!) });
  if (row.reason === 'dealBreaker' && row.dealBreaker) return tRich('titles.preview.dealBreaker', { term: row.dealBreaker }, { b: () => data(row.dealBreaker!) });
  const down = row.gate.turnedDown[0];
  if (down) {
    return down.reason === 'seniority'
      ? tRich('titles.preview.downSeniority', { title: titleName(down.titleId), word: down.by }, { b: (w) => data(String(w)) })
      : tRich('titles.preview.downSpecific', { title: titleName(down.titleId), other: titleName(down.by) }, { b: (w) => data(String(w)) });
  }
  if (row.skillIgnored) return tRich('titles.preview.skillIgnored', { term: row.skillIgnored }, { b: () => data(row.skillIgnored!) });
  return t('titles.preview.noTitle');
}

/** "Test a job title": a GET of this page, so nothing is written; the results come from the production filter. */
export const TitlePreviewCard: FC<{ profileId: number; preview: TitlePreview | null }> = ({ profileId, preview }) => {
  const locale = currentLocale();
  return (
    <div id="title-test" class="mt-6 border-t border-line pt-5">
      <h3 class="text-entity text-ink">{t('titles.preview.heading')}</h3>
      <Hint class="mt-0.5">{t('titles.preview.desc')}</Hint>
      <form method="get" action="/settings#title-test" class="mt-2 flex flex-wrap items-end gap-2">
        <input type="hidden" name="tab" value="profile" />
        <input type="hidden" name="profile" value={profileId} />
        <Field label={t('titles.preview.label')} class="min-w-[16rem] flex-1">
          <Input type="text" name="titleTest" value={preview?.title ?? ''} maxlength={PREVIEW_TITLE_MAX} placeholder={t('titles.preview.placeholder')} required />
        </Field>
        <Button variant="secondary">{t('titles.preview.run')}</Button>
      </form>
      {preview && (
        <div class="mt-3 space-y-2" role="status">
          {preview.kept !== null && (
            <Notice tone={preview.kept ? 'ok' : 'warn'}>{t(preview.kept ? 'titles.preview.kept' : 'titles.preview.notKept')}</Notice>
          )}
          <ul class="divide-y divide-line rounded-md border border-line">
            {preview.rows.map((row) => (
              <li class="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2 text-note">
                <Badge tone={row.accepted ? 'ok' : 'danger'}>{t(row.accepted ? 'titles.preview.accepted' : 'titles.preview.rejected')}</Badge>
                <span class="min-w-0 flex-1">
                  <span class="font-medium text-ink" translate="no">
                    {row.name}
                  </span>
                  <span class="ms-2 text-meta text-ink-faint">
                    {t(MODE_LABEL[row.gate.mode])}
                    {!row.active && ` · ${t('titles.preview.notRunning')}`}
                  </span>
                  <span class="block text-ink-muted">{previewReason(row, locale)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
