/** @jsxImportSource hono/jsx */
import type { Child, FC } from 'hono/jsx';
import { AtsType } from '../../generated/prisma/client';
import { Layout } from '../layout';
import {
  ActionForm,
  Badge,
  Button,
  Card,
  Code,
  Empty,
  Field,
  Flash,
  Hint,
  Input,
  More,
  Notice,
  PageHeader,
  Select,
  Tag, latinLang } from '../ui';
import { sourceFamily, wordedSource } from '../source-groups';
import { sourceLabel } from '../source-names';
import type { FlashMessage } from '../flash';
import { StarterPackPicker, type PackSegmentChoice } from './starter-pack';
import type { SourceSuggestion } from '../../starter-packs/suggest';
import { AddCompaniesCard } from './watchlist';
import type { PackOffer } from '../pack-offers';
import type { BoardSuggestion } from '../../starter-packs/board-suggest';
import { BoardOffers } from './board-offers';
import type { WatchlistRun } from '../watchlist-runs';
import { formatNumber } from '../../i18n/format';
import type { MessageKey } from '../../i18n/catalog';
import { t } from '../../i18n/t';
import { tRich } from '../rich';
import { AddFolderCard, FOLDER_CHECK, type FolderHost } from './folder-source';

const PROBEABLE_ATS: AtsType[] = [
  AtsType.GREENHOUSE,
  AtsType.LEVER,
  AtsType.ASHBY,
  AtsType.WORKABLE,
  AtsType.SMARTRECRUITERS,
  AtsType.RECRUITEE,
  AtsType.BREEZY,
  AtsType.BAMBOOHR,
  AtsType.PINPOINT,
  AtsType.RIPPLING,
  AtsType.PERSONIO,
  AtsType.TEAMTAILOR,
  AtsType.DOU,
  AtsType.DJINNI,
  AtsType.JOBTECH,
  AtsType.ADZUNA,
  AtsType.FRANCETRAVAIL,
  AtsType.FEED,
  AtsType.CAREER_PAGE,
];

/** Every cross-company feed, read off the enum so the list cannot fall behind it (MANUAL is not a source), in the Sources grid's order. */
const AGGREGATOR_LABELS = Object.values(AtsType)
  .filter((ats) => ats !== AtsType.MANUAL && sourceFamily(ats) === 'aggregator')
  .map(sourceLabel)
  .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

/** Sources that need the user's own vendor account (ADR 0034) — hidden until it exists. */
const KEYED_ATS: string[] = [AtsType.ADZUNA, AtsType.FRANCETRAVAIL];

/** Add one company's ATS choices: a vendor by its name, a kind that is no vendor in the reader's words — never the stored code (#606). */
export function atsChoices(keyedUnlocked: readonly string[]): { value: AtsType; label: string; worded: boolean }[] {
  return PROBEABLE_ATS.filter((ats) => !KEYED_ATS.includes(ats) || keyedUnlocked.includes(ats)).map((ats) => ({
    value: ats,
    label: sourceLabel(ats),
    worded: wordedSource(ats),
  }));
}

/**
 * "Enable sources for your countries" (plan §4.3): DOU and Djinni rows for a
 * search that names Ukraine, the Arbeitnow rows for Germany or the UK, built
 * from each search's stack. Added off, like a pack; the row's own toggle
 * switches it on. Nothing to show when no running search names such a place.
 */
