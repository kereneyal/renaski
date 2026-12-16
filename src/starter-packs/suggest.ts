import { flagOf, isCountryCode, placeLabel } from '../countries';
import { ADZUNA_MARKETS, adzunaCodeFor } from '../fetchers/adzuna';
import { placeName } from '../i18n/places';
import { t } from '../i18n/t';
import type { WorkplaceCode } from '../location';
import { evaluateSourceApplicability } from '../source-catalog/applicability';
import { deriveUserMarkets } from '../source-catalog/markets';
import { definitionFor, PACK_DEFINITIONS } from '../source-catalog/registry';

/*
 * "Enable sources for your countries" (plan §4.3): the token-driven sources
 * a search's stack could call for. This file only says which rows exist for a
 * stack; whether one fits a search is `evaluateSourceApplicability`'s answer
 * alone (ADR 1056), so a place is decided once. Pure: the route hands in the
 * running searches and the rows already tracked, gets back what to offer and
 * in which state.
 */

export interface SuggestSearch {
  name: string;
  countries: string[];
  regions: string[];
  workplace: WorkplaceCode[];
  stackRequired: string[];
  /** Where the person lives (ADR 0033); a source for that country is offered like one for a place the search names. */
  residence?: string | null;
  relocation?: string;
}

export interface TrackedRow {
  id: number;
  atsType: string;
  atsToken: string;
  active: boolean;
}

export interface SourceSuggestion {
  name: string;
  atsType: 'DOU' | 'DJINNI' | 'ARBEITNOW' | 'SOLIDJOBS' | 'DEVITJOBS' | 'LANDINGJOBS' | 'JOBTECH' | 'ADZUNA' | 'FRANCETRAVAIL';
  atsToken: string;
  careerUrl: string;
  /** Which search asked for it, in plain words: "🇺🇦 Ukraine in "PHP/Laravel"". */
  reason: string;
  /** missing = not tracked yet; off = tracked, inactive; on = running. */
  state: 'missing' | 'off' | 'on';
  companyId: number | null;
}

/** DOU `category=` names the feed knows (verified live 2026-09-03), by stack tag. */
const DOU_CATEGORY: Readonly<Record<string, string>> = {
  php: 'PHP', laravel: 'PHP', symfony: 'PHP', wordpress: 'PHP',
  javascript: 'JavaScript', typescript: 'JavaScript', react: 'Front End', vue: 'Front End', angular: 'Front End',
  node: 'Node.js', nodejs: 'Node.js', 'node.js': 'Node.js',
  python: 'Python', django: 'Python', fastapi: 'Python',
  java: 'Java', spring: 'Java', kotlin: 'Android',
  go: 'Golang', golang: 'Golang',
  'c#': '.NET', '.net': '.NET', dotnet: '.NET',
  ruby: 'Ruby', rails: 'Ruby', rust: 'Rust',
  qa: 'QA', devops: 'DevOps', kubernetes: 'DevOps',
};

/** Djinni `primary_keyword=` values from its channel category list (168, verified live 2026-09-03). */
const DJINNI_KEYWORD: Readonly<Record<string, string>> = {
  php: 'PHP', laravel: 'Laravel', symfony: 'PHP', wordpress: 'PHP',
  javascript: 'JavaScript', typescript: 'JavaScript', react: 'JavaScript', vue: 'JavaScript', angular: 'JavaScript',
  node: 'Node.js', nodejs: 'Node.js', 'node.js': 'Node.js',
  python: 'Python', django: 'Python', fastapi: 'Python',
  java: 'Java', spring: 'Java', kotlin: 'Java',
  go: 'Golang', golang: 'Golang',
  ruby: 'Ruby', rails: 'Ruby', rust: 'Rust',
  qa: 'QA', devops: 'DevOps', kubernetes: 'DevOps',
};

/** At most this many DOU and Djinni rows per search — a search rarely wants more feeds than that. */
const MAX_FEEDS_PER_SEARCH = 3;

