import { z } from 'zod';

/*
 * The fit score of the Copilot spec §7.5, in code (ADR 1012). Pure.
 *
 * The model grades four dimensions of a posting against a search and quotes
 * the posting for each; the code grades the other two from stored facts, holds
 * every quote to the posting's own text, and adds the six up with the weights
 * the person approved. The model's own 0–100 is kept beside the result for
 * calibration (backlog item 31) and is the score only when the reply carried
 * no dimensions at all.
 */

export const FIT_DIMENSIONS = ['requirements', 'role', 'skills', 'preferences', 'domain', 'freshness'] as const;
export type FitDimension = (typeof FIT_DIMENSIONS)[number];

/** The four the model grades; preferences and freshness are read off the row. */
const MODEL_DIMENSIONS = ['requirements', 'role', 'skills', 'domain'] as const;
export type ModelDimension = (typeof MODEL_DIMENSIONS)[number];

export type FitWeights = Record<FitDimension, number>;

/** The spec's starting point: 30 / 20 / 15 / 15 / 10 / 10. */
export const DEFAULT_FIT_WEIGHTS: FitWeights = {
  requirements: 30,
  role: 20,
  skills: 15,
  preferences: 15,
  domain: 10,
  freshness: 10,
};

const WEIGHT_TOTAL = 100;

const weight = z.coerce.number().int().min(0).max(WEIGHT_TOTAL);

export const FitWeightsSchema = z
  .object({
    requirements: weight,
    role: weight,
    skills: weight,
    preferences: weight,
    domain: weight,
    freshness: weight,
  })
  .refine((w) => sumOf(w) === WEIGHT_TOTAL, { message: 'the six weights add up to 100' })
  // Must-haves carry the gate below; a weight of zero would switch the gate off unseen.
  .refine((w) => w.requirements > 0, { message: 'must-haves keep a weight above zero', path: ['requirements'] });

function sumOf(w: FitWeights): number {
  return FIT_DIMENSIONS.reduce((n, d) => n + w[d], 0);
}

/** The stored column → weights. Anything that is not six valid weights reads as the default. */
export function readFitWeights(stored: unknown): FitWeights {
  const parsed = FitWeightsSchema.safeParse(stored);
  return parsed.success ? parsed.data : { ...DEFAULT_FIT_WEIGHTS };
}

/** A weights set as the breakdown names it: "30-20-15-15-10-10". */
export function weightsVersion(w: FitWeights): string {
  return FIT_DIMENSIONS.map((d) => w[d]).join('-');
}

const GRADES = ['strong', 'partial', 'weak', 'none', 'unknown'] as const;
export type Grade = (typeof GRADES)[number];

const GRADE_CREDIT: Record<Exclude<Grade, 'unknown'>, number> = {
  strong: 1,
  partial: 0.6,
  weak: 0.3,
  none: 0,
};

export interface DimensionReading {
  grade: Grade;
  /** The posting's own words for it; null for none and unknown. */
  quote: string | null;
}

export type ModelDimensions = Record<ModelDimension, DimensionReading>;

const MAX_QUOTE_CHARS = 240;

const ReadingSchema = z
  .object({
    grade: z
      .preprocess((v) => (typeof v === 'string' ? v.toLowerCase().trim() : v), z.enum(GRADES))
      .catch('unknown'),
    quote: z.string().nullable().optional().catch(null),
  })
  .catch({ grade: 'unknown', quote: null })
  .transform((r): DimensionReading => {
    const quote = typeof r.quote === 'string' && r.quote.trim().length > 0 ? r.quote.trim().slice(0, MAX_QUOTE_CHARS) : null;
    return { grade: r.grade, quote };
  });

/** The reply's `dimensions` block. A missing or odd dimension reads as unknown, never as a failed reply. */
export const ModelDimensionsSchema = z.object({
  requirements: ReadingSchema.optional(),
  role: ReadingSchema.optional(),
  skills: ReadingSchema.optional(),
  domain: ReadingSchema.optional(),
}).transform((d): ModelDimensions => ({
  requirements: d.requirements ?? UNKNOWN,
  role: d.role ?? UNKNOWN,
  skills: d.skills ?? UNKNOWN,
  domain: d.domain ?? UNKNOWN,
}));

const UNKNOWN: DimensionReading = { grade: 'unknown', quote: null };

