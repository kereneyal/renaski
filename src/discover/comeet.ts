/*
 * Isolated Comeet public careers-widget adapter for Job Discovery (ADR 0005 / ADR 1065).
 *
 * Security & Compliance Invariants:
 * - Gated by a dedicated feature flag / kill switch (`AppSettings.discoverComeetEnabled = false` by default).
 * - Supports ONLY public read-only careers-widget tokens (`uid::token`) published by the employer's
 *   public career page (`https://www.comeet.co/careers-api/2.0/company/{uid}/positions?token={token}&details=true`).
 * - Bounded timeout (12s), retry/backoff via `fetchWithRetry`, and strict Zod response validation.
 * - Zero authentication, zero login/session reuse, zero token guessing/enumeration, zero CAPTCHA bypass,
 *   zero proxy rotation, zero access-control circumvention.
 */

import { z } from 'zod';
import { fetchWithRetry, stripHtml } from '../http';
import { conditionalHeaders, rememberResponse } from '../fetchers/conditional';
import { workplaceFromText, type WorkplaceCode } from '../location';
import { isCountryCode } from '../countries';
import type { DiscoveredJobCandidate } from './normalize';

const COMEET_TOKEN_RE = /^([A-Za-z0-9_.-]{2,40})::([A-Za-z0-9_.-]{12,80})$/;

export interface ComeetPilotEmployer {
  readonly name: string;
  readonly domain: string;
  readonly boardToken: string;
  readonly segment: 'il-product';
}

/**
 * Vetted Israeli product pilot allowlist: 8 employers, then 4 more on 2026-12-24
 * (docs/source-catalog/comeet-check-2026-12-24.md).
 * Each entry was independently verified against its public Comeet careers-api endpoint
 * and employer-owned careers domain. Comeet remains globally disabled by default.
 */
export const COMEET_PILOT_ALLOWLIST: readonly ComeetPilotEmployer[] = [
  { name: '365scores', domain: 'corporate.365scores.com', boardToken: 'B3.006::3B6128EB2219FA019FA19FAB222166B22', segment: 'il-product' },
  { name: '8fig', domain: '8fig.co', boardToken: '08.004::804301820104824281440201008402004020', segment: 'il-product' },
  { name: 'Appcharge', domain: 'appcharge.com', boardToken: '9A.00B::A9B4A3D35074A3D3507A9B2A6CA9BA9BA9B', segment: 'il-product' },
  { name: 'Appdome', domain: 'appdome.com', boardToken: 'E6.005::6E5295EDCA304314AF03043295E1B942279', segment: 'il-product' },
  { name: 'Airobotics', domain: 'airoboticsdrones.com', boardToken: 'AA.005::AA54A8335395FCD5FCD01FEF1FEF2A94154A', segment: 'il-product' },
  { name: 'Alice', domain: 'alice.io', boardToken: 'D5.005::5D51D29347D2EA828D3347DBAA2EA85D522FE', segment: 'il-product' },
  { name: 'Altair Semiconductor', domain: 'altairsemi.com', boardToken: '88.003::88333123B95110644188833B9519894C9B4418', segment: 'il-product' },
  { name: 'Artlist', domain: 'artlistjobs.io', boardToken: '85.003::5831B8F2C185832C182C181B8F319BB061089', segment: 'il-product' },
  // 2026-12-24: published on each employer's own careers page, the board's
  // company_name is the employer's, and it lists roles in Israel.
  { name: 'Earnix', domain: 'earnix.com', boardToken: '93.00B::39B1207AD1AD1736736120739B193D736', segment: 'il-product' },
  { name: 'Global-e', domain: 'global-e.com', boardToken: '62.002::262988131015727264C41572E4C10AE10AE', segment: 'il-product' },
  { name: 'Port', domain: 'port.io', boardToken: '59.004::954414C02550414C4AA01BFC12A81BFC2550', segment: 'il-product' },
  { name: 'Checkmarx', domain: 'checkmarx.com', boardToken: 'C0.008::C8320190002581902584B0708', segment: 'il-product' },
];

const PILOT_TOKEN_SET = new Set(COMEET_PILOT_ALLOWLIST.map((e) => e.boardToken));

export function isComeetPilotBoard(boardToken: string): boolean {
  return PILOT_TOKEN_SET.has(boardToken.trim());
}

const DEFAULT_COMEET_MIN_INTERVAL_MS = 350;
let comeetQueue: Promise<void> = Promise.resolve();
let lastComeetCallAt = 0;