/** The DevITjobs family: one site per country. */
const DEVITJOBS_SITES: readonly { host: string; name: string }[] = [
  { host: 'germantechjobs.de', name: 'GermanTechJobs' },
  { host: 'devitjobs.uk', name: 'DevITjobs UK' },
  { host: 'devitjobs.nl', name: 'DevITjobs NL' },
];

/** "🇺🇦 Ukraine in "PHP/Laravel"": the country that calls for a source and the search that names it, in the reader's language. */
function placeReason(country: string, search: string): string {
  return t('sources.reason.place', { flag: flagOf(country), place: placeName(country), search });
}

/** Sources that need the user's own account with the vendor (ADR 0034). */
const KEYED: readonly string[] = ['ADZUNA', 'FRANCETRAVAIL'];

type Candidate = Omit<SourceSuggestion, 'state' | 'companyId' | 'reason'>;

/** The rows that exist for one search's stack, in the order they are offered. Fit is not decided here. */
function candidatesFor(search: SuggestSearch): Candidate[] {
  const remote = search.workplace.length === 0 || search.workplace.includes('REMOTE');
  const out: Candidate[] = [];
  for (const category of pick(search.stackRequired, DOU_CATEGORY)) {
    out.push({
      name: `DOU · ${category}${remote ? ', remote' : ''}`,
      atsType: 'DOU',
      atsToken: `category=${category}${remote ? '&remote' : ''}`,
      careerUrl: `https://jobs.dou.ua/vacancies/?category=${encodeURIComponent(category)}${remote ? '&remote' : ''}`,
    });
  }
  for (const keyword of pick(search.stackRequired, DJINNI_KEYWORD)) {
    const employment = remote ? '&employment=remote' : '';
    out.push({
      name: `Djinni · ${keyword}${remote ? ', remote' : ''}, Ukraine`,
      atsType: 'DJINNI',
      atsToken: `primary_keyword=${keyword}${employment}&region=UKR`,
      careerUrl: `https://djinni.co/jobs/?primary_keyword=${encodeURIComponent(keyword)}${employment}&region=UKR`,
    });
  }
  out.push({ name: 'solid.jobs', atsType: 'SOLIDJOBS', atsToken: 'solidjobs', careerUrl: 'https://solid.jobs' });
  out.push({ name: 'Landing.jobs', atsType: 'LANDINGJOBS', atsToken: 'landingjobs', careerUrl: 'https://landing.jobs' });
  // Adzuna serves nineteen markets with the user's own free key (ADR 0034):
  // one row per country the person names, never every member of a group.
  for (const country of [...(search.residence ? [search.residence] : []), ...search.countries]) {
    const code = adzunaCodeFor(country);
    if (!code) continue;
    out.push({ name: `Adzuna · ${placeLabel(country)}`, atsType: 'ADZUNA', atsToken: code, careerUrl: `https://${ADZUNA_MARKETS[code]?.domain ?? 'www.adzuna.com'}/` });
  }
  out.push({
    name: 'France Travail · développement informatique (M1805)',
    atsType: 'FRANCETRAVAIL',
    atsToken: 'codeROME=M1805',
    careerUrl: 'https://candidat.francetravail.fr/offres/recherche?codeROME=M1805',
  });
  out.push({
    name: 'JobTech · Data/IT, Sweden',
    atsType: 'JOBTECH',
    atsToken: 'occupation-field=apaJ_2ja_LuF',
    careerUrl: 'https://arbetsformedlingen.se/platsbanken/annonser?q=&occupation-field=apaJ_2ja_LuF',
  });
  for (const site of DEVITJOBS_SITES) out.push({ name: site.name, atsType: 'DEVITJOBS', atsToken: site.host, careerUrl: `https://${site.host}` });
  out.push({ name: 'Arbeitnow Feed', atsType: 'ARBEITNOW', atsToken: 'arbeitnow', careerUrl: 'https://www.arbeitnow.com' });
  out.push({ name: 'Arbeitnow · visa sponsorship', atsType: 'ARBEITNOW', atsToken: 'visa', careerUrl: 'https://www.arbeitnow.com/?visa_sponsorship=true' });
  return out;
}

