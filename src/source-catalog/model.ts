/*
 * What a source covers, apart from the row that reads it (ADR 1056). A
 * `Company` row is one installed reader; a `SourceDefinition` is what is known
 * about the place behind it. The four questions stay four fields, because one
 * word answered them all before: where the listings are (`countries`,
 * `regions`), who may work from where (`coverage`, `remoteOnly`), whether the
 * vendor can be asked for a place (`queryCapability`), and how we know
 * (`evidence`, `lastVerifiedAt`). Pure.
 */

const COVERAGE_KINDS = [
  'WORLDWIDE',
  'REMOTE_WORLDWIDE',
  'COUNTRIES',
  'REGIONS',
  'MULTI_MARKET',
  'EMPLOYER_BOARD',
  'USER_SUPPLIED',
  'UNKNOWN',
] as const;
export type Coverage = (typeof COVERAGE_KINDS)[number];

/** Whether asking the vendor for a place narrows what comes back, or a place can only be read off each posting afterwards. */
const QUERY_CAPABILITIES = ['HARD_GEO_FILTER', 'SOFT_GEO_FILTER', 'POST_FILTER_ONLY', 'NONE'] as const;
export type QueryCapability = (typeof QUERY_CAPABILITIES)[number];

const EVIDENCE_LEVELS = ['vendor_declared', 'verified', 'inferred', 'unknown'] as const;
export type Evidence = (typeof EVIDENCE_LEVELS)[number];

/** Whether the reconciler may switch a source on by itself, offer it, or leave it entirely to the person. */
const ACTIVATIONS = ['auto-eligible', 'recommend-only', 'never-auto'] as const;
export type Activation = (typeof ACTIVATIONS)[number];

/** A row this install can create from the catalog alone. */
export interface SourceInstall {
  name: string;
  careerUrl: string;
  /** The `active` the seed of an older version gave this row: how a row the person changed is told from one nobody touched. */
  seededActive?: boolean;
}

export interface SourceDefinition {
  /** `<ATS type>:<token>` for one row, `pack:<segment>` for a starter pack, `<ATS type>:*` for a whole family. */
  catalogKey: string;
  coverage: Coverage;
  /** ISO-2 codes whose listings or eligibility the evidence speaks for. */
  countries: readonly string[];
  /** Group codes, read through the gazetteer. Never WORLDWIDE: that is a coverage kind. */
  regions: readonly string[];
  /** Postings here can be worked remotely. */
  remoteEligible: boolean;
  /** Every posting is remote: an office search has no use for it, whatever its place says. */
  remoteOnly?: true;
  /** The feed exists for people who need a visa. Sponsorship is said beside a match, never instead of one. */
  sponsorshipFocus?: true;
  /** Needs the person's own account with the vendor (ADR 0034). */
  keyed?: true;
  queryCapability: QueryCapability;
  evidence: Evidence;
  /** The day the evidence was last read, `YYYY-MM-DD`; null when nobody read it. */
  lastVerifiedAt: string | null;
  note?: string;
  activation: Activation;
  install?: SourceInstall;
}

/** Enough to be believed on its own. `inferred` and `unknown` can suggest; they cannot decide. */
export function strongEvidence(def: Pick<SourceDefinition, 'evidence'>): boolean {
  return def.evidence === 'verified' || def.evidence === 'vendor_declared';
}

/** Where a row came from. */
const SOURCE_ORIGINS = ['system', 'starter_pack', 'manual', 'legacy'] as const;
export type SourceOrigin = (typeof SOURCE_ORIGINS)[number];

/** The stored column as one of the four; anything else is read as the person's, which protects it. */
export function readOrigin(value: string): SourceOrigin {
  return (SOURCE_ORIGINS as readonly string[]).includes(value) ? (value as SourceOrigin) : 'manual';
}