/** Lowercase, straight quotes and dashes, one space: how a quote is looked up in the posting. */
function comparable(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[•·▪●]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Quote marks or an ellipsis the model wrapped around the words it copied. */
function bareQuote(quote: string): string {
  return quote
    .trim()
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .replace(/^(?:\.\.\.|…)\s*|\s*(?:\.\.\.|…)$/g, '')
    .trim();
}

/**
 * Every grade above none stands on words of the posting (spec §7.5: each
 * point is backed by a quote). A grade whose quote the posting does not carry
 * is unknown: it leaves the sum, it does not count as a miss. A none needs
 * no quote — it is the posting's silence about what the search requires.
 */
export function anchorDimensions(dims: ModelDimensions, posting: string): ModelDimensions {
  const text = comparable(posting);
  const anchor = (r: DimensionReading): DimensionReading => {
    if (r.grade === 'unknown') return UNKNOWN;
    if (r.grade === 'none') return { grade: 'none', quote: null };
    const quote = r.quote === null ? '' : comparable(bareQuote(r.quote));
    return quote.length > 0 && text.includes(quote) ? r : UNKNOWN;
  };
  return {
    requirements: anchor(dims.requirements),
    role: anchor(dims.role),
    skills: anchor(dims.skills),
    domain: anchor(dims.domain),
  };
}

/** What the code reads off the row for the two dimensions it grades itself. */
export interface FitFacts {
  /** The verdict after the code's own location rules (verdict-merge.ts). */
  locationMatch: boolean;
  /** The posting's pay in USD a year, when it gave a number. */
  salaryUsd: number | null;
  /** The search's floor in USD a year; 0 = no floor. */
  minSalaryUsd: number;
  postedAt: Date;
  /** False when the source gave no date (`Job.postedAtKnown`). */
  dated: boolean;
  /** A warm channel: a company the person watches, or a posting they brought themselves. */
  warm: boolean;
  now: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Age in days → credit, first match wins. */
const FRESHNESS_STEPS: { days: number; credit: number }[] = [
  { days: 7, credit: 1 },
  { days: 14, credit: 0.8 },
  { days: 30, credit: 0.5 },
];
const STALE_CREDIT = 0.2;

/** Without evidence for the must-haves, the sum may not rise above the model's own number. */
const MIN_EVIDENCED_SHARE = 0.5;
/** The posting's core stack absent: the classifier's old rule (gotcha 8), now arithmetic. */
export const REQUIREMENTS_NONE_CAP = 35;

export type DimensionBasis = 'quote' | 'location' | 'salary' | 'date' | 'warm' | 'none';

export interface DimensionScore {
  dimension: FitDimension;
  weight: number;
  /** 0..1; null when nothing backs a grade, so the dimension leaves the sum. */
  credit: number | null;
  grade: Grade;
  quote: string | null;
  /** What the credit stands on. */
  basis: DimensionBasis;
  /** The verified claims that back it (claim-links.ts, ADR 1021); absent on a row scored before. */
  claimIds?: number[];
  /** The search's terms the quote names that no verified claim backs. */
  unbacked?: string[];
}

export interface FitBreakdown {
  weightsVersion: string;
  dimensions: DimensionScore[];
  score: number;
  /** The six-dimension sum before an outside classifier guard capped it. */
  uncappedScore?: number;
  /** Share of the weight that had evidence, 0..1. */
  evidenced: number;
  modelFit: number;
  /** Why the sum was held down, when it was. */
  cap: 'requirements-none' | 'thin-evidence' | 'no-profile-stack' | null;
  /** How many verified claims there were to link when it was scored; absent on a row scored before ADR 1021. */
  claimsRead?: number;
}

function gradeOf(credit: number): Grade {
  if (credit >= 0.9) return 'strong';
  if (credit >= 0.5) return 'partial';
  if (credit > 0) return 'weak';
  return 'none';
}

function fromModel(dimension: ModelDimension, r: DimensionReading, weight: number): DimensionScore {
  return {
    dimension,
    weight,
    credit: r.grade === 'unknown' ? null : GRADE_CREDIT[r.grade],
    grade: r.grade,
    quote: r.quote,
    basis: r.grade === 'unknown' ? 'none' : r.grade === 'none' ? 'none' : 'quote',
  };
}

function preferences(facts: FitFacts, weight: number): DimensionScore {
  // Location is always known; pay only when the posting named it and the search has a floor.
  const parts = [facts.locationMatch ? 1 : 0];
  const paid = facts.salaryUsd !== null && facts.minSalaryUsd > 0;
  if (paid) parts.push(facts.salaryUsd! >= facts.minSalaryUsd ? 1 : 0);
  const credit = parts.reduce((a, b) => a + b, 0) / parts.length;
  return { dimension: 'preferences', weight, credit, grade: gradeOf(credit), quote: null, basis: paid ? 'salary' : 'location' };
}

function freshness(facts: FitFacts, weight: number): DimensionScore {
  if (facts.warm) return { dimension: 'freshness', weight, credit: 1, grade: 'strong', quote: null, basis: 'warm' };
  if (!facts.dated) return { dimension: 'freshness', weight, credit: null, grade: 'unknown', quote: null, basis: 'none' };
  const days = Math.max(0, (facts.now.getTime() - facts.postedAt.getTime()) / DAY_MS);
  const credit = FRESHNESS_STEPS.find((s) => days <= s.days)?.credit ?? STALE_CREDIT;
  return { dimension: 'freshness', weight, credit, grade: gradeOf(credit), quote: null, basis: 'date' };
}

/**
 * The six dimensions summed with the approved weights. A dimension with no
 * evidence leaves the sum and the rest are scaled to 100; when must-haves
 * have no evidence, or less than half the weight does, the sum is held at
 * the model's own number, so a score never rises on what nobody read.
 */
export function weightedFit(dims: ModelDimensions, facts: FitFacts, weights: FitWeights, modelFit: number): FitBreakdown {
  const rows: DimensionScore[] = FIT_DIMENSIONS.map((d) => {
    if (d === 'preferences') return preferences(facts, weights.preferences);
    if (d === 'freshness') return freshness(facts, weights.freshness);
    return fromModel(d, dims[d], weights[d]);
  });
  const known = rows.filter((r) => r.credit !== null && r.weight > 0);
  const knownWeight = known.reduce((n, r) => n + r.weight, 0);
  const evidenced = knownWeight / WEIGHT_TOTAL;
  let score =
    knownWeight > 0 ? Math.round((100 * known.reduce((n, r) => n + r.weight * r.credit!, 0)) / knownWeight) : modelFit;
  let cap: FitBreakdown['cap'] = null;
  const requirements = rows.find((r) => r.dimension === 'requirements')!;
  if (requirements.grade === 'none' && score > REQUIREMENTS_NONE_CAP) {
    score = REQUIREMENTS_NONE_CAP;
    cap = 'requirements-none';
  } else if ((requirements.credit === null || evidenced < MIN_EVIDENCED_SHARE) && score > modelFit) {
    score = modelFit;
    cap = 'thin-evidence';
  }
  return { weightsVersion: weightsVersion(weights), dimensions: rows, score, evidenced, modelFit, cap };
}

/** A stored breakdown read back (`JobScore.breakdown`); null for a row scored before ADR 1012 or a shape we do not know. */
export function readBreakdown(stored: unknown): FitBreakdown | null {
  if (stored === null || typeof stored !== 'object') return null;
  const b = stored as Partial<FitBreakdown>;
  if (typeof b.score !== 'number' || typeof b.weightsVersion !== 'string' || !Array.isArray(b.dimensions)) return null;
  const ids = (v: unknown): number[] | undefined => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : undefined);
  const words = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((w): w is string => typeof w === 'string') : undefined);
  const dimensions = b.dimensions
    .filter(
      (d): d is DimensionScore =>
        typeof d === 'object' &&
        d !== null &&
        (FIT_DIMENSIONS as readonly string[]).includes((d as DimensionScore).dimension) &&
        typeof (d as DimensionScore).weight === 'number',
    )
    .map((d) => {
      const claimIds = ids(d.claimIds);
      const unbacked = words(d.unbacked);
      return { ...d, ...(claimIds && { claimIds }), ...(unbacked && { unbacked }) };
    });
  return {
    weightsVersion: b.weightsVersion,
    dimensions,
    score: b.score,
    evidenced: typeof b.evidenced === 'number' ? b.evidenced : 0,
    modelFit: typeof b.modelFit === 'number' ? b.modelFit : b.score,
    cap: b.cap === 'requirements-none' || b.cap === 'thin-evidence' || b.cap === 'no-profile-stack' ? b.cap : null,
    ...(typeof b.uncappedScore === 'number' && { uncappedScore: b.uncappedScore }),
    ...(typeof b.claimsRead === 'number' && { claimsRead: b.claimsRead }),
  };
}

/** The points one dimension added, out of its weight: "18 of 30". Null when it left the sum. */
export function pointsOf(d: DimensionScore): number | null {
  return d.credit === null ? null : Math.round(d.weight * d.credit);
}