/**
 * `unlocked` lists the keyed sources whose credential is in place. A keyed
 * source the user has not registered for is not offered at all — it is an
 * extra the user opts into on Settings → Sources, not something the app
 * suggests to someone who cannot use it. Only a RELEVANT source is suggested:
 * one reached only through a broad group is listed on /sources, not pressed on
 * anyone.
 */
export function suggestSources(
  searches: readonly SuggestSearch[],
  tracked: readonly TrackedRow[],
  opts: { unlocked?: readonly string[] } = {},
): SourceSuggestion[] {
  const unlocked = opts.unlocked ?? [];
  const byKey = new Map(tracked.map((r) => [`${r.atsType}:${r.atsToken}`, r]));
  const out = new Map<string, SourceSuggestion>();

  for (const search of searches) {
    const markets = deriveUserMarkets([search]);
    for (const candidate of candidatesFor(search)) {
      const key = `${candidate.atsType}:${candidate.atsToken}`;
      if (out.has(key)) continue;
      if (KEYED.includes(candidate.atsType) && !unlocked.includes(candidate.atsType)) continue;
      const verdict = evaluateSourceApplicability(definitionFor(candidate.atsType, candidate.atsToken), markets);
      if (verdict.status !== 'RELEVANT') continue;
      const country = verdict.countries[0];
      if (country === undefined || !isCountryCode(country)) continue;
      const row = byKey.get(key);
      out.set(key, { ...candidate, reason: placeReason(country, search.name), state: row ? (row.active ? 'on' : 'off') : 'missing', companyId: row?.id ?? null });
    }
  }
  return [...out.values()];
}

/** The feed names a stack maps to, in the stack's order, once each, capped. */
function pick(stack: readonly string[], table: Readonly<Record<string, string>>): string[] {
  const names: string[] = [];
  for (const tag of stack) {
    const name = table[tag.trim().toLowerCase()];
    if (name && !names.includes(name)) names.push(name);
    if (names.length === MAX_FEEDS_PER_SEARCH) break;
  }
  return names;
}

const JS_STACK = ['javascript', 'typescript', 'node', 'nodejs', 'node.js', 'react', 'vue', 'angular', 'next.js', 'nextjs'];

/** The stack a segment is about, when it is about one. Where it hires is the registry's. */
const PACK_STACK: Readonly<Record<string, readonly string[]>> = {
  'php-laravel': ['php', 'laravel', 'symfony', 'wordpress', 'drupal', 'magento'],
  'js-infra': JS_STACK,
  'js-product': JS_STACK,
};

type PackSearch = Pick<SuggestSearch, 'countries' | 'regions' | 'workplace' | 'stackRequired' | 'residence' | 'relocation'>;

function packFits(segment: string, search: PackSearch): boolean {
  const { status, reasons } = evaluateSourceApplicability(PACK_DEFINITIONS[segment]!, deriveUserMarkets([search]));
  if (status === 'OUT_OF_SCOPE' || status === 'UNKNOWN') return false;
  // "Anywhere" reaches a country pack only in the sense that it reaches every one of them.
  if (reasons.includes('worldwide_intent') && status !== 'RELEVANT') return false;
  const wanted = PACK_STACK[segment];
  if (wanted === undefined) return true;
  const stack = new Set(search.stackRequired.map((t) => t.trim().toLowerCase()));
  return wanted.some((t) => stack.has(t));
}

/**
 * Which starter packs fit the running searches — offered on the wizard's
 * boards step, never presumed (ADR 0040: the seed ships no employer board).
 * Catalog order; segment ids. A pack is held to a place like any source: its
 * stack alone never offers American boards to a search in an office in Tel Aviv.
 */
export function packsForSearches(searches: readonly PackSearch[]): string[] {
  return Object.keys(PACK_DEFINITIONS).filter((segment) => searches.some((s) => packFits(segment, s)));
}
