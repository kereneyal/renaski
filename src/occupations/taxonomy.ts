import taxonomyJson from './taxonomy.json';

/*
 * The universal occupational taxonomy (Universal Job Discovery, batch 1):
 * every kind of work, not only technology. Data in `taxonomy.json`, read
 * here and checked once. Pure.
 *
 * Hierarchy: family → subfamily (optional) → occupation. Each occupation
 * names its nearest ISCO-08 unit group (four digits), whose first digit is
 * the major group. The Israeli 2011 classification is ISCO-08 based; the 2026
 * classification is a draft for public comment and nothing here is taken
 * from it (`standard.israelDraft`).
 *
 * Versioning: `version` grows when an occupation or a synonym is added. A
 * stored classification carries the version it was made against, so a
 * reader can tell an old reading from a new one.
 */

export type Lang = 'en' | 'he';
/** Whether the work as such usually asks for a degree; the posting's own words outrank it. */
export type DegreeExpectation = 'required' | 'often' | 'not-required';

export interface Synonym {
  text: string;
  lang: Lang;
}

export interface Family {
  id: string;
  en: string;
  he: string;
}

export interface Subfamily extends Family {
  family: string;
}

export interface Occupation {
  id: string;
  familyId: string;
  subfamilyId: string | null;
  /** ISCO-08 unit group, four digits. */
  isco: string;
  majorGroup: string;
  en: string;
  he: string;
  synonyms: readonly Synonym[];
  abbreviations: readonly Synonym[];
  /** Licence ids the work is regulated by; whether a posting asks for one is read off the posting. */
  licenses: readonly string[];
  degree: DegreeExpectation;
  /** Commonly open to someone with no previous experience. A hint, never a fact about a posting. */
  entryLevel: boolean;
}

export interface Taxonomy {
  version: number;
  majorGroups: readonly { code: string; en: string; he: string }[];
  families: readonly Family[];
  subfamilies: readonly Subfamily[];
  occupations: readonly Occupation[];
}

interface RawOccupation {
  id: string;
  family?: string;
  subfamily?: string;
  isco: string;
  en: string;
  he: string;
  synonyms: [string, string][];
  abbreviations: [string, string][];
  licenses: string[];
  degree: string;
  entryLevel: boolean;
}

export class TaxonomyError extends Error {}

function synonymList(rows: readonly [string, string][], where: string): Synonym[] {
  return rows.map(([lang, text]) => {
    if (lang !== 'en' && lang !== 'he') throw new TaxonomyError(`${where}: language "${lang}"`);
    if (text.trim().length === 0) throw new TaxonomyError(`${where}: an empty synonym`);
    return { lang, text };
  });
}

/** Reads and checks the data: a broken reference is a build failure, not a silent unknown. */
export function readTaxonomy(raw: unknown): Taxonomy {
  const data = raw as {
    version: number;
    majorGroups: { code: string; en: string; he: string }[];
    families: Family[];
    subfamilies: Subfamily[];
    occupations: RawOccupation[];
  };
  if (!Number.isInteger(data.version) || data.version < 1) throw new TaxonomyError('version');
  const families = new Map(data.families.map((f) => [f.id, f]));
  const subfamilies = new Map(data.subfamilies.map((s) => [s.id, s]));
  const majors = new Set(data.majorGroups.map((g) => g.code));
  for (const s of data.subfamilies) {
    if (!families.has(s.family)) throw new TaxonomyError(`subfamily ${s.id}: family ${s.family}`);
  }
  const seen = new Set<string>();
  const occupations = data.occupations.map((o): Occupation => {
    if (seen.has(o.id)) throw new TaxonomyError(`occupation ${o.id} twice`);
    seen.add(o.id);
    const sub = o.subfamily ? subfamilies.get(o.subfamily) : undefined;
    if (o.subfamily && !sub) throw new TaxonomyError(`occupation ${o.id}: subfamily ${o.subfamily}`);
    const familyId = sub ? sub.family : o.family;
    if (!familyId || !families.has(familyId)) throw new TaxonomyError(`occupation ${o.id}: no family`);
    if (!/^\d{4}$/.test(o.isco) || !majors.has(o.isco[0]!)) throw new TaxonomyError(`occupation ${o.id}: isco ${o.isco}`);
    if (o.degree !== 'required' && o.degree !== 'often' && o.degree !== 'not-required') {
      throw new TaxonomyError(`occupation ${o.id}: degree ${o.degree}`);
    }
    if (!o.en || !o.he) throw new TaxonomyError(`occupation ${o.id}: needs an English and a Hebrew name`);
    return {
      id: o.id,
      familyId,
      subfamilyId: sub ? sub.id : null,
      isco: o.isco,
      majorGroup: o.isco[0]!,
      en: o.en,
      he: o.he,
      synonyms: synonymList(o.synonyms, o.id),
      abbreviations: synonymList(o.abbreviations, o.id),
      licenses: o.licenses,
      degree: o.degree,
      entryLevel: o.entryLevel,
    };
  });
  return {
    version: data.version,
    majorGroups: data.majorGroups,
    families: data.families,
    subfamilies: data.subfamilies,
    occupations,
  };
}

export const TAXONOMY: Taxonomy = readTaxonomy(taxonomyJson);

const BY_ID = new Map(TAXONOMY.occupations.map((o) => [o.id, o]));

export function occupationById(id: string): Occupation | undefined {
  return BY_ID.get(id);
}
