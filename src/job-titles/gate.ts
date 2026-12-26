import { keywordSpan, PLURAL_ONLY, titleHasKeyword } from '../title-words';
import { catalogTitle, catalogTitles, knownTitleIds, variationKey, type CatalogTitle, type Seniority } from './catalog';

/*
 * The title gate of the base filter (`filter.ts:baseFilterReason`): the one
 * place that decides whether a posting's TITLE lets it through for a search.
 * Pure, deterministic and free — no model, no network.
 *
 * Three modes, per search (`Profile.titleMatching`):
 *   flexible  what every search did before the catalog: a target role OR a
 *             core skill in the title is enough. The default of every
 *             search saved before it, so none of them changes.
 *   strict    only a title: one picked from the catalog, one of its active
 *             variations, or one of the person's own. Core skills never let
 *             a posting through on their own.
 *   all       no positive title gate. Exclusions, deal breakers and the
 *             place still apply — they are the filter's later gates.
 *
 * A catalog title is read more strictly than a free-text one, so picking from
 * the catalog never admits what the person did not pick:
 *   - whole words, a plural only ("Software Engineer" never reads "Software
 *     Engineering Manager");
 *   - seniority holds: a level word outside the match ("Senior", "Lead",
 *     "VP") that is not the title's own level turns the match down, so
 *     "Product Manager" does not admit "Senior Product Manager";
 *   - the most specific title wins: when another catalog title covers the
 *     match and more ("Technical Product Manager" around "Product Manager"),
 *     the posting is that title, and only a search that picked it takes it.
 * A person's own titles keep the free-text rule (`titleHasKeyword`) they
 * always had.
 */

export const TITLE_MATCHING_MODES = ['strict', 'flexible', 'all'] as const;
export type TitleMatching = (typeof TITLE_MATCHING_MODES)[number];

export function isTitleMatching(value: unknown): value is TitleMatching {
  return typeof value === 'string' && (TITLE_MATCHING_MODES as readonly string[]).includes(value);
}

/** A stored mode the code does not know reads as flexible: what the search did before. */
export function titleMatchingOf(value: unknown): TitleMatching {
  return isTitleMatching(value) ? value : 'flexible';
}

/**
 * The mode a search keeps when a step writes its titles: strict needs a
 * title, so a search left with skills alone falls back to flexible rather
 * than admitting nothing (the wizard's "what do you do" answer, a resume
 * draft with no role).
 */
export function workableTitleMatching(mode: TitleMatching, titles: { roleTypes: readonly string[]; titleIds?: readonly string[] }): TitleMatching {
  return mode === 'strict' && titles.roleTypes.length === 0 && knownTitleIds(titles.titleIds ?? []).length === 0 ? 'flexible' : mode;
}

/** What the gate reads of a search. Every field but the two lists is optional: a search saved before the catalog has none. */
export interface TitleSettings {
  stackRequired: readonly string[];
  roleTypes: readonly string[];
  titleMatching?: string | null;
  titleIds?: readonly string[] | null;
  titleVariationsOff?: readonly string[] | null;
  titleVariationsOn?: readonly string[] | null;
  titleVariationsExtra?: readonly string[] | null;
  titleCatalogVersion?: number | null;
}

/** One variation of a picked title, and whether it counts for this search. */
export interface VariationState {
  key: string;
  text: string;
  active: boolean;
  /** On by default at the catalog version the search was saved against. */
  byDefault: boolean;
  ambiguous: boolean;
  /** Added to the catalog after the search was last saved, and not yet accepted. */
  isNew: boolean;
}

/** The catalog version a search has seen; a search that never saved one has seen the first. */
export function seenVersion(settings: Pick<TitleSettings, 'titleCatalogVersion'>): number {
  const v = settings.titleCatalogVersion ?? 0;
  return v > 0 ? v : 1;
}

/** Whether a variation is on for a search that has not touched it. */
export function variationOnByDefault(variation: { ambiguous: boolean; since: number }, version: number): boolean {
  return !variation.ambiguous && variation.since <= version;
}

