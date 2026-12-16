import { z } from 'zod';

/*
 * Levels.fyi compensation benchmark, read-only (ADR 1053). Pure: the pinned
 * address, the request a query becomes, and the reply held to its schema.
 * Nothing here touches the network, the secret store or the database.
 */

/** The one host the client may call. Never taken from a form or a reply. */
export const LEVELS_API_BASE = 'https://api.levels.fyi';
/** The header the vendor reads the key from (api.levels.fyi/reference). */
const LEVELS_KEY_HEADER = 'x-api-key';
export const LEVELS_TIMEOUT_MS = 15_000;
/** A key is opaque; this only refuses what cannot be one. */
const KEY_MIN = 8;
const KEY_MAX = 512;
const MAX_LOCATIONS = 7;
/** A reply longer than this is cut: a level ladder is a dozen rows. */
export const MAX_ROWS = 50;

export const SALARY_TYPES = [
  'total_compensation',
  'base_salary',
  'avg_annual_stock_grant_value',
  'avg_annual_bonus_value',
  'total_cash',
  'tc_first_year',
] as const;
export type SalaryType = (typeof SALARY_TYPES)[number];

export const TIME_RANGES = ['0-12', '0-6', '0-24', '0-60'] as const;
export type TimeRange = (typeof TIME_RANGES)[number];

/** Slugs as the vendor writes them ("software-engineer", "tel-aviv-area"). */
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const slug = z.string().trim().toLowerCase().regex(SLUG);

const PercentilesQuerySchema = z.object({
  jobFamilySlug: slug,
  locationSlugs: z.array(slug).min(1).max(MAX_LOCATIONS),
  salaryType: z.enum(SALARY_TYPES),
  timeRange: z.enum(TIME_RANGES),
});
export type PercentilesQuery = z.infer<typeof PercentilesQuerySchema>;

/** The form's fields → a query, or null. Locations are one text field, comma separated. */
export function queryFromForm(form: Record<string, unknown>): PercentilesQuery | null {
  const text = (v: unknown): string => (typeof v === 'string' ? v : '');
  const locations = text(form.locationSlugs).split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  const parsed = PercentilesQuerySchema.safeParse({
    jobFamilySlug: text(form.jobFamilySlug),
    locationSlugs: [...new Set(locations.map((s) => s.toLowerCase()))],
    salaryType: text(form.salaryType),
    timeRange: text(form.timeRange),
  });
  return parsed.success ? parsed.data : null;
}

export function keyIsPlausible(key: string): boolean {
  const k = key.trim();
  return k.length >= KEY_MIN && k.length <= KEY_MAX && /^[\x21-\x7e]+$/.test(k);
}

export interface LevelsRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

/** `POST /v1/api/benchmark/{jobFamilySlug}` — the percentiles by level. A read: it changes nothing at the vendor. */
export function percentilesRequest(query: PercentilesQuery, apiKey: string): LevelsRequest {
  const q = PercentilesQuerySchema.parse(query);
  return {
    url: `${LEVELS_API_BASE}/v1/api/benchmark/${encodeURIComponent(q.jobFamilySlug)}`,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', [LEVELS_KEY_HEADER]: apiKey },
      body: JSON.stringify({ locationSlugs: q.locationSlugs, salaryType: q.salaryType, timeRange: q.timeRange }),
    },
  };
}

const money = z.number().finite().nonnegative().optional().catch(undefined);
const PercentileRowSchema = z.object({
  level: z.string().max(120),
  secondaryLevelName: z.string().max(120).optional().catch(undefined),
  order: z.number().finite(),
  sampleSize: z.number().finite().nonnegative(),
  p10: money,
  p25: money,
  p50: z.number().finite().nonnegative(),
  p75: money,
  p90: money,
});
export type PercentileRow = z.infer<typeof PercentileRowSchema>;

/** The reply → rows in ladder order, or null when it is not the documented shape. */
export function parsePercentiles(body: unknown): PercentileRow[] | null {
  if (!Array.isArray(body)) return null;
  const rows: PercentileRow[] = [];
  for (const item of body.slice(0, MAX_ROWS)) {
    const parsed = PercentileRowSchema.safeParse(item);
    if (!parsed.success) return null;
    rows.push(parsed.data);
  }
  return rows.sort((a, b) => a.order - b.order);
}

export type LevelsFailure = 'no-key' | 'unauthorized' | 'forbidden' | 'rate-limited' | 'bad-reply' | 'unreachable';

/** An HTTP status → why the read failed. The body is never read into a message. */
export function failureOf(status: number): LevelsFailure {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate-limited';
  return 'bad-reply';
}

export class LevelsError extends Error {
  constructor(readonly reason: LevelsFailure) {
    super(`levels.fyi read failed: ${reason}`);
    this.name = 'LevelsError';
  }
}
