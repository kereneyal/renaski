import { TAXONOMY, type Occupation, type Taxonomy } from './taxonomy';
import { findPhrase, foldOccupationText, tokens, type Span } from './text';

/*
 * Deterministic occupational classification of a posting. Pure: no DB, no
 * network, no AI. A model may later refine a reading, but search and the
 * filters work on this one alone, so an install with no AI engine
 * classifies every posting the same way.
 *
 * The rules, in order:
 * - The title decides. A synonym found in the title is `high`; a title
 *   abbreviation (RN, CPA, רו"ח) or a one- or two-letter Hebrew word (אח) is
 *   `medium`, because it names other things too.
 * - The department speaks only when the title found nothing: `medium`.
 * - The description speaks only when neither did, and only through
 *   synonyms of two words or more: `low`.
 * - Within one field the most specific phrase wins: "נהג משאית" hides
 *   "נהג", "product manager" hides nothing of a cashier's.
 * - A title that names two jobs ("נהג/ת ומחסנאי/ת") gets both.
 * - Nothing found is `unknown`, never the nearest guess.
 */

export type Confidence = 'high' | 'medium' | 'low';
export type ClassifiedField = 'title' | 'department' | 'description';

export interface OccupationMatch {
  occupationId: string;
  familyId: string;
  subfamilyId: string | null;
  isco: string;
  majorGroup: string;
  confidence: Confidence;
  field: ClassifiedField;
  /** The words that matched, as folded. */
  phrase: string;
}

export interface Classification {
  taxonomyVersion: number;
  status: 'classified' | 'unknown';
  /** Strongest first. */
  matches: OccupationMatch[];
}

export interface ClassifyInput {
  title: string;
  department?: string | null;
  description?: string | null;
}

interface Pattern {
  occupation: Occupation;
  words: string[];
  abbreviation: boolean;
  /** An abbreviation in Latin letters is matched by its case in the original text (RN, not "rn"). */
  latinAbbreviation: string | null;
}

const RANK: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };
/** A description is long and loose: only this many words of a synonym make it evidence. */
const DESCRIPTION_MIN_WORDS = 2;
/** Hebrew words this short are other words too (אח is also "brother"). */
const SHORT_HEBREW = 2;

function compile(taxonomy: Taxonomy): Pattern[] {
  const out: Pattern[] = [];
  for (const occupation of taxonomy.occupations) {
    for (const s of occupation.synonyms) {
      const words = tokens(foldOccupationText(s.text));
      if (words.length > 0) out.push({ occupation, words, abbreviation: false, latinAbbreviation: null });
    }
    for (const a of occupation.abbreviations) {
      const words = tokens(foldOccupationText(a.text));
      if (words.length === 0) continue;
      const latin = /^[A-Za-z]+$/.test(a.text) ? a.text : null;
      out.push({ occupation, words, abbreviation: true, latinAbbreviation: latin });
    }
  }
  return out;
}

const COMPILED = new WeakMap<Taxonomy, Pattern[]>();
function patternsOf(taxonomy: Taxonomy): Pattern[] {
  let p = COMPILED.get(taxonomy);
  if (!p) {
    p = compile(taxonomy);
    COMPILED.set(taxonomy, p);
  }
  return p;
}

interface Hit {
  pattern: Pattern;
  span: Span;
}

function contains(outer: Span, inner: Span): boolean {
  return outer.start <= inner.start && inner.end <= outer.end && outer.end - outer.start > inner.end - inner.start;
}

function hitsIn(text: string, patterns: Pattern[], minWords: number, withAbbreviations: boolean): Hit[] {
  const words = tokens(foldOccupationText(text));
  if (words.length === 0) return [];
  const hits: Hit[] = [];
  for (const pattern of patterns) {
    if (pattern.words.length < minWords) continue;
    if (pattern.abbreviation && !withAbbreviations) continue;
    if (pattern.latinAbbreviation && !new RegExp(`(?<![A-Za-z])${pattern.latinAbbreviation}(?![A-Za-z])`).test(text)) {
      continue;
    }
    for (const span of findPhrase(words, pattern.words)) hits.push({ pattern, span });
  }
  // The most specific phrase wins inside one field.
  return hits.filter((h) => !hits.some((other) => contains(other.span, h.span)));
}

function confidenceOf(hit: Hit, field: ClassifiedField): Confidence {
  if (field === 'description') return 'low';
  if (field === 'department') return 'medium';
  const short = hit.pattern.words.length === 1 && hit.pattern.words[0]!.length <= SHORT_HEBREW;
  return hit.pattern.abbreviation || short ? 'medium' : 'high';
}

function toMatches(hits: Hit[], field: ClassifiedField): OccupationMatch[] {
  const best = new Map<string, OccupationMatch>();
  for (const hit of hits) {
    const o = hit.pattern.occupation;
    const match: OccupationMatch = {
      occupationId: o.id,
      familyId: o.familyId,
      subfamilyId: o.subfamilyId,
      isco: o.isco,
      majorGroup: o.majorGroup,
      confidence: confidenceOf(hit, field),
      field,
      phrase: hit.pattern.words.join(' '),
    };
    const prev = best.get(o.id);
    if (!prev || RANK[match.confidence] > RANK[prev.confidence] || match.phrase.length > prev.phrase.length) {
      best.set(o.id, match);
    }
  }
  return [...best.values()].sort(
    (a, b) => RANK[b.confidence] - RANK[a.confidence] || b.phrase.length - a.phrase.length,
  );
}

export function classifyOccupation(input: ClassifyInput, taxonomy: Taxonomy = TAXONOMY): Classification {
  const patterns = patternsOf(taxonomy);
  let matches = toMatches(hitsIn(input.title, patterns, 1, true), 'title');
  if (matches.length === 0 && input.department) {
    matches = toMatches(hitsIn(input.department, patterns, 1, false), 'department');
  }
  if (matches.length === 0 && input.description) {
    matches = toMatches(hitsIn(input.description, patterns, DESCRIPTION_MIN_WORDS, false), 'description');
  }
  return { taxonomyVersion: taxonomy.version, status: matches.length > 0 ? 'classified' : 'unknown', matches };
}

/** Only `high` and `medium` readings may decide a filter on their own; `low` is shown as a guess. */
export function confidentMatches(c: Classification): OccupationMatch[] {
  return c.matches.filter((m) => m.confidence !== 'low');
}