/** Every catalog variation of one title, as this search has it. */
export function variationStates(title: CatalogTitle, settings: TitleSettings): VariationState[] {
  const version = seenVersion(settings);
  const off = new Set(settings.titleVariationsOff ?? []);
  const on = new Set(settings.titleVariationsOn ?? []);
  return title.variations.map((v) => {
    const key = variationKey(title.id, v.text);
    const byDefault = variationOnByDefault(v, version);
    return {
      key,
      text: v.text,
      byDefault,
      ambiguous: v.ambiguous,
      isNew: v.since > version && !on.has(key) && !off.has(key),
      active: off.has(key) ? false : on.has(key) ? true : byDefault,
    };
  });
}

/** The person's own variations of one title, as typed. */
export function extraVariations(titleId: string, settings: Pick<TitleSettings, 'titleVariationsExtra'>): string[] {
  const prefix = `${titleId}:`;
  return (settings.titleVariationsExtra ?? []).filter((e) => e.startsWith(prefix)).map((e) => e.slice(prefix.length)).filter((e) => e.trim().length > 0);
}

/** The catalog titles a search picked, the ones the catalog no longer knows left out. */
export function pickedTitles(settings: Pick<TitleSettings, 'titleIds'>): CatalogTitle[] {
  return knownTitleIds(settings.titleIds ?? []).map((id) => catalogTitle(id)!);
}

/** The target roles the person typed: the list without the canonical names of the titles picked from the catalog. */
export function ownTitles(settings: Pick<TitleSettings, 'roleTypes' | 'titleIds'>): string[] {
  const canonical = new Set(pickedTitles(settings).map((t) => t.title.toLowerCase()));
  return settings.roleTypes.filter((r) => !canonical.has(r.trim().toLowerCase()));
}

/** What let the title through, for a page that explains it. */
export type TitleHit =
  | { kind: 'catalog'; titleId: string; term: string; variation: boolean }
  | { kind: 'own'; term: string }
  | { kind: 'skill'; term: string }
  | { kind: 'open' };

/** A catalog title whose words were in the posting's title but did not count, and why. */
export interface TitleTurnedDown {
  titleId: string;
  term: string;
  reason: 'seniority' | 'specific' | 'discipline';
  /** The level word, the more specific catalog title, or the profession word that follows the match. */
  by: string;
}

export interface TitleGateResult {
  pass: boolean;
  mode: TitleMatching;
  /** Null when no title rule applies (an open gate) or nothing matched. */
  hit: TitleHit | null;
  turnedDown: TitleTurnedDown[];
}

/**
 * Title text as the catalog reads it, on both sides: Unicode forms folded,
 * Hebrew points dropped, the Hebrew quote marks as ASCII ones, a Hebrew
 * gender ending after a slash ("מנהל/ת") taken out, and list punctuation as
 * a space. Lower case.
 */
export function normalizeTitle(text: string): string {
  return foldTitle(text, ' ');
}

/** `normalizeTitle` with each list break kept as a lone ","; what the discipline guard reads, nothing else. */
function titleWithBreaks(text: string): string {
  return foldTitle(text, ' , ');
}

function foldTitle(text: string, listBreak: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u0591-\u05C7]/gu, '')
    .replace(/[\u05F4\u201C\u201D]/gu, '"')
    .replace(/[\u05F3\u2018\u2019]/gu, "'")
    .replace(/([\u05D0-\u05EA])\s*\/\s*(?:ית|ות|ת|ה)(?![\u05D0-\u05EA])/gu, '$1')
    .replace(/[,;|()[\]\u2013\u2014]/gu, listBreak)
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase();
}

/**
 * The words that name a level, read outside a match. "Head" is not here:
 * "Head of" titles carry it inside the match, and "head" alone names
 * nothing a posting title uses as a level.
 */
const LEVEL_WORDS: readonly (readonly [Seniority, readonly string[]])[] = [
  ['intern', ['intern', 'internship', 'trainee', 'working student', 'סטודנט', 'סטודנטית', 'מתמחה']],
  ['junior', ['junior', 'jr', 'entry level', 'graduate', "ג'וניור", 'זוטר', 'זוטרה']],
  ['associate', ['associate']],
  ['senior', ['senior', 'sr', 'בכיר', 'בכירה']],
  ['staff', ['staff']],
  ['principal', ['principal']],
  ['lead', ['lead', 'ראש צוות', 'ראשת צוות']],
  ['director', ['director', 'דירקטור', 'דירקטורית']],
  ['head', ['head of', 'ראש תחום', 'ראשת תחום']],
  ['vp', ['vp', 'svp', 'evp', 'vice president', 'סמנכ"ל', 'סמנכ"לית']],
  ['c-level', ['chief']],
];

