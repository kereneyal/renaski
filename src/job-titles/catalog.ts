import catalogJson from './catalog.json';

/*
 * The built-in job title catalog: data, read by the title gate
 * (`gate.ts`) and drawn by the search editor. Pure. Original curated data,
 * kept apart from the matching so it can grow on its own.
 *
 * Versioning: `version` is the catalog's; a title or a variation added later
 * carries `since`. A saved search remembers the version it was saved
 * against (`Profile.titleCatalogVersion`), and a variation newer than that is
 * not active until the person ticks it: an update never silently broadens a
 * search that was already saved.
 */

export type Seniority =
  | 'intern'
  | 'junior'
  | 'associate'
  | 'mid'
  | 'senior'
  | 'staff'
  | 'principal'
  | 'lead'
  | 'manager'
  | 'group-manager'
  | 'director'
  | 'head'
  | 'vp'
  | 'c-level';

/** A name in the languages the catalog carries; a missing one falls back to English. */
export interface Names {
  en: string;
  he?: string;
}

export interface TitleVariation {
  text: string;
  /** The language the variation is written in. */
  lang: 'en' | 'he';
  /** An abbreviation that names more than one job (PM, CPO): off until the person turns it on. */
  ambiguous: boolean;
  /** The catalog version that added it. */
  since: number;
}

export interface CatalogTitle {
  /** Stable: stored in `Profile.titleIds`, never renamed. */
  id: string;
  family: string;
  /** null = the catalog states no level for this title (an architect, a counsel). */
  seniority: Seniority | null;
  /** The canonical title, in English: what the search stores among its target roles. */
  title: string;
  names: Names;
  variations: TitleVariation[];
  since: number;
}

export interface CatalogFamily {
  id: string;
  names: Names;
}

interface RawAlias {
  text: string;
  ambiguous?: boolean;
  since?: number;
}

interface RawTitle {
  id: string;
  family: string;
  seniority: string | null;
  en: string;
  he?: string;
  aliases: (string | RawAlias)[];
  since?: number;
}

const HEBREW = /[\u0590-\u05FF]/u;

const raw = catalogJson as unknown as {
  version: number;
  families: { id: string; en: string; he?: string }[];
  seniorities: { id: string; en: string; he?: string }[];
  titles: RawTitle[];
};

/** The catalog's version: a saved search stamped with it has seen every variation in it. */
export const TITLE_CATALOG_VERSION: number = raw.version;

const FAMILIES: readonly CatalogFamily[] = raw.families.map((f) => ({ id: f.id, names: { en: f.en, ...(f.he ? { he: f.he } : {}) } }));

const SENIORITY_NAMES: ReadonlyMap<string, Names> = new Map(
  raw.seniorities.map((s) => [s.id, { en: s.en, ...(s.he ? { he: s.he } : {}) }]),
);

const TITLES: readonly CatalogTitle[] = raw.titles.map((t) => ({
  id: t.id,
  family: t.family,
  seniority: (t.seniority as Seniority | null) ?? null,
  title: t.en,
  names: { en: t.en, ...(t.he ? { he: t.he } : {}) },
  since: t.since ?? 1,
  variations: [
    // The Hebrew name is a variation too: a posting in Hebrew names the job so.
    ...(t.he ? [{ text: t.he }] : []),
    ...t.aliases.map((a) => (typeof a === 'string' ? { text: a } : a)),
  ].map((a: RawAlias) => ({
    text: a.text,
    lang: HEBREW.test(a.text) ? 'he' : 'en',
    ambiguous: a.ambiguous === true,
    since: a.since ?? t.since ?? 1,
  })),
}));

const BY_ID: ReadonlyMap<string, CatalogTitle> = new Map(TITLES.map((t) => [t.id, t]));

export function catalogFamilies(): readonly CatalogFamily[] {
  return FAMILIES;
}

export function catalogSeniorities(): readonly Seniority[] {
  return [...SENIORITY_NAMES.keys()] as Seniority[];
}

export function catalogTitles(): readonly CatalogTitle[] {
  return TITLES;
}

export function catalogTitle(id: string): CatalogTitle | undefined {
  return BY_ID.get(id);
}

/** The ids a search stores that the catalog still knows, each once, in the order given. */
export function knownTitleIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].filter((id) => BY_ID.has(id));
}

/** A name in the reader's language when the catalog has it, else English. */
export function nameIn(names: Names, locale: string): string {
  return locale === 'he' && names.he ? names.he : names.en;
}

export function seniorityName(seniority: Seniority, locale: string): string {
  const names = SENIORITY_NAMES.get(seniority);
  return names ? nameIn(names, locale) : seniority;
}

/** The key a variation is stored under in a search's overrides: the title and the words. */
export function variationKey(titleId: string, text: string): string {
  return `${titleId}:${text}`;
}