async function scheduleComeetSlot(minIntervalMs: number): Promise<void> {
  const prev = comeetQueue;
  let release!: () => void;
  comeetQueue = new Promise<void>((r) => {
    release = r;
  });
  await prev;
  try {
    const waitMs = Math.max(0, lastComeetCallAt + minIntervalMs - Date.now());
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    lastComeetCallAt = Date.now();
  } finally {
    release();
  }
}

export interface ParsedComeetBoardToken {
  uid: string;
  token: string;
}

/**
 * Parse and validate a Comeet public board identifier (`"uid::token"`).
 * Returns null if the token does not match the strict public widget format.
 */
export function parseComeetBoardToken(rawToken: string): ParsedComeetBoardToken | null {
  const m = COMEET_TOKEN_RE.exec(rawToken.trim());
  if (!m || !m[1] || !m[2]) return null;
  return { uid: m[1], token: m[2] };
}

const ComeetLocationSchema = z
  .object({
    name: z.string().nullable().optional(),
    city: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    state: z.string().nullable().optional(),
    is_remote: z.boolean().nullable().optional(),
  })
  .passthrough()
  .nullable()
  .optional();

const ComeetDetailItemSchema = z
  .object({
    name: z.string().nullable().optional(),
    value: z.string().nullable().optional(),
    order: z.number().nullable().optional(),
  })
  .passthrough();

const ComeetPositionSchema = z
  .object({
    uid: z.string().min(1),
    name: z.string().min(1),
    department: z.string().nullable().optional(),
    employment_type: z.string().nullable().optional(),
    experience_level: z.string().nullable().optional(),
    workplace_type: z.string().nullable().optional(),
    location: ComeetLocationSchema,
    url_comeet_hosted_page: z.string().nullable().optional(),
    url_active_page: z.string().nullable().optional(),
    url_detected_page: z.string().nullable().optional(),
    time_updated: z.string().nullable().optional(),
    details: z.array(ComeetDetailItemSchema).nullable().optional(),
  })
  .passthrough();

export type ComeetPosition = z.infer<typeof ComeetPositionSchema>;

const ComeetResponseSchema = z.array(ComeetPositionSchema);

export interface ComeetBoardTarget {
  companyId: number;
  companyName: string;
  boardToken: string;
}

export interface ComeetFetchOptions {
  /** Must be explicitly true (`AppSettings.discoverComeetEnabled`) for Comeet to make any network request. */
  comeetEnabled: boolean;
  disabledSources?: readonly string[];
  timeoutMs?: number;
  /** Minimum delay between Comeet HTTP requests (default 350ms). */
  minIntervalMs?: number;
  /** Override pilot allowlist check only in unit tests for synthetic targets. */
  allowUnlistedForTest?: boolean;
}

export class ComeetDisabledError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ComeetDisabledError';
  }
}

export function isComeetAllowed(options: ComeetFetchOptions, boardToken?: string): boolean {
  if (!options.comeetEnabled) return false;
  const disabled = new Set((options.disabledSources ?? []).map((s) => s.toUpperCase()));
  if (disabled.has('COMEET')) return false;
  if (boardToken !== undefined && !options.allowUnlistedForTest && !isComeetPilotBoard(boardToken)) {
    return false;
  }
  return true;
}

/**
 * Fetch and map open positions from a public Comeet careers-widget endpoint.
 * Refuses immediately with `ComeetDisabledError` when `comeetEnabled` is false,
 * `'COMEET'` is in `disabledSources`, or the board is not in `COMEET_PILOT_ALLOWLIST`.
 */
export async function fetchComeetDiscovery(
  target: ComeetBoardTarget,
  options: ComeetFetchOptions,
): Promise<{ candidates: DiscoveredJobCandidate[]; listedInFull: boolean }> {
  if (!isComeetAllowed(options, target.boardToken)) {
    throw new ComeetDisabledError('Comeet discovery adapter is disabled or board is outside pilot allowlist');
  }

  const parsedToken = parseComeetBoardToken(target.boardToken);
  if (!parsedToken) {
    throw new Error(`Comeet board token invalid format for "${target.companyName}" (expected uid::token)`);
  }

  await scheduleComeetSlot(options.minIntervalMs ?? DEFAULT_COMEET_MIN_INTERVAL_MS);
  const url = `https://www.comeet.co/careers-api/2.0/company/${encodeURIComponent(parsedToken.uid)}/positions?token=${encodeURIComponent(parsedToken.token)}&details=true`;
  const resp = await fetchWithRetry(url, {
    timeoutMs: options.timeoutMs ?? 12_000,
    init: { headers: conditionalHeaders(target.companyId, url) },
  });

  const data: unknown = await resp.json();
  const parsed = ComeetResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`Comeet schema invalid for "${target.companyName}": ${parsed.error.message}`);
  }

  const candidates = parsed.data
    .map((pos) => mapComeetPositionToCandidate(pos, target))
    .filter((c): c is DiscoveredJobCandidate => c !== null);

  rememberResponse(target.companyId, url, resp, candidates.length);
  return { candidates, listedInFull: true };
}