/** The level words in a normalized title that stand outside `[start, end)`. */
function levelsOutside(title: string, start: number, end: number): { level: Seniority; word: string }[] {
  const found: { level: Seniority; word: string }[] = [];
  for (const [level, words] of LEVEL_WORDS) {
    for (const word of words) {
      if (wordOutside(title, word, start, end)) {
        found.push({ level, word });
        break;
      }
    }
  }
  return found;
}

function wordOutside(title: string, word: string, start: number, end: number): boolean {
  // Every occurrence: the first may sit inside the match ("Head of" in "Head of Product").
  let from = 0;
  while (from < title.length) {
    const span = keywordSpan(title.slice(from), word, { suffixes: [] });
    if (!span) return false;
    const s = span[0] + from;
    const e = span[1] + from;
    if (e <= start || s >= end) return true;
    from = e;
  }
  return false;
}

/** Every catalog term a version of the catalog carries: canonical titles and their unambiguous variations. */
function catalogTerms(version: number): { title: CatalogTitle; term: string }[] {
  const cached = TERMS_BY_VERSION.get(version);
  if (cached) return cached;
  const terms = catalogTitles()
    .filter((t) => t.since <= version)
    .flatMap((t) => [
      { title: t, term: normalizeTitle(t.title) },
      ...t.variations.filter((v) => variationOnByDefault(v, version)).map((v) => ({ title: t, term: normalizeTitle(v.text) })),
    ]);
  TERMS_BY_VERSION.set(version, terms);
  return terms;
}

const TERMS_BY_VERSION = new Map<number, { title: CatalogTitle; term: string }[]>();

/** A more specific catalog title whose match covers this one, or null. */
function moreSpecific(title: string, span: [number, number], own: CatalogTitle, version: number): CatalogTitle | null {
  for (const { title: other, term } of catalogTerms(version)) {
    if (other.id === own.id) continue;
    const s = keywordSpan(title, term, { suffixes: PLURAL_ONLY });
    if (s && s[0] <= span[0] && s[1] >= span[1] && s[1] - s[0] > span[1] - span[0]) return other;
  }
  return null;
}

/*
 * A title whose last word is its subject, not a role ("Director, Product",
 * "VP Product", "Head of Product"), is a prefix of other professions' titles:
 * "Director, Product Design", "VP, Product Marketing". When the word right
 * after such a match names another discipline, the posting is that
 * discipline's, and the match does not count (ADR 1078). A title that ends in
 * a role noun ("Product Manager") is complete, and what follows it is a
 * domain ("Product Manager, Payments"), so it is never guarded this way.
 */
const ROLE_NOUNS = new Set([
  'manager', 'managers', 'director', 'directors', 'lead', 'head', 'owner', 'officer', 'president', 'engineer', 'developer',
  'designer', 'analyst', 'scientist', 'architect', 'specialist', 'consultant', 'administrator', 'coordinator', 'partner',
  'executive', 'strategist', 'researcher', 'writer', 'recruiter', 'representative', 'associate', 'advisor', 'tester',
  'מנהל', 'מנהלת', 'דירקטור', 'דירקטורית', 'ראש', 'מהנדס', 'מהנדסת', 'מפתח', 'מפתחת', 'מעצב', 'מעצבת', 'אנליסט', 'אנליסטית',
]);

/** Words that, right after a subject-ending title, make the posting another profession's. */
const DISCIPLINE_WORDS = new Set([
  'design', 'designer', 'designers', 'ux', 'ui', 'marketing', 'operations', 'ops', 'analytics', 'analyst', 'data',
  'research', 'researcher', 'engineering', 'engineer', 'support', 'sales', 'security', 'quality', 'qa', 'content',
  'enablement', 'communications', 'legal', 'finance', 'compliance', 'counsel',
  'עיצוב', 'שיווק', 'תפעול', 'אנליטיקה', 'דאטה', 'מחקר', 'הנדסה', 'תמיכה', 'מכירות', 'אבטחה',
]);