const SuggestedSources: FC<{ suggestions: SourceSuggestion[]; packs: PackOffer[]; boards: BoardSuggestion[] }> = ({ suggestions, packs, boards }) => {
  if (suggestions.length === 0 && packs.length === 0 && boards.length === 0) return null;
  const waiting = suggestions.filter((s) => s.state !== 'on').length;
  return (
    <Card>
      {suggestions.length > 0 && (
        <>
          <Hint class="mb-3">
            {t('companies.feedsThatFitWhereYour')}
          </Hint>
          {waiting > 1 && (
            <ActionForm action="/companies/suggested/all" class="mb-3" once>
              <Button size="sm">{t('companies.enableAllN', { n: waiting })}</Button>
            </ActionForm>
          )}
          <ul class="divide-y divide-line">
            {suggestions.map((s) => (
              <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <div class="min-w-0">
                  <div class="text-label text-ink" translate="no">
                    {s.name}
                  </div>
                  <div class="truncate text-meta text-ink-faint">
                    {s.reason} ·{' '}
                    <span translate="no">
                      <Code>{s.atsToken}</Code>
                    </span>
                  </div>
                </div>
                {s.state === 'missing' && (
                  <form method="post" action="/companies/suggested">
                    <input type="hidden" name="atsType" value={s.atsType} />
                    <input type="hidden" name="atsToken" value={s.atsToken} />
                    <Button size="sm" variant="secondary">{t('companies.addOff')}</Button>
                  </form>
                )}
                {s.state === 'off' && s.companyId !== null && (
                  <form method="post" action={`/companies/${s.companyId}/toggle-active`}>
                    <Button size="sm">{t('ui.enable')}</Button>
                  </form>
                )}
                {s.state === 'on' && <Badge tone="ok">{t('companies.on')}</Badge>}
              </li>
            ))}
          </ul>
        </>
      )}
      {packs.length > 0 && (
        <div class={suggestions.length > 0 ? 'mt-4 border-t border-line pt-4' : ''}>
          <div class="text-label text-ink">{t('companies.companyPacksForYourSearches')}</div>
          <Hint class="mt-0.5">
            {t('companies.boardsPickedAndCheckedBy')}
          </Hint>
          <form method="post" action="/companies/starter-pack" class="mt-2">
            {packs.map((p) => (
              <input type="hidden" name="segment" value={p.id} />
            ))}
            <ul class="mb-3 space-y-1 text-sm">
              {packs.map((p) => (
                <li>
                  {/* The pack's name is the catalog's own (starter-packs/catalog.json), in English. */}
                  <span class="font-medium text-ink" lang="en">
                    {p.label}
                  </span>{' '}
                  <span class="text-ink-faint">· {t('packs.notHereYet', { missing: p.count - p.tracked, total: p.count })}</span>
                </li>
              ))}
            </ul>
            <Button size="sm" variant="secondary">
              {t('companies.previewPacks', { n: packs.length })}
            </Button>
          </form>
        </div>
      )}
      {boards.length > 0 && (
        <div class={suggestions.length > 0 || packs.length > 0 ? 'mt-4 border-t border-line pt-4' : ''}>
          <BoardOffers boards={boards} />
        </div>
      )}
    </Card>
  );
};

export interface CompanyAddProps {
  /** A resolve run in flight, so the paste card links to it instead of offering a second one. */
  watchlistRun: WatchlistRun | null;
  packs: PackSegmentChoice[];
  /** Token-driven sources the running searches' countries call for (plan §4.3). */
  suggestions: SourceSuggestion[];
  /** Keyed sources whose credential is in place — the only ones the form offers (ADR 0034). */
  keyedUnlocked: string[];
  /** TASKS S26: the starter packs that fit the running searches, as the wizard offers them. */
  fitPacks: PackOffer[];
  /** Single catalog boards hiring where the searches look (Smart Source Discovery, phase 2). */
  fitBoards: BoardSuggestion[];
  flash?: FlashMessage | null;
  folderHost: FolderHost;
}

/** One way to add, as a numbered step of the one flow; the first stands open. */
const Way: FC<{ id: string; n: number; title: string; hint: string; open: boolean; badge?: string; count?: number; children: Child }> = ({
  id,
  n,
  title,
  hint,
  open,
  badge,
  count,
  children,
}) => (
  <details id={id} open={open} class="group scroll-mt-4 rounded-lg border border-line bg-surface-raised shadow-card">
    <summary class="flex cursor-pointer select-none list-none items-start gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
      <span aria-hidden="true" class="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-selected text-label tabular-nums text-accent-strong">
        {n}
      </span>
      <span class="min-w-0 flex-1">
        <span class="flex flex-wrap items-center gap-2 text-entity text-ink">
          {title}
          {badge && <Badge tone="ok">{badge}</Badge>}
          {count !== undefined && count > 0 && <Badge tone="info">{count}</Badge>}
        </span>
        <span data-ui="hint" class="mt-0.5 block text-note text-ink-muted">
          {hint}
        </span>
      </span>
    </summary>
    <div class="border-t border-line p-4 sm:p-5">{children}</div>
  </details>
);

/**
 * "Add companies or sources" (ADR 1055): the five ways in, as one flow
 * behind the page's one main button. The way most people want — paste a
 * company's careers page and see what it resolves to before anything is
 * saved — comes first and stands open; tokens and vendor names stay under
 * the advanced way.
 */