/**
 * The arrangement of a Comeet position. `workplace_type` is the board's own
 * answer and wins; `location.is_remote` only fills in when it is missing.
 * Measured 2026-12-30 on the eight pilot boards: every one of 43 "Hybrid"
 * positions carries `is_remote: true`, so the flag means "not on-site only",
 * not "remote". Read first, it stored a Ramat Gan hybrid role as Remote, and
 * the on-site-at-residence rule (verdict-merge.ts:onsiteAtResidence) never
 * got to overrule the model's "wrong country" (job 458).
 */
export function comeetWorkplace(
  workplaceType: string | null | undefined,
  isRemote: boolean | null | undefined,
  rawLocation: string,
): WorkplaceCode {
  const stated = workplaceType ? workplaceFromText(workplaceType) : 'UNKNOWN';
  if (stated !== 'UNKNOWN') return stated;
  if (isRemote === true) return 'REMOTE';
  return workplaceFromText(rawLocation);
}

/**
 * The location line from Comeet's name, city and country, a part dropped when
 * an earlier part already says it: `Ramat Gan, IL` + `Ramat Gan` + `IL` is
 * `Ramat Gan, IL`, never `Ramat Gan, IL, Ramat Gan, IL`.
 */
export function comeetLocationText(parts: string[]): string {
  const kept: string[] = [];
  const said = new Set<string>();
  for (const part of parts) {
    const words = part.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
    if (words.length > 0 && words.every((w) => said.has(w))) continue;
    kept.push(part);
    for (const w of words) said.add(w);
  }
  return kept.join(', ');
}

export function mapComeetPositionToCandidate(
  pos: ComeetPosition,
  target: ComeetBoardTarget,
): DiscoveredJobCandidate | null {
  const url =
    pos.url_active_page?.trim() ||
    pos.url_comeet_hosted_page?.trim() ||
    pos.url_detected_page?.trim() ||
    '';
  if (!url) return null;

  const loc = pos.location;
  const city = loc?.city?.trim() || null;
  const countryRaw = loc?.country?.trim().toUpperCase() || '';
  const structuredCountries =
    countryRaw.length === 2 && isCountryCode(countryRaw) ? [countryRaw] : [];

  const locationParts = [
    loc?.name?.trim() || '',
    city || '',
    loc?.country?.trim() || '',
  ].filter(Boolean);
  const primaryLocation = locationParts[0] ?? '';
  const rawLocation = comeetLocationText(locationParts);
  const workplace = comeetWorkplace(pos.workplace_type, loc?.is_remote, rawLocation);

  const sortedDetails = [...(pos.details ?? [])].sort(
    (a, b) => (a.order ?? 999) - (b.order ?? 999),
  );
  const descriptionHtmlOrText = sortedDetails
    .map((d) => {
      const value = d.value ? stripHtml(d.value).trim() : '';
      if (!value) return '';
      const heading = d.name?.trim();
      return heading ? `${heading}\n${value}` : value;
    })
    .filter(Boolean)
    .join('\n\n');

  let postedAt: Date | null = null;
  let postedAtKnown = false;
  if (pos.time_updated) {
    const d = new Date(pos.time_updated);
    if (!Number.isNaN(d.getTime())) {
      postedAt = d;
      postedAtKnown = true;
    }
  }

  return {
    companyId: target.companyId,
    companyName: target.companyName,
    atsType: 'CAREER_PAGE',
    boardToken: target.boardToken,
    externalId: `comeet:${pos.uid}`,
    title: pos.name,
    primaryLocation: primaryLocation || rawLocation,
    rawLocation,
    structuredCountries,
    structuredCity: city,
    workplace,
    department: pos.department?.trim() || null,
    employmentType: pos.employment_type?.trim() || null,
    seniority: pos.experience_level?.trim() || null,
    descriptionHtmlOrText,
    url,
    applyUrl: pos.url_comeet_hosted_page?.trim() || url,
    postedAt,
    postedAtKnown,
    sourceUpdatedAt: postedAt,
  };
}