/**
 * The profession word right after `[, end)` that makes a subject-ending term
 * another discipline's, or null. It counts only when it follows the term's
 * last word directly ("Director, Product Design"): after a comma or a dash it
 * names the product's domain ("Head of Product, Security"), and the title
 * stays the search's.
 */
function disciplineAfter(title: string, withBreaks: string, term: string, end: number): string | null {
  const words = term.split(' ');
  const last = words[words.length - 1] ?? '';
  if (ROLE_NOUNS.has(last)) return null;
  const next = /^\s*([\p{L}\p{N}]+)/u.exec(title.slice(end))?.[1] ?? null;
  if (next === null || !DISCIPLINE_WORDS.has(next)) return null;
  return withBreaks.split(' ').some((w, i, all) => w === last && all[i + 1] === next) ? next : null;
}

type CatalogMatch = { ok: true } | { ok: false; reason: 'seniority' | 'specific' | 'discipline'; by: string } | null;

/** One catalog term against a normalized posting title: no match, a match, or a match the rules turn down. */
function matchCatalogTerm(title: string, withBreaks: string, term: string, entry: CatalogTitle, version: number, guarded: boolean): CatalogMatch {
  const normalizedTerm = normalizeTitle(term);
  const span = keywordSpan(title, normalizedTerm, { suffixes: PLURAL_ONLY });
  if (!span) return null;
  if (!guarded) return { ok: true };
  const discipline = disciplineAfter(title, withBreaks, normalizedTerm, span[1]);
  if (discipline !== null) return { ok: false, reason: 'discipline', by: discipline };
  if (entry.seniority !== null) {
    const other = levelsOutside(title, span[0], span[1]).find((l) => l.level !== entry.seniority);
    if (other) return { ok: false, reason: 'seniority', by: other.word };
  }
  const specific = moreSpecific(title, span, entry, version);
  if (specific) return { ok: false, reason: 'specific', by: specific.id };
  return { ok: true };
}

/** The title gate for one search. */
export function titleGate(postingTitle: string, settings: TitleSettings): TitleGateResult {
  const mode = titleMatchingOf(settings.titleMatching);
  if (mode === 'all') return { pass: true, mode, hit: { kind: 'open' }, turnedDown: [] };

  const lower = postingTitle.toLowerCase();
  const picked = pickedTitles(settings);
  const own = ownTitles(settings);
  const turnedDown: TitleTurnedDown[] = [];

  // A blank search — no title and no skill — admits everything, in every
  // mode: the behaviour a blank search has always had, which the first run's
  // test search relies on (issue #50). A strict search with skills and no
  // title has asked for titles only, and admits nothing.
  if (picked.length === 0 && own.length === 0 && settings.stackRequired.length === 0) {
    return { pass: true, mode, hit: null, turnedDown };
  }
  const skills = mode === 'flexible' ? settings.stackRequired : [];

  if (picked.length > 0) {
    const normalized = normalizeTitle(postingTitle);
    const withBreaks = titleWithBreaks(postingTitle);
    const version = seenVersion(settings);
    for (const entry of picked) {
      const terms = [
        { term: entry.title, variation: false, guarded: true },
        ...variationStates(entry, settings).filter((v) => v.active).map((v) => ({ term: v.text, variation: true, guarded: true })),
        // The person's own words for a title are taken as written: no level or specificity guard.
        ...extraVariations(entry.id, settings).map((term) => ({ term, variation: true, guarded: false })),
      ];
      for (const t of terms) {
        const m = matchCatalogTerm(normalized, withBreaks, t.term, entry, version, t.guarded);
        if (m === null) continue;
        if (m.ok) return { pass: true, mode, hit: { kind: 'catalog', titleId: entry.id, term: t.term, variation: t.variation }, turnedDown };
        turnedDown.push({ titleId: entry.id, term: t.term, reason: m.reason, by: m.by });
      }
    }
  }

  const ownHit = own.find((k) => titleHasKeyword(lower, k));
  if (ownHit !== undefined) return { pass: true, mode, hit: { kind: 'own', term: ownHit }, turnedDown };

  const skillHit = skills.find((k) => titleHasKeyword(lower, k));
  if (skillHit !== undefined) return { pass: true, mode, hit: { kind: 'skill', term: skillHit }, turnedDown };

  return { pass: false, mode, hit: null, turnedDown };
}