export const CompanyAddPage: FC<CompanyAddProps> = ({ watchlistRun, packs, suggestions, keyedUnlocked, fitPacks, fitBoards, flash, folderHost }) => {
  // What a refused "Add one source" held, put back (#534).
  const draft = flash?.draft?.form === '/companies/new' ? flash.draft.values : null;
  // A folder path Check turned away comes back in its form, open, with the reason beside it (#546).
  const refusedFolder =
    flash?.field?.form === FOLDER_CHECK && flash.field.name === 'path' ? { path: flash.field.value ?? '', reason: flash.text } : undefined;
  const waiting = suggestions.filter((x) => x.state !== 'on').length + fitPacks.length + (fitBoards.length > 0 ? 1 : 0);
  const elsewhere = draft !== null || refusedFolder !== undefined;
  return (
    <Layout title={t('monitor.addTitle')} active="companies">
      <PageHeader title={t('monitor.addTitle')} back={{ href: '/companies', label: t('monitor.title') }}>
        {t('monitor.addIntro')}
      </PageHeader>
      <Flash flash={flash} />
      <div class="flex flex-col gap-3">
        <Way id="paste" n={1} title={t('monitor.way.paste')} hint={t('monitor.way.pasteHint')} badge={t('monitor.recommended')} open={!elsewhere}>
          <AddCompaniesCard running={watchlistRun} />
        </Way>
        <Way id="advanced" n={2} title={t('monitor.way.advanced')} hint={t('monitor.way.advancedHint')} open={draft !== null}>
          <Hint>{t('companies.thePublicAtsEndpointIs')}</Hint>
          <More summary={t('companies.tokensThatAreNotA')} class="mb-4 mt-1">
            {tRich('companies.tokensHelp', {}, { code: (words) => <Code>{words}</Code> })}
          </More>
          <form method="post" action="/companies/new" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_auto_1fr_1.2fr_auto]">
            <Field label={t('companies.name')}>
              <Input type="text" name="name" required placeholder="Honeycomb.io" translate="no" value={draft?.name} />
            </Field>
            <Field label={t('companies.ats')}>
              <Select name="atsType">
                {atsChoices(keyedUnlocked).map((ats) => (
                  <option value={ats.value} translate={ats.worded ? undefined : 'no'} selected={draft?.atsType === ats.value}>
                    {ats.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('companies.atsTokenSlug')}>
              <Input type="text" name="atsToken" required placeholder="honeycombio" mono translate="no" dir="ltr" value={draft?.atsToken} />
            </Field>
            <Field label={t('companies.careerUrlOptional')}>
              <Input type="url" name="careerUrl" placeholder="https://acme.com/careers" translate="no" dir="ltr" value={draft?.careerUrl} />
            </Field>
            <div class="flex items-end">
              <Button class="w-full">{t('companies.add')}</Button>
            </div>
          </form>
        </Way>
        <Way id="packs" n={3} title={t('companies.addAStarterPack')} hint={t('monitor.way.packsHint')} open={false}>
          <StarterPackPicker segments={packs} />
        </Way>
        <Way id="folder" n={4} title={t('companies.aFolderOnThisComputer')} hint={t('monitor.way.folderHint')} open={refusedFolder !== undefined}>
          <AddFolderCard host={folderHost} refused={refusedFolder} />
        </Way>
        <Way id="suggested" n={5} title={t('companies.sourcesForYourSearches')} hint={t('monitor.way.suggestedHint')} count={waiting} open={false}>
          {suggestions.length > 0 || fitPacks.length > 0 || fitBoards.length > 0 ? (
            <SuggestedSources suggestions={suggestions} packs={fitPacks} boards={fitBoards} />
          ) : (
            <Empty bare title={t('monitor.way.suggestedNoneTitle')}>
              {t('monitor.way.suggestedNone')}
            </Empty>
          )}
        </Way>
      </div>

    <details class="mt-4 rounded-lg border border-line bg-surface-raised shadow-sm">
      <summary class="cursor-pointer select-none px-5 py-3 text-sm font-medium text-ink transition-colors duration-150 hover:bg-surface-overlay/50">
        {t('companies.howCoverageWorks')}
      </summary>
      {/* Two columns keep a readable measure while filling the panel. */}
      <div class="grid gap-x-8 gap-y-2 border-t border-line px-5 py-4 text-sm leading-6 text-ink-muted sm:grid-cols-2">
        <p>
          {tRich('companies.coverage.vendors', {}, {
            strong: (words) => <strong class="font-medium text-ink">{words}</strong>,
            code: (words) => <Code>{words}</Code>,
            link: (words) => (
              <a
                href="https://github.com/kereneyal/renaski/blob/main/docs/source-policy.md"
                class="font-medium text-link hover:text-link-hover"
              >
                {words}
              </a>
            ),
          })}
        </p>
        <p>
          {tRich('companies.coverage.aggregators', { n: AGGREGATOR_LABELS.length, list: AGGREGATOR_LABELS.join(', ') }, {
            link: (words) => (
              <a href="/settings?tab=sources" class="font-medium text-link hover:text-link-hover">
                {words}
              </a>
            ),
          })}
        </p>
      </div>
    </details>
    </Layout>
  );
};

/** What deleting a source takes with it (ADR 1055): every count the cascade reaches, named before the press. */
export interface SourceDeleteImpact {
  jobs: number;
  applications: number;
  comparisons: number;
  letters: number;
  documents: number;
  interviews: number;
  offers: number;
  packs: number;
}

const IMPACT_ROWS: { key: keyof SourceDeleteImpact; label: MessageKey }[] = [
  { key: 'jobs', label: 'monitor.impact.jobs' },
  { key: 'applications', label: 'monitor.impact.applications' },
  { key: 'comparisons', label: 'monitor.impact.comparisons' },
  { key: 'letters', label: 'monitor.impact.letters' },
  { key: 'documents', label: 'monitor.impact.documents' },
  { key: 'interviews', label: 'monitor.impact.interviews' },
  { key: 'offers', label: 'monitor.impact.offers' },
  { key: 'packs', label: 'monitor.impact.packs' },
];

/**
 * The impact screen a delete goes through: never a bulk action, never one
 * press. Everything the cascade would take is counted, and the work the
 * person did (applications, documents, interviews, offers) is named first in
 * the warning. Turning the source off is offered beside it — it keeps all of it.
 */
export const CompanyDeletePage: FC<{ id: number; name: string; atsType: string; active: boolean; impact: SourceDeleteImpact; back: string }> = ({
  id,
  name,
  atsType,
  active,
  impact,
  back,
}) => {
  const work = IMPACT_ROWS.reduce((sum, r) => (r.key === 'jobs' ? sum : sum + impact[r.key]), 0);
  return (
    <Layout title={t('monitor.deleteTitle', { name })} titleIsData active="companies">
      <PageHeader title={t('monitor.deleteTitle', { name })} titleIsData back={{ href: back, label: t('monitor.title') }}>
        {t('monitor.deleteIntro')}
      </PageHeader>
      <Card class="mb-4 max-w-2xl">
        <div class="mb-3 flex flex-wrap items-center gap-2">
          <span class="text-entity text-ink" translate="no" lang={latinLang(name)}>
            {name}
          </span>
          <span translate={wordedSource(atsType) ? undefined : 'no'}>
            <Tag>{sourceLabel(atsType)}</Tag>
          </span>
        </div>
        <table class="w-full text-sm">
          <caption class="sr-only">{t('monitor.impact.caption')}</caption>
          <tbody class="divide-y divide-line">
            {IMPACT_ROWS.map((r) => (
              <tr>
                <th scope="row" class="py-2 text-start font-normal text-ink-muted">
                  {t(r.label)}
                </th>
                <td class={`py-2 text-end tabular-nums ${impact[r.key] > 0 ? 'font-medium text-ink' : 'text-ink-faint'}`} dir="ltr">
                  {formatNumber(impact[r.key])}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Notice tone={work > 0 ? 'danger' : 'warn'} class="mt-4">
          {work > 0 ? t('monitor.impact.workLost', { n: work }) : t('monitor.impact.noWork')}
        </Notice>
        <div class="mt-5 flex flex-wrap items-center gap-2">
          <form method="post" action={`/companies/${id}/delete`}>
            <input type="hidden" name="back" value={back} />
            <Button variant="danger">{t('monitor.deleteConfirm', { name })}</Button>
          </form>
          {active && (
            <form method="post" action={`/companies/${id}/toggle-active`}>
              <input type="hidden" name="back" value={back} />
              <input type="hidden" name="active" value="0" />
              <Button variant="secondary">{t('monitor.turnOffInstead')}</Button>
            </form>
          )}
          <Button href={back} variant="ghost">
            {t('ui.cancel')}
          </Button>
        </div>
      </Card>
    </Layout>
  );
};
